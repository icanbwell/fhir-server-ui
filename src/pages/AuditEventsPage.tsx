import React, { useContext, useEffect, useState } from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router';
import {
    Alert,
    Box,
    Button,
    Link,
    Paper,
    Table,
    TableBody,
    TableCell,
    TableContainer,
    TableHead,
    TableRow,
    Typography,
} from '@mui/material';
import { DatePicker } from '@mui/x-date-pickers/DatePicker';
import dayjs from 'dayjs';
import Header from '../components/Header';
import Footer from '../components/Footer';
import StreamProgressIndicator from '../components/StreamProgressIndicator';
import EnvironmentContext from '../context/EnvironmentContext';
import UserContext from '../context/UserContext';
import LastRequestContext from '../context/LastRequestContext';
import FhirApi from '../api/fhirApi';
import { useStreamProgress } from '../hooks/useStreamProgress';
import { IdentifierSystem } from '../utils/identifierSystem';
import { createBundleEntryParser } from '../utils/incrementalBundleParser';
import {
    AUDIT_EVENT_DATE_FORMAT as DATE_FORMAT,
    AuditEventRange,
    buildAuditEventQueryParameters,
    getDefaultAuditEventRange,
    MAX_AUDIT_EVENT_RANGE_DAYS,
    validateAuditEventRange,
} from '../utils/auditEventRange';

const rangeFromSearchParams = (params: URLSearchParams): AuditEventRange => {
    const start = dayjs(params.get('start') ?? '', DATE_FORMAT, true);
    const end = dayjs(params.get('end') ?? '', DATE_FORMAT, true);
    // Use the URL's range only when both ends are valid; a lone valid end would otherwise be
    // paired with a default the user never chose.
    return start.isValid() && end.isValid() ? { start, end } : getDefaultAuditEventRange();
};

const referenceOf = (value: any): string => value?.reference ?? value?._uuid ?? '';

const summarizeAgents = (agents: any[] | undefined): string =>
    (agents ?? [])
        .map((agent) => agent?.altId || agent?.name || referenceOf(agent?.who))
        .filter(Boolean)
        .join(', ');

const summarizeEntities = (entities: any[] | undefined): string =>
    (entities ?? [])
        .map((entity) => referenceOf(entity?.what) || entity?.name)
        .filter(Boolean)
        .join(', ');

