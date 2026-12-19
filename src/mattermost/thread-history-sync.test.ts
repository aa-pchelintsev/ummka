import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type {
  LocalPost,
  LocalThreadWindow,
  ThreadWindowQuery,
} from "./local-history.ts";
import {
  accountBackgroundPages,
  accountThreadHistorySync,
} from "./thread-history-sync.ts";
import type { ThreadPageRequest } from "./thread-page.ts";

const address = {
  teamId: "team",
  channelId: "channel",
  rootId: "root",
  collapsedThreads: true,
};
function cursor(n: number) {
  return { id: String(n), createAt: n };
}
function row(n: number) {
  return cursor(n) as LocalPost;
}

test("continues a first window of 60 until all 131 replies are stored, without scrolling", async () => {
  let oldest = 72;
  const read = async ({
    position,
  }: ThreadWindowQuery): Promise<LocalThreadWindow> => ({
    kind: "ready",
    root: row(0),
    replies: [row(position.kind === "latest" ? 131 : oldest)],
    up:
      oldest === 1
        ? { kind: "end" }
        : { kind: "remote", cursor: cursor(oldest) },
    down: { kind: "end" },
  });
  const fetch = vi.fn(async (q: ThreadPageRequest) => {
    if (q.direction === "up") {
      expect(q.cursor).toEqual(cursor(oldest));
      oldest = Math.max(1, oldest - 60);
      return {
        kind: "page" as const,
        next: oldest === 1 ? null : cursor(oldest),
      };
    }
    expect(q.cursor).toEqual(cursor(131));
    return { kind: "page" as const, next: null };
  });
  const sync = accountThreadHistorySync(
    new AbortController().signal,
    read,
    fetch,
  );
  const started = sync.ensure(address, false);
  expect(sync.ensure(address, false)).toBe(started);
  await started;
  expect(oldest).toBe(1);
  expect(fetch.mock.calls.map(([q]) => q.cursor?.createAt)).toEqual([72, 12]);
  await sync.ensure(address);
  expect(fetch.mock.calls.at(-1)?.[0].direction).toBe("down");
  expect(fetch).toHaveBeenCalledTimes(3);
});

test("resuming a visit seeks the saved tail when the older edge is already complete", async () => {
  let tail = 100;
  let started!: () => void;
  const hit = new Promise<void>((resolve) => {
    started = resolve;
  });
  let first = true;
  const calls: number[] = [];
  const worker = accountThreadHistorySync(
    new AbortController().signal,
    async () => ({
      kind: "ready",
      root: row(0),
      replies: [row(tail)],
      up: { kind: "end" },
      down: { kind: "end" },
    }),
    async (q, signal) => {
      calls.push(q.cursor?.createAt ?? 0);
      if (first) {
        first = false;
        started();
        await new Promise<void>((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          }),
        );
      }
      tail = 101;
      return { kind: "page", next: null };
    },
  );
  const firstVisit = worker.ensure(address, true, false, true);
  await hit;
  const [interrupted] = worker.cancel(() => true);
  await expect(firstVisit).rejects.toMatchObject({ name: "AbortError" });
  await worker.ensure(interrupted, true, false, true);
  expect(calls).toEqual([100, 100]);
  expect(tail).toBe(101);
});

test("a growing tail yields to older history and resumes its signed forward cursor", async () => {
  let oldest = 10;
  const calls: string[] = [];
  const worker = accountThreadHistorySync(
    new AbortController().signal,
    async ({ position }) => ({
      kind: "ready",
      root: row(0),
      replies: [row(position.kind === "latest" ? 100 : oldest)],
      up:
        oldest === 1
          ? { kind: "end" }
          : { kind: "remote", cursor: cursor(oldest) },
      down: { kind: "end" },
    }),
    async (q) => {
      const n = q.cursor?.createAt ?? 0;
      calls.push(q.direction + "-" + n);
      if (q.direction === "up") {
        oldest = 1;
        return { kind: "page", next: null };
      }
      return { kind: "page", next: n < 104 ? cursor(n + 1) : null };
    },
  );
  await worker.ensure(address);
  expect(calls).toEqual([
    "down-100",
    "up-10",
    "down-101",
    "down-102",
    "down-103",
    "down-104",
  ]);
});

