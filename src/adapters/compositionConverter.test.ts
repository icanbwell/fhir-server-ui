import { describe, expect, it } from 'vitest';
import { convertComposition } from './compositionConverter';

const composition = (typeCode: string) => ({
    resourceType: 'Composition',
    id: 'synthetic-1',
    status: 'final',
    type: { coding: [{ system: 'http://example.test/types', code: typeCode }] },
    section: [],
});

// Contract tests against the real converter package (no mocks).
describe('converter contract', () => {
    it('returns resources and a report with every list the page reads, for a Composition it cannot map', () => {
        const result = convertComposition(composition('no-such-summary-type'));

        expect(result.resources).toEqual([]);
        expect(result.report.skippedCompositionTypes.length).toBeGreaterThan(0);
        Object.values(result.report).forEach((list) => expect(Array.isArray(list)).toBe(true));
    });

    it('accepts originals', () => {
        const result = convertComposition(composition('no-such-summary-type'), [
            { resourceType: 'Condition', id: 'synthetic-condition' },
        ]);

        expect(result.resources).toEqual([]);
    });
});
