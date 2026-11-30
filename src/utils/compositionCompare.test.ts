import { describe, expect, it } from 'vitest';
import {
    classifyOriginalFetch,
    collectAllSectionReferences,
    collectSectionReferences,
    diffResources,
    getSourceReferences,
    classifyOriginalUsage,
    comparePair,
    findSectionsForReferences,
    stripExpectedDifferences,
    ConvertedPair,
    FhirResource,
    OriginalUsage,
    mapWithConcurrency,
    normalizeReference,
    pairConvertedWithOriginals,
    SOURCE_RESOURCE_EXTENSION_URL,
    OriginalFetchResult,
    withTimeout,
} from './compositionCompare';

// All fixtures are synthetic.

describe('collectSectionReferences', () => {
    const collect = (...references: string[]) => collectSectionReferences({ section: [{ entry: references.map((reference) => ({ reference })) }] });

    it('collects references from nested sections, de-duplicated in first-seen order', () => {
        const composition = {
            section: [
                { entry: [{ reference: 'Condition/c1' }, { reference: 'Condition/c1' }] },
                { section: [{ entry: [{ reference: 'Procedure/p1' }] }], entry: [{ reference: 'Observation/o1' }] },
            ],
        };
        expect(collectSectionReferences(composition)).toEqual({
            references: ['Condition/c1', 'Observation/o1', 'Procedure/p1'],
            skipped: [],
        });
    });

    // A reference is fetched exactly as written or not at all: rewriting an absolute URL or a pinned version
    // into Type/id would read this server's latest copy of a different resource than the one named.
    it.each([
        ['an absolute URL (another server)', 'https://other.example.test/4_0_0/Condition/c1'],
        ['a pinned version', 'Condition/c1/_history/2'],
    ])('skips %s instead of rewriting it', (_label, reference) => {
        expect(collect(reference)).toEqual({ references: [], skipped: [reference] });
    });

    // References come from server data and become request URLs: none of these may reach a request.
    it.each([
        ['path traversal', 'Condition/..'],
        ['encoded path traversal', 'Condition/%2e%2e'],
        ['the $everything operation', 'Patient/$everything'],
        ['the $export operation', 'Group/$export'],
        ['a search parameter', 'Condition/x?_count=100000'],
        ['a wildcard include', 'Condition/x?_include=*'],
        ['a pipe version', 'Condition/c1|2'],
        ['extra path segments', 'Condition/a/b/c'],
        ['a lowercase type', 'condition/c1'],
        ['no type segment', 'c1'],
        ['an over-long id', `Condition/${'a'.repeat(65)}`],
        ['a backslash', 'Condition\\c1'],
        ['a protocol-relative host', '//host.example.test/Condition/c1'],
        ['a trailing newline', 'Condition/c1\n'],
        ['a fragment', 'Condition/c1#frag'],
    ])('refuses %s and lists it as skipped', (_label, reference) => {
        expect(collect(reference)).toEqual({ references: [], skipped: [reference] });
    });

    // A large attachment would be downloaded whole, up to the page limit, so only the resource types a
    // summary Composition references are ever read.
    it.each(['Binary/b1', 'Media/m1', 'Patient/p1', 'Bundle/b1', 'AuditEvent/a1'])('does not fetch an unsupported type: %s', (reference) => {
        expect(collect(reference)).toEqual({ references: [], skipped: [reference] });
    });

    it.each([
        'AllergyIntolerance/a',
        'CarePlan/a',
        'Condition/a',
        'DiagnosticReport/a',
        'DocumentReference/a',
        'Encounter/a',
        'Immunization/a',
        'MedicationRequest/a',
        'MedicationStatement/a',
        'Observation/a',
        'Procedure/a',
    ])('fetches the supported type in %s', (reference) => {
        expect(collect(reference)).toEqual({ references: [reference], skipped: [] });
    });

    it('does not list contained references as skipped', () => {
        expect(collect('#c1')).toEqual({ references: [], skipped: [] });
    });

    it('lists each distinct skipped reference once', () => {
        expect(collect('Patient/$everything', 'Patient/$everything', 'Group/$export').skipped).toEqual([
            'Patient/$everything',
            'Group/$export',
        ]);
    });

    it('returns nothing when the Composition has no sections', () => {
        expect(collectSectionReferences({})).toEqual({ references: [], skipped: [] });
    });
});

