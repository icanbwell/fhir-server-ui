import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ExcelViewerPage from './ExcelViewerPage';

const { viewerMock } = vi.hoisted(() => ({ viewerMock: vi.fn() }));

// Boundary components: the viewer is what fetches; only the URL this page hands it matters here.
vi.mock('../components/SpreadsheetViewer', () => ({
    default: (props: { relativeUrl: string }) => {
        viewerMock(props);
        return <div data-testid="viewer">{props.relativeUrl}</div>;
    },
}));
vi.mock('../components/Header', () => ({ default: () => null }));
vi.mock('../components/Footer', () => ({ default: () => null }));

function renderAt(path: string) {
    return render(
        <MemoryRouter initialEntries={[path]}>
            <Routes>
                <Route path="/excel/4_0_0/:resourceType/:id?/:operation?/*" element={<ExcelViewerPage />} />
            </Routes>
        </MemoryRouter>
    );
}

const dates = (relativeUrl: string) => new URL(relativeUrl, 'https://x.test').searchParams.getAll('date');

describe('ExcelViewerPage AuditEvent date handling', () => {
    beforeEach(() => viewerMock.mockReset());

    it('adds a two-sided default date range when an AuditEvent list has none', async () => {
        renderAt('/excel/4_0_0/AuditEvent?entity=Patient%2Fsynthetic-1');

        const relativeUrl = (await screen.findByTestId('viewer')).textContent as string;
        const [lower, upper] = dates(relativeUrl);
        expect(lower).toMatch(/^ge\d{4}-\d{2}-\d{2}$/);
        expect(upper).toMatch(/^le\d{4}-\d{2}-\d{2}$/);
        expect(new URL(relativeUrl, 'https://x.test').searchParams.get('entity')).toBe('Patient/synthetic-1');
    });

    it('keeps an explicit date range untouched', async () => {
        renderAt('/excel/4_0_0/AuditEvent?date=ge2026-12-01&date=le2026-12-05');

        const relativeUrl = (await screen.findByTestId('viewer')).textContent as string;
        expect(dates(relativeUrl)).toEqual(['ge2026-12-01', 'le2026-12-05']);
    });

    it.each([
        ['another resource type', '/excel/4_0_0/Patient?name=smith'],
        ['a single AuditEvent by id', '/excel/4_0_0/AuditEvent/abc'],
    ])('does not add dates for %s', async (_name, path) => {
        renderAt(path);

        const relativeUrl = (await screen.findByTestId('viewer')).textContent as string;
        expect(dates(relativeUrl)).toEqual([]);
    });
});
