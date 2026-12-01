// Fetches a summary Composition and the resources its sections reference (the originals), rebuilds
// standalone resources from the Composition with @icanbwell/fhir-composition-converter in the browser,
// and renders the comparison with the package's shared CompositionComparison component.
// GET requests only. Nothing fetched is logged or persisted.
import React, { useContext, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router';
import {
    Accordion,
    AccordionDetails,
    AccordionSummary,
    Alert,
    Box,
    FormControlLabel,
    Switch,
    Typography,
    useTheme,
} from '@mui/material';
import {
    buildPairView,
    checkPair,
    classifyReferences,
    collectReferences,
    pairAll,
    type ClassifiedReferences,
    type OriginalResult,
} from '@icanbwell/fhir-composition-converter/compare';
import {
    CompositionComparison,
    type CompositionComparisonData,
} from '@icanbwell/fhir-composition-converter/react';
// The components' stylesheet, bundled as a file (not an inline <style>) so it works under a strict CSP.
import '@icanbwell/fhir-composition-converter/react/styles.css';
import { convertComposition } from '../adapters/compositionConverter';
import Header from '../components/Header';
import Footer from '../components/Footer';
import CompositionSummary from '../components/CompositionSummary';
import { TComposition } from '../types/resources/Composition';
import EnvironmentContext from '../context/EnvironmentContext';
import UserContext from '../context/UserContext';
import LastRequestContext from '../context/LastRequestContext';
import BaseApi from '../api/baseApi';
import { compareTokens } from '../theme/compareTokens';
import { mapWithConcurrency, withTimeout } from '../utils/abortableRequests';
import { toOriginalResult } from '../utils/originalResult';

const FETCH_CONCURRENCY = 5;
// A request that has not answered by then is reported as failed instead of leaving the page on "Loading…".
const REQUEST_TIMEOUT_MS = 30_000;

type Composition = Record<string, any>;
type Loaded = {
    composition: Composition;
    references: ClassifiedReferences;
    originals: OriginalResult[];
};

const CompositionComparePage: React.FC = () => {
    const { id } = useParams<{ id: string }>();
    const theme = useTheme();
    const [isLoading, setIsLoading] = useState<boolean>(true);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [showExpected, setShowExpected] = useState<boolean>(false);

    const { fhirUrl } = useContext(EnvironmentContext);
    const { setUserDetails } = useContext(UserContext);
    const { recordRequest } = useContext(LastRequestContext);

    const baseApi = useMemo(
        () => new BaseApi({ fhirUrl, setUserDetails, onRequest: recordRequest }),
        [fhirUrl, setUserDetails, recordRequest]
    );

    useEffect(() => {
        // A dot-only id is not a Composition id, and a URL with it would resolve to a different path.
        if (!id || /^\.+$/.test(id)) {
            return;
        }
        document.title = `Composition/${id} compare`;
        let cancelled = false;
        // Aborts every in-flight and pending request when the user navigates away or the id changes.
        const controller = new AbortController();

        const load = async () => {
            setIsLoading(true);
            setErrorMessage(null);
            setLoaded(null);
            try {
                const compositionRequest = withTimeout(controller.signal, REQUEST_TIMEOUT_MS);
                let response;
                try {
                    response = await baseApi.getData({
                        urlString: `/4_0_0/Composition/${encodeURIComponent(id)}`,
                        signal: compositionRequest.signal,
                    });
                } finally {
                    compositionRequest.dispose();
                }
                if (cancelled) {
                    return;
                }
                if (response.json?.resourceType !== 'Composition') {
                    setErrorMessage(`Could not load Composition (${response.status ?? 'no response'}).`);
                    return;
                }
                const composition: Composition = response.json;

                // Only a plain Type/id of an allowed resource type is ever read, at most MAX_ORIGINALS of them.
                const references = classifyReferences(collectReferences(composition));
                const settled = await mapWithConcurrency(
                    references.readable,
                    FETCH_CONCURRENCY,
                    async (reference): Promise<OriginalResult> => {
                        // Each segment is encoded even though classifyReferences already guarantees a plain
                        // Type/id: the URL must stay a single resource read.
                        const [type, resourceId] = reference.split('/');
                        const request = withTimeout(controller.signal, REQUEST_TIMEOUT_MS);
                        try {
                            const original = await baseApi.getData({
                                urlString: `/4_0_0/${encodeURIComponent(type)}/${encodeURIComponent(resourceId)}`,
                                signal: request.signal,
                            });
                            return toOriginalResult(reference, original.status, original.json);
                        } finally {
                            request.dispose();
                        }
                    },
                    controller.signal
                );
                if (cancelled) {
                    return;
                }
                const read = settled.map((result, index) =>
                    result.status === 'fulfilled'
                        ? result.value
                        : { reference: references.readable[index], status: 'failed' as const }
                );
                const notLoaded = references.notLoaded.map((reference) => ({
                    reference,
                    status: 'not-loaded' as const,
                }));
                setLoaded({ composition, references, originals: [...read, ...notLoaded] });
            } catch (error) {
                // Deliberately no logging of the error or response: prod data is PHI. Only the error class
                // (never its message, which could echo data) is shown, so a failure is still diagnosable.
                if (!cancelled) {
                    setErrorMessage(
                        `Failed to load the Composition${error instanceof Error ? ` (${error.name})` : ''}.`
                    );
                }
            } finally {
                if (!cancelled) {
                    setIsLoading(false);
                }
            }
        };

        load();
        return () => {
            cancelled = true;
            controller.abort();
            document.title = 'FHIR Viewer';
        };
    }, [id, baseApi]);

    // Mapping, pairing and the cross-checks are all analysis of server data: a failure in any of them becomes
    // the page's own error, never a crash to the router error screen. A mapper exception is passed to the view
    // as `mapperError`; any other failure shows the error class only, since a message could echo values.
    const mapping = useMemo(() => {
        if (!loaded) {
            return null;
        }
        try {
            return {
                mapped: convertComposition(
                    loaded.composition,
                    loaded.originals.flatMap((original) => (original.resource ? [original.resource] : []))
                ),
                mapperError: undefined,
            };
        } catch (error) {
            // Error class only: a message could echo values from the data being converted.
            return { mapped: undefined, mapperError: error instanceof Error ? error.name : 'Error' };
        }
    }, [loaded]);

    const { data, analysisError } = useMemo(() => {
        if (!loaded || !mapping) {
            return { data: null, analysisError: null };
        }
        const { composition, references, originals } = loaded;
        try {
            const { pairs, unpairedOriginals } = pairAll({
                converted: mapping.mapped?.resources ?? [],
                originals,
                listed: new Set(collectReferences(composition)),
                showExpected,
            });
            const comparison: CompositionComparisonData = {
                composition,
                pairs,
                // An original that was never requested is not evidence the mapper dropped it.
                unpairedOriginals: unpairedOriginals.filter((original) => original.status !== 'not-loaded'),
                report: mapping.mapped?.report,
                mapperError: mapping.mapperError,
                skipped: references.skipped,
                notLoaded: references.notLoaded,
                unauthorized: originals.filter((original) => original.status === 'unauthorized').length,
                unreadOriginals: originals.filter((original) =>
                    ['unauthorized', 'not-found', 'failed'].includes(original.status)
                ),
                idDiffers: originals.filter((original) => original.idDiffers).map((original) => original.reference),
                checks: pairs.map((pair) => checkPair(pair, composition)),
                views: pairs.map((pair) => buildPairView(pair, composition)),
                showExpected,
                // The page is not told which person it is for, so the subject is not checked.
                subjectCheck: 'skipped',
            };
            return { data: comparison, analysisError: null };
        } catch (error) {
            return { data: null, analysisError: error instanceof Error ? error.name : 'Error' };
        }
    }, [loaded, mapping, showExpected]);

    return (
        <Box sx={{ width: '100%', minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
            <Header />
            <Box sx={{ flex: 1, width: '100%', padding: '20px', boxSizing: 'border-box' }}>
                <Alert severity="info" sx={{ mb: 2 }}>
                    Compare page for converter output. Read-only (GET). Data is shown in this browser session only and
                    is never logged or saved.
                </Alert>
                {isLoading && <Typography>Loading…</Typography>}
                {errorMessage && <Alert severity="error">{errorMessage}</Alert>}
                {analysisError && (
                    <Alert severity="error" sx={{ mb: 2 }}>
                        Could not analyse this Composition ({analysisError}). The raw Composition is still readable
                        below.
                    </Alert>
                )}
                {analysisError && loaded && (
                    <Accordion disableGutters defaultExpanded>
                        <AccordionSummary>
                            <Typography>The whole Composition</Typography>
                        </AccordionSummary>
                        <AccordionDetails>
                            <CompositionSummary resource={loaded.composition as TComposition} />
                        </AccordionDetails>
                    </Accordion>
                )}
                {data && (
                    <>
                        <FormControlLabel
                            control={
                                <Switch
                                    checked={showExpected}
                                    onChange={(event) => setShowExpected(event.target.checked)}
                                />
                            }
                            label="Show expected differences (new id, source link)"
                        />
                        <div style={compareTokens(theme)}>
                            <CompositionComparison data={data} scheme={theme.palette.mode} />
                        </div>
                    </>
                )}
            </Box>
            <Footer />
        </Box>
    );
};

export default CompositionComparePage;