describe('classifyOriginalFetch', () => {
    const outcome = (code: string) => ({ resourceType: 'OperationOutcome', issue: [{ code }] });

    it.each([
        [200, { resourceType: 'Condition', id: 'c1' }, 'ok'],
        [401, outcome('login'), 'unauthorized'],
        [403, outcome('forbidden'), 'unreadable'],
        [200, outcome('forbidden'), 'unreadable'],
        [404, outcome('not-found'), 'not-found'],
        [410, null, 'not-found'],
        [200, outcome('not-found'), 'not-found'],
        [500, null, 'failed'],
        [undefined, null, 'failed'],
        [200, {}, 'failed'],
        [200, outcome('processing'), 'failed'],
    ])('status %s with body %j is %s', (httpStatus, json, expected) => {
        expect(classifyOriginalFetch(httpStatus, json)).toBe(expected);
    });
});

describe('normalizeReference', () => {
    it.each([
        ['Condition/c1', 'Condition/c1'],
        ['https://example.test/4_0_0/Condition/c1', 'Condition/c1'],
        ['Condition/c1/_history/2', 'Condition/c1'],
        ['#c1', '#c1'],
    ])('%s -> %s', (input, expected) => {
        expect(normalizeReference(input)).toBe(expected);
    });
});

describe('getSourceReferences', () => {
    const sourceExtension = (reference: string) => ({
        url: SOURCE_RESOURCE_EXTENSION_URL,
        valueReference: { reference },
    });

    it('reads the composition-source-resource extension, one per source, ignoring other extensions', () => {
        const converted = {
            resourceType: 'Condition',
            extension: [
                sourceExtension('Condition/c1'),
                sourceExtension('Condition/c2'),
                { url: 'https://example.test/other', valueReference: { reference: 'Condition/ignored' } },
            ],
        };
        expect(getSourceReferences(converted)).toEqual(['Condition/c1', 'Condition/c2']);
    });

    it('reads Observation.derivedFrom as the source link', () => {
        const converted = { resourceType: 'Observation', derivedFrom: [{ reference: 'Observation/o1' }] };
        expect(getSourceReferences(converted)).toEqual(['Observation/o1']);
    });

    it('does not treat MedicationStatement.derivedFrom as a source link', () => {
        const converted = {
            resourceType: 'MedicationStatement',
            derivedFrom: [{ reference: 'MedicationRequest/unrelated' }],
            extension: [sourceExtension('MedicationRequest/m1')],
        };
        expect(getSourceReferences(converted)).toEqual([]);
    });

    it('returns an empty list for a resource with no source fields', () => {
        expect(getSourceReferences({ resourceType: 'Condition' })).toEqual([]);
    });
});

