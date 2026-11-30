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

// External boundaries: the FHIR server (BaseApi) and the converter package. Layout chrome and the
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
vi.mock('@icanbwell/fhir-composition-converter', () => ({
    CompositionResourceMapper: class {
        mapComposition(...args: unknown[]) {
            return mapCompositionMock(...args);
        }
    },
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

        await waitFor(() => expect(screen.getByText('section-rows: Name')).toBeInTheDocument());
        expect(screen.getByText('In the Composition')).toBeInTheDocument();
    });

    it('flags a Composition row the converted resource does not contain as a converter suspect', async () => {
        respond({
            status: 200,
            json: { resourceType: 'Condition', id: 'c1', code: { text: 'original' } },
        });

        renderPage();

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

        expect(signals.every((signal) => signal.aborted)).toBe(true);
    });

    it('shows an unreadable original as not compared, not as a mapper error or a diff', async () => {
        respond({
            status: 403,
            json: { resourceType: 'OperationOutcome', issue: [{ code: 'forbidden' }] },
        });

        renderPage();

        await waitFor(() =>
            expect(screen.getByText(/Not compared: unreadable \(no access\)/)).toBeInTheDocument()
        );
        expect(
            screen.getByText(/1 original\(s\) are unreadable with this token/)
        ).toBeInTheDocument();
        expect(screen.queryByText(/Mapper error/)).not.toBeInTheDocument();
        expect(screen.queryByText('code.text')).not.toBeInTheDocument();
    });

    it('shows a re-login banner on 401', async () => {
        respond({ status: 401, json: null });

        renderPage();

        await waitFor(() =>
            expect(
                screen.getByText(/Session expired or not authorized \(401\)/)
            ).toBeInTheDocument()
        );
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
});
