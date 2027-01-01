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

    it.each([
        ['light', '#222222'],
        ['dark', '#111111'],
    ] as const)('uses the readable shade of a status colour as text in %s mode', (mode, expected) => {
        const theme = createTheme({ palette: { mode, error: { main: '#111111', dark: '#222222' } } });

        expect((compareTokens(theme) as Record<string, string>)['--fcc-bad']).toBe(expected);
    });
});
