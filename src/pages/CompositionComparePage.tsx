// Fetches a summary Composition and the resources its
// sections reference (the originals), rebuilds standalone resources from the Composition with
// @icanbwell/fhir-composition-converter in the browser, and shows the Composition, the converted
// resources and the originals side by side with a per-pair field diff and the mapper report.
// GET requests only. Nothing fetched is logged or persisted.
import React, { useContext, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router';
import {
    Accordion,
    AccordionDetails,
    AccordionSummary,
    Alert,
    Box,
    Chip,
    FormControlLabel,
    Switch,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableRow,
    Typography,
} from '@mui/material';
import { ConversionReport, convertComposition } from '../adapters/compositionConverter';
import Header from '../components/Header';
import Footer from '../components/Footer';
import CompositionSummary, { SectionGroup } from '../components/CompositionSummary';
import PreJson from '../components/PreJson';
import EnvironmentContext from '../context/EnvironmentContext';
import UserContext from '../context/UserContext';
import LastRequestContext from '../context/LastRequestContext';
import BaseApi from '../api/baseApi';
import { TComposition } from '../types/resources/Composition';
import {
    classifyOriginalFetch,
    classifyOriginalUsage,
    collectAllSectionReferences,
    collectSectionReferences,
    comparePair,
    ConvertedPair,
    findSectionsForReferences,
    FhirResource,
    getSourceReferences,
    PairVerdict,
    mapWithConcurrency,
    OriginalFetchResult,
    ORIGINAL_STATUS_LABEL,
    OriginalStatus,
    OriginalUsage,
    pairConvertedWithOriginals,
    withTimeout,
} from '../utils/compositionCompare';
import { CrossCheck, crossCheck, extractRows } from '../utils/compositionCrossCheck';

const FETCH_CONCURRENCY = 5;
// Most originals fetched for one Composition. A summary Composition can list thousands of entries; each is a
// separate GET, so the rest are marked "not loaded" instead of fetched. Cards beyond this many auto-expanded
// ones stay collapsed so the DOM stays small.
const MAX_ORIGINALS = 200;
const MAX_AUTO_EXPANDED = 20;
// A request that has not answered by then is reported as failed instead of leaving the page on "Loading…".
const REQUEST_TIMEOUT_MS = 30_000;
// How many not-fetched references the notices list by name.
const MAX_LISTED_REFERENCES = 10;

const STATUS_COLOR: Record<OriginalStatus, 'success' | 'warning' | 'error' | 'default'> = {
    ok: 'success',
    unauthorized: 'error',
    unreadable: 'warning',
    'not-found': 'default',
    failed: 'error',
    'not-loaded': 'default',
};

// What each mapper-report list means for someone hunting converter bugs.
const REPORT_SECTIONS: { key: keyof ConversionReport; label: string; meaning: string }[] = [
    {
        key: 'unknownRows',
        label: 'Unknown rows',
        meaning:
            'Composition rows the mapper has no rule for. Their data is not in the typed fields.',
    },
    {
        key: 'unparsedRows',
        label: 'Unparsed rows',
        meaning: 'Rows the mapper has a rule for but could not turn into a field value.',
    },
    {
        key: 'defaultedRequired',
        label: 'Defaulted required fields',
        meaning: 'Required fields the Composition did not supply; the mapper filled in a value.',
    },
    {
        key: 'missingRequired',
        label: 'Missing required fields',
        meaning: 'Required fields still empty after mapping.',
    },
    {
        key: 'mergeIssues',
        label: 'Merge issues',
        meaning: 'Rules the rebuilt resource breaks, so the server $merge would reject it.',
    },
    {
        key: 'unmappedResourceTypes',
        label: 'Unmapped resource types',
        meaning: 'Referenced resource types the mapper has no mapping for.',
    },
    {
        key: 'skippedCompositionTypes',
        label: 'Skipped Composition types',
        meaning: 'Composition type codes with no domain mapping, so nothing was converted.',
    },
];

const formatReportItem = (item: unknown): string => {
    if (typeof item === 'string') {
        return item;
    }
    const { resourceType, title, field, rule } = item as Record<string, string>;
    return [resourceType, title ?? field, rule && `(${rule})`].filter(Boolean).join(' · ');
};

const preview = (value: unknown): string => (value === undefined ? '' : JSON.stringify(value));

const reportCount = (report: ConversionReport): number =>
    REPORT_SECTIONS.reduce(
        (total, { key }) => total + ((report[key] as unknown[] | undefined)?.length ?? 0),
        0
    );

const VERDICT_ORDER: Record<PairVerdict['kind'], number> = {
    differs: 0,
    'not-compared': 1,
    'converted-only': 2,
    identical: 3,
};

const verdictChip = (verdict: PairVerdict) => {
    switch (verdict.kind) {
        case 'differs':
            return (
                <Chip size="small" color="error" label={`${verdict.diff.length} difference(s)`} />
            );
        case 'identical':
            return <Chip size="small" color="success" label="matches original" />;
        case 'not-compared':
            return <Chip size="small" color="warning" label={`not compared: ${verdict.reason}`} />;
        default:
            return <Chip size="small" label="converted only (no original)" />;
    }
};

const MapperReport = ({ report }: { report: ConversionReport }) => (
    <Box sx={{ mb: 3 }}>
        <Typography variant="h6">2. What the mapper skipped or guessed</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            Each item names a resource type and a row or field, never a value. A non-zero count is a
            gap in the converter.
        </Typography>
        {REPORT_SECTIONS.map(({ key, label, meaning }) => {
            const items = (report[key] as unknown[] | undefined) ?? [];
            return (
                <Accordion
                    key={key}
                    disabled={items.length === 0}
                    disableGutters
                    defaultExpanded={items.length > 0}
                >
                    <AccordionSummary>
                        <Typography sx={{ mr: 2 }}>{label}</Typography>
                        <Chip
                            size="small"
                            label={items.length}
                            color={items.length ? 'warning' : 'default'}
                        />
                    </AccordionSummary>
                    <AccordionDetails>
                        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                            {meaning}
                        </Typography>
                        {items.map((item, index) => (
                            <Typography
                                key={index}
                                variant="body2"
                                sx={{ fontFamily: 'monospace' }}
                            >
                                {formatReportItem(item)}
                            </Typography>
                        ))}
                    </AccordionDetails>
                </Accordion>
            );
        })}
    </Box>
);

const OriginalChips = ({
    originals,
    usage,
}: {
    originals: OriginalFetchResult[];
    usage: Map<string, OriginalUsage>;
}) => (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
        {originals.map((original) => (
            <Chip
                key={original.reference}
                size="small"
                variant="outlined"
                color={STATUS_COLOR[original.status]}
                label={`${original.reference} — ${ORIGINAL_STATUS_LABEL[original.status]}${
                    original.httpStatus ? ` (HTTP ${original.httpStatus})` : ''
                }${usage.get(original.reference) === 'merged' ? ' · merged' : ''}`}
            />
        ))}
    </Box>
);

const suspectCount = (check: CrossCheck): number =>
    check.rowsMissingFromConverted.length + check.convertedNotInComposition.length;

const DivergenceGroup = ({
    title,
    owner,
    hint,
    items,
    neutral = false,
}: {
    title: string;
    owner: string;
    hint: string;
    items: string[];
    // Informational: listed for completeness, not a lead, so it never turns the count orange.
    neutral?: boolean;
}) => (
    <Box sx={{ mb: 1.5 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {title}
            </Typography>
            <Chip size="small" label={items.length} color={items.length && !neutral ? 'warning' : 'default'} />
            <Chip size="small" variant="outlined" label={owner} />
        </Box>
        <Typography variant="caption" color="text.secondary" component="div">
            {hint}
        </Typography>
        {items.map((item, index) => (
            <Typography key={index} variant="body2" sx={{ fontFamily: 'monospace' }}>
                {item}
            </Typography>
        ))}
    </Box>
);

// Which hop lost or changed a value. Matches by value, not by field, so a hit means "look here".
const Divergence = ({ check, hasOriginal }: { check: CrossCheck; hasOriginal: boolean }) => {
    if (check.rowCount === 0) {
        return (
            <Alert severity="info" sx={{ mt: 2 }}>
                The Composition has no field rows for this resource, so there is nothing to
                cross-check it against.
            </Alert>
        );
    }
    return (
        <Box sx={{ mt: 2 }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
                Where did it diverge?
            </Typography>
            <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 1 }}>
                Compares values, not fields (case, spacing and dates by day are ignored), so treat
                each line as a lead, not proof.
            </Typography>
            <DivergenceGroup
                title="Composition says it, converted does not"
                owner="converter"
                hint="Neither a typed field nor the narrative holds a value the Composition carried: the mapper dropped or changed it."
                items={check.rowsMissingFromConverted.map((row) => `${row.title}: ${row.value}`)}
            />
            <DivergenceGroup
                title="Kept in the narrative only"
                owner="expected"
                neutral
                hint="No typed field holds these, but the converted resource's narrative (text.div) does, so nothing is lost. The converter keeps rows it has no field for there."
                items={check.rowsKeptInNarrative.map((row) => `${row.title}: ${row.value}`)}
            />
            {hasOriginal ? (
                <DivergenceGroup
                    title="Converted has it, Composition does not say it"
                    owner="converter"
                    hint="The mapper added, defaulted or transformed a value that no original has either."
                    items={check.convertedNotInComposition.map((leaf) => `${leaf.path}: ${leaf.value}`)}
                />
            ) : (
                <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 1.5 }}>
                    Values the converter added are not checked here: that needs a readable original to tell an
                    invented value from one the Composition simply does not display.
                </Typography>
            )}
            {hasOriginal && (
                <DivergenceGroup
                    title="Original has it, Composition does not say it"
                    owner="composition service"
                    hint="Upstream: the Composition never carried it, so the converter could not."
                    items={check.originalNotInComposition.map(
                        (leaf) => `${leaf.path}: ${leaf.value}`
                    )}
                />
            )}
        </Box>
    );
};

