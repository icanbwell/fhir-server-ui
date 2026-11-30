import { describe, expect, it } from 'vitest';
import { crossCheck, extractRows, resourceLeaves } from './compositionCrossCheck';
import { SOURCE_RESOURCE_EXTENSION_URL } from './compositionCompare';

// All fixtures are synthetic.
const row = (title: string, div: string) => ({ title, text: { status: 'generated', div } });

describe('extractRows', () => {
    it('returns leaf rows in document order, walking nested groups and stripping markup', () => {
        const sections = [
            {
                title: 'Conditions',
                section: [
                    row(
                        'Name',
                        '<div xmlns="http://www.w3.org/1999/xhtml">Synthetic <b>asthma</b></div>'
                    ),
                ],
            },
            { title: 'More', section: [{ title: 'Group', section: [row('Onset', '2020-03-01')] }] },
        ];
        expect(extractRows(sections)).toEqual([
            { title: 'Name', value: 'Synthetic asthma' },
            { title: 'Onset', value: '2020-03-01' },
        ]);
    });

    it('skips rows with no text and sections with no rows', () => {
        expect(
            extractRows([
                { title: 'A', section: [{ title: 'Empty' }, row('Blank', '<div> </div>')] },
                { title: 'B' },
            ])
        ).toEqual([]);
    });
});

describe('rows containing HTML entities', () => {
    // Built from extractRows, not hand-written, because the escaping happens while rows are extracted.
    const sections = [{ title: 'Conditions', section: [row('Condition Name', '<div>Cold &amp; flu &lt;mild&gt;</div>')] }];

    it('are decoded when extracted', () => {
        expect(extractRows(sections)).toEqual([{ title: 'Condition Name', value: 'Cold & flu <mild>' }]);
    });

    it('are not reported as dropped when the narrative holds them (regression: &amp; false positive)', () => {
        const converted = {
            resourceType: 'Condition',
            text: {
                div: '<div><table><tr><th>Condition Name</th><td>Cold &amp; flu &lt;mild&gt;</td></tr></table></div>',
            },
        };

        const result = crossCheck({ rows: extractRows(sections), converted });

        expect(result.rowsMissingFromConverted).toEqual([]);
        expect(result.rowsKeptInNarrative).toHaveLength(1);
    });

    it('does not execute or inject markup from a row', () => {
        const rows = extractRows([{ section: [row('Note', '<div><img src=x onerror="window.__pwned=1">visible<script>window.__pwned=1</script></div>')] }]);
        expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
        expect(rows[0].value).not.toContain('<img');
    });
});

describe('resourceLeaves', () => {
    it('lists primitive values with paths, minus plumbing, meta, text and expected differences', () => {
        const leaves = resourceLeaves({
            resourceType: 'Condition',
            id: 'conv',
            meta: { source: 'x' },
            text: { div: 'narrative' },
            subject: { reference: 'Patient/p1' },
            code: {
                coding: [{ system: 'http://example.test', code: '123', display: 'Asthma' }],
                text: 'Asthma',
            },
            extension: [
                {
                    url: SOURCE_RESOURCE_EXTENSION_URL,
                    valueReference: { reference: 'Condition/c1' },
                },
            ],
            active: true,
        });
        expect(leaves).toEqual([
            { path: 'code.coding[0].display', value: 'Asthma' },
            { path: 'code.text', value: 'Asthma' },
            { path: 'active', value: 'true' },
        ]);
    });
});

