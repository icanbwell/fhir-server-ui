// Pure helpers for the Composition compare page: collect the originals a summary
// Composition references, classify each fetch, pair converted resources with their originals,
// and diff a pair. No I/O and no mapper import, so every function is testable with synthetic data.

export type FhirResource = Record<string, any>;

// Where the converter records the original(s) a rebuilt resource came from, for resource types
// whose spec has no native source field (see @icanbwell/fhir-composition-converter).
export const SOURCE_RESOURCE_EXTENSION_URL =
    'https://fhir.icanbwell.com/4_0_0/StructureDefinition/composition-source-resource';

// ok: fetched. unauthorized: 401, the session itself is invalid. unreadable: 403 / forbidden
// OperationOutcome, the token lacks the scope. not-found: 404/410. failed: network, 5xx, or anything else.
// not-loaded: never requested because the page caps how many originals it fetches.
export type OriginalStatus = 'ok' | 'unauthorized' | 'unreadable' | 'not-found' | 'failed' | 'not-loaded';

export type OriginalFetchResult = {
    reference: string;
    status: OriginalStatus;
    resource?: FhirResource;
    // HTTP status of a failed fetch, kept so the page can say more than "fetch failed". Never the body.
    httpStatus?: number;
};

// One label per status, used for both the per-original chip and the "not compared" reason.
export const ORIGINAL_STATUS_LABEL: Record<OriginalStatus, string> = {
    ok: 'readable',
    unauthorized: 'session expired',
    unreadable: 'unreadable (no access)',
    'not-found': 'original not found',
    failed: 'fetch failed',
    'not-loaded': 'not loaded (over the page limit)',
};

export type ConvertedPair = {
    converted: FhirResource;
    originals: OriginalFetchResult[];
    // Source references the converted resource lists that no original was fetched for (refused, over the
    // page limit, a pinned version, another server). A pair with any of these cannot be compared: diffing
    // a merged resource against only some of its sources would give a spurious result either way.
    unmatchedReferences?: string[];
};

export type DiffEntry = {
    path: string;
    kind: 'added' | 'removed' | 'changed';
    converted?: unknown;
    original?: unknown;
};

// Resource types a summary Composition's sections reference, i.e. what the converter rebuilds from (plus the
// medication and financial types its rows link to). Anything else, for example Binary or Media, is not fetched:
// a reference to a large attachment would otherwise be downloaded whole, up to 200 times. A type missing here
// shows up in the "not fetched" notice with its reference, so extending this list is a one-line change.
const FETCHABLE_TYPES: ReadonlySet<string> = new Set([
    'AllergyIntolerance',
    'CarePlan',
    'Condition',
    'Coverage',
    'DiagnosticReport',
    'DocumentReference',
    'Encounter',
    'ExplanationOfBenefit',
    'Immunization',
    'MedicationDispense',
    'MedicationRequest',
    'MedicationStatement',
    'Observation',
    'Procedure',
]);

// Only a plain `Type/id` of a supported type is ever requested, exactly as written. References come from
// server data and are put into request URLs, so anything that could change the path, the operation, the
// server or the version is refused rather than escaped or rewritten: no `..`, `?`, `$`, `%`, further `/`
// (which would reach `$everything`, `$export`, search parameters or other paths), no absolute URL (another
// server) and no `/_history/n` (a pinned version would be read as the latest).
// Bounds: a FHIR id is at most 64 characters; a resource type name is far shorter than 64.
const FETCHABLE_REFERENCE = /^([A-Z][A-Za-z]{1,63})\/[A-Za-z0-9\-.]{1,64}$/;
const isFetchableReference = (reference: string): boolean => {
    const match = FETCHABLE_REFERENCE.exec(reference);
    return match !== null && FETCHABLE_TYPES.has(match[1]) && !reference.endsWith('/.') && !reference.endsWith('/..');
};

export type SectionReferences = {
    // Fetchable `Type/id` references, de-duplicated in first-seen order.
    references: string[];
    // Distinct references that were not fetchable, as written. Contained (#id) references are not listed
    // because they cannot be fetched by design.
    skipped: string[];
};

