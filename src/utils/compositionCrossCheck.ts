// Three-way check for the Composition compare page. A wrong value in a converted resource can
// come from two places: the Composition never carried what the original had (upstream, the composition
// service), or the Composition carried it and the mapper dropped or changed it (the converter). Diffing
// original against converted alone cannot tell them apart; comparing each against the Composition's
// section rows can.
//
// The match is by value, not by field: a Composition row is a title plus display text, and the mapper's
// row-to-field rules are the thing under test, so they are deliberately not reimplemented here. Matching
// is therefore a heuristic (case/whitespace-insensitive equality or containment, dates by day). Treat a
// hit as "look here", not as proof.
import { FhirResource, stripExpectedDifferences } from './compositionCompare';

export type CompositionRow = { title: string; value: string };
export type Leaf = { path: string; value: string };

export type CrossCheck = {
    // Composition rows with text for this resource; 0 means the cross-check had nothing to compare.
    rowCount: number;
    // Composition said it, converted does not contain it anywhere, typed field or narrative: the mapper
    // dropped or changed it (converter).
    rowsMissingFromConverted: CompositionRow[];
    // Composition said it, no typed field holds it, but the converted resource's narrative (text.div) does.
    // Neutral: the converter keeps rows it has no field for in the narrative, so nothing is lost.
    rowsKeptInNarrative: CompositionRow[];
    // Converted has it, no Composition row says it: invented, defaulted or transformed (converter).
    convertedNotInComposition: Leaf[];
    // Original has it, no Composition row says it: the Composition left it out (upstream).
    originalNotInComposition: Leaf[];
};

// Text of an HTML fragment, entities decoded (`&amp;` -> `&`). Parsed into an inert document and read via
// textContent only, so nothing is executed and nothing is injected anywhere; the result is rendered as
// React text. `cellSeparator` goes after each table cell/row/paragraph so adjacent cells never run together.
function htmlToText(html: unknown, cellSeparator = ''): string {
    const source = String(html ?? '');
    const separated = cellSeparator ? source.replace(/<\/(td|th|tr|p|div)>/gi, cellSeparator) : source;
    return (new DOMParser().parseFromString(separated, 'text/html').body.textContent ?? '').trim();
}

// Leaf rows ({title, text.div}) under the given sections, in document order. Nested groups are
// walked; a row with no text is skipped.
export function extractRows(sections: FhirResource[]): CompositionRow[] {
    const rows: CompositionRow[] = [];
    const walk = (nodes: unknown): void => {
        if (!Array.isArray(nodes)) {
            return;
        }
        for (const node of nodes) {
            if (Array.isArray(node?.section) && node.section.length > 0) {
                walk(node.section);
            } else {
                const value = htmlToText(node?.text?.div);
                if (value) {
                    rows.push({ title: String(node?.title ?? ''), value });
                }
            }
        }
    };
    sections.forEach((section) => walk(section?.section));
    return rows;
}

// Fields whose values are plumbing (identifiers of systems, links, codes), not content a Composition row shows.
// `coding[n].code` is plumbing here too: rows carry display text, so a code can never match a row.
const PLUMBING_FIELD = /\.(system|url|version|userSelected|reference|type)$|coding\[\d+\]\.code$/;
const TOP_LEVEL_SKIPPED = new Set(['resourceType', 'meta', 'text']);

// Primitive values of a resource as strings with their paths, minus plumbing and the differences that
// exist by construction (new id, source link).
export function resourceLeaves(resource: FhirResource): Leaf[] {
    const leaves: Leaf[] = [];
    const walk = (value: unknown, path: string): void => {
        if (Array.isArray(value)) {
            value.forEach((item, index) => walk(item, `${path}[${index}]`));
        } else if (value !== null && typeof value === 'object') {
            Object.entries(value as Record<string, unknown>).forEach(([key, item]) =>
                walk(item, `${path}.${key}`)
            );
        } else if (value !== undefined && value !== null && !PLUMBING_FIELD.test(path)) {
            leaves.push({ path, value: String(value) });
        }
    };
    for (const [key, value] of Object.entries(stripExpectedDifferences(resource))) {
        if (!TOP_LEVEL_SKIPPED.has(key)) {
            walk(value, key);
        }
    }
    return leaves;
}