test("ends work on lost access and rejects a repeated continuation", async () => {
  let denied = false;
  const sync = accountThreadHistorySync(
    new AbortController().signal,
    async () =>
      denied ? { kind: "unavailable", reason: "root" } : { kind: "missing" },
    async () => ({ kind: "page", next: null }),
  );
  await expect(sync.ensure(address)).rejects.toThrow("did not advance");
  denied = true;
  await expect(sync.ensure(address)).resolves.toBeUndefined();
});

test.each([403, 404])(
  "a signed %i ends verification without delaying other followed threads",
  async (status) => {
    const page = vi
      .fn()
      .mockRejectedValueOnce(new ResponseError(new Response(null, { status })))
      .mockResolvedValue({ kind: "page", next: null, updated: 73 });
    const worker = accountThreadHistorySync(
      new AbortController().signal,
      async () => ({ kind: "missing" }),
      page,
    );
    const first = worker.ensure(address, false, true);
    const next = worker.ensure({ ...address, rootId: "another" }, false, true);
    await expect(first).resolves.toBeUndefined();
    await expect(next).resolves.toBeUndefined();
    expect(page).toHaveBeenCalledTimes(2);
  },
);

test("retiring the account cancels a page before another page can start", async () => {
  const owner = new AbortController();
  let notifyStarted = () => {};
  const started = new Promise<void>((resolve) => {
    notifyStarted = resolve;
  });
  const fetchPage = vi.fn(
    async (_query: ThreadPageRequest, signal: AbortSignal) => {
      notifyStarted();
      await new Promise<void>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      );
      return { kind: "page" as const, next: null };
    },
  );
  const sync = accountThreadHistorySync(
    owner.signal,
    async () => ({ kind: "missing" }),
    fetchPage,
  );
  const done = sync.ensure(address);
  await started;
  owner.abort();
  await expect(done).rejects.toMatchObject({ name: "AbortError" });
  expect(fetchPage).toHaveBeenCalledTimes(1);
});

test("unfollowing cancels background work but keeps a fill requested by a visit", async () => {
  const account = new AbortController();
  const sync = accountThreadHistorySync(
    account.signal,
    async () => ({ kind: "unavailable", reason: "root" }),
    vi.fn(),
  );
  const visited = sync.ensure(address, false);
  expect(sync.ensure(address, false, false, true)).toBe(visited);
  const background = sync.ensure({ ...address, rootId: "other" }, false);
  const cancelled = expect(background).rejects.toMatchObject({
    name: "AbortError",
  });
  sync.cancel((_address, fromVisit) => !fromVisit);
  await Promise.all([cancelled, expect(visited).resolves.toBeUndefined()]);
  account.abort();
});

