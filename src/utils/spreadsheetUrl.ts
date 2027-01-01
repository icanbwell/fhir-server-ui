interface BuildSpreadsheetDownloadUriParams {
    relativeUrl: string;
    fhirUrl: string;
    format: string;
    // The page's current `location.search`; its params override those already in relativeUrl.
    search: string;
    count: number;
}

/**
 * Builds the URL the spreadsheet viewer fetches.
 *
 * Repeated query parameters must survive intact: AuditEvent searches send `date` twice
 * (`date=ge…&date=le…`), and the FHIR server rejects a single-bounded date range with a 400.
 * A per-entry `searchParams.set` would keep only the last value, so each overriding key is
 * cleared once and then re-appended with all of its values.
 */
export const buildSpreadsheetDownloadUri = ({
    relativeUrl,
    fhirUrl,
    format,
    search,
    count,
}: BuildSpreadsheetDownloadUriParams): URL => {
    const uri = new URL(relativeUrl, fhirUrl);
    uri.searchParams.set('_format', format);

    const overrides = new URLSearchParams(search);
    overrides.delete('_format');
    overrides.delete('_count');

    for (const key of new Set(overrides.keys())) {
        uri.searchParams.delete(key);
    }
    for (const [key, value] of overrides.entries()) {
        uri.searchParams.append(key, value);
    }

    uri.searchParams.set('_count', String(count));
    return uri;
};
