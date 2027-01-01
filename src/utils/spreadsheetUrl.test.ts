import { describe, expect, it } from 'vitest';
import { buildSpreadsheetDownloadUri } from './spreadsheetUrl';

const FHIR_URL = 'https://fhir.example.com';
const FORMAT = 'application/vnd.ms-excel';

describe('buildSpreadsheetDownloadUri', () => {
    it('keeps both bounds of a repeated date parameter (single-bounded AuditEvent date is a 400)', () => {
        const search = '?entity=Patient%2Fabc&date=ge2026-12-30&date=le2027-01-01';

        const uri = buildSpreadsheetDownloadUri({
            relativeUrl: `/4_0_0/AuditEvent${search}`,
            fhirUrl: FHIR_URL,
            format: FORMAT,
            search,
            count: 1000,
        });

        expect(uri.searchParams.getAll('date')).toEqual(['ge2026-12-30', 'le2027-01-01']);
        expect(uri.searchParams.get('entity')).toBe('Patient/abc');
    });

    it('sets _format and _count from the arguments, ignoring any in the page search', () => {
        const uri = buildSpreadsheetDownloadUri({
            relativeUrl: '/4_0_0/Patient',
            fhirUrl: FHIR_URL,
            format: FORMAT,
            search: '?_format=json&_count=5&name=smith',
            count: 2000,
        });

        expect(uri.searchParams.get('_format')).toBe(FORMAT);
        expect(uri.searchParams.getAll('_count')).toEqual(['2000']);
        expect(uri.searchParams.get('name')).toBe('smith');
    });

    it('lets the page search override a same-named param already in relativeUrl without duplicating it', () => {
        const uri = buildSpreadsheetDownloadUri({
            relativeUrl: '/4_0_0/Patient?name=old',
            fhirUrl: FHIR_URL,
            format: FORMAT,
            search: '?name=new',
            count: 1000,
        });

        expect(uri.searchParams.getAll('name')).toEqual(['new']);
    });

    it('returns the relativeUrl params unchanged when the page search is empty', () => {
        const uri = buildSpreadsheetDownloadUri({
            relativeUrl: '/4_0_0/AuditEvent?date=ge2026-12-30&date=le2027-01-01',
            fhirUrl: FHIR_URL,
            format: FORMAT,
            search: '',
            count: 1000,
        });

        expect(uri.searchParams.getAll('date')).toEqual(['ge2026-12-30', 'le2027-01-01']);
    });
});