// References from section[].entry[] (including nested sections), exactly as written. A reference that is not
// already a plain supported `Type/id` is skipped, never normalized: normalizing an absolute URL or a
// `/_history/n` reference would silently fetch a different resource (this server's latest) than the one named.
export function collectSectionReferences(composition: FhirResource): SectionReferences {
    const seen = new Set<string>();
    const skipped = new Set<string>();
    const walk = (sections: unknown): void => {
        if (!Array.isArray(sections)) {
            return;
        }
        for (const section of sections) {
            for (const entry of Array.isArray(section?.entry) ? section.entry : []) {
                const reference = entry?.reference;
                if (typeof reference !== 'string' || reference.startsWith('#')) {
                    continue;
                }
                if (isFetchableReference(reference)) {
                    seen.add(reference);
                } else {
                    skipped.add(reference);
                }
            }
            walk(section?.section);
        }
    };
    walk(composition?.section);
    return { references: [...seen], skipped: [...skipped] };
}

// Every reference listed in the Composition's section entries, normalized to `Type/id`, fetchable or not.
// These are the references the converter can have turned into source links, so a `derivedFrom` entry on a
// converted Observation is a source link only if it is in this set; any other entry is a real link the converter
// carried over from the original. Contained (#id) references are left out, as in collectSectionReferences.
export function collectAllSectionReferences(composition: FhirResource): Set<string> {
    const all = new Set<string>();
    const walk = (sections: unknown): void => {
        if (!Array.isArray(sections)) {
            return;
        }
        for (const section of sections) {
            for (const entry of Array.isArray(section?.entry) ? section.entry : []) {
                const reference = entry?.reference;
                if (typeof reference === 'string' && !reference.startsWith('#')) {
                    all.add(normalizeReference(reference));
                }
            }
            walk(section?.section);
        }
    };
    walk(composition?.section);
    return all;
}

const OUTCOME_CODES_UNREADABLE = new Set(['forbidden', 'security', 'login', 'suppressed']);
const OUTCOME_CODES_NOT_FOUND = new Set(['not-found', 'deleted']);

/**
 * Classifies the response to reading one original, so an original the user cannot read is never mistaken
 * for a converter fault.
 * @param httpStatus HTTP status of the response, or undefined when the request never completed
 * @param json parsed response body, or null when it was empty or not JSON
 * @returns 'ok' only for a 2xx body that is a resource (not an OperationOutcome)
 */
export function classifyOriginalFetch(httpStatus: number | undefined, json: unknown): OriginalStatus {
    const body = json as FhirResource | null | undefined;
    const isOutcome = body?.resourceType === 'OperationOutcome';
    const outcomeCodes: string[] = isOutcome
        ? (Array.isArray(body?.issue) ? body.issue : []).map((issue: FhirResource) => issue?.code)
        : [];

    if (httpStatus === 401) {
        return 'unauthorized';
    }
    if (httpStatus === 403 || outcomeCodes.some((code) => OUTCOME_CODES_UNREADABLE.has(code))) {
        return 'unreadable';
    }
    if (httpStatus === 404 || httpStatus === 410 || outcomeCodes.some((code) => OUTCOME_CODES_NOT_FOUND.has(code))) {
        return 'not-found';
    }
    if (httpStatus !== undefined && httpStatus >= 200 && httpStatus < 300 && body?.resourceType && !isOutcome) {
        return 'ok';
    }
    return 'failed';
}

