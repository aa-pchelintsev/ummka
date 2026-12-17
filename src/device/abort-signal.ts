const scopes = new WeakMap<
  AbortSignal,
  { release: () => void; signals: AbortSignal[] }
>();

export function releaseAbortSignal(signal: AbortSignal) {
  scopes.get(signal)?.release();
}

// A background task can outlive several withAbortSignals callbacks. Link
// directly to their original owners before those callbacks detach.
export function forkAbortSignal(signal: AbortSignal) {
  if (!scopes.has(signal)) return signal;
  function owners(input: AbortSignal): AbortSignal[] {
    const scope = scopes.get(input);
    return scope ? scope.signals.flatMap(owners) : [input];
  }
  return AbortSignal.any([...new Set(owners(signal))]);
}

export async function withAbortSignals<T>(
  signals: AbortSignal[],
  operation: (active: AbortSignal) => Promise<T>,
): Promise<T> {
  const active = AbortSignal.any(signals);
  try {
    active.throwIfAborted();
    return await operation(active);
  } finally {
    releaseAbortSignal(active);
  }
}

// WKWebView and Android System WebView gained these methods after AbortController.
export function installAbortSignalMethods() {
  if (typeof AbortSignal === "undefined") return;
  if (!AbortSignal.prototype.throwIfAborted) {
    Object.defineProperty(AbortSignal.prototype, "throwIfAborted", {
      configurable: true,
      writable: true,
      value(this: AbortSignal) {
        if (this.aborted)
          throw this.reason ?? new DOMException("Aborted", "AbortError");
      },
    });
  }
  if (!AbortSignal.any) {
    Object.defineProperty(AbortSignal, "any", {
      configurable: true,
      writable: true,
      value(signals: AbortSignal[]) {
        const owner = new AbortController();
        const ended = signals.find((signal) => signal.aborted);
        if (ended) owner.abort(ended.reason);
        else {
          function release() {
            for (const signal of signals)
              signal.removeEventListener("abort", abort);
            scopes.delete(owner.signal);
          }
          function abort(this: AbortSignal) {
            release();
            owner.abort(this.reason);
          }
          scopes.set(owner.signal, { release, signals: [...signals] });
          for (const signal of signals) signal.addEventListener("abort", abort);
        }
        return owner.signal;
      },
    });
  }
}
