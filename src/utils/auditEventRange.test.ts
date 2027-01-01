import dayjs from 'dayjs';
import { describe, expect, it } from 'vitest';
import {
    AUDIT_EVENT_PAGE_SIZE,
    buildAuditEventQueryParameters,
    getDefaultAuditEventRange,
    MAX_AUDIT_EVENT_RANGE_DAYS,
    validateAuditEventRange,
} from './auditEventRange';

const day = (value: string) => dayjs(value);

describe('getDefaultAuditEventRange', () => {
    it('spans the last 7 calendar days ending today', () => {
        const { start, end } = getDefaultAuditEventRange(dayjs('2027-01-01T15:30:00'));

        expect(start.format('YYYY-MM-DD')).toBe('2026-12-25');
        expect(end.format('YYYY-MM-DD')).toBe('2027-01-01');
    });
});

describe('validateAuditEventRange', () => {
    it.each([
        ['same day', '2027-01-01', '2027-01-01', undefined],
        ['7 days', '2026-12-25', '2027-01-01', undefined],
        ['the maximum span', '2026-12-04', '2027-01-01', undefined],
        ['one day over the maximum', '2026-12-03', '2027-01-01', `The range can be at most ${MAX_AUDIT_EVENT_RANGE_DAYS} days.`],
        ['end before start', '2027-01-02', '2027-01-01', 'The start date must be on or before the end date.'],
    ])('%s', (_name, start, end, expected) => {
        expect(validateAuditEventRange({ start: day(start), end: day(end) })).toBe(expected);
    });

    it.each([
        ['missing start', null, day('2027-01-01')],
        ['missing end', day('2027-01-01'), null],
        ['invalid start', day('not a date'), day('2027-01-01')],
    ])('rejects %s', (_name, start, end) => {
        expect(validateAuditEventRange({ start, end })).toBe('Select both a start date and an end date.');
    });
});

describe('the widest selectable range', () => {
    it('stays under the server limit of 30 days between the bounds actually sent', () => {
        const start = day('2026-12-04');
        const end = day('2027-01-01');
        expect(validateAuditEventRange({ start, end })).toBeUndefined();

        const [lower, upper] = buildAuditEventQueryParameters({ start, end });
        const sentDays = day(upper.slice('date=le'.length)).diff(day(lower.slice('date=ge'.length)), 'day');
        expect(sentDays).toBeLessThan(30);
    });
});

describe('buildAuditEventQueryParameters', () => {
    it('sends the day after the end date so the whole last day is included, plus a page size', () => {
        expect(buildAuditEventQueryParameters({ start: day('2026-12-25'), end: day('2027-01-01') })).toEqual([
            'date=ge2026-12-25',
            'date=le2027-01-02',
            `_count=${AUDIT_EVENT_PAGE_SIZE}`,
        ]);
    });
});
