import { describe, expect, it } from 'vitest';
import { toOriginalResult } from './originalResult';

const outcome = (code: string) => ({ resourceType: 'OperationOutcome', issue: [{ code }] });

describe('toOriginalResult', () => {
    it.each([
        ['401', 401, null, 'unauthorized'],
        ['403', 403, null, 'unauthorized'],
        ['forbidden outcome', 200, outcome('forbidden'), 'unauthorized'],
        ['404', 404, null, 'not-found'],
        ['410', 410, null, 'not-found'],
        ['not-found outcome', 200, outcome('not-found'), 'not-found'],
        ['500', 500, null, 'failed'],
        ['429', 429, null, 'failed'],
        ['408', 408, null, 'failed'],
        ['no response', undefined, null, 'failed'],
        ['200 outcome', 200, outcome('informational'), 'failed'],
        ['200 other type', 200, { resourceType: 'Observation', id: 'c1' }, 'failed'],
        ['200 without id', 200, { resourceType: 'Condition' }, 'failed'],
    ])('%s → %s', (_name, httpStatus, json, status) => {
        expect(toOriginalResult('Condition/c1', httpStatus, json).status).toBe(status);
    });

    it('keeps the HTTP status of a failed read, never the body', () => {
        expect(toOriginalResult('Condition/c1', 502, { secret: 'x' })).toEqual({
            reference: 'Condition/c1',
            status: 'failed',
            httpStatus: 502,
        });
    });

    it('returns the resource when type and id match', () => {
        const resource = { resourceType: 'Condition', id: 'c1' };
        expect(toOriginalResult('Condition/c1', 200, resource)).toEqual({
            reference: 'Condition/c1',
            status: 'ok',
            resource,
        });
    });

    it('flags a resource read under another id', () => {
        const resource = { resourceType: 'Condition', id: 'other' };
        expect(toOriginalResult('Condition/c1', 200, resource)).toMatchObject({ status: 'ok', idDiffers: true });
    });
});
