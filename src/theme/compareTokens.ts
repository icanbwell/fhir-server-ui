import { alpha, type Theme } from '@mui/material/styles';
import type { CSSProperties } from 'react';

/**
 * Maps the MUI theme onto the `--fcc-*` custom properties that the shared Composition compare
 * components read (the token list is the package README's "Styling" table). Set the result on a wrapper
 * element; the components pick the values up by inheritance, so they follow the theme in light and dark.
 */
export const compareTokens = ({ palette }: Theme): CSSProperties =>
    ({
        '--fcc-fg': palette.text.primary,
        '--fcc-muted': palette.text.secondary,
        '--fcc-line': palette.divider,
        '--fcc-bad': palette.error.main,
        '--fcc-warn': palette.warning.main,
        '--fcc-good': palette.success.main,
        '--fcc-panel': palette.action.hover,
        '--fcc-addbg': alpha(palette.success.main, 0.15),
        '--fcc-addfg': palette.success.main,
        '--fcc-delbg': alpha(palette.error.main, 0.15),
        '--fcc-delfg': palette.error.main,
        '--fcc-chg': alpha(palette.warning.main, 0.2),
        colorScheme: palette.mode,
    }) as CSSProperties;
