import {
  releaseAbortSignal,
  withAbortSignals,
} from "../device/abort-signal.ts";
// Keep each keyed read alive only while at least one caller needs it.
export function shareAccountRead<Query, T>(
  fetch: (query: Query, signal: AbortSignal) => Promise<T>,
  lifetime: AbortSignal,
  keyOf: (query: Query) => string,
) {
  type Request = {
    owner: AbortController;
    result: Promise<T>;
    readers: number;
  };
  const pending = new Map<string, Request>();
  return async (query: Query, signal?: AbortSignal): Promise<T> => {
    const active = signal ? AbortSignal.any([signal, lifetime]) : lifetime;
    active.throwIfAborted();
    const key = keyOf(query);
    let request = pending.get(key);
    if (!request) {
      const owner = new AbortController();
      const result = withAbortSignals(
        [owner.signal, lifetime],
        (requestSignal) => fetch(query, requestSignal),
      ).finally(() => {
        if (pending.get(key)?.owner === owner) pending.delete(key);
      });
      request = { owner, result, readers: 0 };
      pending.set(key, request);
    }
    const shared = request;
    shared.readers++;
    let cancel!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => reject(active.reason);
      active.addEventListener("abort", cancel, { once: true });
      if (active.aborted) cancel();
    });
    try {
      const result = await Promise.race([shared.result, cancelled]);
      active.throwIfAborted();
      return result;
    } finally {
      active.removeEventListener("abort", cancel);
      if (signal) releaseAbortSignal(active);
      shared.readers--;
      if (!shared.readers && pending.get(key) === shared) {
        pending.delete(key);
        shared.owner.abort(active.reason);
      }
    }
  };
}
