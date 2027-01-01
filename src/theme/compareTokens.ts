import { alpha, type Theme } from '@mui/material/styles';
import type { CSSProperties } from 'react';

const ADDED_TINT_ALPHA = 0.15;
const REMOVED_TINT_ALPHA = 0.15;
const CHANGED_TINT_ALPHA = 0.2;

/**
 * Maps the MUI theme onto the `--fcc-*` custom properties that the shared Composition compare
 * components read (the token list is the package README's "Styling" table). Set the result on a wrapper
 * element; the components pick the values up by inheritance, so they follow the theme in light and dark.
 */
export const compareTokens = ({ palette }: Theme): CSSProperties => {
    // On a light background the brand's main green and orange are too pale to read as text, so text
    // tokens use the darker shade there; in dark mode the main shade is the readable one.
    const readable = (color: { main: string; dark: string }): string =>
        palette.mode === 'light' ? color.dark : color.main;
    return {
        '--fcc-fg': palette.text.primary,
        '--fcc-muted': palette.text.secondary,
        '--fcc-line': palette.divider,
        '--fcc-bad': readable(palette.error),
        '--fcc-warn': readable(palette.warning),
        '--fcc-good': readable(palette.success),
        '--fcc-panel': palette.action.hover,
        '--fcc-addbg': alpha(palette.success.main, ADDED_TINT_ALPHA),
        '--fcc-addfg': readable(palette.success),
        '--fcc-delbg': alpha(palette.error.main, REMOVED_TINT_ALPHA),
        '--fcc-delfg': readable(palette.error),
        '--fcc-chg': alpha(palette.warning.main, CHANGED_TINT_ALPHA),
        colorScheme: palette.mode,
    } as CSSProperties;
};