test("a thread-page rate limit pauses other queued fills for Retry-After", async () => {
  vi.useFakeTimers();
  const lifetime = new AbortController();
  try {
    const cancel = vi.fn();
    const limited = new ResponseError(
      new Response(new ReadableStream({ cancel }), {
        status: 429,
        headers: { "retry-after": "120" },
      }),
    );
    const page = vi
      .fn()
      .mockRejectedValueOnce(limited)
      .mockResolvedValue({ kind: "inaccessible" });
    const worker = accountThreadHistorySync(
      lifetime.signal,
      async () => ({ kind: "missing" }),
      page,
    );
    const first = worker.ensure(address);
    const other = worker.ensure({ ...address, rootId: "other" });
    await vi.advanceTimersByTimeAsync(0);
    expect(cancel).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(119999);
    expect(page).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all([first, other]);
    expect(page).toHaveBeenCalledTimes(3);
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});

test("a rate-limited followed verification retries the saved page cursor", async () => {
  vi.useFakeTimers();
  const lifetime = new AbortController();
  try {
    const page = vi
      .fn()
      .mockResolvedValueOnce({ kind: "page", next: cursor(60) })
      .mockRejectedValueOnce(
        new ResponseError(
          new Response(null, {
            status: 429,
            headers: { "retry-after": "120" },
          }),
        ),
      )
      .mockResolvedValueOnce({ kind: "page", next: null });
    const worker = accountThreadHistorySync(
      lifetime.signal,
      async () => ({ kind: "missing" }),
      page,
    );
    const completion = worker.ensure(address, false, true);
    await vi.advanceTimersByTimeAsync(119999);
    expect(page).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await completion;
    expect(page.mock.calls.map(([q]) => q.cursor?.id)).toEqual([
      undefined,
      cursor(60).id,
      cursor(60).id,
    ]);
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});

test.each(["stored end", "older page"] as const)(
  "a full verification joining a held %s starts at the signed head",
  async (stage) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read = vi.fn(async (): Promise<LocalThreadWindow> => {
      if (stage === "stored end") await held;
      return {
        kind: "ready",
        root: row(0),
        replies: [row(61)],
        up:
          stage === "stored end"
            ? { kind: "end" }
            : { kind: "remote", cursor: cursor(61) },
        down: { kind: "end" },
      };
    });
    const fetch = vi.fn(async (q: ThreadPageRequest) => {
      if (q.cursor?.id === "61") await held;
      return { kind: "page" as const, next: q.cursor ? null : cursor(120) };
    });
    const sync = accountThreadHistorySync(
      new AbortController().signal,
      read,
      fetch,
    );
    const started = sync.ensure(address, false);
    if (stage === "older page")
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    expect(sync.ensure(address, false, true)).toBe(started);
    release();
    await started;
    expect(fetch.mock.calls.map(([q]) => q.cursor?.id)).toEqual(
      stage === "stored end" ? [undefined, "120"] : ["61", undefined, "120"],
    );
  },
);

test("an open unfollowed thread survives transient failure and retries its committed cursor", async () => {
  vi.useFakeTimers();
  const lifetime = new AbortController();
  try {
    let edge = 61;
    const fetch = vi.fn(async (q: ThreadPageRequest) => {
      if (fetch.mock.calls.length === 1)
        throw new ResponseError(new Response(null, { status: 503 }));
      expect(q.cursor?.id).toBe("61");
      edge = 0;
      return { kind: "page" as const, next: null };
    });
    const worker = accountThreadHistorySync(
      lifetime.signal,
      async () => ({
        kind: "ready",
        root: row(0),
        replies: [row(edge)],
        up: edge ? { kind: "remote", cursor: cursor(edge) } : { kind: "end" },
        down: { kind: "end" },
      }),
      fetch,
    );
    const completion = worker.ensure(address, false, false, true);
    await vi.advanceTimersByTimeAsync(999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await completion;
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});

test("cold verification shares the background slot across different roots", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fetch = vi.fn(async (q: ThreadPageRequest) => {
    if (q.rootId === address.rootId && !q.cursor) await held;
    return {
      kind: "page" as const,
      next: q.cursor ? null : cursor(60),
      updated: q.cursor ? 999 : q.rootId === address.rootId ? 101 : 202,
    };
  });
  const worker = accountThreadHistorySync(
    new AbortController().signal,
    async () => ({ kind: "missing" }),
    fetch,
  );
  const a = worker.ensure(address, false, true);
  const b = worker.ensure({ ...address, rootId: "second" }, false, true);
  expect(fetch).toHaveBeenCalledOnce();
  release();
  await Promise.all([a, b]);
  expect(fetch.mock.calls.map(([q]) => q.rootId)).toEqual([
    address.rootId,
    "second",
    address.rootId,
    "second",
  ]);
});

test("a second tail refresh during the SQLite read can revisit the same signed cursor", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fetch = vi.fn(async (_query: ThreadPageRequest) => ({
    kind: "page" as const,
    next: null,
  }));
  const worker = accountThreadHistorySync(
    new AbortController().signal,
    async () => {
      await held;
      return {
        kind: "ready",
        root: row(0),
        replies: [row(100)],
        up: { kind: "end" },
        down: { kind: "end" },
      };
    },
    fetch,
  );
  const first = worker.ensure(address);
  expect(worker.ensure(address)).toBe(first);
  release();
  await first;
  expect(fetch.mock.calls.map(([q]) => [q.direction, q.cursor])).toEqual([
    ["down", cursor(100)],
    ["down", cursor(100)],
  ]);
});

test.each([true, false])(
  "a pending tail gets one fresh check after a stale shared page (advances: %s)",
  async (advances) => {
    const fetch = vi.fn(async () => ({ kind: "page" as const, next: null }));
    const worker = accountThreadHistorySync(
      new AbortController().signal,
      async () => ({
        kind: "ready",
        root: row(0),
        replies: [],
        up: { kind: "end" },
        down:
          advances && fetch.mock.calls.length === 2
            ? { kind: "end" }
            : { kind: "pendingTail", cursor: null },
      }),
      fetch,
    );
    const completed = worker.ensure(address);
    if (advances) await completed;
    else await expect(completed).rejects.toThrow("did not advance");
    expect(fetch).toHaveBeenCalledTimes(2);
  },
);

test.each([true, false])(
  "a local continuation at the oldest saved reply still checks the pending far edge (advances: %s)",
  async (advances) => {
    const fetch = vi.fn(async () => ({ kind: "page" as const, next: null }));
    const worker = accountThreadHistorySync(
      new AbortController().signal,
      async ({ position }) => {
        const latest = position.kind === "latest";
        return {
          kind: "ready",
          root: row(0),
          replies: [row(latest ? 3 : 1)],
          up: latest ? { kind: "local", cursor: cursor(3) } : { kind: "end" },
          down: !latest
            ? { kind: "local", cursor: cursor(1) }
            : advances && fetch.mock.calls.length === 2
              ? { kind: "end" }
              : { kind: "pendingTail", cursor: cursor(3) },
        };
      },
      fetch,
    );
    const completed = worker.ensure(address);
    if (advances) await completed;
    else await expect(completed).rejects.toThrow("did not advance");
    expect(fetch.mock.calls).toEqual(
      Array(2).fill([
        expect.objectContaining({ direction: "down", cursor: cursor(3) }),
        expect.any(AbortSignal),
      ]),
    );
  },
);

test("a summary coalesces later changes and never walks the full history", async () => {
  const read = vi.fn(),
    fetch = vi.fn();
  const sync = accountThreadHistorySync(
    new AbortController().signal,
    read,
    fetch,
  );
  const summary = vi.fn(async () => {});
  const first = sync.summary(address, summary);
  expect(sync.summary(address, summary)).toBe(first);
  expect(sync.summary(address, summary)).toBe(first);
  await first;
  expect(summary).toHaveBeenCalledTimes(2);
  expect(read).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test("opening a thread promotes a pending summary, further events cannot demote it", async () => {
  const read = vi.fn(async () => ({ kind: "missing" as const })),
    fetch = vi.fn(async () => ({ kind: "inaccessible" as const }));
  const visit = vi.fn(async () => ({ verify: false }));
  const sync = accountThreadHistorySync(
    new AbortController().signal,
    read,
    fetch,
    visit,
  );
  const summary = vi.fn(async () => {});
  const first = sync.summary(address, summary);
  expect(sync.ensure(address, false, false, true)).toBe(first);
  expect(sync.summary(address, summary)).toBe(first);
  await first;
  expect(summary).toHaveBeenCalledOnce();
  expect(visit).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledOnce();
});

test("cancelling a summary aborts its read without resuming it as a visit", async () => {
  const sync = accountThreadHistorySync(
    new AbortController().signal,
    vi.fn(),
    vi.fn(),
  );
  const summary = vi.fn(
    async (_address: typeof address, _signal: AbortSignal) => {},
  );
  const first = sync.summary(address, summary);
  expect(sync.cancel((a) => a.rootId === address.rootId)).toEqual([]);
  expect(summary.mock.calls[0][1].aborted).toBe(true);
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
});

test("a queued full fill gets the next turn before unrelated summaries", async () => {
  const order: string[] = [];
  const worker = accountThreadHistorySync(
    new AbortController().signal,
    async (q) => {
      order.push(q.rootId);
      return { kind: "unavailable", reason: "root" };
    },
    vi.fn(),
  );
  async function summary(a: typeof address) {
    order.push(a.rootId);
  }
  await Promise.all([
    worker.summary(address, summary),
    worker.summary(
      { ...address, rootId: "other" },
      summary,
      new AbortController().signal,
    ),
    worker.ensure({ ...address, rootId: "full" }),
  ]);
  expect(order).toEqual(["root", "full", "other"]);
});

test.each([true, false])(
  "cancelling capped recovery retires only its exclusive check (shared: %s)",
  async (shared) => {
    const scope = new AbortController();
    const sync = accountThreadHistorySync(
      new AbortController().signal,
      vi.fn(),
      vi.fn(),
    );
    const read = vi.fn(
      async (_address: typeof address, _signal: AbortSignal) => {},
    );
    const capped = sync.summary(address, read, scope.signal);
    const ongoing = shared ? sync.summary(address, read) : undefined;
    scope.abort();
    expect(read.mock.calls[0][1].aborted).toBe(!shared);
    await expect(capped).rejects.toMatchObject({ name: "AbortError" });
    if (ongoing) await ongoing;
    expect(read).toHaveBeenCalledTimes(shared ? 2 : 1);
  },
);

test("a warm opening still refreshes the signed tail after a promoted summary fails", async () => {
  const read = vi.fn(
    async (): Promise<LocalThreadWindow> => ({
      kind: "ready",
      root: row(0),
      replies: [row(1)],
      up: { kind: "end" },
      down: { kind: "end" },
    }),
  );
  const fetch = vi.fn(async () => ({ kind: "inaccessible" as const }));
  const visit = vi.fn(async () => ({ verify: false }));
  const worker = accountThreadHistorySync(
    new AbortController().signal,
    read,
    fetch,
    visit,
  );
  const first = worker.summary(address, async () => {
    throw "history_storage_unavailable";
  });
  const opening = worker.ensure(address, false, false, true);
  await Promise.all([first, opening]);
  expect(visit).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledOnce();
});

test.each([503, 429])(
  "a visit skips only the local retry delay of a failed summary (%s)",
  async (status) => {
    vi.useFakeTimers();
    const lifetime = new AbortController();
    try {
      const visit = vi.fn(async () => ({ verify: false }));
      const worker = accountThreadHistorySync(
        lifetime.signal,
        async () => ({ kind: "missing" }),
        async () => ({ kind: "inaccessible" }),
        visit,
      );
      const first = worker.summary(address, async () => {
        throw new ResponseError(
          new Response(null, { status, headers: { "retry-after": "3" } }),
        );
      });
      await vi.advanceTimersByTimeAsync(0);
      const opening = worker.ensure(address, true, false, true);
      await vi.advanceTimersByTimeAsync(0);
      if (status === 429) {
        await vi.advanceTimersByTimeAsync(2999);
        expect(visit).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
      }
      expect(visit).toHaveBeenCalledOnce();
      await Promise.all([first, opening]);
    } finally {
      lifetime.abort();
      vi.useRealTimers();
    }
  },
);

test("opening a shared conversation under another team takes over its queued summary", async () => {
  const opening = { ...address, teamId: "other" };
  const visit = vi.fn(async () => ({ verify: false }));
  const fetch = vi.fn(async () => ({ kind: "inaccessible" as const }));
  const sync = accountThreadHistorySync(
    new AbortController().signal,
    async () => ({ kind: "missing" }),
    fetch,
    visit,
  );
  const read = vi.fn(async () => {});
  const busy = sync.ensure({ ...address, rootId: "first" });
  const queued = sync.summary(address, read);
  const opened = sync.ensure(opening, true, false, true);
  expect(opened).toBe(queued);
  await Promise.all([busy, opened]);
  expect(read).not.toHaveBeenCalled();
  expect(visit).toHaveBeenCalledWith(opening, expect.any(AbortSignal));
  expect(fetch).toHaveBeenCalledWith(
    expect.objectContaining(opening),
    expect.any(AbortSignal),
  );
});

test("a held original yields to a followed thread continuation and serializes only other quotes", async () => {
  const owner = new AbortController();
  const page = accountBackgroundPages("https://quotes.test", "user");
  const other = accountBackgroundPages("https://quotes.test", "user");
  const calls: string[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let oldest = 3;
  const thread = accountThreadHistorySync(
    owner.signal,
    async () => ({
      kind: "ready",
      root: row(0),
      replies: [row(oldest)],
      up:
        oldest === 1
          ? { kind: "end" }
          : { kind: "remote", cursor: cursor(oldest) },
      down: { kind: "end" },
    }),
    (_query, signal) =>
      page(signal, async () => {
        calls.push(`page ${oldest}`);
        if (oldest === 3) {
          void other.quote(owner.signal, async () => {
            calls.push("original");
            await held;
          });
          void page.quote(owner.signal, async () => {
            calls.push("next original");
          });
        }
        oldest--;
        return {
          kind: "page" as const,
          next: oldest === 1 ? null : cursor(oldest),
        };
      }),
  );
  try {
    const done = thread.ensure(address, false);
    await vi.waitFor(() =>
      expect(calls).toEqual(["page 3", "original", "page 2"]),
    );
    await done;
    release();
    await vi.waitFor(() => expect(calls.at(-1)).toBe("next original"));
  } finally {
    release();
    owner.abort();
  }
});

test("an original saved by a page queued during Retry-After needs no quote GET", async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  try {
    const page = accountBackgroundPages("https://quotes.test", "limited");
    const other = accountBackgroundPages("https://quotes.test", "limited");
    const busy = new ResponseError(
      new Response(null, { status: 429, headers: { "Retry-After": "30" } }),
      "Busy",
    );
    await expect(
      page.concurrent(owner.signal, async () => {
        throw busy;
      }),
    ).rejects.toBe(busy);
    let saved = false;
    const get = vi.fn();
    const quote = other.quote(owner.signal, async () => {
      if (!saved) get();
    });
    await vi.advanceTimersByTimeAsync(1);
    const continuation = page(owner.signal, async () => {
      saved = true;
    });
    await vi.advanceTimersByTimeAsync(29999);
    await Promise.all([continuation, quote]);
    expect(saved).toBe(true);
    expect(get).not.toHaveBeenCalled();
  } finally {
    owner.abort();
    vi.useRealTimers();
  }
});

test("an opening and fresh replies get a turn ahead of archive pages without starving them", async () => {
  const calls: string[] = [];
  const worker = accountThreadHistorySync(
    new AbortController().signal,
    async () => ({
      kind: "ready",
      root: row(0),
      replies: [row(19)],
      up: { kind: "end" },
      down: { kind: "end" },
    }),
    async ({ rootId, direction, cursor }) => {
      calls.push(`${rootId} ${direction} ${cursor?.id ?? "head"}`);
      return { kind: "page", next: null };
    },
  );
  const thread = (rootId: string) => ({ ...address, rootId });
  const archive = ["active", "older", "oldest"].map((id) =>
    worker.ensure(thread(id), false, true),
  );
  const fresh = worker.ensure(thread("updated"));
  expect(worker.ensure(thread("updated"))).toBe(fresh);
  const alsoFresh = worker.ensure(thread("second"), false, true);
  expect(worker.ensure(thread("second"))).toBe(alsoFresh);
  const opening = worker.ensure(thread("opened"), true, false, true);
  await Promise.all([...archive, fresh, alsoFresh, opening]);
  expect(calls).toEqual([
    "active up head",
    "opened down 19",
    "updated down 19",
    "older up head",
    "second up head",
    "oldest up head",
    "second down 19",
  ]);
});

test("a promoted refresh leaves an ordinary turn after the account retry deadline", async () => {
  vi.useFakeTimers();
  const lifetime = new AbortController();
  try {
    const calls: string[] = [];
    const worker = accountThreadHistorySync(
      lifetime.signal,
      async () => ({ kind: "missing" }),
      async ({ rootId }) => {
        calls.push(rootId);
        if (rootId === "fresh" && calls.length === 2)
          throw new ResponseError(
            new Response(null, {
              status: 429,
              headers: { "retry-after": "3" },
            }),
          );
        return { kind: "inaccessible" };
      },
    );
    const active = worker.ensure(address, false, true);
    const archive = worker.ensure(
      { ...address, rootId: "archive" },
      false,
      true,
    );
    const refresh = worker.ensure({ ...address, rootId: "fresh" });
    await vi.advanceTimersByTimeAsync(2999);
    expect(calls).toEqual([address.rootId, "fresh"]);
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all([active, archive, refresh]);
    expect(calls).toEqual([address.rootId, "fresh", "archive", "fresh"]);
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});

test("a superseded visit delta does not take a ready reply refresh turn", async () => {
  const calls: string[] = [];
  const worker = accountThreadHistorySync(
    new AbortController().signal,
    async () => ({ kind: "missing" }),
    async ({ rootId }) => {
      calls.push(rootId);
      return { kind: "inaccessible" };
    },
    async ({ rootId }) => {
      calls.push(`visit ${rootId}`);
      return { verify: false };
    },
  );
  await Promise.all([
    worker.ensure(address, false, true),
    worker.ensure({ ...address, rootId: "previous" }, true, false, true),
    worker.ensure({ ...address, rootId: "fresh" }),
    worker.ensure({ ...address, rootId: "current" }, true, false, true),
  ]);
  expect(calls.slice(0, 3)).toEqual([address.rootId, "visit current", "fresh"]);
  expect(calls).toContain("visit previous");
});
