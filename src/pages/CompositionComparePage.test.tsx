import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SOURCE_RESOURCE_EXTENSION_URL as SOURCE_URL } from '@icanbwell/fhir-composition-converter';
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

// External boundaries: the FHIR server (BaseApi) and the converter (via its adapter). Layout chrome is
// stubbed. The shared comparison components from the package are NOT mocked: they render for real.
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
vi.mock('../adapters/compositionConverter', () => ({
    convertComposition: (...args: unknown[]) => mapCompositionMock(...args),
}));
vi.mock('../components/Header', () => ({ default: () => null }));
vi.mock('../components/Footer', () => ({ default: () => null }));
vi.mock('../components/CompositionSummary', () => ({ default: () => <div>composition-summary</div> }));

const emptyReport = {
    skippedCompositionTypes: [],
    unmappedResourceTypes: [],
    unknownRows: [],
    unparsedRows: [],
    missingRequired: [],
    defaultedRequired: [],
    mergeIssues: [],
    originalIssues: [],
};

// Synthetic data only.
const composition = {
    resourceType: 'Composition',
    id: 'comp1',
    section: [
        {
            title: 'Conditions',
            entry: [{ reference: 'Condition/c1' }],
            section: [{ title: 'Name', text: { status: 'generated', div: '<div>zebra stripes</div>' } }],
        },
    ],
};
const converted = {
    resourceType: 'Condition',
    id: 'c1',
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
                        <MemoryRouter initialEntries={['/composition-compare/4_0_0/Composition/comp1']}>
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

const response = (json: unknown, status = 200) => ({ status, json, incomplete: false });
const COMPOSITION_URL = '/4_0_0/Composition/comp1';
const withComposition = (body: unknown, originalResponse: (url: string) => unknown) =>
    getDataMock.mockImplementation(({ urlString }: { urlString: string }) =>
        Promise.resolve(urlString === COMPOSITION_URL ? response(body) : originalResponse(urlString))
    );
const respond = (original: { status: number; json: unknown }) =>
    withComposition(composition, () => ({ ...original, incomplete: false }));
const requestedUrls = () => getDataMock.mock.calls.map(([params]) => params.urlString);

describe('CompositionComparePage', () => {
    beforeEach(() => {
        getDataMock.mockReset();
        mapCompositionMock.mockReset();
        mapCompositionMock.mockReturnValue({ resources: [converted], report: emptyReport });
    });

    it('renders the shared comparison for the converted resource and its original', async () => {
        respond({ status: 200, json: { resourceType: 'Condition', id: 'c1', code: { text: 'original' } } });

        const { container } = renderPage();

        await waitFor(() => expect(container.querySelector('.fcc')).not.toBeNull());
        expect(container.textContent).toContain('Condition/c1');
    });

    it('maps the theme onto the --fcc tokens and the color scheme on the wrapper', async () => {
        respond({ status: 200, json: { resourceType: 'Condition', id: 'c1' } });

        const { container } = renderPage();

        await waitFor(() => expect(container.querySelector('.fcc')).not.toBeNull());
        const wrapper = container.querySelector('.fcc')?.parentElement as HTMLElement;
        expect(wrapper.style.getPropertyValue('--fcc-bad')).not.toBe('');
        expect(wrapper.style.getPropertyValue('--fcc-fg')).not.toBe('');
        expect(wrapper.style.colorScheme).toMatch(/^(light|dark)$/);
    });

    it('shows the expected differences (new id) only when the switch is on', async () => {
        // Same content under another id: identical once the expected id difference is hidden.
        mapCompositionMock.mockReturnValue({
            resources: [{ ...converted, id: 'derived-id' }],
            report: emptyReport,
        });
        respond({ status: 200, json: { resourceType: 'Condition', id: 'c1', code: { text: 'converted' } } });

        const { container } = renderPage();
        await waitFor(() => expect(container.querySelector('.fcc')).not.toBeNull());
        const hidden = container.querySelector('.fcc')?.textContent;

        fireEvent.click(screen.getByRole('switch', { name: /Show expected differences/ }));

        await waitFor(() => expect(container.querySelector('.fcc')?.textContent).not.toBe(hidden));
    });

    it('hands the converter the originals that were read', async () => {
        const original = { resourceType: 'Condition', id: 'c1', code: { text: 'original' } };
        respond({ status: 200, json: original });

        renderPage();

        await waitFor(() => expect(mapCompositionMock).toHaveBeenCalled());
        const [passedComposition, passedOriginals] = mapCompositionMock.mock.calls[0];
        expect(passedComposition).toEqual(composition);
        expect(passedOriginals).toEqual([original]);
    });

    it('does not hand the converter an original that could not be read', async () => {
        respond({ status: 403, json: { resourceType: 'OperationOutcome', issue: [{ code: 'forbidden' }] } });

        renderPage();

        await waitFor(() => expect(mapCompositionMock).toHaveBeenCalled());
        expect(mapCompositionMock.mock.calls[0][1]).toEqual([]);
        expect(screen.queryByText(/Could not analyse/)).not.toBeInTheDocument();
    });

    it('never requests a hostile reference', async () => {
        withComposition(
            {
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
            () => response({ resourceType: 'Condition', id: 'c1' })
        );

        renderPage();

        await waitFor(() => expect(mapCompositionMock).toHaveBeenCalled());
        expect(requestedUrls()).toEqual([COMPOSITION_URL, '/4_0_0/Condition/c1']);
    });

    it('reads at most 200 originals', async () => {
        const entries = Array.from({ length: 205 }, (_, index) => ({ reference: `Condition/c${index}` }));
        withComposition({ ...composition, section: [{ title: 'Conditions', entry: entries }] }, () =>
            response({ resourceType: 'Condition', id: 'x' })
        );

        renderPage();

        await waitFor(() => expect(mapCompositionMock).toHaveBeenCalled());
        expect(getDataMock).toHaveBeenCalledTimes(201);
    });

    it('aborts in-flight requests when the page is left', async () => {
        const signals: AbortSignal[] = [];
        getDataMock.mockImplementation(({ urlString, signal }: { urlString: string; signal: AbortSignal }) => {
            signals.push(signal);
            return urlString === COMPOSITION_URL ? Promise.resolve(response(composition)) : new Promise(() => {});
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

    it('aborts with the page’s reason, not a timeout, when the page is left', async () => {
        const reasons: unknown[] = [];
        getDataMock.mockImplementation(({ urlString, signal }: { urlString: string; signal: AbortSignal }) => {
            if (urlString !== COMPOSITION_URL) {
                signal.addEventListener('abort', () => reasons.push(signal.reason));
            }
            return urlString === COMPOSITION_URL ? Promise.resolve(response(composition)) : new Promise(() => {});
        });

        const { unmount } = renderPage();
        await waitFor(() => expect(getDataMock).toHaveBeenCalledTimes(2));
        unmount();

        expect(reasons).toHaveLength(1);
        expect((reasons[0] as DOMException).name).toBe('AbortError');
    });

    it('issues no further request after the page is left, so the request log is not overwritten', async () => {
        const entries = Array.from({ length: 50 }, (_, index) => ({ reference: `Condition/c${index}` }));
        getDataMock.mockImplementation(({ urlString, signal }: { urlString: string; signal: AbortSignal }) =>
            urlString === COMPOSITION_URL
                ? Promise.resolve(response({ ...composition, section: [{ title: 'Conditions', entry: entries }] }))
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

    it('never has more than 5 original reads in flight', async () => {
        const entries = Array.from({ length: 30 }, (_, index) => ({ reference: `Condition/c${index}` }));
        let inFlight = 0;
        let peak = 0;
        getDataMock.mockImplementation(({ urlString }: { urlString: string }) => {
            if (urlString === COMPOSITION_URL) {
                return Promise.resolve(response({ ...composition, section: [{ title: 'Many', entry: entries }] }));
            }
            inFlight++;
            peak = Math.max(peak, inFlight);
            return new Promise((resolve) =>
                setTimeout(() => {
                    inFlight--;
                    resolve(response({ resourceType: 'Condition', id: 'x' }));
                }, 5)
            );
        });

        renderPage();

        await waitFor(() => expect(getDataMock).toHaveBeenCalledTimes(31), { timeout: 3000 });
        expect(peak).toBeLessThanOrEqual(5);
        expect(peak).toBeGreaterThan(1);
    });

    it('issues only GET reads for the Composition and its section entries', async () => {
        respond({ status: 200, json: { resourceType: 'Condition', id: 'c1' } });

        renderPage();

        await waitFor(() => expect(getDataMock).toHaveBeenCalledTimes(2));
        expect(requestedUrls()).toEqual([COMPOSITION_URL, '/4_0_0/Condition/c1']);
    });

    it('passes a mapper exception to the view as an error, separate from fetch problems', async () => {
        respond({ status: 200, json: { resourceType: 'Condition', id: 'c1' } });
        mapCompositionMock.mockImplementation(() => {
            throw new Error('bad composition shape');
        });

        renderPage();

        await waitFor(() => expect(screen.getByText(/Error/)).toBeInTheDocument());
        expect(screen.queryByText(/bad composition shape/)).not.toBeInTheDocument();
        expect(screen.queryByText(/Could not analyse/)).not.toBeInTheDocument();
    });

    it.each(['.', '..'])('makes no request for the dot-only id %s', async (dotId) => {
        render(
            <ThemeContextProvider>
                <EnvironmentContext.Provider value={testEnvironment}>
                    <UserContext.Provider value={testUser}>
                        <LastRequestContext.Provider value={testLastRequest}>
                            <MemoryRouter initialEntries={[`/composition-compare/4_0_0/Composition/${dotId}`]}>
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

        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(getDataMock).not.toHaveBeenCalled();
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
        // The raw Composition stays readable so the failure can be inspected.
        expect(screen.getByText('composition-summary')).toBeInTheDocument();
    });

    describe('error paths', () => {
        it('shows only the error class when loading the Composition throws, never its message', async () => {
            getDataMock.mockRejectedValue(new TypeError('patient-detail-that-must-not-show'));

            renderPage();

            await waitFor(() =>
                expect(screen.getByText('Failed to load the Composition (TypeError).')).toBeInTheDocument()
            );
            expect(screen.queryByText(/patient-detail-that-must-not-show/)).not.toBeInTheDocument();
        });

        it('says so when the response is not a Composition, with the HTTP status', async () => {
            getDataMock.mockResolvedValue(response({ resourceType: 'Patient', id: 'p1' }));

            renderPage();

            await waitFor(() => expect(screen.getByText('Could not load Composition (200).')).toBeInTheDocument());
        });

        it.each([
            ['a server error', () => Promise.resolve(response(null, 500))],
            ['a request that throws', () => Promise.reject(new Error('network down'))],
        ])('treats an original read that fails with %s as failed, not a crash', async (_name, original) => {
            getDataMock.mockImplementation(({ urlString }: { urlString: string }) =>
                urlString === COMPOSITION_URL ? Promise.resolve(response(composition)) : original()
            );

            renderPage();

            await waitFor(() => expect(mapCompositionMock).toHaveBeenCalled());
            expect(mapCompositionMock.mock.calls[0][1]).toEqual([]);
            expect(screen.queryByText(/Failed to load/)).not.toBeInTheDocument();
            expect(screen.queryByText(/Could not analyse/)).not.toBeInTheDocument();
        });
    });
});