describe('crossCheck', () => {
    const rows = [
        { title: 'Name', value: 'Synthetic asthma' },
        { title: 'Onset', value: '2020-03-01' },
        { title: 'Severity', value: 'Moderate' },
    ];

    it('flags a Composition row whose value is absent from the converted resource (converter)', () => {
        const result = crossCheck({
            rows,
            converted: {
                resourceType: 'Condition',
                code: { text: 'Synthetic asthma' },
                onsetDateTime: '2020-03-01',
            },
        });
        expect(result.rowsMissingFromConverted).toEqual([{ title: 'Severity', value: 'Moderate' }]);
    });

    it('flags a converted value no Composition row says (converter invented or changed it)', () => {
        const result = crossCheck({
            rows,
            converted: {
                resourceType: 'Condition',
                code: { text: 'Synthetic asthma' },
                onsetDateTime: '2020-03-01',
                note: [{ text: 'surprise' }],
            },
            originals: [{ resourceType: 'Condition', code: { text: 'Synthetic asthma' }, onsetDateTime: '2020-03-01' }],
        });
        expect(result.convertedNotInComposition).toEqual([
            { path: 'note[0].text', value: 'surprise' },
        ]);
    });

    // An unreadable, missing or not-loaded original leaves no corroboration, so nothing can be called invented:
    // blaming the converter for every value it produced would contradict the page's own rule.
    it('blames the converter for no invented value when there is no readable original', () => {
        const result = crossCheck({
            rows,
            converted: { resourceType: 'Condition', code: { text: 'Synthetic asthma' }, note: [{ text: 'surprise' }] },
            originals: [],
        });
        expect(result.convertedNotInComposition).toEqual([]);
        // Dropped Composition rows are still reported: they need only the Composition and the converted resource.
        expect(result.rowsMissingFromConverted.length).toBeGreaterThan(0);
    });

    it('flags an original value no Composition row says (upstream, not the converter)', () => {
        const result = crossCheck({
            rows,
            converted: { resourceType: 'Condition', code: { text: 'Synthetic asthma' } },
            originals: [
                {
                    resourceType: 'Condition',
                    code: { text: 'Synthetic asthma' },
                    abatementDateTime: '2024-05-05',
                },
            ],
        });
        expect(result.originalNotInComposition).toEqual([
            { path: 'abatementDateTime', value: '2024-05-05' },
        ]);
    });

    it.each([
        ['case and whitespace', 'SYNTHETIC   Asthma', 'synthetic asthma'],
        ['a date against a datetime', '2020-03-01T08:00:00Z', '2020-03-01'],
        ['a row contained in a longer value', 'Synthetic asthma, chronic', 'Synthetic asthma'],
    ])('treats %s as the same value', (_label, convertedValue, rowValue) => {
        const result = crossCheck({
            rows: [{ title: 'Name', value: rowValue }],
            converted: { resourceType: 'Condition', code: { text: convertedValue } },
        });
        expect(result.rowsMissingFromConverted).toEqual([]);
        expect(result.convertedNotInComposition).toEqual([]);
    });

    it('does not match inside a longer word', () => {
        const result = crossCheck({
            rows: [{ title: 'Name', value: 'Hypertension' }],
            converted: { resourceType: 'Condition', code: { text: 'tens' } },
        });
        expect(result.rowsMissingFromConverted).toHaveLength(1);
    });

    it('does not treat different dates as the same value', () => {
        const result = crossCheck({
            rows: [{ title: 'Onset', value: '2020-03-01' }],
            converted: { resourceType: 'Condition', onsetDateTime: '2020-03-02' },
            originals: [{ resourceType: 'Condition', onsetDateTime: '2020-03-01' }],
        });
        expect(result.rowsMissingFromConverted).toHaveLength(1);
        expect(result.convertedNotInComposition).toHaveLength(1);
    });

    it('does not flag a converted value an original also has, even when no row shows it', () => {
        const result = crossCheck({
            rows,
            converted: {
                resourceType: 'Condition',
                code: { text: 'Synthetic asthma' },
                status: 'completed',
            },
            originals: [
                {
                    resourceType: 'Condition',
                    code: { text: 'Synthetic asthma' },
                    status: 'completed',
                },
            ],
        });
        expect(result.convertedNotInComposition).toEqual([]);
        expect(result.originalNotInComposition).toEqual([{ path: 'status', value: 'completed' }]);
    });

    it('uses every readable original of a merged section', () => {
        const result = crossCheck({
            rows: [{ title: 'Name', value: 'Synthetic asthma' }],
            converted: {
                resourceType: 'Condition',
                code: { text: 'Synthetic asthma' },
                note: [{ text: 'from second' }],
            },
            originals: [
                { code: { text: 'Synthetic asthma' } },
                { note: [{ text: 'from second' }] },
            ],
        });
        expect(result.convertedNotInComposition).toEqual([]);
    });

    it('compares nothing when the Composition has no rows for the resource', () => {
        expect(
            crossCheck({
                rows: [],
                converted: { code: { text: 'x' } },
                originals: [{ code: { text: 'y' } }],
            })
        ).toEqual({
            rowCount: 0,
            rowsMissingFromConverted: [],
            rowsKeptInNarrative: [],
            convertedNotInComposition: [],
            originalNotInComposition: [],
        });
    });

    it.each(['Unknown', 'unknown', 'N/A', 'None', ' — '])('ignores a Composition row whose value is the placeholder %j', (placeholder) => {
        const result = crossCheck({
            rows: [{ title: 'Category', value: placeholder }],
            converted: { resourceType: 'Condition', code: { text: 'x' } },
            originals: [{ resourceType: 'Condition', code: { text: 'x' }, note: [{ text: placeholder }] }],
        });
        expect(result.rowsMissingFromConverted).toEqual([]);
        expect(result.convertedNotInComposition).toEqual([]);
    });

    it('still flags an original value when the Composition row for it is a placeholder', () => {
        const result = crossCheck({
            rows: [{ title: 'Onset Date', value: 'Unknown' }, { title: 'Name', value: 'Diabetes' }],
            converted: { resourceType: 'Condition', code: { text: 'Diabetes' } },
            originals: [{ resourceType: 'Condition', code: { text: 'Diabetes' }, onsetDateTime: '2019-04-02' }],
        });
        expect(result.originalNotInComposition).toEqual([{ path: 'onsetDateTime', value: '2019-04-02' }]);
    });

    it('does not flag a coding code, which no display row can confirm', () => {
        const result = crossCheck({
            rows: [{ title: 'Name', value: 'Diabetes' }],
            converted: { resourceType: 'Condition', code: { coding: [{ code: '44054006', display: 'Diabetes' }] } },
        });
        expect(result.convertedNotInComposition).toEqual([]);
    });

    describe('narrative (text.div)', () => {
        const narrative = (...cells: [string, string][]) => ({
            status: 'generated',
            div: `<div xmlns="http://www.w3.org/1999/xhtml"><table><tbody>${cells
                .map(([title, value]) => `<tr><th>${title}</th><td>${value}</td></tr>`)
                .join('')}</tbody></table></div>`,
        });

        it('treats a row held only in the narrative as kept, not lost', () => {
            const result = crossCheck({
                rows: [{ title: 'Is Chronic', value: 'Yes' }],
                converted: { resourceType: 'Condition', code: { text: 'x' }, text: narrative(['Is Chronic', 'Yes']) },
            });
            expect(result.rowsKeptInNarrative).toEqual([{ title: 'Is Chronic', value: 'Yes' }]);
            expect(result.rowsMissingFromConverted).toEqual([]);
        });

        it('still flags a row missing from both the typed fields and the narrative', () => {
            const result = crossCheck({
                rows: [{ title: 'Severity', value: 'Moderate' }],
                converted: { resourceType: 'Condition', text: narrative(['Condition Name', 'Diabetes']) },
            });
            expect(result.rowsMissingFromConverted).toEqual([{ title: 'Severity', value: 'Moderate' }]);
            expect(result.rowsKeptInNarrative).toEqual([]);
        });

        it('needs the title and the value in the narrative, not just the value', () => {
            const result = crossCheck({
                rows: [{ title: 'Is Chronic', value: 'Yes' }],
                converted: { resourceType: 'Condition', text: narrative(['Reported', 'Yes']) },
            });
            expect(result.rowsMissingFromConverted).toHaveLength(1);
        });

        it('does not let a value run into the next cell, and decodes HTML entities', () => {
            const result = crossCheck({
                rows: [{ title: 'Name', value: 'Cold & flu' }, { title: 'Severity', value: 'Mild' }],
                converted: {
                    resourceType: 'Condition',
                    text: { div: '<div><table><tr><th>Name</th><td>Cold &amp; flu</td></tr><tr><th>Severity</th><td>Mildly</td></tr></table></div>' },
                },
            });
            expect(result.rowsKeptInNarrative).toEqual([{ title: 'Name', value: 'Cold & flu' }]);
            expect(result.rowsMissingFromConverted).toEqual([{ title: 'Severity', value: 'Mild' }]);
        });

        it('keeps a row found in a typed field out of the narrative list', () => {
            const result = crossCheck({
                rows: [{ title: 'Name', value: 'Diabetes' }],
                converted: { resourceType: 'Condition', code: { text: 'Diabetes' }, text: narrative(['Name', 'Diabetes']) },
            });
            expect(result.rowsKeptInNarrative).toEqual([]);
            expect(result.rowsMissingFromConverted).toEqual([]);
        });
    });

    it('reports nothing for the original when none is given', () => {
        expect(crossCheck({ rows, converted: {} }).originalNotInComposition).toEqual([]);
    });
});
