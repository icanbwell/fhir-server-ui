import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CompositionComparePage from './CompositionComparePage';
import { ThemeContextProvider } from '../context/ThemeContext';
import EnvironmentContext from '../context/EnvironmentContext';
import UserContext from '../context/UserContext';
import LastRequestContext from '../context/LastRequestContext';

const { getDataMock, mapCompositionMock } = vi.hoisted(() => ({
    getDataMock: vi.fn(),
    mapCompositionMock: vi.fn(),
}));

// External boundaries: the FHIR server (BaseApi) and the converter (via its adapter). Layout chrome and the
// Composition summary renderer are stubbed because they are not what this page's behavior is about.
vi.mock('../api/baseApi', () => ({
    default: class {
        getData(...args: unknown[]) {
            return getDataMock(...args);
        }
    },
}));
// EnvironmentContext calls FhirApi.getVersion() at import time.
vi.mock('../api/fhirApi', () => ({
    default: class {
        getVersion() {
            return Promise.resolve('4.0.0');
        }
    },
}));
// The page reaches the converter only through the adapter, so that is the boundary mocked here.
vi.mock('../adapters/compositionConverter', () => ({
    convertComposition: (...args: unknown[]) => mapCompositionMock(...args),
}));
vi.mock('../components/Header', () => ({ default: () => null }));
vi.mock('../components/Footer', () => ({ default: () => null }));
vi.mock('../components/CompositionSummary', () => ({
    default: () => <div>composition-summary</div>,
    SectionGroup: ({ sections }: { sections?: { title: string }[] }) => (
        <div>section-rows: {(sections ?? []).map((section) => section.title).join(',')}</div>
    ),
}));

const SOURCE_URL =
    'https://fhir.icanbwell.com/4_0_0/StructureDefinition/composition-source-resource';
const emptyReport = {
    skippedCompositionTypes: [],
    unmappedResourceTypes: [],
    unknownRows: [],
    unparsedRows: [],
    missingRequired: [],
    defaultedRequired: [],
    mergeIssues: [],
};

// Synthetic data only.
const composition = {
    resourceType: 'Composition',
    id: 'comp1',
    section: [
        {
            title: 'Conditions',
            entry: [{ reference: 'Condition/c1' }],
            section: [
                {
                    title: 'Name',
                    text: { status: 'generated', div: '<div>zebra stripes</div>' },
                },
            ],
        },
    ],
};
const converted = {
    resourceType: 'Condition',
    id: 'conv1',
    code: { text: 'converted' },
    extension: [{ url: SOURCE_URL, valueReference: { reference: 'Condition/c1' } }],
};

const testEnvironment = { fhirUrl: 'https://fhir.example.test' } as never;
const testUser = { userDetails: null, setUserDetails: vi.fn() };
const testLastRequest = { lastRequest: null, recordRequest: vi.fn() };

function renderPage() {
    return render(
        <ThemeContextProvider>
            <EnvironmentContext.Provider value={testEnvironment}>
                <UserContext.Provider value={testUser}>
                    <LastRequestContext.Provider value={testLastRequest}>
                        <MemoryRouter
                            initialEntries={['/composition-compare/4_0_0/Composition/comp1']}
                        >
                            <Routes>
                                <Route
                                    path="/composition-compare/4_0_0/Composition/:id"
                                    element={<CompositionComparePage />}
                                />
                            </Routes>
                        </MemoryRouter>
                    </LastRequestContext.Provider>
                </UserContext.Provider>
            </EnvironmentContext.Provider>
        </ThemeContextProvider>
    );
}

const respond = (originalResponse: { status: number; json: unknown }) =>
    getDataMock.mockImplementation(({ urlString }: { urlString: string }) =>
        Promise.resolve(
            urlString === '/4_0_0/Composition/comp1'
                ? { status: 200, json: composition, incomplete: false }
                : { ...originalResponse, incomplete: false }
        )
    );

// Every card starts collapsed; open one by clicking its summary row.
const openCard = async (title: string): Promise<boolean> => fireEvent.click(await screen.findByText(title));

