import dayjs from 'dayjs';

// The FHIR server rejects an AuditEvent search whose `date` bounds are AUDIT_EVENT_MAX_RANGE_PERIOD
// days or more apart (default 30; strictly "difference >= max" is an error), so the widest
// selectable span is one day less.
export const MAX_AUDIT_EVENT_RANGE_DAYS = 29;
export const DEFAULT_AUDIT_EVENT_RANGE_DAYS = 7;
export const AUDIT_EVENT_PAGE_SIZE = 200;

export interface AuditEventRange {
    start: dayjs.Dayjs;
    end: dayjs.Dayjs;
}

export const getDefaultAuditEventRange = (now: dayjs.Dayjs = dayjs()): AuditEventRange => ({
    start: now.subtract(DEFAULT_AUDIT_EVENT_RANGE_DAYS, 'day').startOf('day'),
    end: now.startOf('day'),
});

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

export const buildAuditEventQueryParameters = ({ start, end }: AuditEventRange): string[] => [
    `date=ge${start.format('YYYY-MM-DD')}`,
    `date=le${end.format('YYYY-MM-DD')}`,
    `_count=${AUDIT_EVENT_PAGE_SIZE}`,
];