describe('pairConvertedWithOriginals', () => {
    const original = (reference: string, status: OriginalFetchResult['status'] = 'ok'): OriginalFetchResult => ({
        reference,
        status,
        resource: status === 'ok' ? { resourceType: reference.split('/')[0] } : undefined,
    });

    it('pairs by source reference and reports originals nothing referenced', () => {
        const converted = [
            { resourceType: 'Condition', id: 'x', extension: [{ url: SOURCE_RESOURCE_EXTENSION_URL, valueReference: { reference: 'Condition/c1' } }] },
        ];
        const originals = [original('Condition/c1'), original('Procedure/p1')];

        const { pairs, unpairedOriginals } = pairConvertedWithOriginals(converted, originals);

        expect(pairs[0].originals.map((o) => o.reference)).toEqual(['Condition/c1']);
        expect(unpairedOriginals.map((o) => o.reference)).toEqual(['Procedure/p1']);
    });

    it('pairs by Type/id when the converted resource reuses the original id', () => {
        const { pairs } = pairConvertedWithOriginals([{ resourceType: 'Condition', id: 'c1' }], [original('Condition/c1')]);
        expect(pairs[0].originals.map((o) => o.reference)).toEqual(['Condition/c1']);
    });

    it('keeps an unreadable original in the pair so it is not shown as a mapper problem', () => {
        const converted = [{ resourceType: 'Condition', id: 'c1' }];
        const { pairs } = pairConvertedWithOriginals(converted, [original('Condition/c1', 'unreadable')]);
        expect(pairs[0].originals[0].status).toBe('unreadable');
    });

    it('pairs a MedicationStatement with the original whose id it reused, whatever the original type', () => {
        const converted = [
            { resourceType: 'MedicationStatement', id: 'm1', derivedFrom: [{ reference: 'MedicationRequest/unrelated' }] },
        ];
        const originals = [original('MedicationRequest/m1'), original('MedicationRequest/unrelated')];

        const { pairs, unpairedOriginals } = pairConvertedWithOriginals(converted, originals);

        expect(pairs[0].originals.map((o) => o.reference)).toEqual(['MedicationRequest/m1']);
        expect(unpairedOriginals.map((o) => o.reference)).toEqual(['MedicationRequest/unrelated']);
    });

    it('pairs one converted resource with every original it lists (merged section)', () => {
        const converted = [
            {
                resourceType: 'Condition',
                id: 'x',
                extension: [
                    { url: SOURCE_RESOURCE_EXTENSION_URL, valueReference: { reference: 'Condition/c1' } },
                    { url: SOURCE_RESOURCE_EXTENSION_URL, valueReference: { reference: 'Condition/c2' } },
                ],
            },
        ];
        const { pairs } = pairConvertedWithOriginals(converted, [original('Condition/c1'), original('Condition/c2')]);
        expect(pairs[0].originals).toHaveLength(2);
    });

    it('leaves a converted resource with no matching original unpaired', () => {
        const { pairs } = pairConvertedWithOriginals([{ resourceType: 'Condition', id: 'x' }], []);
        expect(pairs[0].originals).toEqual([]);
    });
});

describe('classifyOriginalUsage', () => {
    const ref = (reference: string): OriginalFetchResult => ({ reference, status: 'ok' });

    it('classifies originals as used, merged or not-used', () => {
        const [a, b, c, d] = [ref('Condition/a'), ref('Condition/b'), ref('Condition/c'), ref('Condition/d')];
        const pairs = [
            { converted: {}, originals: [a] },
            { converted: {}, originals: [b, c] },
        ];

        const usage = classifyOriginalUsage(pairs, [a, b, c, d]);

        expect(Object.fromEntries(usage)).toEqual({
            'Condition/a': 'used',
            'Condition/b': 'merged',
            'Condition/c': 'merged',
            'Condition/d': 'not-used',
        });
    });

    it('keeps merged when a single-source resource lists the same original later', () => {
        const a = ref('Condition/a');
        const b = ref('Condition/b');
        const usage = classifyOriginalUsage(
            [
                { converted: {}, originals: [a, b] },
                { converted: {}, originals: [a] },
            ],
            [a, b]
        );
        expect(usage.get('Condition/a')).toBe('merged');
    });
});

describe('diffResources', () => {
    it('reports added, removed and changed fields by path and ignores meta and text', () => {
        const converted = {
            resourceType: 'Condition',
            meta: { source: 'a' },
            text: { div: 'x' },
            code: { text: 'new' },
            onsetDateTime: '2024-01-01',
            category: [{ text: 'same' }],
        };
        const original = {
            resourceType: 'Condition',
            meta: { source: 'b' },
            text: { div: 'y' },
            code: { text: 'old' },
            abatementDateTime: '2024-02-01',
            category: [{ text: 'same' }],
        };

        expect(diffResources(converted, original)).toEqual([
            { path: 'abatementDateTime', kind: 'removed', original: '2024-02-01' },
            { path: 'code.text', kind: 'changed', converted: 'new', original: 'old' },
            { path: 'onsetDateTime', kind: 'added', converted: '2024-01-01' },
        ]);
    });

    it('returns no differences for identical resources', () => {
        const resource = { resourceType: 'Condition', code: { coding: [{ code: '1' }] } };
        expect(diffResources(resource, { ...resource })).toEqual([]);
    });

    it('addresses array items by index', () => {
        const diff = diffResources({ a: [{ v: 1 }, { v: 2 }] }, { a: [{ v: 1 }] });
        expect(diff).toEqual([{ path: 'a[1].v', kind: 'added', converted: 2 }]);
    });
});