describe('CompositionComparePage', () => {
    beforeEach(() => {
        getDataMock.mockReset();
        mapCompositionMock.mockReset();
        mapCompositionMock.mockReturnValue({ resources: [converted], report: emptyReport });
    });

    it('diffs a converted resource against its readable original', async () => {
        respond({
            status: 200,
            json: { resourceType: 'Condition', id: 'c1', code: { text: 'original' } },
        });

        renderPage();
        // A card with differences is still collapsed until opened.
        await screen.findByText('Condition/conv1');
        expect(screen.queryByText('code.text')).not.toBeInTheDocument();
        await openCard('Condition/conv1');

        await waitFor(() => expect(screen.getByText('code.text')).toBeInTheDocument());
        expect(screen.getAllByText('"converted"').length).toBeGreaterThan(0);
        expect(screen.getAllByText('"original"').length).toBeGreaterThan(0);
    });

    it('shows the Composition section that feeds a resource between the original and the converted resource', async () => {
        respond({
            status: 200,
            json: { resourceType: 'Condition', id: 'c1', code: { text: 'original' } },
        });

        renderPage();
        await openCard('Condition/conv1');

        await waitFor(() => expect(screen.getByText('section-rows: Name')).toBeInTheDocument());
        expect(screen.getByText('In the Composition')).toBeInTheDocument();
    });

    it('flags a Composition row the converted resource does not contain as a converter suspect', async () => {
        respond({
            status: 200,
            json: { resourceType: 'Condition', id: 'c1', code: { text: 'original' } },
        });

        renderPage();
        await openCard('Condition/conv1');

        await waitFor(() => expect(screen.getByText('Name: zebra stripes')).toBeInTheDocument());
        expect(screen.getByText('Composition says it, converted does not')).toBeInTheDocument();
        expect(screen.getAllByText(/converter suspect/).length).toBeGreaterThan(0);
    });

    it('lists a row held only in the converted narrative as kept, not as a converter suspect', async () => {
        respond({ status: 200, json: { resourceType: 'Condition', id: 'c1', code: { text: 'converted' } } });
        mapCompositionMock.mockReturnValue({
            resources: [
                {
                    ...converted,
                    text: {
                        status: 'generated',
                        div: '<div xmlns="http://www.w3.org/1999/xhtml"><table><tr><th>Name</th><td>zebra stripes</td></tr></table></div>',
                    },
                },
            ],
            report: emptyReport,
        });

        renderPage();

        // A clean-matching card starts collapsed and mounts its details only when opened.
        const card = await screen.findByText('Condition/conv1');
        expect(screen.queryByText('Kept in the narrative only')).not.toBeInTheDocument();
        fireEvent.click(card);
        await waitFor(() => expect(screen.getByText('Kept in the narrative only')).toBeInTheDocument());
        expect(screen.getByText('Name: zebra stripes')).toBeInTheDocument();
        expect(screen.getByText('0 with converter suspects')).toBeInTheDocument();
        expect(screen.queryByText(/converter suspect\(s\)/)).not.toBeInTheDocument();
    });

    it('never requests a hostile reference and says how many were skipped', async () => {
        getDataMock.mockImplementation(({ urlString }: { urlString: string }) =>
            Promise.resolve(
                urlString === '/4_0_0/Composition/comp1'
                    ? {
                          status: 200,
                          json: {
                              ...composition,
                              section: [
                                  {
                                      title: 'Conditions',
                                      entry: [
                                          { reference: 'Condition/c1' },
                                          { reference: 'Patient/$everything' },
                                          { reference: 'Group/$export' },
                                          { reference: 'Condition/..' },
                                      ],
                                  },
                              ],
                          },
                          incomplete: false,
                      }
                    : { status: 200, json: { resourceType: 'Condition', id: 'c1' }, incomplete: false }
            )
        );

        renderPage();

        await waitFor(() => expect(screen.getByText(/3 section reference\(s\) were not fetched/)).toBeInTheDocument());
        expect(getDataMock.mock.calls.map(([params]) => params.urlString)).toEqual([
            '/4_0_0/Composition/comp1',
            '/4_0_0/Condition/c1',
        ]);
    });

    it('loads only the first 200 originals and marks the rest not loaded', async () => {
        const entries = Array.from({ length: 205 }, (_, index) => ({ reference: `Condition/c${index}` }));
        getDataMock.mockImplementation(({ urlString }: { urlString: string }) =>
            Promise.resolve(
                urlString === '/4_0_0/Composition/comp1'
                    ? { status: 200, json: { ...composition, section: [{ title: 'Conditions', entry: entries }] }, incomplete: false }
                    : { status: 200, json: { resourceType: 'Condition', id: 'x' }, incomplete: false }
            )
        );

        renderPage();

        await waitFor(() => expect(screen.getByText(/only the first 200 were loaded/)).toBeInTheDocument());
        expect(screen.getByText(/The other 5 are shown as not loaded/)).toBeInTheDocument();
        expect(getDataMock).toHaveBeenCalledTimes(201);
    });

    it('aborts in-flight requests when the page is left', async () => {
        const signals: AbortSignal[] = [];
        getDataMock.mockImplementation(({ urlString, signal }: { urlString: string; signal: AbortSignal }) => {
            signals.push(signal);
            return urlString === '/4_0_0/Composition/comp1'
                ? Promise.resolve({ status: 200, json: composition, incomplete: false })
                : new Promise(() => {});
        });

        const { unmount } = renderPage();
        await waitFor(() => expect(signals.length).toBeGreaterThan(1));
        expect(signals.every((signal) => !signal.aborted)).toBe(true);

        unmount();

        // The Composition request had already finished, so it has detached from the page's signal; every
        // original read still in flight is aborted.
        const inFlight = signals.slice(1);
        expect(inFlight.length).toBeGreaterThan(0);
        expect(inFlight.every((signal) => signal.aborted)).toBe(true);
    });

    it('gives each request a signal that also aborts on its own timeout', async () => {
        const reasons: unknown[] = [];
        getDataMock.mockImplementation(({ urlString, signal }: { urlString: string; signal: AbortSignal }) => {
            if (urlString !== '/4_0_0/Composition/comp1') {
                signal.addEventListener('abort', () => reasons.push(signal.reason));
            }
            return urlString === '/4_0_0/Composition/comp1'
                ? Promise.resolve({ status: 200, json: composition, incomplete: false })
                : new Promise(() => {});
        });

        const { unmount } = renderPage();
        await waitFor(() => expect(getDataMock).toHaveBeenCalledTimes(2));
        unmount();

        // Leaving the page aborts with the page's reason (an AbortError), not a timeout.
        expect(reasons).toHaveLength(1);
        expect((reasons[0] as DOMException).name).toBe('AbortError');
    });

    it('issues no further request after the page is left, so the request log is not overwritten', async () => {
        const entries = Array.from({ length: 50 }, (_, index) => ({ reference: `Condition/c${index}` }));
        getDataMock.mockImplementation(({ urlString, signal }: { urlString: string; signal: AbortSignal }) =>
            urlString === '/4_0_0/Composition/comp1'
                ? Promise.resolve({
                      status: 200,
                      json: { ...composition, section: [{ title: 'Conditions', entry: entries }] },
                      incomplete: false,
                  })
                : new Promise((_resolve, reject) => {
                      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
                  })
        );

        const { unmount } = renderPage();
        // The composition plus the first five originals are in flight (concurrency 5).
        await waitFor(() => expect(getDataMock).toHaveBeenCalledTimes(6));

        unmount();
        await new Promise((resolve) => setTimeout(resolve, 20));

        expect(getDataMock).toHaveBeenCalledTimes(6);
    });

    it('shows an unreadable original as not compared, not as a mapper error or a diff', async () => {
        respond({
            status: 403,
            json: { resourceType: 'OperationOutcome', issue: [{ code: 'forbidden' }] },
        });

        renderPage();
        await openCard('Condition/conv1');

        await waitFor(() =>
            expect(screen.getByText(/Not compared: unreadable \(no access\)/)).toBeInTheDocument()
        );
        expect(
            screen.getByText(/1 original\(s\) are unreadable with this token/)
        ).toBeInTheDocument();
        expect(screen.queryByText(/Mapper error/)).not.toBeInTheDocument();
        expect(screen.queryByText('code.text')).not.toBeInTheDocument();
    });

    it('reports a mapper exception as a mapper error, separate from fetch problems', async () => {
        respond({ status: 200, json: { resourceType: 'Condition', id: 'c1' } });
        mapCompositionMock.mockImplementation(() => {
            throw new Error('bad composition shape');
        });

        renderPage();

        await waitFor(() =>
            expect(screen.getByText(/Mapper error: bad composition shape/)).toBeInTheDocument()
        );
    });

    it('issues only GET reads for the Composition and its section entries', async () => {
        respond({ status: 200, json: { resourceType: 'Condition', id: 'c1' } });

        renderPage();

        await waitFor(() => expect(getDataMock).toHaveBeenCalledTimes(2));
        expect(getDataMock.mock.calls.map(([params]) => params.urlString)).toEqual([
            '/4_0_0/Composition/comp1',
            '/4_0_0/Condition/c1',
        ]);
    });
    describe('error paths and boundaries', () => {
        const compositionResponse = (json: unknown, status = 200) => ({ status, json, incomplete: false });

        it('shows only the error class when loading the Composition throws, never its message', async () => {
            getDataMock.mockRejectedValue(new TypeError('patient-detail-that-must-not-show'));

            renderPage();

            await waitFor(() =>
                expect(screen.getByText('Failed to load the Composition (TypeError).')).toBeInTheDocument()
            );
            expect(screen.queryByText(/patient-detail-that-must-not-show/)).not.toBeInTheDocument();
        });

        it('says so when the response is not a Composition, with the HTTP status', async () => {
            getDataMock.mockResolvedValue(compositionResponse({ resourceType: 'Patient', id: 'p1' }));

            renderPage();

            await waitFor(() => expect(screen.getByText('Could not load Composition (200).')).toBeInTheDocument());
        });

        it('shows the HTTP status for an original that fails with a server error, as not compared', async () => {
            respond({ status: 500, json: null });

            renderPage();

            await waitFor(() => expect(screen.getAllByText(/fetch failed \(HTTP 500\)/).length).toBeGreaterThan(0));
            expect(screen.queryByText(/Mapper error/)).not.toBeInTheDocument();
        });

        it('treats an original whose request throws as failed, not as a crash', async () => {
            getDataMock.mockImplementation(({ urlString }: { urlString: string }) =>
                urlString === '/4_0_0/Composition/comp1'
                    ? Promise.resolve(compositionResponse(composition))
                    : Promise.reject(new Error('network down'))
            );

            renderPage();

            await waitFor(() => expect(screen.getAllByText(/Condition\/c1 — fetch failed/).length).toBeGreaterThan(0));
        });

        it('hides expected differences by default and shows them when asked', async () => {
            // The Composition row ("zebra stripes") is also in the converted resource, so this card has no converter
            // suspects. Only the new id and source link differ, and those are expected.
            respond({ status: 200, json: { resourceType: 'Condition', id: 'c1', code: { text: 'zebra stripes' } } });
            mapCompositionMock.mockReturnValue({
                resources: [{ ...converted, code: { text: 'zebra stripes' } }],
                report: emptyReport,
            });

            renderPage();
            await openCard('Condition/conv1');

            await waitFor(() => expect(screen.getByText('matches original')).toBeInTheDocument());
            expect(screen.queryByText('Field differences (original vs converted)')).not.toBeInTheDocument();

            fireEvent.click(screen.getByRole('switch', { name: /show expected differences/i }));

            await waitFor(() => expect(screen.getByText('3 difference(s)')).toBeInTheDocument());
            expect(screen.getByText('Field differences (original vs converted)')).toBeInTheDocument();
            expect(screen.queryByText('matches original')).not.toBeInTheDocument();
        });

        it('starts every mapper-report section and every card collapsed, including a clean card', async () => {
            respond({ status: 200, json: { resourceType: 'Condition', id: 'c1', code: { text: 'zebra stripes' } } });
            mapCompositionMock.mockReturnValue({
                resources: [{ ...converted, code: { text: 'zebra stripes' } }],
                report: { ...emptyReport, unknownRows: ['Unknown row'] },
            });

            renderPage();

            // A mapper section with items is enabled but still collapsed.
            const section = await screen.findByRole('button', { name: /Unknown rows/ });
            expect(section).toHaveAttribute('aria-expanded', 'false');
            // A card with no differences is collapsed too.
            const card = await screen.findByRole('button', { name: /Condition\/conv1/ });
            expect(card).toHaveAttribute('aria-expanded', 'false');
        });

        it('keeps a card open when the expected-differences switch is flipped', async () => {
            respond({ status: 200, json: { resourceType: 'Condition', id: 'c1', code: { text: 'zebra stripes' } } });
            mapCompositionMock.mockReturnValue({
                resources: [{ ...converted, code: { text: 'zebra stripes' } }],
                report: emptyReport,
            });

            renderPage();
            await openCard('Condition/conv1');
            await waitFor(() => expect(screen.getByText('In the Composition')).toBeInTheDocument());

            fireEvent.click(screen.getByRole('switch', { name: /show expected differences/i }));

            await waitFor(() => expect(screen.getByText('3 difference(s)')).toBeInTheDocument());
            expect(screen.getByText('In the Composition')).toBeInTheDocument();
        });

        it('lists a resource with differences before one that matches', async () => {
            const twoSections = {
                ...composition,
                section: [
                    { title: 'A', entry: [{ reference: 'Condition/c1' }] },
                    { title: 'B', entry: [{ reference: 'Condition/c2' }] },
                ],
            };
            const link = (reference: string) => [{ url: SOURCE_URL, valueReference: { reference } }];
            getDataMock.mockImplementation(({ urlString }: { urlString: string }) =>
                Promise.resolve(
                    urlString === '/4_0_0/Composition/comp1'
                        ? compositionResponse(twoSections)
                        : compositionResponse({
                              resourceType: 'Condition',
                              code: { text: urlString.endsWith('c1') ? 'same' : 'original' },
                          })
                )
            );
            mapCompositionMock.mockReturnValue({
                resources: [
                    { resourceType: 'Condition', id: 'clean', code: { text: 'same' }, extension: link('Condition/c1') },
                    { resourceType: 'Condition', id: 'bad', code: { text: 'changed' }, extension: link('Condition/c2') },
                ],
                report: emptyReport,
            });

            renderPage();

            const bad = await screen.findByText('Condition/bad');
            const clean = await screen.findByText('Condition/clean');
            expect(bad.compareDocumentPosition(clean) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        });

        it('compares an Observation that keeps a real derivedFrom link instead of calling it not compared', async () => {
            getDataMock.mockImplementation(({ urlString }: { urlString: string }) =>
                Promise.resolve(
                    urlString === '/4_0_0/Composition/comp1'
                        ? compositionResponse({ ...composition, section: [{ title: 'Obs', entry: [{ reference: 'Observation/o1' }] }] })
                        : compositionResponse({
                              resourceType: 'Observation',
                              id: 'o1',
                              status: 'final',
                              derivedFrom: [{ reference: 'Observation/parent' }],
                          })
                )
            );
            mapCompositionMock.mockReturnValue({
                resources: [
                    {
                        resourceType: 'Observation',
                        id: 'conv',
                        status: 'final',
                        derivedFrom: [{ reference: 'Observation/parent' }, { reference: 'Observation/o1' }],
                    },
                ],
                report: emptyReport,
            });

            renderPage();

            await waitFor(() => expect(screen.getByText('matches original')).toBeInTheDocument());
            // The per-card verdict reads 'not compared: <reason>'; the summary count ('0 not compared') is separate.
            expect(screen.queryByText(/not compared:/)).not.toBeInTheDocument();
            expect(screen.getByText('0 not compared')).toBeInTheDocument();
        });

        it('names the references it did not fetch, not only how many', async () => {
            getDataMock.mockImplementation(({ urlString }: { urlString: string }) =>
                Promise.resolve(
                    urlString === '/4_0_0/Composition/comp1'
                        ? compositionResponse({
                              ...composition,
                              section: [
                                  {
                                      title: 'Mixed',
                                      entry: [
                                          { reference: 'Condition/c1' },
                                          { reference: 'Binary/big-attachment' },
                                          { reference: 'Condition/c1/_history/2' },
                                      ],
                                  },
                              ],
                          })
                        : compositionResponse({ resourceType: 'Condition', id: 'c1' })
                )
            );

            renderPage();

            await waitFor(() => expect(screen.getByText(/2 section reference\(s\) were not fetched/)).toBeInTheDocument());
            expect(screen.getByText(/Binary\/big-attachment, Condition\/c1\/_history\/2/)).toBeInTheDocument();
            // Nothing outside plain, supported Type/id is requested.
            expect(getDataMock.mock.calls.map(([params]) => params.urlString)).toEqual([
                '/4_0_0/Composition/comp1',
                '/4_0_0/Condition/c1',
            ]);
        });

        it('does not compare a merged resource when one of its sources was not fetched', async () => {
            getDataMock.mockImplementation(({ urlString }: { urlString: string }) =>
                Promise.resolve(
                    urlString === '/4_0_0/Composition/comp1'
                        ? compositionResponse({
                              ...composition,
                              section: [{ title: 'Merged', entry: [{ reference: 'Condition/c1' }, { reference: 'Binary/b1' }] }],
                          })
                        : compositionResponse({ resourceType: 'Condition', id: 'c1', code: { text: 'something else' } })
                )
            );
            mapCompositionMock.mockReturnValue({
                resources: [
                    {
                        resourceType: 'Condition',
                        id: 'merged',
                        code: { text: 'converted' },
                        extension: [
                            { url: SOURCE_URL, valueReference: { reference: 'Condition/c1' } },
                            { url: SOURCE_URL, valueReference: { reference: 'Binary/b1' } },
                        ],
                    },
                ],
                report: emptyReport,
            });

            renderPage();

            await waitFor(() => expect(screen.getAllByText(/1 source reference\(s\) were not fetched/).length).toBeGreaterThan(0));
            expect(screen.queryByText(/difference\(s\)/)).not.toBeInTheDocument();
        });

        it('says so when the converter produced no resources, and why', async () => {
            respond({ status: 200, json: { resourceType: 'Condition', id: 'c1' } });
            mapCompositionMock.mockReturnValue({
                resources: [],
                report: { ...emptyReport, skippedCompositionTypes: ['no-such-summary-type'] },
            });

            renderPage();

            await waitFor(() => expect(screen.getByText(/The converter produced no resources/)).toBeInTheDocument());
            expect(screen.getByText(/skipped Composition type\(s\): no-such-summary-type/)).toBeInTheDocument();
        });

        it('shows its own error instead of crashing when the data cannot be analysed', async () => {
            respond({ status: 200, json: { resourceType: 'Condition', id: 'c1' } });
            mapCompositionMock.mockReturnValue({
                resources: [
                    {
                        get resourceType(): string {
                            throw new RangeError('malformed resource with patient-detail');
                        },
                    },
                ],
                report: emptyReport,
            });

            renderPage();

            await waitFor(() => expect(screen.getByText(/Could not analyse this Composition \(RangeError\)/)).toBeInTheDocument());
            expect(screen.queryByText(/patient-detail/)).not.toBeInTheDocument();
        });

        it('never has more than 5 original reads in flight', async () => {
            const entries = Array.from({ length: 30 }, (_, index) => ({ reference: `Condition/c${index}` }));
            let inFlight = 0;
            let peak = 0;
            getDataMock.mockImplementation(({ urlString }: { urlString: string }) => {
                if (urlString === '/4_0_0/Composition/comp1') {
                    return Promise.resolve(compositionResponse({ ...composition, section: [{ title: 'Many', entry: entries }] }));
                }
                inFlight++;
                peak = Math.max(peak, inFlight);
                return new Promise((resolve) =>
                    setTimeout(() => {
                        inFlight--;
                        resolve(compositionResponse({ resourceType: 'Condition', id: 'x' }));
                    }, 5)
                );
            });

            renderPage();

            await waitFor(() => expect(getDataMock).toHaveBeenCalledTimes(31), { timeout: 3000 });
            expect(peak).toBeLessThanOrEqual(5);
            expect(peak).toBeGreaterThan(1);
        });
    });
});