// Normalizes `Type/id`, `Type/id/_history/v` and absolute URLs ending in `Type/id` to `Type/id`;
// anything else is returned unchanged.
export function normalizeReference(reference: string): string {
    const match = /(?:^|\/)([A-Za-z]+)\/([^/|#\s]+)(?:\/_history\/[^/]+)?$/.exec(reference);
    return match ? `${match[1]}/${match[2]}` : reference;
}

// References to the originals a converted resource was built from, per the converter's rules:
//   Observation          native `derivedFrom`, one per source. When `sectionReferences` is given, only entries that
//                        are listed in the Composition count: any other `derivedFrom` entry is a real link carried
//                        over from the original, not a source, so it must not be looked up as an original (that
//                        would show a correctly converted Observation as "not compared")
//   MedicationStatement  none: it reuses the section entry's id (paired by id, below), and its
//                        `derivedFrom` holds unrelated MedicationRequest/MedicationDispense links
//   everything else      the composition-source-resource extension, one per source
export function getSourceReferences(converted: FhirResource, sectionReferences?: ReadonlySet<string>): string[] {
    const references: string[] = [];
    if (converted?.resourceType === 'Observation') {
        for (const item of Array.isArray(converted.derivedFrom) ? converted.derivedFrom : []) {
            if (typeof item?.reference !== 'string') {
                continue;
            }
            const reference = normalizeReference(item.reference);
            if (!sectionReferences || sectionReferences.has(reference)) {
                references.push(reference);
            }
        }
    } else if (converted?.resourceType !== 'MedicationStatement') {
        for (const extension of Array.isArray(converted?.extension) ? converted.extension : []) {
            const reference = extension?.valueReference?.reference;
            if (extension?.url === SOURCE_RESOURCE_EXTENSION_URL && typeof reference === 'string') {
                references.push(normalizeReference(reference));
            }
        }
    }
    return references;
}

const idOf = (reference: string): string => reference.split('/').at(-1) ?? reference;

// Pairs each converted resource with its originals (one-to-many: a section listing several
// entries builds one resource that lists them all). A MedicationStatement pairs with the original
// whose id it reused; any other resource with no source reference falls back to the same Type/id.
export function pairConvertedWithOriginals(
    converted: FhirResource[],
    originals: OriginalFetchResult[],
    sectionReferences?: ReadonlySet<string>
): { pairs: ConvertedPair[]; unpairedOriginals: OriginalFetchResult[] } {
    const byReference = new Map(originals.map((original) => [normalizeReference(original.reference), original]));
    const used = new Set<string>();

    const pairs = converted.map((resource): ConvertedPair => {
        let matched: OriginalFetchResult[];
        let unmatchedReferences: string[] = [];
        if (resource?.resourceType === 'MedicationStatement' && resource?.id) {
            matched = originals.filter((original) => idOf(original.reference) === resource.id);
        } else {
            const sources = [...new Set(getSourceReferences(resource, sectionReferences))];
            // With no explicit source reference, fall back to the same Type/id (resources that reuse the id).
            const references =
                sources.length === 0 && resource?.resourceType && resource?.id
                    ? [`${resource.resourceType}/${resource.id}`]
                    : sources;
            matched = [];
            for (const reference of references) {
                const original = byReference.get(reference);
                if (original) {
                    matched.push(original);
                } else if (sources.length > 0) {
                    unmatchedReferences.push(reference);
                }
            }
        }
        matched.forEach((original) => used.add(original.reference));
        return { converted: resource, originals: matched, unmatchedReferences };
    });

    return { pairs, unpairedOriginals: originals.filter((original) => !used.has(original.reference)) };
}

// used: only single-source resources list it. merged: a resource with other sources lists it, so a
// field diff against it alone is not meaningful. not-used: no converted resource lists it.
export type OriginalUsage = 'used' | 'merged' | 'not-used';

export function classifyOriginalUsage(pairs: ConvertedPair[], originals: OriginalFetchResult[]): Map<string, OriginalUsage> {
    const usage = new Map<string, OriginalUsage>(originals.map((original) => [original.reference, 'not-used']));
    for (const pair of pairs) {
        for (const original of pair.originals) {
            const merged =
                pair.originals.length > 1 ||
                (pair.unmatchedReferences?.length ?? 0) > 0 ||
                usage.get(original.reference) === 'merged';
            usage.set(original.reference, merged ? 'merged' : 'used');
        }
    }
    return usage;
}

// Top-level fields that differ by construction (server-assigned meta, generated narrative) and
// would drown the real differences.
const IGNORED_TOP_LEVEL_FIELDS = new Set(['meta', 'text']);

function flatten(value: unknown, path: string, out: Map<string, unknown>): void {
    if (Array.isArray(value)) {
        if (value.length === 0) {
            out.set(path, value);
        }
        value.forEach((item, index) => flatten(item, `${path}[${index}]`, out));
    } else if (value !== null && typeof value === 'object') {
        const entries = Object.entries(value as Record<string, unknown>);
        if (entries.length === 0) {
            out.set(path, value);
        }
        entries.forEach(([key, item]) => flatten(item, path ? `${path}.${key}` : key, out));
    } else {
        out.set(path, value);
    }
}

function flattenResource(resource: FhirResource): Map<string, unknown> {
    const out = new Map<string, unknown>();
    for (const [key, value] of Object.entries(resource ?? {})) {
        if (!IGNORED_TOP_LEVEL_FIELDS.has(key)) {
            flatten(value, key, out);
        }
    }
    return out;
}

// Field-level diff by path (arrays are index-addressed), sorted by path.
export function diffResources(converted: FhirResource, original: FhirResource): DiffEntry[] {
    const convertedFlat = flattenResource(converted);
    const originalFlat = flattenResource(original);
    const entries: DiffEntry[] = [];

    for (const [path, value] of convertedFlat) {
        if (!originalFlat.has(path)) {
            entries.push({ path, kind: 'added', converted: value });
        } else if (JSON.stringify(originalFlat.get(path)) !== JSON.stringify(value)) {
            entries.push({ path, kind: 'changed', converted: value, original: originalFlat.get(path) });
        }
    }
    for (const [path, value] of originalFlat) {
        if (!convertedFlat.has(path)) {
            entries.push({ path, kind: 'removed', original: value });
        }
    }
    return entries.sort((a, b) => a.path.localeCompare(b.path));
}

// The Composition sections that feed a converted resource: those whose entry[] references any of the
// given references (compared as normalized `Type/id`), in document order. A section that lists several
// entries feeds a merged resource, so one resource can match more than one section and vice versa.
export function findSectionsForReferences(composition: FhirResource, references: string[]): FhirResource[] {
    const wanted = new Set(references.map(normalizeReference));
    const found: FhirResource[] = [];
    const walk = (sections: unknown): void => {
        if (!Array.isArray(sections)) {
            return;
        }
        for (const section of sections) {
            const lists = (Array.isArray(section?.entry) ? section.entry : []).some(
                (entry: FhirResource) => typeof entry?.reference === 'string' && wanted.has(normalizeReference(entry.reference))
            );
            if (lists) {
                found.push(section);
            } else {
                walk(section?.section);
            }
        }
    };
    walk(composition?.section);
    return found;
}

// Differences that exist by construction, not because the mapper is wrong: the converted resource gets a new
// id and carries the link back to its source, either the source-link extension or, on an Observation, a
// `derivedFrom` entry per source. Dropping them leaves only differences worth reading.
// `sourceReferences` are the references the converter wrote as source links (pass them for the converted side
// only): just those `derivedFrom` entries are dropped, so an original's real `derivedFrom` links, and any
// other entry the converter wrote, still take part in the comparison.
export function stripExpectedDifferences(resource: FhirResource, sourceReferences: readonly string[] = []): FhirResource {
    const rest: FhirResource = { ...resource };
    delete rest.id;
    if (Array.isArray(rest.extension)) {
        rest.extension = rest.extension.filter((extension: FhirResource) => extension?.url !== SOURCE_RESOURCE_EXTENSION_URL);
        if (rest.extension.length === 0) {
            delete rest.extension;
        }
    }
    if (rest.resourceType === 'Observation' && Array.isArray(rest.derivedFrom) && sourceReferences.length > 0) {
        const links = new Set(sourceReferences.map(normalizeReference));
        rest.derivedFrom = rest.derivedFrom.filter(
            (item: FhirResource) => typeof item?.reference !== 'string' || !links.has(normalizeReference(item.reference))
        );
        if (rest.derivedFrom.length === 0) {
            delete rest.derivedFrom;
        }
    }
    return rest;
}

// What the page says about one converted resource. Unreadable, missing, merged and absent originals are
// 'not-compared' / 'converted-only' and never counted as differences, so they cannot read as mapper faults.
export type PairVerdict =
    | { kind: 'identical' }
    | { kind: 'differs'; diff: DiffEntry[] }
    | { kind: 'not-compared'; reason: string }
    | { kind: 'converted-only' };

/**
 * The page's verdict for one converted resource against the original(s) it was built from. Originals that
 * were unreadable, missing, not loaded or merged are 'not-compared'; they are never counted as differences.
 * @param pair a converted resource with its paired originals
 * @param usage how each original is used across all pairs, from classifyOriginalUsage
 * @param options.ignoreExpected drop differences that exist by construction (new id, source link); default true
 */
export function comparePair(
    pair: ConvertedPair,
    usage: Map<string, OriginalUsage>,
    { ignoreExpected = true }: { ignoreExpected?: boolean } = {}
): PairVerdict {
    const unmatched = pair.unmatchedReferences ?? [];
    if (pair.originals.length === 0 && unmatched.length === 0) {
        return { kind: 'converted-only' };
    }
    if (unmatched.length > 0) {
        return {
            kind: 'not-compared',
            reason: `${unmatched.length} source reference(s) were not fetched (unsupported type or form, or over the page limit)`,
        };
    }
    const [only] = pair.originals;
    if (pair.originals.length > 1 || usage.get(only.reference) === 'merged') {
        return { kind: 'not-compared', reason: 'merged original (several sources feed this resource)' };
    }
    if (only.status !== 'ok' || !only.resource) {
        const label = only.status === 'ok' ? ORIGINAL_STATUS_LABEL.failed : ORIGINAL_STATUS_LABEL[only.status];
        return { kind: 'not-compared', reason: only.httpStatus ? `${label} (HTTP ${only.httpStatus})` : label };
    }
    // Only the converted side loses its source links; the original is compared as the server returned it
    // (less its id), so a real `derivedFrom` the converter dropped still shows as a difference.
    const sourceLinks = pair.originals.map((original) => original.reference);
    const diff = ignoreExpected
        ? diffResources(stripExpectedDifferences(pair.converted, sourceLinks), stripExpectedDifferences(only.resource))
        : diffResources(pair.converted, only.resource);
    return diff.length === 0 ? { kind: 'identical' } : { kind: 'differs', diff };
}

// A request signal that aborts when `parent` aborts or after `ms`, whichever is first. Call `dispose` when the
// request settles so the timer and the listener do not outlive it. A timeout reaches `fetch` as a
// 'TimeoutError', which the API layer reports as a failed request rather than rethrowing.
export function withTimeout(parent: AbortSignal, ms: number): { signal: AbortSignal; dispose: () => void } {
    const controller = new AbortController();
    const onParentAbort = (): void => controller.abort(parent.reason);
    if (parent.aborted) {
        controller.abort(parent.reason);
    } else {
        parent.addEventListener('abort', onParentAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), ms);
    const dispose = (): void => {
        clearTimeout(timer);
        parent.removeEventListener('abort', onParentAbort);
    };
    controller.signal.addEventListener('abort', dispose, { once: true });
    return { signal: controller.signal, dispose };
}

// Runs `worker` over `items` with at most `limit` in flight; results keep input order. A worker
// error rejects only its own slot (settled result), never the others. Once `signal` aborts, no further
// item is started: the remaining slots are rejected with an AbortError without calling `worker`, so
// work already queued stops issuing side effects (requests, request-log updates) after the caller left.
export async function mapWithConcurrency<T, R>(
    items: readonly T[],
    limit: number,
    worker: (item: T) => Promise<R>,
    signal?: AbortSignal
): Promise<PromiseSettledResult<R>[]> {
    const results: PromiseSettledResult<R>[] = new Array(items.length);
    let next = 0;
    const run = async (): Promise<void> => {
        while (next < items.length) {
            const index = next++;
            if (signal?.aborted) {
                results[index] = { status: 'rejected', reason: new DOMException('Aborted', 'AbortError') };
                continue;
            }
            try {
                results[index] = { status: 'fulfilled', value: await worker(items[index]) };
            } catch (reason) {
                results[index] = { status: 'rejected', reason };
            }
        }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, run));
    return results;
}
