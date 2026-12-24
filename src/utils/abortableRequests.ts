// Helpers for the compare page's reads: a per-request timeout tied to the page's abort signal, and a
// bounded-concurrency map. Neither knows anything about Compositions.


// A request signal that aborts when `parent` aborts or after `ms`, whichever is first. Call `dispose` when the
// request settles so the timer and the listener do not outlive it. A timeout reaches `fetch` as a
// 'TimeoutError', which the API layer reports as a failed request rather than rethrowing.
export function withTimeout(parent: AbortSignal, ms: number): { signal: AbortSignal; dispose: () => void } {
    const controller = new AbortController();
    const onParentAbort = (): void => controller.abort(parent.reason);
    if (parent.aborted) {
        controller.abort(parent.reason);
    } else {
        parent.addEventListener('abort', onParentAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), ms);
    const dispose = (): void => {
        clearTimeout(timer);
        parent.removeEventListener('abort', onParentAbort);
    };
    controller.signal.addEventListener('abort', dispose, { once: true });
    return { signal: controller.signal, dispose };
}

// Runs `worker` over `items` with at most `limit` in flight; results keep input order. A worker
// error rejects only its own slot (settled result), never the others. Once `signal` aborts, no further
// item is started: the remaining slots are rejected with an AbortError without calling `worker`, so
// work already queued stops issuing side effects (requests, request-log updates) after the caller left.
export async function mapWithConcurrency<T, R>(
    items: readonly T[],
    limit: number,
    worker: (item: T) => Promise<R>,
    signal?: AbortSignal
): Promise<PromiseSettledResult<R>[]> {
    const results: PromiseSettledResult<R>[] = new Array(items.length);
    let next = 0;
    const run = async (): Promise<void> => {
        while (next < items.length) {
            const index = next++;
            if (signal?.aborted) {
                results[index] = { status: 'rejected', reason: new DOMException('Aborted', 'AbortError') };
                continue;
            }
            try {
                results[index] = { status: 'fulfilled', value: await worker(items[index]) };
            } catch (reason) {
                results[index] = { status: 'rejected', reason };
            }
        }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, run));
    return results;
}