// A row that says "Unknown" (or similar) is the Composition saying it has no value, not a value the
// converter should carry, so it is not a claim to check.
const PLACEHOLDER_VALUES = new Set(['unknown', 'n/a', 'na', 'none', 'null', 'not specified', 'not available', '-', '—']);
// The converted resource's narrative as plain text, one ` | ` between cells so a title never runs into the
// next value. The converter writes every Composition row (mapped or not) into text.div as a table.
const narrativeText = (resource: FhirResource): string => htmlToText(resource?.text?.div, ' | ');

const isPlaceholder = (value: string): boolean => PLACEHOLDER_VALUES.has(value.toLowerCase().trim());

// Length of the `yyyy-mm-dd` prefix of an ISO date or datetime.
const ISO_DATE_LENGTH = 10;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;
const normalize = (value: string): string => value.toLowerCase().replace(/\s+/g, ' ').trim();
// Words only, so containment cannot match inside a longer word ("tens" in "hypertension").
const asWords = (value: string): string =>
    ` ${normalize(value)
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()} `;
const MIN_CONTAINMENT_LENGTH = 3;

function sameValue(a: string, b: string): boolean {
    const x = normalize(a);
    const y = normalize(b);
    if (x === y) {
        return true;
    }
    if (ISO_DATE.test(x) && ISO_DATE.test(y)) {
        return x.slice(0, ISO_DATE_LENGTH) === y.slice(0, ISO_DATE_LENGTH);
    }
    const [shorter, longer] = x.length <= y.length ? [a, b] : [b, a];
    return (
        normalize(shorter).length >= MIN_CONTAINMENT_LENGTH &&
        asWords(longer).includes(asWords(shorter))
    );
}

const appearsIn = (value: string, candidates: string[]): boolean =>
    candidates.some((candidate) => sameValue(value, candidate));

// `originals` are the readable originals paired with the converted resource (several for a merged
// section). A converted value an original also has is corroborated, so it is not a converter lead even
// when no Composition row shows it. With no Composition rows there is nothing to compare, so every list
// is empty and `rowCount` is 0 for the caller to say so.
export function crossCheck({
    rows,
    converted,
    originals = [],
}: {
    rows: CompositionRow[];
    converted: FhirResource;
    originals?: FhirResource[];
}): CrossCheck {
    if (rows.length === 0) {
        return {
            rowCount: 0,
            rowsMissingFromConverted: [],
            rowsKeptInNarrative: [],
            convertedNotInComposition: [],
            originalNotInComposition: [],
        };
    }
    const rowValues = rows.filter((row) => !isPlaceholder(row.value)).map((row) => row.value);
    const convertedLeaves = resourceLeaves(converted);
    const convertedValues = convertedLeaves.map((leaf) => leaf.value);
    const originalLeaves = originals.flatMap(resourceLeaves);
    const originalValues = originalLeaves.map((leaf) => leaf.value);

    const narrative = asWords(narrativeText(converted));
    const inNarrative = (row: CompositionRow): boolean =>
        narrative.includes(asWords(row.title)) && narrative.includes(asWords(row.value));
    const claims = rows.filter((row) => !isPlaceholder(row.value));
    const notInTypedFields = claims.filter((row) => !appearsIn(row.value, convertedValues));

    return {
        rowCount: rows.length,
        rowsMissingFromConverted: notInTypedFields.filter((row) => !inNarrative(row)),
        rowsKeptInNarrative: notInTypedFields.filter(inNarrative),
        // Without a readable original there is nothing to tell a value the converter invented from one the
        // Composition simply does not display, so none is blamed on the converter.
        convertedNotInComposition:
            originals.length === 0
                ? []
                : convertedLeaves.filter(
                      (leaf) => !appearsIn(leaf.value, rowValues) && !appearsIn(leaf.value, originalValues)
                  ),
        originalNotInComposition: originalLeaves.filter(
            (leaf) => !appearsIn(leaf.value, rowValues)
        ),
    };
}
