import type { OriginalResult } from '@icanbwell/fhir-composition-converter/compare';

const OUTCOME_CODES_UNAUTHORIZED = new Set(['forbidden', 'security', 'login', 'suppressed']);
const OUTCOME_CODES_NOT_FOUND = new Set(['not-found', 'deleted']);

/**
 * Turns the response to reading one `Type/id` into the package's `OriginalResult`, so an original this
 * token cannot read is never mistaken for a converter fault. A 200 that is an OperationOutcome or another
 * resource type is `failed`; the right type under another id is kept and flagged `idDiffers`.
 * Only the HTTP status is kept for a failed read, never the body.
 * @param reference the plain `Type/id` that was read
 * @param httpStatus status of the response, or undefined when the request never completed
 * @param json parsed response body, or null/undefined when it was empty or not JSON
 */
export function toOriginalResult(
    reference: string,
    httpStatus: number | undefined,
    json: unknown
): OriginalResult {
    const body = json as Record<string, any> | null | undefined;
    const isOutcome = body?.resourceType === 'OperationOutcome';
    const codes: unknown[] = isOutcome
        ? (Array.isArray(body?.issue) ? body.issue : []).map((issue: { code?: unknown } | null) => issue?.code)
        : [];
    const failure = (status: OriginalResult['status']): OriginalResult => ({
        reference,
        status,
        ...(httpStatus ? { httpStatus } : {}),
    });

    if (httpStatus === 401 || httpStatus === 403 || codes.some((c) => OUTCOME_CODES_UNAUTHORIZED.has(c as string))) {
        return failure('unauthorized');
    }
    if (httpStatus === 404 || httpStatus === 410 || codes.some((c) => OUTCOME_CODES_NOT_FOUND.has(c as string))) {
        return failure('not-found');
    }
    const [type, id] = reference.split('/');
    const isResource =
        httpStatus !== undefined &&
        httpStatus >= 200 &&
        httpStatus < 300 &&
        body?.resourceType === type &&
        typeof body.id === 'string' &&
        body.id !== '';
    if (!isResource) {
        return failure('failed');
    }
    return body.id === id
        ? { reference, status: 'ok', resource: body }
        : { reference, status: 'ok', idDiffers: true, resource: body };
}
