import { describe, expect, it } from 'vitest';
import { mapWithConcurrency, withTimeout } from './abortableRequests';

describe('mapWithConcurrency', () => {
    it('never exceeds the limit and keeps input order', async () => {
        let inFlight = 0;
        let peak = 0;
        const results = await mapWithConcurrency([1, 2, 3, 4, 5, 6], 2, async (n) => {
            inFlight++;
            peak = Math.max(peak, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 5));
            inFlight--;
            return n * 10;
        });
        expect(peak).toBeLessThanOrEqual(2);
        expect(results.map((r) => (r.status === 'fulfilled' ? r.value : null))).toEqual([10, 20, 30, 40, 50, 60]);
    });

    it('isolates a failing item from the rest', async () => {
        const results = await mapWithConcurrency(['a', 'b', 'c'], 3, async (item) => {
            if (item === 'b') {
                throw new Error('boom');
            }
            return item;
        });
        expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    });

    it('handles an empty list', async () => {
        expect(await mapWithConcurrency([], 3, async (x) => x)).toEqual([]);
    });
});


describe('mapWithConcurrency abort', () => {
    it('starts no further work after the signal aborts, and rejects the unstarted slots with AbortError', async () => {
        const controller = new AbortController();
        const started: number[] = [];

        const results = await mapWithConcurrency([1, 2, 3, 4, 5, 6], 2, async (n) => {
            started.push(n);
            if (n === 2) {
                controller.abort();
            }
            return n;
        }, controller.signal);

        // Two workers: items 1 and 2 start before the abort lands; nothing starts after it.
        expect(started).toEqual([1, 2]);
        expect(results.slice(0, 2).map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
        results.slice(2).forEach((result) => {
            expect(result.status).toBe('rejected');
            expect((result as PromiseRejectedResult).reason.name).toBe('AbortError');
        });
    });

    it('runs everything when the signal never aborts', async () => {
        const results = await mapWithConcurrency([1, 2, 3], 2, async (n) => n, new AbortController().signal);
        expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
    });
});


describe('withTimeout', () => {
    it('aborts after the timeout with a TimeoutError', async () => {
        const { signal, dispose } = withTimeout(new AbortController().signal, 15);
        expect(signal.aborted).toBe(false);

        await new Promise((resolve) => setTimeout(resolve, 40));

        expect(signal.aborted).toBe(true);
        expect((signal.reason as DOMException).name).toBe('TimeoutError');
        dispose();
    });

    it('aborts when the parent aborts, with the parent reason', () => {
        const parent = new AbortController();
        const { signal, dispose } = withTimeout(parent.signal, 60_000);

        parent.abort(new DOMException('left the page', 'AbortError'));

        expect(signal.aborted).toBe(true);
        expect((signal.reason as DOMException).name).toBe('AbortError');
        dispose();
    });

    it('starts aborted when the parent is already aborted', () => {
        const parent = new AbortController();
        parent.abort();
        const { signal, dispose } = withTimeout(parent.signal, 60_000);
        expect(signal.aborted).toBe(true);
        dispose();
    });

    it('does not abort after dispose, so a settled request leaves no live timer', async () => {
        const { signal, dispose } = withTimeout(new AbortController().signal, 15);
        dispose();

        await new Promise((resolve) => setTimeout(resolve, 40));

        expect(signal.aborted).toBe(false);
    });
});

