import dayjs from 'dayjs';

// The FHIR server rejects an AuditEvent search whose `date` bounds are AUDIT_EVENT_MAX_RANGE_PERIOD
// days or more apart (default 30; "difference >= max" is an error). This mirrors that default, so
// it drifts if the server setting is changed.
//
// A date-only `le` bound is read by the server as midnight at the START of that day (UTC), which
// would drop the whole last selected day. The end date is therefore sent as the following day, so
// the bounds sent are one day wider than the selection: the widest selectable span (end - start)
// is two days less than the server limit.
export const MAX_AUDIT_EVENT_RANGE_DAYS = 28;
export const DEFAULT_AUDIT_EVENT_RANGE_DAYS = 7;
export const AUDIT_EVENT_PAGE_SIZE = 200;
export const AUDIT_EVENT_DATE_FORMAT = 'YYYY-MM-DD';

export interface AuditEventRange {
    start: dayjs.Dayjs;
    end: dayjs.Dayjs;
}

// The server reads date-only bounds as UTC days, so "today" is the current UTC date, not the
// browser's local date (they differ for several hours a day).
export const getDefaultAuditEventRange = (now: Date = new Date()): AuditEventRange => {
    const today = dayjs(now.toISOString().slice(0, 10), AUDIT_EVENT_DATE_FORMAT);
    return { start: today.subtract(DEFAULT_AUDIT_EVENT_RANGE_DAYS, 'day'), end: today };
};

/**
 * Returns a user-facing error for an unusable range, or undefined when the range is valid.
 * Compares calendar days, matching how the server evaluates the `date` bounds.
 */
export const validateAuditEventRange = ({ start, end }: {
    start: dayjs.Dayjs | null;
    end: dayjs.Dayjs | null;
}): string | undefined => {
    if (!start || !start.isValid() || !end || !end.isValid()) {
        return 'Select both a start date and an end date.';
    }
    const days = end.startOf('day').diff(start.startOf('day'), 'day');
    if (days < 0) {
        return 'The start date must be on or before the end date.';
    }
    if (days > MAX_AUDIT_EVENT_RANGE_DAYS) {
        return `The range can be at most ${MAX_AUDIT_EVENT_RANGE_DAYS} days.`;
    }
    return undefined;
};

export const buildAuditEventDateParameters = ({ start, end }: AuditEventRange): string[] => [
    `date=ge${start.format(AUDIT_EVENT_DATE_FORMAT)}`,
    `date=le${end.add(1, 'day').format(AUDIT_EVENT_DATE_FORMAT)}`,
];

export const buildAuditEventQueryParameters = (range: AuditEventRange): string[] => [
    ...buildAuditEventDateParameters(range),
    `_count=${AUDIT_EVENT_PAGE_SIZE}`,
];