describe('mapWithConcurrency', () => {
    it('never exceeds the limit and keeps input order', async () => {
        let inFlight = 0;
        let peak = 0;
        const results = await mapWithConcurrency([1, 2, 3, 4, 5, 6], 2, async (n) => {
            inFlight++;
            peak = Math.max(peak, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 5));
            inFlight--;
            return n * 10;
        });
        expect(peak).toBeLessThanOrEqual(2);
        expect(results.map((r) => (r.status === 'fulfilled' ? r.value : null))).toEqual([10, 20, 30, 40, 50, 60]);
    });

    it('isolates a failing item from the rest', async () => {
        const results = await mapWithConcurrency(['a', 'b', 'c'], 3, async (item) => {
            if (item === 'b') {
                throw new Error('boom');
            }
            return item;
        });
        expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    });

    it('handles an empty list', async () => {
        expect(await mapWithConcurrency([], 3, async (x) => x)).toEqual([]);
    });
});

describe('stripExpectedDifferences', () => {
    const link = { url: SOURCE_RESOURCE_EXTENSION_URL, valueReference: { reference: 'Observation/o1' } };

    it('drops id and the source-link extension, keeping other extensions', () => {
        const other = { url: 'https://example.test/other', valueString: 'x' };
        const stripped = stripExpectedDifferences({ resourceType: 'Condition', id: 'conv', extension: [link, other] });
        expect(stripped).toEqual({ resourceType: 'Condition', extension: [other] });
    });

    it('removes an extension array that held only the source link', () => {
        expect(stripExpectedDifferences({ resourceType: 'Condition', extension: [link] })).toEqual({ resourceType: 'Condition' });
    });

    it('drops only the Observation.derivedFrom entries that are the given source links', () => {
        const stripped = stripExpectedDifferences(
            { resourceType: 'Observation', derivedFrom: [{ reference: 'Observation/o1' }, { reference: 'Observation/real-parent' }] },
            ['Observation/o1']
        );
        expect(stripped.derivedFrom).toEqual([{ reference: 'Observation/real-parent' }]);
    });

    it('removes derivedFrom when every entry was a source link', () => {
        const stripped = stripExpectedDifferences({ resourceType: 'Observation', derivedFrom: [{ reference: 'Observation/o1' }] }, [
            'Observation/o1',
        ]);
        expect(stripped).toEqual({ resourceType: 'Observation' });
    });

    it('keeps every derivedFrom entry when no source links are given (the original side)', () => {
        const original = { resourceType: 'Observation', derivedFrom: [{ reference: 'Observation/real-parent' }] };
        expect(stripExpectedDifferences(original).derivedFrom).toEqual(original.derivedFrom);
    });

    it('matches source links written as absolute or versioned references', () => {
        const stripped = stripExpectedDifferences(
            { resourceType: 'Observation', derivedFrom: [{ reference: 'https://x.example.test/Observation/o1/_history/2' }] },
            ['Observation/o1']
        );
        expect(stripped.derivedFrom).toBeUndefined();
    });

    it('keeps derivedFrom on non-Observation resources', () => {
        const stripped = stripExpectedDifferences({ resourceType: 'MedicationStatement', derivedFrom: [{ reference: 'X/1' }] }, ['X/1']);
        expect(stripped.derivedFrom).toEqual([{ reference: 'X/1' }]);
    });
});

