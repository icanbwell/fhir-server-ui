import { describe, expect, it } from 'vitest';
import { compositionComparePath } from './compositionComparePath';

describe('compositionComparePath', () => {
    it.each([
        ['abc-123', '/composition-compare/4_0_0/Composition/abc-123'],
        ['a/b', '/composition-compare/4_0_0/Composition/a%2Fb'],
        ['a b?', '/composition-compare/4_0_0/Composition/a%20b%3F'],
    ])('builds the path for %s', (id, expected) => {
        expect(compositionComparePath(id)).toBe(expected);
    });
});
