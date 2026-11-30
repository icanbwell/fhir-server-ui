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

/** Where the compare page for a Composition lives. The one place the path is built. */
export const compositionComparePath = (id: string): string =>
    `/composition-compare/4_0_0/Composition/${encodeURIComponent(id)}`;

export type ConvertedPair = {
    converted: FhirResource;
    originals: OriginalFetchResult[];
};

export type DiffEntry = {
    path: string;
    kind: 'added' | 'removed' | 'changed';
    converted?: unknown;
    original?: unknown;
};

// Only a plain `Type/id` is ever requested. References come from server data and are put into request
// URLs, so anything that could change the path or the operation is refused rather than escaped: no
// `..`, `?`, `$`, `%` or further `/` (which would reach `$everything`, `$export`, search parameters or
// other paths), and bounded lengths.
// Bounds: a FHIR id is at most 64 characters; a resource type name is far shorter than 64.
const FETCHABLE_REFERENCE = /^[A-Z][A-Za-z]{1,63}\/[A-Za-z0-9\-.]{1,64}$/;
const isFetchableReference = (reference: string): boolean =>
    FETCHABLE_REFERENCE.test(reference) && !reference.endsWith('/.') && !reference.endsWith('/..');

export type SectionReferences = {
    // Fetchable `Type/id` references, de-duplicated in first-seen order.
    references: string[];
    // Distinct references that were not fetchable (not a plain Type/id); contained (#id) references are
    // not counted because they cannot be fetched by design.
    skipped: number;
};

// References from section[].entry[] (including nested sections). Absolute URLs and `/_history/n`
// forms are normalized to `Type/id` first, the same way pairing normalizes them, so an original is not
// silently left unfetched while its converted resource is matched to it.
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
                const normalized = normalizeReference(reference);
                if (isFetchableReference(normalized)) {
                    seen.add(normalized);
                } else {
                    skipped.add(reference);
                }
            }
            walk(section?.section);
        }
    };
    walk(composition?.section);
    return { references: [...seen], skipped: skipped.size };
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
//   Observation          native `derivedFrom`, one per source
//   MedicationStatement  none: it reuses the section entry's id (paired by id, below), and its
//                        `derivedFrom` holds unrelated MedicationRequest/MedicationDispense links
//   everything else      the composition-source-resource extension, one per source
export function getSourceReferences(converted: FhirResource): string[] {
    const references: string[] = [];
    if (converted?.resourceType === 'Observation') {
        for (const item of Array.isArray(converted.derivedFrom) ? converted.derivedFrom : []) {
            if (typeof item?.reference === 'string') {
                references.push(normalizeReference(item.reference));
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
    originals: OriginalFetchResult[]
): { pairs: ConvertedPair[]; unpairedOriginals: OriginalFetchResult[] } {
    const byReference = new Map(originals.map((original) => [normalizeReference(original.reference), original]));
    const used = new Set<string>();

    const pairs = converted.map((resource) => {
        let matched: OriginalFetchResult[];
        if (resource?.resourceType === 'MedicationStatement' && resource?.id) {
            matched = originals.filter((original) => idOf(original.reference) === resource.id);
        } else {
            let references = getSourceReferences(resource);
            if (references.length === 0 && resource?.resourceType && resource?.id) {
                references = [`${resource.resourceType}/${resource.id}`];
            }
            matched = references
                .map((reference) => byReference.get(reference))
                .filter((original): original is OriginalFetchResult => original !== undefined);
        }
        matched.forEach((original) => used.add(original.reference));
        return { converted: resource, originals: matched };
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
            const merged = pair.originals.length > 1 || usage.get(original.reference) === 'merged';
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

// Differences that exist by construction, not because the mapper is wrong: the converted resource gets
// a new id, and carries the link back to its source (extension, or Observation.derivedFrom). Dropping
// them leaves only differences worth reading. The original's id is dropped for the same reason.
export function stripExpectedDifferences(resource: FhirResource): FhirResource {
    const rest: FhirResource = { ...resource };
    delete rest.id;
    if (Array.isArray(rest.extension)) {
        rest.extension = rest.extension.filter((extension: FhirResource) => extension?.url !== SOURCE_RESOURCE_EXTENSION_URL);
        if (rest.extension.length === 0) {
            delete rest.extension;
        }
    }
    if (rest.resourceType === 'Observation') {
        delete rest.derivedFrom;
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
    if (pair.originals.length === 0) {
        return { kind: 'converted-only' };
    }
    const [only] = pair.originals;
    if (pair.originals.length > 1 || usage.get(only.reference) === 'merged') {
        return { kind: 'not-compared', reason: 'merged original (several sources feed this resource)' };
    }
    if (only.status !== 'ok' || !only.resource) {
        const label = only.status === 'ok' ? ORIGINAL_STATUS_LABEL.failed : ORIGINAL_STATUS_LABEL[only.status];
        return { kind: 'not-compared', reason: only.httpStatus ? `${label} (HTTP ${only.httpStatus})` : label };
    }
    const prepare = ignoreExpected ? stripExpectedDifferences : (resource: FhirResource) => resource;
    const diff = diffResources(prepare(pair.converted), prepare(only.resource));
    return diff.length === 0 ? { kind: 'identical' } : { kind: 'differs', diff };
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
