import { describe, expect, it } from 'vitest';
import { SOURCE_RESOURCE_EXTENSION_URL as CONVERTER_SOURCE_URL } from '@icanbwell/fhir-composition-converter';
import { convertComposition } from './compositionConverter';
import { SOURCE_RESOURCE_EXTENSION_URL } from '../utils/compositionCompare';

// Contract tests against the real converter package (no mocks): the app owns a copy of the source-link URL
// and a report shape, and both must keep matching what the installed converter actually produces.
describe('converter contract', () => {
    it('uses the same source-link extension URL as the converter', () => {
        expect(SOURCE_RESOURCE_EXTENSION_URL).toBe(CONVERTER_SOURCE_URL);
    });

    it('returns resources and a report with every list the page reads, for a Composition it cannot map', () => {
        const result = convertComposition({
            resourceType: 'Composition',
            id: 'synthetic-1',
            status: 'final',
            type: {
                coding: [{ system: 'http://example.test/types', code: 'no-such-summary-type' }],
            },
            section: [],
        });

        expect(result.resources).toEqual([]);
        expect(Object.keys(result.report).sort()).toEqual(
            [
                'defaultedRequired',
                'mergeIssues',
                'missingRequired',
                'skippedCompositionTypes',
                'unknownRows',
                'unmappedResourceTypes',
                'unparsedRows',
            ].sort()
        );
        Object.values(result.report).forEach((list) => expect(Array.isArray(list)).toBe(true));
    });
});
