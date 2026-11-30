/** Where the compare page for a Composition lives. The one place the path is built. */
export const compositionComparePath = (id: string): string =>
    `/composition-compare/4_0_0/Composition/${encodeURIComponent(id)}`;