describe('comparePair', () => {
    const ok = (reference: string, resource: Record<string, unknown>): OriginalFetchResult => ({ reference, status: 'ok', resource });
    const link = { url: SOURCE_RESOURCE_EXTENSION_URL, valueReference: { reference: 'Condition/c1' } };
    const alone = new Map<string, OriginalUsage>([['Condition/c1', 'used']]);

    it('is identical when only expected differences (id, source link) remain', () => {
        const pair: ConvertedPair = {
            converted: { resourceType: 'Condition', id: 'new', code: { text: 'a' }, extension: [link] },
            originals: [ok('Condition/c1', { resourceType: 'Condition', id: 'c1', code: { text: 'a' } })],
        };
        expect(comparePair(pair, alone)).toEqual({ kind: 'identical' });
    });

    it('reports real differences, and shows the expected ones when asked', () => {
        const pair: ConvertedPair = {
            converted: { resourceType: 'Condition', id: 'new', code: { text: 'b' } },
            originals: [ok('Condition/c1', { resourceType: 'Condition', id: 'c1', code: { text: 'a' } })],
        };
        const verdict = comparePair(pair, alone);
        expect(verdict).toMatchObject({ kind: 'differs', diff: [{ path: 'code.text', kind: 'changed' }] });
        const raw = comparePair(pair, alone, { ignoreExpected: false });
        expect(raw.kind === 'differs' && raw.diff.some((entry) => entry.path === 'id')).toBe(true);
    });

    it.each([
        ['unreadable', 'unreadable (no access)'],
        ['not-found', 'original not found'],
        ['failed', 'fetch failed'],
        ['unauthorized', 'session expired'],
        ['not-loaded', 'not loaded (over the page limit)'],
    ] as const)('is not-compared (never a difference) when the original is %s', (status, reason) => {
        const pair: ConvertedPair = {
            converted: { resourceType: 'Condition', code: { text: 'b' } },
            originals: [{ reference: 'Condition/c1', status }],
        };
        expect(comparePair(pair, alone)).toEqual({ kind: 'not-compared', reason });
    });

    it('is not-compared for a merged original and converted-only with no original', () => {
        const merged = new Map<string, OriginalUsage>([['Condition/c1', 'merged']]);
        const pair: ConvertedPair = { converted: {}, originals: [ok('Condition/c1', {})] };
        expect(comparePair(pair, merged).kind).toBe('not-compared');
        expect(comparePair({ converted: {}, originals: [] }, alone)).toEqual({ kind: 'converted-only' });
    });
});

describe('findSectionsForReferences', () => {
    const composition = {
        section: [
            { title: 'A', entry: [{ reference: 'Condition/c1' }] },
            { title: 'B', entry: [{ reference: 'Condition/c2' }, { reference: 'Condition/c3' }] },
            { title: 'Group', section: [{ title: 'Nested', entry: [{ reference: 'Procedure/p1' }] }] },
        ],
    };
    const titles = (references: string[]) => findSectionsForReferences(composition, references).map((s) => s.title);

    it('finds the section that lists a reference', () => {
        expect(titles(['Condition/c1'])).toEqual(['A']);
    });

    it('finds every section feeding a merged resource, in document order', () => {
        expect(titles(['Condition/c3', 'Condition/c1'])).toEqual(['A', 'B']);
    });

    it('finds a section nested under a group, and matches absolute references', () => {
        expect(titles(['https://example.test/4_0_0/Procedure/p1'])).toEqual(['Nested']);
    });

    it('returns nothing when no section lists the reference', () => {
        expect(titles(['Condition/zzz'])).toEqual([]);
        expect(titles([])).toEqual([]);
    });
});

describe('diffResources boundaries', () => {
    it.each([
        ['an empty array', []],
        ['an empty object', {}],
    ])('reports %s as present, not as absent, when the other side lacks the key', (_label, empty) => {
        expect(diffResources({ a: empty }, {})).toEqual([{ path: 'a', kind: 'added', converted: empty }]);
        expect(diffResources({}, { a: empty })).toEqual([{ path: 'a', kind: 'removed', original: empty }]);
    });

    it('treats an empty array and an empty object under the same key as a change', () => {
        expect(diffResources({ a: [] }, { a: {} })).toEqual([{ path: 'a', kind: 'changed', converted: [], original: {} }]);
    });
});