// A short, named list of references so a notice says which ones, not only how many.
const ReferenceList = ({ references }: { references: string[] }) => (
    <Typography variant="body2" sx={{ fontFamily: 'monospace', mt: 1, wordBreak: 'break-all' }}>
        {references.slice(0, MAX_LISTED_REFERENCES).join(', ')}
        {references.length > MAX_LISTED_REFERENCES ? ` … and ${references.length - MAX_LISTED_REFERENCES} more` : ''}
    </Typography>
);

const Column = ({
    title,
    subtitle,
    children,
}: {
    title: string;
    subtitle: string;
    children: React.ReactNode;
}) => (
    <Box sx={{ minWidth: 0 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
            {title}
        </Typography>
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 1 }}>
            {subtitle}
        </Typography>
        {children}
    </Box>
);

// One converted resource across its three representations, left to right in the order the data flows:
// the original FHIR resource, what the Composition says about it (the section rows the mapper reads),
// and the resource the mapper rebuilt. The field diff compares the outer two.
const PairDetails = ({
    pair,
    verdict,
    sections,
    check,
}: {
    pair: ConvertedPair;
    verdict: PairVerdict;
    sections: FhirResource[];
    check: CrossCheck;
}) => {
    return (
        <Box>
            {verdict.kind === 'converted-only' && (
                <Alert severity="info" sx={{ mb: 2 }}>
                    No original is paired with this resource. Check that the Composition section
                    references it, and that the source link was written.
                </Alert>
            )}
            {verdict.kind === 'not-compared' && (
                <Alert severity="warning" sx={{ mb: 2 }}>
                    Not compared: {verdict.reason}.
                </Alert>
            )}
            {verdict.kind === 'identical' && (
                <Alert severity="success" sx={{ mb: 2 }}>
                    No field differences.
                </Alert>
            )}
            <Box
                sx={{
                    display: 'grid',
                    gridTemplateColumns: { xs: '1fr', lg: 'repeat(3, minmax(0, 1fr))' },
                    gap: 2,
                    alignItems: 'start',
                }}
            >
                <Column title="Original" subtitle="The FHIR resource the Composition summarizes">
                    {pair.originals.length === 0 && (
                        <Typography variant="body2">None paired.</Typography>
                    )}
                    {pair.originals.map((original) => (
                        <Box key={original.reference} sx={{ mb: 1 }}>
                            <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>
                                {original.reference}
                            </Typography>
                            {original.resource ? (
                                <PreJson data={original.resource} />
                            ) : (
                                <Typography variant="body2">
                                    {ORIGINAL_STATUS_LABEL[original.status]}
                                </Typography>
                            )}
                        </Box>
                    ))}
                </Column>
                <Column
                    title="In the Composition"
                    subtitle="The section rows the mapper reads (field, value)"
                >
                    {sections.length === 0 && (
                        <Typography variant="body2">
                            No Composition section lists this resource.
                        </Typography>
                    )}
                    {sections.map((section, index) => (
                        <Box key={index} sx={{ mb: 1 }}>
                            <Typography variant="body2" sx={{ fontWeight: 600 }}>
                                {section.title}
                            </Typography>
                            <SectionGroup sections={section.section} />
                        </Box>
                    ))}
                </Column>
                <Column
                    title="Converted"
                    subtitle="The resource the mapper rebuilt from the Composition"
                >
                    <PreJson data={pair.converted} />
                </Column>
            </Box>
            <Divergence
                check={check}
                hasOriginal={pair.originals.some((original) => original.resource)}
            />
            {verdict.kind === 'differs' && (
                <Box sx={{ mt: 2 }}>
                    <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
                        Field differences (original vs converted)
                    </Typography>
                    <Table size="small">
                        <TableHead>
                            <TableRow>
                                <TableCell>Field</TableCell>
                                <TableCell>Change</TableCell>
                                <TableCell>Original</TableCell>
                                <TableCell>Converted</TableCell>
                            </TableRow>
                        </TableHead>
                        <TableBody>
                            {verdict.diff.map((entry) => (
                                <TableRow key={entry.path}>
                                    <TableCell sx={{ fontFamily: 'monospace' }}>
                                        {entry.path}
                                    </TableCell>
                                    <TableCell>
                                        {
                                            {
                                                added: 'only in converted',
                                                removed: 'missing from converted',
                                                changed: 'changed',
                                            }[entry.kind]
                                        }
                                    </TableCell>
                                    <TableCell sx={{ fontFamily: 'monospace' }}>
                                        {preview(entry.original)}
                                    </TableCell>
                                    <TableCell sx={{ fontFamily: 'monospace' }}>
                                        {preview(entry.converted)}
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </Box>
            )}
        </Box>
    );
};

const CompositionComparePage: React.FC = () => {
    const { id } = useParams<{ id: string }>();
    const [isLoading, setIsLoading] = useState<boolean>(true);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [composition, setComposition] = useState<TComposition | null>(null);
    const [originals, setOriginals] = useState<OriginalFetchResult[]>([]);
    const [showExpected, setShowExpected] = useState<boolean>(false);
    const [skippedReferences, setSkippedReferences] = useState<string[]>([]);

    const { fhirUrl } = useContext(EnvironmentContext);
    const { setUserDetails } = useContext(UserContext);
    const { recordRequest } = useContext(LastRequestContext);

    const baseApi = useMemo(
        () => new BaseApi({ fhirUrl, setUserDetails, onRequest: recordRequest }),
        [fhirUrl, setUserDetails, recordRequest]
    );

    useEffect(() => {
        if (!id) {
            return;
        }
        document.title = `Composition/${id} compare`;
        let cancelled = false;
        // Aborts every in-flight and pending request when the user navigates away or the id changes.
        const controller = new AbortController();

        const load = async () => {
            setIsLoading(true);
            setErrorMessage(null);
            setComposition(null);
            setOriginals([]);
            setSkippedReferences([]);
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
                    setErrorMessage(
                        `Could not load Composition (${response.status ?? 'no response'}).`
                    );
                    return;
                }
                setComposition(response.json);

                const { references: allReferences, skipped } = collectSectionReferences(response.json);
                setSkippedReferences(skipped);
                const references = allReferences.slice(0, MAX_ORIGINALS);
                const settled = await mapWithConcurrency(
                    references,
                    FETCH_CONCURRENCY,
                    async (reference) => {
                        // Each segment is encoded even though collectSectionReferences already guarantees a
                        // plain Type/id: the URL must stay a single resource read.
                        const [type, resourceId] = reference.split('/');
                        const request = withTimeout(controller.signal, REQUEST_TIMEOUT_MS);
                        let original;
                        try {
                            original = await baseApi.getData({
                                urlString: `/4_0_0/${encodeURIComponent(type)}/${encodeURIComponent(resourceId)}`,
                                signal: request.signal,
                            });
                        } finally {
                            request.dispose();
                        }
                        const status = classifyOriginalFetch(original.status, original.json);
                        return {
                            reference,
                            status,
                            resource: status === 'ok' ? original.json : undefined,
                            // Status code only, never the body: enough to tell a 500 from a 502 when debugging.
                            httpStatus: status === 'ok' ? undefined : original.status,
                        };
                    },
                    controller.signal
                );
                if (cancelled) {
                    return;
                }
                const fetched = settled.map((result, index) =>
                    result.status === 'fulfilled'
                        ? result.value
                        : { reference: references[index], status: 'failed' as const }
                );
                const notLoaded = allReferences
                    .slice(MAX_ORIGINALS)
                    .map((reference) => ({ reference, status: 'not-loaded' as const }));
                setOriginals([...fetched, ...notLoaded]);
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

    // A mapper exception is surfaced as its own error, distinct from fetch problems with originals.
    const mapping = useMemo(() => {
        if (!composition) {
            return null;
        }
        try {
            return {
                result: convertComposition(composition as FhirResource),
            };
        } catch (error) {
            return { error: error instanceof Error ? error.message : 'Mapper failed' };
        }
    }, [composition]);

    // Everything the Composition's sections list: the only references a converted resource can have as sources.
    const sectionReferences = useMemo(
        () => (composition ? collectAllSectionReferences(composition as FhirResource) : new Set<string>()),
        [composition]
    );

    // Pairing is part of the analysis, so a failure here is guarded like the verdicts below: it becomes the
    // page's own error, never a crash to the router error screen. Error class only, since a message could
    // echo values from the data being analysed.
    const { pairs, unpairedOriginals, usage, pairingError } = useMemo(() => {
        try {
            const paired = pairConvertedWithOriginals(mapping?.result?.resources ?? [], originals, sectionReferences);
            return {
                ...paired,
                // An original that was never requested is not evidence the mapper dropped it.
                unpairedOriginals: paired.unpairedOriginals.filter((original) => original.status !== 'not-loaded'),
                usage: classifyOriginalUsage(paired.pairs, originals),
                pairingError: null as string | null,
            };
        } catch (error) {
            return {
                pairs: [] as ConvertedPair[],
                unpairedOriginals: [] as OriginalFetchResult[],
                usage: new Map<string, OriginalUsage>(),
                pairingError: error instanceof Error ? error.name : 'Error',
            };
        }
    }, [mapping, originals, sectionReferences]);

    // Malformed server JSON must not take the page down to the router error screen: any failure while
    // analysing is caught and shown as its own error, and the raw Composition stays readable below.
    const { verdicts, verdictError } = useMemo(() => {
        try {
            const analysed = pairs
                .map((pair) => {
                    const sections = composition
                        ? findSectionsForReferences(composition as FhirResource, [
                              ...pair.originals.map((original) => original.reference),
                              ...getSourceReferences(pair.converted, sectionReferences),
                          ])
                        : [];
                    const verdict = comparePair(pair, usage, { ignoreExpected: !showExpected });
                    // Every readable original joins the cross-check (a merged section has several).
                    const readableOriginals = pair.originals.flatMap((original) =>
                        original.resource ? [original.resource] : []
                    );
                    const check = crossCheck({
                        rows: extractRows(sections),
                        converted: pair.converted,
                        originals: readableOriginals,
                    });
                    return { pair, verdict, sections, check };
                })
                // Problems first: anything wrong with the converter's output before clean or uncomparable resources.
                .sort(
                    (x, y) =>
                        Number(suspectCount(y.check) > 0 || y.verdict.kind === 'differs') -
                            Number(suspectCount(x.check) > 0 || x.verdict.kind === 'differs') ||
                        VERDICT_ORDER[x.verdict.kind] - VERDICT_ORDER[y.verdict.kind]
                );
            return { verdicts: analysed, verdictError: null as string | null };
        } catch (error) {
            // Error class only: a message could echo values from the data being analysed.
            return { verdicts: [], verdictError: error instanceof Error ? error.name : 'Error' };
        }
    }, [pairs, usage, showExpected, composition, sectionReferences]);
    const analysisError = pairingError ?? verdictError;
    const count = (kind: PairVerdict['kind']) =>
        verdicts.filter(({ verdict }) => verdict.kind === kind).length;

    const unreadableCount = originals.filter((original) => original.status === 'unreadable').length;
    const notLoadedCount = originals.filter((original) => original.status === 'not-loaded').length;

    return (
        <Box sx={{ width: '100%', minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
            <Header />
            <Box sx={{ flex: 1, width: '100%', padding: '20px', boxSizing: 'border-box' }}>
                <Alert severity="info" sx={{ mb: 2 }}>
                    Compare page for converter output. Read-only (GET). Data is shown in this browser
                    session only and is never logged or saved.
                </Alert>
                {isLoading && <Typography>Loading…</Typography>}
                {errorMessage && <Alert severity="error">{errorMessage}</Alert>}
                {unreadableCount > 0 && (
                    <Alert severity="warning" sx={{ mb: 2 }}>
                        {unreadableCount} original(s) are unreadable with this token (no access).
                        They are shown as not compared, not as mapper errors.
                    </Alert>
                )}
                {notLoadedCount > 0 && (
                    <Alert severity="warning" sx={{ mb: 2 }}>
                        This Composition references {notLoadedCount + MAX_ORIGINALS} resources; only the first{' '}
                        {MAX_ORIGINALS} were loaded. The other {notLoadedCount} are shown as not loaded and are not
                        compared.
                        <ReferenceList
                            references={originals
                                .filter((original) => original.status === 'not-loaded')
                                .map((original) => original.reference)}
                        />
                    </Alert>
                )}
                {skippedReferences.length > 0 && (
                    <Alert severity="info" sx={{ mb: 2 }}>
                        {skippedReferences.length} section reference(s) were not fetched because they are not a
                        plain Type/id of a supported resource type (absolute URLs, pinned versions and other
                        forms are never rewritten into a read). Their converted resources show as not compared.
                        <ReferenceList references={skippedReferences} />
                    </Alert>
                )}
                {analysisError && (
                    <Alert severity="error" sx={{ mb: 2 }}>
                        Could not analyse this Composition ({analysisError}). The raw Composition is still readable
                        under &ldquo;The whole Composition&rdquo; below.
                    </Alert>
                )}
                {!isLoading && mapping?.result && mapping.result.resources.length === 0 && (
                    <Alert severity="warning" sx={{ mb: 2 }}>
                        The converter produced no resources from this Composition.
                        {mapping.result.report.skippedCompositionTypes.length > 0 &&
                            ` It skipped Composition type(s): ${mapping.result.report.skippedCompositionTypes.join(', ')}.`}
                        {mapping.result.report.unmappedResourceTypes.length > 0 &&
                            ` It has no mapping for resource type(s): ${mapping.result.report.unmappedResourceTypes.join(', ')}.`}
                    </Alert>
                )}
                {mapping?.error && (
                    <Alert severity="error" sx={{ mb: 2 }}>
                        Mapper error: {mapping.error}
                    </Alert>
                )}
                {composition && (
                    <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                        How to read this: the mapper rebuilt standalone resources from the
                        Composition. Section 1 shows each rebuilt resource next to the original FHIR
                        resource and the Composition rows it was built from, and says whether it
                        still matches the original; section 2 lists what the mapper skipped or had
                        to guess. Problems are listed first.
                    </Typography>
                )}
                {!isLoading && mapping?.result && (
                    <>
                        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mb: 3 }}>
                            <Chip label={`${pairs.length} converted`} />
                            <Chip
                                color={count('differs') ? 'error' : 'default'}
                                label={`${count('differs')} with differences`}
                            />
                            <Chip
                                color={
                                    verdicts.filter(({ check }) => suspectCount(check) > 0).length
                                        ? 'error'
                                        : 'default'
                                }
                                label={`${verdicts.filter(({ check }) => suspectCount(check) > 0).length} with converter suspects`}
                            />
                            <Chip
                                color={count('identical') ? 'success' : 'default'}
                                label={`${count('identical')} match original`}
                            />
                            <Chip
                                color={count('not-compared') ? 'warning' : 'default'}
                                label={`${count('not-compared')} not compared`}
                            />
                            <Chip label={`${count('converted-only')} converted only`} />
                            <Chip
                                color={unpairedOriginals.length ? 'warning' : 'default'}
                                label={`${unpairedOriginals.length} originals with no converted resource`}
                            />
                            <Chip
                                color={reportCount(mapping.result.report) ? 'warning' : 'default'}
                                label={`${reportCount(mapping.result.report)} mapper report items`}
                            />
                        </Box>

                        <Box
                            sx={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                            }}
                        >
                            <Typography variant="h6">
                                1. Does each converted resource match its original?
                            </Typography>
                            <FormControlLabel
                                control={
                                    <Switch
                                        checked={showExpected}
                                        onChange={(event) => setShowExpected(event.target.checked)}
                                    />
                                }
                                label="Show expected differences (new id, source link)"
                            />
                        </Box>
                        {verdicts.map(({ pair, verdict, sections, check }, index) => (
                            <Accordion
                                key={`${pair.converted.resourceType}-${pair.converted.id ?? index}`}
                                disableGutters
                                // Anything that is not a clean match opens by default, up to a cap; details mount only
                                // when opened so a large Composition does not render hundreds of JSON trees at once.
                                defaultExpanded={
                                    index < MAX_AUTO_EXPANDED &&
                                    (verdict.kind !== 'identical' || suspectCount(check) > 0)
                                }
                                slotProps={{ transition: { mountOnEnter: true, unmountOnExit: true } }}
                            >
                                <AccordionSummary>
                                    <Typography sx={{ mr: 2 }}>
                                        {pair.converted.resourceType}/{pair.converted.id}
                                    </Typography>
                                    {verdictChip(verdict)}
                                    {suspectCount(check) > 0 && (
                                        <Chip
                                            size="small"
                                            color="error"
                                            sx={{ ml: 1 }}
                                            label={`${suspectCount(check)} converter suspect(s)`}
                                        />
                                    )}
                                    <Box sx={{ ml: 2 }}>
                                        <OriginalChips originals={pair.originals} usage={usage} />
                                    </Box>
                                </AccordionSummary>
                                <AccordionDetails>
                                    <PairDetails
                                        pair={pair}
                                        verdict={verdict}
                                        sections={sections}
                                        check={check}
                                    />
                                </AccordionDetails>
                            </Accordion>
                        ))}
                        {unpairedOriginals.length > 0 && (
                            <Alert severity="warning" sx={{ mt: 2 }}>
                                These Composition entries produced no converted resource (the mapper
                                may have dropped them):
                                <Box sx={{ mt: 1 }}>
                                    <OriginalChips originals={unpairedOriginals} usage={usage} />
                                </Box>
                            </Alert>
                        )}

                        <Box sx={{ mt: 4 }}>
                            <MapperReport report={mapping.result.report} />
                        </Box>
                    </>
                )}
                {composition && (
                    <Accordion disableGutters>
                        <AccordionSummary>
                            <Typography>3. The whole Composition</Typography>
                        </AccordionSummary>
                        <AccordionDetails>
                            <CompositionSummary resource={composition} />
                        </AccordionDetails>
                    </Accordion>
                )}
            </Box>
            <Footer />
        </Box>
    );
};

export default CompositionComparePage;