const AuditEventsPage: React.FC = () => {
    const { fhirUrl } = useContext(EnvironmentContext);
    const { setUserDetails } = useContext(UserContext);
    const { recordRequest } = useContext(LastRequestContext);
    const [searchParams, setSearchParams] = useSearchParams();
    const { progress, start: startProgress, onProgress, finish: finishProgress } = useStreamProgress();

    // The applied range lives in the URL so a search can be bookmarked and shared; the pickers
    // hold a draft until the user presses Search.
    const appliedRange = rangeFromSearchParams(searchParams);
    const appliedStart = appliedRange.start.format(DATE_FORMAT);
    const appliedEnd = appliedRange.end.format(DATE_FORMAT);
    const [draftStart, setDraftStart] = useState<dayjs.Dayjs | null>(appliedRange.start);
    const [draftEnd, setDraftEnd] = useState<dayjs.Dayjs | null>(appliedRange.end);
    const [events, setEvents] = useState<any[]>([]);
    const [loading, setLoading] = useState(false);
    const [errorMessage, setErrorMessage] = useState<string | undefined>();
    const [hasMore, setHasMore] = useState(false);
    const [incomplete, setIncomplete] = useState(false);
    // Bumped by every Search click so searching the same dates again retries after a failure.
    const [reloadKey, setReloadKey] = useState(0);

    const draftError = validateAuditEventRange({ start: draftStart, end: draftEnd });
    const appliedError = validateAuditEventRange(appliedRange);

    useEffect(() => {
        document.title = 'Audit Events';
    }, []);

    // Keep the pickers in step with the URL when it changes by browser Back/Forward.
    useEffect(() => {
        setDraftStart(dayjs(appliedStart, DATE_FORMAT));
        setDraftEnd(dayjs(appliedEnd, DATE_FORMAT));
    }, [appliedStart, appliedEnd]);

    useEffect(() => {
        if (!fhirUrl) {
            return;
        }
        if (appliedError) {
            // A request aborted by this effect's cleanup skips its own reset, so clear the
            // loading state here or an invalid range reached mid-search would spin forever.
            setErrorMessage(appliedError);
            setEvents([]);
            setLoading(false);
            finishProgress();
            setIncomplete(false);
            setHasMore(false);
            return;
        }

        const controller = new AbortController();

        const run = async () => {
            setLoading(true);
            setErrorMessage(undefined);
            setIncomplete(false);
            setHasMore(false);
            setEvents([]);
            startProgress();

            // Entries are buffered and copied into state once per network chunk, not once per
            // resource, so a large Bundle doesn't trigger a re-render per entry.
            let received: any[] = [];
            let parserFailed = false;
            const parser = createBundleEntryParser(
                (resource) => received.push(resource),
                (error) => {
                    console.error('Incremental AuditEvent parsing failed, falling back to full parse:', error);
                    parserFailed = true;
                }
            );

            try {
                const fhirApi = new FhirApi({ fhirUrl, setUserDetails, onRequest: recordRequest });
                const url = fhirApi.getUrl({
                    resourceType: 'AuditEvent',
                    queryParameters: buildAuditEventQueryParameters({
                        start: dayjs(appliedStart, DATE_FORMAT),
                        end: dayjs(appliedEnd, DATE_FORMAT),
                    }),
                });
                const { status, json, incomplete: wasIncomplete } = await fhirApi.getData(
                    { urlString: url.toString(), signal: controller.signal },
                    {
                        onChunk: (chunk) => {
                            if (parserFailed || controller.signal.aborted) {
                                return;
                            }
                            parser.write(chunk);
                            setEvents([...received]);
                        },
                        onProgress: (bytesReceived, totalBytes) => {
                            if (!controller.signal.aborted) {
                                onProgress(bytesReceived, totalBytes);
                            }
                        },
                    }
                );
                parser.finish();
                if (controller.signal.aborted) {
                    return;
                }

                if (!status) {
                    // streamRequest reports a network/CORS failure as an undefined status with an
                    // empty body rather than throwing.
                    setErrorMessage(
                        received.length > 0
                            ? 'The connection dropped before the response completed; results may be incomplete.'
                            : 'Could not reach the FHIR server.'
                    );
                    return;
                }
                if (status >= 400) {
                    setErrorMessage(
                        json?.issue?.[0]?.details?.text ??
                            json?.issue?.[0]?.diagnostics ??
                            `The FHIR server returned HTTP ${status}.`
                    );
                    return;
                }
                const entries: any[] = Array.isArray(json?.entry)
                    ? json.entry.map((entry: any) => entry.resource).filter(Boolean)
                    : received;
                setEvents(entries);
                setHasMore(Boolean(json?.link?.some((link: any) => link.relation === 'next')));
                setIncomplete(Boolean(wasIncomplete));
            } catch (error) {
                if (!controller.signal.aborted) {
                    setErrorMessage(error instanceof Error ? error.message : 'Failed to load audit events.');
                }
            } finally {
                if (!controller.signal.aborted) {
                    setLoading(false);
                    finishProgress();
                }
            }
        };
        void run();

        return () => controller.abort();
        // startProgress/onProgress/finishProgress are stable useCallbacks; the rest re-run the
        // search only when the applied range or environment changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [fhirUrl, appliedStart, appliedEnd, reloadKey]);

    const applyRange = () => {
        if (draftError || !draftStart || !draftEnd) {
            return;
        }
        setSearchParams({ start: draftStart.format(DATE_FORMAT), end: draftEnd.format(DATE_FORMAT) });
        setReloadKey((key) => key + 1);
    };

    return (
        <Box sx={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
            <Header />
            <Box sx={{ flex: 1, p: 2 }}>
                <Typography variant="h5" component="h1" gutterBottom>
                    Audit Events
                </Typography>
                <Box sx={{ display: 'flex', gap: 2, alignItems: 'flex-start', flexWrap: 'wrap', mb: 2 }}>
                    <DatePicker
                        label="Start date"
                        value={draftStart}
                        onChange={setDraftStart}
                        maxDate={draftEnd ?? undefined}
                        disableFuture
                        slotProps={{ textField: { size: 'small' } }}
                    />
                    <DatePicker
                        label="End date"
                        value={draftEnd}
                        onChange={setDraftEnd}
                        minDate={draftStart ?? undefined}
                        disableFuture
                        slotProps={{ textField: { size: 'small' } }}
                    />
                    <Button variant="contained" onClick={applyRange} disabled={Boolean(draftError) || loading}>
                        Search
                    </Button>
                </Box>
                {draftError && (
                    <Alert severity="warning" sx={{ mb: 2 }}>
                        {draftError}
                    </Alert>
                )}
                {!draftError && (
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 2 }}>
                        Showing {appliedStart} to {appliedEnd} (up to {MAX_AUDIT_EVENT_RANGE_DAYS + 1} days).
                        Dates are whole UTC days, inclusive. Results stream in as they arrive; a wide range can take a while.
                    </Typography>
                )}
                <StreamProgressIndicator progress={progress} loading={loading} />
                {errorMessage && (
                    <Alert severity="error" sx={{ mb: 2 }}>
                        {errorMessage}
                    </Alert>
                )}
                {incomplete && (
                    <Alert severity="warning" sx={{ mb: 2 }}>
                        The connection dropped mid-response, so these results may be incomplete.
                    </Alert>
                )}
                {hasMore && (
                    <Alert severity="info" sx={{ mb: 2 }}>
                        Showing the first {events.length} events. Narrow the date range to see the rest.
                    </Alert>
                )}
                {!loading && !errorMessage && events.length === 0 && (
                    <Typography>No audit events in this date range.</Typography>
                )}
                {events.length > 0 && (
                    <TableContainer component={Paper} variant="outlined">
                        <Table size="small" stickyHeader aria-label="Audit events">
                            <TableHead>
                                <TableRow>
                                    <TableCell>Recorded</TableCell>
                                    <TableCell>Action</TableCell>
                                    <TableCell>Outcome</TableCell>
                                    <TableCell>Agent</TableCell>
                                    <TableCell>Entity</TableCell>
                                    <TableCell>Request</TableCell>
                                </TableRow>
                            </TableHead>
                            <TableBody>
                                {events.map((event, index) => {
                                    const uuid =
                                        event?.meta?.tag?.find((tag: any) => tag?.system === IdentifierSystem.uuid)
                                            ?.code ?? event?.id;
                                    const recorded = String(event?.recorded ?? '');
                                    return (
                                        <TableRow key={`${event?.id ?? 'event'}-${index}`} hover>
                                            <TableCell>
                                                {event?.id ? (
                                                    <Link
                                                        component={RouterLink}
                                                        to={`/4_0_0/AuditEvent/${encodeURIComponent(String(uuid))}?date=ge${encodeURIComponent(recorded)}&date=le${encodeURIComponent(recorded)}`}
                                                    >
                                                        {recorded}
                                                    </Link>
                                                ) : (
                                                    recorded
                                                )}
                                            </TableCell>
                                            <TableCell>{String(event?.action ?? '')}</TableCell>
                                            <TableCell>{String(event?.outcomeDesc ?? event?.outcome ?? '')}</TableCell>
                                            <TableCell>{summarizeAgents(event?.agent)}</TableCell>
                                            <TableCell>{summarizeEntities(event?.entity)}</TableCell>
                                            <TableCell sx={{ wordBreak: 'break-all' }}>
                                                {String(event?.source?.site ?? '')}
                                            </TableCell>
                                        </TableRow>
                                    );
                                })}
                            </TableBody>
                        </Table>
                    </TableContainer>
                )}
            </Box>
            <Footer />
        </Box>
    );
};

export default AuditEventsPage;