describe('comparePair failure detail', () => {
    it('names the HTTP status of a failed original, and nothing else about it', () => {
        const pair: ConvertedPair = {
            converted: {},
            originals: [{ reference: 'Condition/c1', status: 'failed', httpStatus: 502 }],
        };
        expect(comparePair(pair, new Map())).toEqual({ kind: 'not-compared', reason: 'fetch failed (HTTP 502)' });
    });
});

describe('mapWithConcurrency abort', () => {
    it('starts no further work after the signal aborts, and rejects the unstarted slots with AbortError', async () => {
        const controller = new AbortController();
        const started: number[] = [];

        const results = await mapWithConcurrency([1, 2, 3, 4, 5, 6], 2, async (n) => {
            started.push(n);
            if (n === 2) {
                controller.abort();
            }
            return n;
        }, controller.signal);

        // Two workers: items 1 and 2 start before the abort lands; nothing starts after it.
        expect(started).toEqual([1, 2]);
        expect(results.slice(0, 2).map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
        results.slice(2).forEach((result) => {
            expect(result.status).toBe('rejected');
            expect((result as PromiseRejectedResult).reason.name).toBe('AbortError');
        });
    });

    it('runs everything when the signal never aborts', async () => {
        const results = await mapWithConcurrency([1, 2, 3], 2, async (n) => n, new AbortController().signal);
        expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
    });
});

describe('an Observation whose original has real derivedFrom links', () => {
    // Regression: derivedFrom used to be dropped from both sides, so a converter that lost these links still
    // read as "matches original".
    const original: OriginalFetchResult = {
        reference: 'Observation/o1',
        status: 'ok',
        resource: { resourceType: 'Observation', id: 'o1', status: 'final', derivedFrom: [{ reference: 'Observation/parent' }] },
    };
    const usage = new Map<string, OriginalUsage>([['Observation/o1', 'used']]);

    it('reports a dropped derivedFrom link as a difference', () => {
        const pair: ConvertedPair = {
            converted: { resourceType: 'Observation', id: 'conv', status: 'final', derivedFrom: [{ reference: 'Observation/o1' }] },
            originals: [original],
        };
        const verdict = comparePair(pair, usage);
        expect(verdict.kind).toBe('differs');
        expect(verdict.kind === 'differs' && verdict.diff).toEqual([
            { path: 'derivedFrom[0].reference', kind: 'removed', original: 'Observation/parent' },
        ]);
    });

    it('matches when the converter kept the original links and only added its own source link', () => {
        const pair: ConvertedPair = {
            converted: {
                resourceType: 'Observation',
                id: 'conv',
                status: 'final',
                derivedFrom: [{ reference: 'Observation/parent' }, { reference: 'Observation/o1' }],
            },
            originals: [original],
        };
        expect(comparePair(pair, usage)).toEqual({ kind: 'identical' });
    });
});

describe('sources that were not fetched', () => {
    const link = (reference: string) => ({ url: SOURCE_RESOURCE_EXTENSION_URL, valueReference: { reference } });
    const fetched = (reference: string): OriginalFetchResult => ({
        reference,
        status: 'ok',
        resource: { resourceType: 'Condition', code: { text: 'x' } },
    });

    it('records the source references no original was fetched for', () => {
        const converted = [{ resourceType: 'Condition', id: 'x', extension: [link('Condition/c1'), link('Condition/c2')] }];
        const { pairs } = pairConvertedWithOriginals(converted, [fetched('Condition/c1')]);
        expect(pairs[0].originals.map((o) => o.reference)).toEqual(['Condition/c1']);
        expect(pairs[0].unmatchedReferences).toEqual(['Condition/c2']);
    });

    // Regression: a merged resource with one source unfetched used to be diffed against its single fetched
    // original, giving a spurious "differs" or a false "identical".
    it('is not compared when only some of its sources were fetched', () => {
        const converted = [{ resourceType: 'Condition', id: 'x', code: { text: 'x' }, extension: [link('Condition/c1'), link('Condition/c2')] }];
        const { pairs } = pairConvertedWithOriginals(converted, [fetched('Condition/c1')]);
        const usage = classifyOriginalUsage(pairs, [fetched('Condition/c1')]);

        expect(comparePair(pairs[0], usage)).toEqual({
            kind: 'not-compared',
            reason: '1 source reference(s) were not fetched (unsupported type or form, or over the page limit)',
        });
        expect(usage.get('Condition/c1')).toBe('merged');
    });

    it('is not compared, instead of converted-only, when none of its sources were fetched', () => {
        const converted = [{ resourceType: 'Condition', id: 'x', extension: [link('Binary/b1')] }];
        const { pairs } = pairConvertedWithOriginals(converted, []);
        expect(comparePair(pairs[0], new Map()).kind).toBe('not-compared');
    });

    it('stays converted-only when the resource names no source at all', () => {
        const { pairs } = pairConvertedWithOriginals([{ resourceType: 'Condition', id: 'x' }], []);
        expect(pairs[0].unmatchedReferences).toEqual([]);
        expect(comparePair(pairs[0], new Map())).toEqual({ kind: 'converted-only' });
    });

    it('does not report a duplicated source reference twice', () => {
        const converted = [{ resourceType: 'Condition', id: 'x', extension: [link('Condition/c9'), link('Condition/c9')] }];
        expect(pairConvertedWithOriginals(converted, []).pairs[0].unmatchedReferences).toEqual(['Condition/c9']);
    });
});

describe('withTimeout', () => {
    it('aborts after the timeout with a TimeoutError', async () => {
        const { signal, dispose } = withTimeout(new AbortController().signal, 15);
        expect(signal.aborted).toBe(false);

        await new Promise((resolve) => setTimeout(resolve, 40));

        expect(signal.aborted).toBe(true);
        expect((signal.reason as DOMException).name).toBe('TimeoutError');
        dispose();
    });

    it('aborts when the parent aborts, with the parent reason', () => {
        const parent = new AbortController();
        const { signal, dispose } = withTimeout(parent.signal, 60_000);

        parent.abort(new DOMException('left the page', 'AbortError'));

        expect(signal.aborted).toBe(true);
        expect((signal.reason as DOMException).name).toBe('AbortError');
        dispose();
    });

    it('starts aborted when the parent is already aborted', () => {
        const parent = new AbortController();
        parent.abort();
        const { signal, dispose } = withTimeout(parent.signal, 60_000);
        expect(signal.aborted).toBe(true);
        dispose();
    });

    it('does not abort after dispose, so a settled request leaves no live timer', async () => {
        const { signal, dispose } = withTimeout(new AbortController().signal, 15);
        dispose();

        await new Promise((resolve) => setTimeout(resolve, 40));

        expect(signal.aborted).toBe(false);
    });
});

describe('collectAllSectionReferences', () => {
    it('lists every section reference normalized to Type/id, fetchable or not, but not contained ones', () => {
        const composition = {
            section: [
                {
                    entry: [
                        { reference: 'Observation/o1' },
                        { reference: 'https://x.example.test/4_0_0/Observation/o2/_history/3' },
                        { reference: 'Binary/b1' },
                        { reference: '#contained' },
                    ],
                    section: [{ entry: [{ reference: 'Condition/c1' }] }],
                },
            ],
        };
        expect([...collectAllSectionReferences(composition)].sort()).toEqual(
            ['Binary/b1', 'Condition/c1', 'Observation/o1', 'Observation/o2'].sort()
        );
    });

    it('returns an empty set for a Composition with no sections', () => {
        expect(collectAllSectionReferences({}).size).toBe(0);
    });
});

describe('getSourceReferences with the Composition\'s section references', () => {
    const observation = { resourceType: 'Observation', derivedFrom: [{ reference: 'Observation/parent' }, { reference: 'Observation/o1' }] };

    it('counts only derivedFrom entries the Composition lists as source links', () => {
        expect(getSourceReferences(observation, new Set(['Observation/o1']))).toEqual(['Observation/o1']);
    });

    it('counts every derivedFrom entry when the set is not given (previous behaviour)', () => {
        expect(getSourceReferences(observation)).toEqual(['Observation/parent', 'Observation/o1']);
    });

    it('does not change how other resource types find their sources', () => {
        const condition = {
            resourceType: 'Condition',
            extension: [{ url: SOURCE_RESOURCE_EXTENSION_URL, valueReference: { reference: 'Condition/c1' } }],
        };
        expect(getSourceReferences(condition, new Set())).toEqual(['Condition/c1']);
    });
});

// Run through pairConvertedWithOriginals, not a hand-built pair: a hand-built pair is what hid this gap, because it
// skipped the step that turns a converted Observation's derivedFrom entries into source references.
describe('an Observation that keeps a real derivedFrom link, paired end to end', () => {
    const original: OriginalFetchResult = {
        reference: 'Observation/o1',
        status: 'ok',
        resource: { resourceType: 'Observation', id: 'o1', status: 'final', derivedFrom: [{ reference: 'Observation/parent' }] },
    };
    const inComposition = new Set(['Observation/o1']);
    const compareEndToEnd = (converted: FhirResource, sectionReferences?: ReadonlySet<string>) => {
        const { pairs } = pairConvertedWithOriginals([converted], [original], sectionReferences);
        return { pair: pairs[0], verdict: comparePair(pairs[0], classifyOriginalUsage(pairs, [original])) };
    };

    it('matches when the converter kept the real link and added its own source link', () => {
        const { pair, verdict } = compareEndToEnd(
            {
                resourceType: 'Observation',
                id: 'conv',
                status: 'final',
                derivedFrom: [{ reference: 'Observation/parent' }, { reference: 'Observation/o1' }],
            },
            inComposition
        );
        expect(pair.unmatchedReferences).toEqual([]);
        expect(pair.originals.map((o) => o.reference)).toEqual(['Observation/o1']);
        expect(verdict).toEqual({ kind: 'identical' });
    });

    it('still reports a difference when the converter dropped the real link', () => {
        const { verdict } = compareEndToEnd(
            { resourceType: 'Observation', id: 'conv', status: 'final', derivedFrom: [{ reference: 'Observation/o1' }] },
            inComposition
        );
        expect(verdict.kind).toBe('differs');
        expect(verdict.kind === 'differs' && verdict.diff).toEqual([
            { path: 'derivedFrom[0].reference', kind: 'removed', original: 'Observation/parent' },
        ]);
    });

    it('treats a real link as a missing source when the set is not given (what the previous behaviour did)', () => {
        const { pair, verdict } = compareEndToEnd({
            resourceType: 'Observation',
            id: 'conv',
            status: 'final',
            derivedFrom: [{ reference: 'Observation/parent' }, { reference: 'Observation/o1' }],
        });
        expect(pair.unmatchedReferences).toEqual(['Observation/parent']);
        expect(verdict.kind).toBe('not-compared');
    });

    // Known limit, by design: a link that is also listed in the Composition cannot be told from a source, so a
    // pair with it unfetched is not compared (safe: never a false match).
    it('is not compared when the real link is also listed in the Composition and was not fetched', () => {
        const { pair, verdict } = compareEndToEnd(
            {
                resourceType: 'Observation',
                id: 'conv',
                status: 'final',
                derivedFrom: [{ reference: 'Observation/parent' }, { reference: 'Observation/o1' }],
            },
            new Set(['Observation/o1', 'Observation/parent'])
        );
        expect(pair.unmatchedReferences).toEqual(['Observation/parent']);
        expect(verdict.kind).toBe('not-compared');
    });
});
