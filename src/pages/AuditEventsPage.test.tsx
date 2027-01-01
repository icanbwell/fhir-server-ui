import { render, screen, waitFor } from '@testing-library/react';
import { AdapterDayjs } from '@mui/x-date-pickers/AdapterDayjs';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuditEventsPage from './AuditEventsPage';
import EnvironmentContext from '../context/EnvironmentContext';
import UserContext from '../context/UserContext';
import LastRequestContext from '../context/LastRequestContext';
import { ThemeContextProvider } from '../context/ThemeContext';

const { getDataMock, getUrlMock } = vi.hoisted(() => ({ getDataMock: vi.fn(), getUrlMock: vi.fn() }));

// External boundary: the FHIR server. getData is driven per test so it can stream chunks.
vi.mock('../api/fhirApi', () => ({
    default: class {
        getVersion() {
            return Promise.resolve('4.0.0');
        }
        getUrl(args: unknown) {
            return getUrlMock(args);
        }
        getData(...args: unknown[]) {
            return getDataMock(...args);
        }
    },
}));

vi.mock('../components/Header', () => ({ default: () => null }));
vi.mock('../components/Footer', () => ({ default: () => null }));

const testEnvironment = {
    fhirUrl: 'https://fhir.example.test',
    AUTH_PROVIDERS: '',
    FHIR_APP_VERSION: 'test',
    AWS_REGION: '',
    baileyUrl: '',
    baileyModel: '',
    baileyEnabled: false,
    connectionHistoryUrl: '',
    baileyAdminUrl: '',
    accessToCareSearchesUrl: '',
    getFhirServerVersion: () => 'test',
};
const testUser = { userDetails: null, setUserDetails: vi.fn() };
const testLastRequest = { lastRequest: null, recordRequest: vi.fn() };

function renderPage(path: string) {
    return render(
        <LocalizationProvider dateAdapter={AdapterDayjs}>
            <ThemeContextProvider>
                <EnvironmentContext.Provider value={testEnvironment}>
                    <UserContext.Provider value={testUser}>
                        <LastRequestContext.Provider value={testLastRequest}>
                            <MemoryRouter initialEntries={[path]}>
                                <Routes>
                                    <Route path="/audit-events" element={<AuditEventsPage />} />
                                </Routes>
                            </MemoryRouter>
                        </LastRequestContext.Provider>
                    </UserContext.Provider>
                </EnvironmentContext.Provider>
            </ThemeContextProvider>
        </LocalizationProvider>
    );
}

const bundle = {
    resourceType: 'Bundle',
    entry: [
        {
            resource: {
                resourceType: 'AuditEvent',
                id: 'event-1',
                recorded: '2026-12-30T10:00:00.000Z',
                action: 'R',
                outcome: '0',
                agent: [{ altId: 'agent@example.test' }],
                entity: [{ what: { reference: 'Patient/synthetic-1' } }],
                source: { site: '/4_0_0/Patient/synthetic-1' },
            },
        },
    ],
};

describe('AuditEventsPage', () => {
    beforeEach(() => {
        getDataMock.mockReset();
        getUrlMock.mockReset();
        getUrlMock.mockReturnValue(new URL('https://fhir.example.test/4_0_0/AuditEvent'));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('searches the last 7 days by default with a two-sided date range', async () => {
        getDataMock.mockResolvedValue({ status: 200, json: bundle, incomplete: false });

        renderPage('/audit-events');

        await waitFor(() => expect(getUrlMock).toHaveBeenCalled());
        const queryParameters: string[] = getUrlMock.mock.calls[0][0].queryParameters;
        const [lower, upper] = queryParameters.filter((param) => param.startsWith('date='));
        expect(lower).toMatch(/^date=ge\d{4}-\d{2}-\d{2}$/);
        expect(upper).toMatch(/^date=le\d{4}-\d{2}-\d{2}$/);
        const days =
            (Date.parse(upper.slice('date=le'.length)) - Date.parse(lower.slice('date=ge'.length))) / 86_400_000;
        expect(days).toBe(7);
    });

    it('uses the range from the URL', async () => {
        getDataMock.mockResolvedValue({ status: 200, json: bundle, incomplete: false });

        renderPage('/audit-events?start=2026-12-01&end=2026-12-10');

        await waitFor(() => expect(getUrlMock).toHaveBeenCalled());
        expect(getUrlMock.mock.calls[0][0].queryParameters).toEqual(
            expect.arrayContaining(['date=ge2026-12-01', 'date=le2026-12-10'])
        );
    });

    it('renders events parsed from streamed chunks before the response completes', async () => {
        let finish: (value: unknown) => void = () => undefined;
        getDataMock.mockImplementation(
            (_request: unknown, options: { onChunk: (chunk: Uint8Array) => void }) =>
                new Promise((resolve) => {
                    const encoded = new TextEncoder().encode(JSON.stringify(bundle));
                    // deliver the whole body as two chunks, but do not resolve the request yet
                    options.onChunk(encoded.slice(0, 40));
                    options.onChunk(encoded.slice(40));
                    finish = resolve;
                })
        );

        renderPage('/audit-events');

        expect(await screen.findByText('agent@example.test')).toBeInTheDocument();
        expect(screen.getByText('Patient/synthetic-1')).toBeInTheDocument();
        finish({ status: 200, json: bundle, incomplete: false });
    });

    it('shows the server message when the search fails', async () => {
        getDataMock.mockResolvedValue({
            status: 400,
            json: { issue: [{ details: { text: 'date range too wide' } }] },
            incomplete: false,
        });

        renderPage('/audit-events');

        expect(await screen.findByText('date range too wide')).toBeInTheDocument();
    });

    it('does not search and explains when the URL range exceeds the maximum', async () => {
        renderPage('/audit-events?start=2026-01-01&end=2026-12-31');

        expect(await screen.findAllByText(/at most 29 days/)).not.toHaveLength(0);
        expect(getDataMock).not.toHaveBeenCalled();
    });

    it('reports an interrupted stream as possibly incomplete', async () => {
        getDataMock.mockResolvedValue({ status: 200, json: bundle, incomplete: true });

        renderPage('/audit-events');

        expect(await screen.findByText(/may be incomplete/)).toBeInTheDocument();
    });
});
