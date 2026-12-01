import { createTheme } from '@mui/material/styles';
import { COMPARE_TOKENS } from '@icanbwell/fhir-composition-converter/react';
import { describe, expect, it } from 'vitest';
import { compareTokens } from './compareTokens';

describe('compareTokens', () => {
    it.each(['light', 'dark'] as const)('sets every token the package declares (%s)', (mode) => {
        const style = compareTokens(createTheme({ palette: { mode } })) as Record<string, string>;

        Object.keys(COMPARE_TOKENS).forEach((name) => {
            expect(style[`--fcc-${name}`], name).toBeTruthy();
        });
        expect(style.colorScheme).toBe(mode);
    });

    it('takes colours from the theme palette', () => {
        const theme = createTheme({ palette: { error: { main: '#123456' } } });

        expect((compareTokens(theme) as Record<string, string>)['--fcc-bad']).toBe('#123456');
    });
});
