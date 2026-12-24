import { describe, expect, it, vi } from 'vitest';
import {
    CompositionResourceMapper,
    SOURCE_RESOURCE_EXTENSION_URL,
} from '@icanbwell/fhir-composition-converter';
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

    it('hands the originals to the converter', () => {
        const spy = vi.spyOn(CompositionResourceMapper.prototype, 'mapComposition');
        const originals = [{ resourceType: 'Condition', id: 'synthetic-condition' }];

        convertComposition(composition('no-such-summary-type'), originals);

        expect(spy).toHaveBeenCalledWith(expect.anything(), { originals });
        spy.mockRestore();
    });

    it('passes no originals when none are given', () => {
        const spy = vi.spyOn(CompositionResourceMapper.prototype, 'mapComposition');

        convertComposition(composition('no-such-summary-type'));

        expect(spy).toHaveBeenCalledWith(expect.anything(), { originals: [] });
        spy.mockRestore();
    });

    it('exposes the source-link extension URL the page tests rely on', () => {
        expect(SOURCE_RESOURCE_EXTENSION_URL).toMatch(/composition-source-resource$/);
    });
});
