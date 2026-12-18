import { afterEach, expect, test, vi } from "vitest";
import { installAbortSignalMethods } from "../device/abort-signal.ts";
import { accountEventConnections } from "./account-event-connections.ts";
import { accountProfilesFor } from "./account-profile-observations.ts";
import { applyPostEventHistory } from "./channel-post-event-history.ts";
import { channelProfile } from "./channel-profiles.ts";
import {
  getCurrentAccountId,
  openAccountRestConnection,
} from "./native-rest.ts";
import { takePersonalActions } from "./personal-card-actions.ts";

vi.mock("./native-rest.ts", () => ({
  getCurrentAccountId: vi.fn(),
  openAccountRestConnection: vi.fn(),
}));
afterEach(() => vi.resetAllMocks());
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;
test("the active view and background server each have one reader until sign-out or shutdown", async () => {
  const events = new Map<string, Parameters<Account["observeChannelEvents"]>>();
  const stops = new Map<string, ReturnType<typeof vi.fn>>();
  vi.mocked(getCurrentAccountId).mockResolvedValue("recipient");
  vi.mocked(openAccountRestConnection).mockImplementation(async (server) => {
    const owner = new AbortController();
    const close = vi.fn(async () => owner.abort());
    stops.set(server, close);
    return {
      refreshWorkspaceServerPolicy: async () => true,
      lifetime: owner.signal,
      close,
      observeChannelEvents: (
        ...args: Parameters<Account["observeChannelEvents"]>
      ) => {
        events.set(server, args);
        return new Promise<void>((resolve) =>
          args[1].addEventListener("abort", () => resolve(), { once: true }),
        );
      },
    } as unknown as Account;
  });
  const listener = { opened: vi.fn(), notice: vi.fn(), closed: vi.fn() };
  const pool = accountEventConnections(listener);
  pool.reconcile(["north", "south"], "north");
  const north = await pool.acquire("north", "recipient");
  const owner = new AbortController();
  const view = vi.fn(async () => {});
  const observing = north.observeChannelEvents(view, owner.signal);
  await vi.waitFor(() => expect(events.size).toBe(2));
  await events.get("south")?.[0](
    { kind: "reconcile" },
    new AbortController().signal,
  );
  expect(listener.notice.mock.calls.at(-1)?.[0].serverUrl).toBe("south");
  owner.abort();
  await observing;
  await north.close();
  const south = await pool.acquire("south", "recipient");
  expect(openAccountRestConnection).toHaveBeenCalledTimes(2);
  expect(stops.get("north")).not.toHaveBeenCalled();
  pool.reconcile(["south"], "south");
  expect(stops.get("north")).toHaveBeenCalledOnce();
  pool.close();
  await south.close();
  expect(stops.get("south")).toHaveBeenCalledOnce();
});

test("replacing a saved login while it opens discards the old reader", async () => {
  const opening = deferred<Account>();
  const retired = new AbortController();
  const old = {
    refreshWorkspaceServerPolicy: async () => true,
    lifetime: retired.signal,
    close: vi.fn(async () => retired.abort()),
    observeChannelEvents: vi.fn(),
  };
  const current = new AbortController();
  const next = {
    refreshWorkspaceServerPolicy: async () => true,
    lifetime: current.signal,
    close: vi.fn(async () => current.abort()),
    observeChannelEvents: vi.fn(() => new Promise<void>(() => {})),
  };
  vi.mocked(openAccountRestConnection)
    .mockReturnValueOnce(opening.promise)
    .mockResolvedValueOnce(next as unknown as Account);
  const listener = { opened: vi.fn(), notice: vi.fn(), closed: vi.fn() };
  const pool = accountEventConnections(listener);
  const previous = pool
    .acquire("north", "first")
    .catch((error: unknown) => error);
  const active = await pool.acquire("north", "second");
  opening.resolve(old as unknown as Account);
  expect(await previous).toMatchObject({ name: "AbortError" });
  expect(old.observeChannelEvents).not.toHaveBeenCalled();
  expect(old.close).toHaveBeenCalledOnce();
  expect(listener.opened).toHaveBeenCalledTimes(1);
  expect(listener.opened.mock.calls[0][0].userId).toBe("second");
  pool.close();
  await active.close();
  expect(next.close).toHaveBeenCalledOnce();
});

test("dismounting a channel view during delivery preserves the background receipt", async () => {
  const owner = new AbortController();
  let deliver!: Parameters<Account["observeChannelEvents"]>[0];
  vi.mocked(openAccountRestConnection).mockResolvedValue({
    refreshWorkspaceServerPolicy: async () => true,
    lifetime: owner.signal,
    close: async () => owner.abort(),
    observeChannelEvents: (apply: typeof deliver) => {
      deliver = apply;
      return new Promise<void>(() => {});
    },
  } as unknown as Account);
  const listener = { opened: vi.fn(), notice: vi.fn(), closed: vi.fn() };
  const pool = accountEventConnections(listener);
  const active = await pool.acquire("north", "first");
  const scope = new AbortController();
  const started = deferred<void>();
  const interrupted = deferred<void>();
  const watching = active.observeChannelEvents(async (notice) => {
    if (notice.kind === "reconcile") return;
    started.resolve();
    await interrupted.promise;
  }, scope.signal);
  const receipt = deliver({ kind: "posts", changes: [] }, owner.signal);
  await started.promise;
  scope.abort();
  interrupted.reject(scope.signal.reason);
  await receipt;
  await watching;
  expect(listener.notice).toHaveBeenCalledOnce();
  await active.close();
  pool.close();
});

test("online retries a failed background login and native retirement replaces the same user's reader", async () => {
  const retired = deferred<void>(),
    owner = new AbortController();
  vi.mocked(getCurrentAccountId).mockResolvedValue("u");
  const raw = (rid: number, reader: Promise<void>) =>
    ({
      rid,
      refreshWorkspaceServerPolicy: async () => true,
      lifetime: owner.signal,
      close: vi.fn(async () => {}),
      observeChannelEvents: () => reader,
    }) as unknown as Account;
  const old = raw(1, retired.promise),
    next = raw(2, new Promise(() => {}));
  vi.mocked(openAccountRestConnection)
    .mockRejectedValueOnce("credential_storage_unavailable")
    .mockResolvedValueOnce(old)
    .mockResolvedValueOnce(next);
  const listener = { opened: vi.fn(), closed: vi.fn(), notice: vi.fn() };
  const pool = accountEventConnections(listener);
  pool.reconcile(["north", "south"], "north");
  await vi.waitFor(() =>
    expect(openAccountRestConnection).toHaveBeenCalledTimes(1),
  );
  expect(listener.closed).toHaveBeenCalledWith("south", "u", false);
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(listener.opened).toHaveBeenCalledTimes(1));
  retired.reject("cancelled");
  await vi.waitFor(() => expect(listener.opened).toHaveBeenCalledTimes(2));
  expect(old.close).toHaveBeenCalledOnce();
  const lease = await pool.acquire("south", "u");
  expect(lease.rid).toBe(2);
  await lease.close();
  pool.close();
});

test("the mounted view receives terminal session loss during its first snapshot", async () => {
  const stream = deferred<void>();
  const snapshot = deferred<void>();
  const raw = {
    rid: 1,
    refreshWorkspaceServerPolicy: async () => true,
    lifetime: new AbortController().signal,
    close: vi.fn(async () => {}),
    observeChannelEvents: () => stream.promise,
  };
  vi.mocked(openAccountRestConnection).mockResolvedValue(
    raw as unknown as Account,
  );
  const listener = { opened: vi.fn(), closed: vi.fn(), notice: vi.fn() };
  const pool = accountEventConnections(listener);
  const lease = await pool.acquire("north", "user");
  const observing = lease.observeChannelEvents(
    () => snapshot.promise,
    new AbortController().signal,
  );
  stream.reject("cancelled");
  await expect(observing).rejects.toBe("cancelled");
  expect(listener.closed).toHaveBeenCalledOnce();
  snapshot.resolve();
  await lease.close();
  expect(raw.close).toHaveBeenCalledOnce();
});

test("a background stream recovers without a view or connectivity change and retirement cancels its retry", async () => {
  vi.useFakeTimers();
  try {
    const observeChannelEvents = vi
      .fn()
      .mockRejectedValue("event_stream_failed");
    vi.mocked(openAccountRestConnection).mockResolvedValue({
      refreshWorkspaceServerPolicy: async () => true,
      lifetime: new AbortController().signal,
      close: vi.fn(async () => {}),
      observeChannelEvents,
    } as unknown as Account);
    const pool = accountEventConnections({
      opened: vi.fn(),
      closed: vi.fn(),
      notice: vi.fn(),
    });
    vi.mocked(getCurrentAccountId).mockResolvedValue("user");
    pool.reconcile(["north", "south"], "north");
    await vi.advanceTimersByTimeAsync(0);
    expect(observeChannelEvents).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(observeChannelEvents).toHaveBeenCalledTimes(2);
    pool.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(observeChannelEvents).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

test("the mounted view receives posts after a recoverable reader restart", async () => {
  vi.useFakeTimers();
  try {
    const first = deferred<void>();
    let send!: Parameters<Account["observeChannelEvents"]>[0];
    const observeChannelEvents = vi
      .fn<Account["observeChannelEvents"]>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementation(async (apply, signal) => {
        send = apply;
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
      });
    vi.mocked(openAccountRestConnection).mockResolvedValue({
      refreshWorkspaceServerPolicy: async () => true,
      lifetime: new AbortController().signal,
      close: vi.fn(async () => {}),
      observeChannelEvents,
    } as unknown as Account);
    const pool = accountEventConnections({
      opened: vi.fn(),
      closed: vi.fn(),
      notice: vi.fn(),
    });
    const lease = await pool.acquire("north", "u");
    const mounted = new AbortController();
    const view = vi.fn(async () => {});
    const watching = lease.observeChannelEvents(view, mounted.signal);
    first.reject("event_stream_failed");
    await vi.advanceTimersByTimeAsync(1000);
    const event = { kind: "posts", changes: [] } as const;
    await send({ ...event, changes: [] }, mounted.signal);
    expect(view).toHaveBeenLastCalledWith(event, expect.any(AbortSignal));
    mounted.abort();
    await watching;
    await lease.close();
    pool.close();
  } finally {
    vi.useRealTimers();
  }
});

test("foreground acquisition supersedes an earlier identity lookup on that server", async () => {
  const identity = deferred<string>();
  vi.mocked(getCurrentAccountId).mockReturnValue(identity.promise);
  const close = vi.fn(async () => {});
  vi.mocked(openAccountRestConnection).mockResolvedValue({
    rid: 1,
    refreshWorkspaceServerPolicy: async () => true,
    lifetime: new AbortController().signal,
    close,
    observeChannelEvents: () => new Promise<void>(() => {}),
  } as unknown as Account);
  const pool = accountEventConnections({
    opened: vi.fn(),
    closed: vi.fn(),
    notice: vi.fn(),
  });
  pool.reconcile(["north", "south"], "north");
  const current = await pool.acquire("south", "new");
  identity.resolve("old");
  await identity.promise;
  expect(openAccountRestConnection).toHaveBeenCalledExactlyOnceWith(
    "south",
    "new",
  );
  expect(close).not.toHaveBeenCalled();
  await current.close();
  pool.close();
});

test("a partially replayed batch backs off across short-lived readers", async () => {
  vi.useFakeTimers();
  try {
    let fail!: (cause: unknown) => void;
    let receive!: Parameters<Account["observeChannelEvents"]>[0];
    const observeChannelEvents = vi.fn<Account["observeChannelEvents"]>(
      (apply) => {
        receive = apply;
        return new Promise((_, reject) => {
          fail = reject;
        });
      },
    );
    vi.mocked(openAccountRestConnection).mockResolvedValue({
      rid: 1,
      refreshWorkspaceServerPolicy: async () => true,
      lifetime: new AbortController().signal,
      close: vi.fn(async () => {}),
      observeChannelEvents,
    } as unknown as Account);
    const pool = accountEventConnections({
      opened: vi.fn(),
      closed: vi.fn(),
      notice: vi.fn(),
    });
    const lease = await pool.acquire("north", "u");
    const mounted = new AbortController();
    const view = vi.fn(async (notice: Parameters<typeof receive>[0]) => {
      if (notice.kind === "posts") throw "network";
    });
    const watching = lease.observeChannelEvents(view, mounted.signal);
    async function replay() {
      await receive({ kind: "reconcile" }, mounted.signal);
      await receive({ kind: "posts", changes: [] }, mounted.signal);
      fail("network");
      await vi.advanceTimersByTimeAsync(0);
    }
    await replay();
    await vi.advanceTimersByTimeAsync(1000);
    expect(observeChannelEvents).toHaveBeenCalledTimes(2);
    await replay();
    await vi.advanceTimersByTimeAsync(1000);
    expect(observeChannelEvents).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(observeChannelEvents).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(60_000);
    await replay();
    await vi.advanceTimersByTimeAsync(1000);
    expect(observeChannelEvents).toHaveBeenCalledTimes(4);
    mounted.abort();
    await watching;
    await lease.close();
    pool.close();
  } finally {
    vi.useRealTimers();
  }
});

test.each([false, true])(
  "view snapshot recovery acknowledges consecutive account receipts (detach: %s)",
  async (detach) => {
    vi.useFakeTimers();
    try {
      let receive!: Parameters<Account["observeChannelEvents"]>[0];
      const observeChannelEvents = vi.fn<Account["observeChannelEvents"]>(
        (apply) => {
          receive = apply;
          return new Promise<void>(() => {});
        },
      );
      vi.mocked(openAccountRestConnection).mockResolvedValue({
        rid: 1,
        refreshWorkspaceServerPolicy: async () => true,
        lifetime: new AbortController().signal,
        close: vi.fn(async () => {}),
        observeChannelEvents,
      } as unknown as Account);
      const listener = { opened: vi.fn(), closed: vi.fn(), notice: vi.fn() };
      const pool = accountEventConnections(listener);
      const lease = await pool.acquire("north", "u");
      const mounted = new AbortController();
      const snapshot = deferred<void>();
      const apply = vi
        .fn(async () => {})
        .mockRejectedValueOnce("network")
        .mockResolvedValueOnce(undefined)
        .mockImplementationOnce(() => snapshot.promise);
      const watching = lease.observeChannelEvents(apply, mounted.signal);
      await vi.advanceTimersByTimeAsync(0);
      const receipt = (id: string) =>
        receive(
          {
            kind: "posts",
            changes: [
              {
                kind: "created",
                channelId: "c",
                postId: id,
                rootId: null,
                audience: { mentioned: true, following: false },
                notification: {},
              },
            ],
          },
          mounted.signal,
        );
      await receipt("first");
      await receipt("second");
      await receive(
        {
          kind: "posts",
          changes: [
            { kind: "deleted", channelId: "c", postId: "first", rootId: null },
          ],
        },
        mounted.signal,
      );
      expect(listener.notice).toHaveBeenCalledTimes(3);
      expect(apply).toHaveBeenCalledTimes(1);
      if (detach) mounted.abort();
      await vi.advanceTimersByTimeAsync(1000);
      if (!detach) {
        await receipt("during-snapshot");
        expect(apply).toHaveBeenCalledTimes(3);
        expect(apply.mock.calls[1]).toEqual([
          expect.objectContaining({
            kind: "posts",
            changes: [
              expect.objectContaining({ kind: "deleted", postId: "first" }),
            ],
          }),
          expect.any(AbortSignal),
        ]);
      }
      snapshot.resolve();
      await vi.advanceTimersByTimeAsync(0);
      if (detach) expect(apply).toHaveBeenCalledOnce();
      else {
        expect(apply).toHaveBeenCalledTimes(5);
        expect(apply.mock.calls[3]).toEqual([
          expect.objectContaining({
            changes: ["second"].map((postId) =>
              expect.objectContaining({ postId }),
            ),
          }),
          expect.any(AbortSignal),
        ]);
        expect(apply).toHaveBeenLastCalledWith(
          expect.objectContaining({
            changes: [expect.objectContaining({ postId: "during-snapshot" })],
          }),
          expect.any(AbortSignal),
        );
      }
      expect(observeChannelEvents).toHaveBeenCalledOnce();
      mounted.abort();
      await watching;
      await lease.close();
      pool.close();
    } finally {
      vi.useRealTimers();
    }
  },
);

test("snapshot recovery drains all same-channel deletions within the history writer limit", async () => {
  vi.useFakeTimers();
  try {
    let receive!: Parameters<Account["observeChannelEvents"]>[0];
    const lifetime = new AbortController().signal;
    vi.mocked(openAccountRestConnection).mockResolvedValue({
      lifetime,
      close: async () => {},
      observeChannelEvents: (apply: typeof receive) => {
        receive = apply;
        return new Promise<void>(() => {});
      },
    } as unknown as Account);
    const pool = accountEventConnections({
      opened: vi.fn(),
      closed: vi.fn(),
      notice: vi.fn(),
    });
    const lease = await pool.acquire("north", "u");
    const mounted = new AbortController();
    const seen: string[] = [];
    const channelId = "c".repeat(26);
    const snapshots = vi
      .fn()
      .mockRejectedValueOnce("network")
      .mockResolvedValue(undefined);
    const watching = lease.observeChannelEvents(async (notice) => {
      if (notice.kind === "reconcile") return snapshots();
      if (notice.kind === "posts") {
        await applyPostEventHistory(
          { getPost: vi.fn() },
          {
            begin: async () => 1,
            store: async (_load, changes) => {
              seen.push(...changes.map((change) => change.id));
              return { kind: "applied", changes: [], confirmed: [] };
            },
            cancel: async () => {},
          },
          channelId,
          notice.changes,
          mounted.signal,
        );
      }
    }, mounted.signal);
    await vi.advanceTimersByTimeAsync(0);
    const ids = Array.from({ length: 33 }, (_, n) =>
      String(n).padStart(26, "a"),
    );
    for (const postId of ids)
      await receive(
        {
          kind: "posts",
          changes: [{ kind: "deleted", channelId, rootId: null, postId }],
        },
        lifetime,
      );
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen).toEqual(ids);
    expect(snapshots).toHaveBeenCalledTimes(2);
    mounted.abort();
    await watching;
    await lease.close();
    pool.close();
  } finally {
    vi.useRealTimers();
  }
});

test.each([false, true])(
  "history backoff bounds active-channel recovery across detach=%s",
  async (detach) => {
    vi.useFakeTimers();
    try {
      let receive!: Parameters<Account["observeChannelEvents"]>[0];
      const lifetime = new AbortController().signal;
      const eviction = deferred<void>();
      const discard = vi
        .fn<(channelId: string) => Promise<void>>()
        .mockImplementation(() => eviction.promise);
      vi.mocked(openAccountRestConnection).mockResolvedValue({
        lifetime,
        close: async () => {},
        discardChannelHistory: discard,
        observeChannelEvents: (apply: typeof receive) => {
          receive = apply;
          return new Promise<void>(() => {});
        },
      } as unknown as Account);
      const listener = { opened: vi.fn(), closed: vi.fn(), notice: vi.fn() };
      const pool = accountEventConnections(listener);
      const lease = await pool.acquire("north", "u");
      const mounted = new AbortController();
      const apply = vi
        .fn<typeof receive>()
        .mockResolvedValue(undefined)
        .mockRejectedValueOnce("network");
      const watching = lease.observeChannelEvents(
        apply,
        mounted.signal,
        undefined,
        undefined,
        undefined,
        () => "open",
      );
      await vi.advanceTimersByTimeAsync(0);
      for (let i = 0; i < 4096; i++)
        await receive(
          {
            kind: "posts",
            changes: [
              {
                kind: "edited",
                channelId: "peer",
                postId: String(i),
                rootId: null,
              },
            ],
          },
          lifetime,
        );
      expect(discard).not.toHaveBeenCalled();
      for (let i = 0; i < 400; i++)
        await receive(
          {
            kind: "posts",
            changes: [
              {
                kind: "edited",
                channelId: "open",
                postId: String(i),
                rootId: null,
              },
            ],
          },
          lifetime,
        );
      await receive(
        {
          kind: "posts",
          changes: [
            { kind: "edited", channelId: "peer", postId: "next", rootId: null },
          ],
        },
        lifetime,
      );
      expect(listener.notice).toHaveBeenCalledTimes(4497);
      expect(discard.mock.calls.every((args) => args[0] === "open")).toBe(true);
      expect(discard).toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(apply).toHaveBeenCalledOnce();
      if (detach) {
        mounted.abort();
        await watching;
        discard.mockResolvedValue(undefined);
        eviction.reject("history_storage_unavailable");
        await vi.advanceTimersByTimeAsync(1000);
        expect(discard.mock.calls.length).toBeGreaterThan(1);
        const next = new AbortController();
        const refreshed = vi.fn().mockResolvedValue(undefined);
        const observing = lease.observeChannelEvents(refreshed, next.signal);
        await vi.advanceTimersByTimeAsync(0);
        expect(refreshed).toHaveBeenCalledWith(
          { kind: "reconcile" },
          expect.anything(),
        );
        next.abort();
        await observing;
        await lease.close();
        pool.close();
        return;
      }
      eviction.resolve();
      await vi.advanceTimersByTimeAsync(0);
      const notices = apply.mock.calls.map(([notice]) => notice);
      expect(notices.at(-1)).toEqual({
        kind: "reconcile",
        recoverUnreadChannel: "open",
      });
      const replay = notices.flatMap((notice) =>
        notice.kind === "posts" ? notice.changes : [],
      );
      expect(replay.length).toBeLessThanOrEqual(128);
      expect(replay.every((change) => change.channelId === "open")).toBe(true);
      mounted.abort();
      await watching;
      await lease.close();
      pool.close();
    } finally {
      vi.useRealTimers();
    }
  },
);

test("every retired reader and discovery removes its online callback explicitly", async () => {
  const adds = vi.spyOn(window, "addEventListener");
  const removes = vi.spyOn(window, "removeEventListener");
  try {
    vi.mocked(getCurrentAccountId).mockResolvedValue(null);
    vi.mocked(openAccountRestConnection).mockResolvedValue({
      refreshWorkspaceServerPolicy: async () => true,
      lifetime: new AbortController().signal,
      close: vi.fn(async () => {}),
      observeChannelEvents: () => new Promise<void>(() => {}),
    } as unknown as Account);
    const pool = accountEventConnections({
      opened: vi.fn(),
      closed: vi.fn(),
      notice: vi.fn(),
    });
    const lease = await pool.acquire("north", "u");
    pool.reconcile(["north", "south"], "north");
    pool.reconcile(["north", "south"], "north");
    pool.close();
    await lease.close();
    const online = adds.mock.calls.filter(([name]) => name === "online");
    expect(online).toHaveLength(3);
    for (const [, callback] of online)
      expect(removes).toHaveBeenCalledWith("online", callback);
  } finally {
    adds.mockRestore();
    removes.mockRestore();
  }
});

test.each(["created", "edited"] as const)(
  "recovery backs off and retries the exact signed %s post",
  async (kind) => {
    vi.useFakeTimers();
    try {
      let receive!: Parameters<Account["observeChannelEvents"]>[0];
      const lifetime = new AbortController().signal;
      vi.mocked(openAccountRestConnection).mockResolvedValue({
        lifetime,
        close: async () => {},
        observeChannelEvents: (apply: typeof receive) => {
          receive = apply;
          return new Promise<void>(() => {});
        },
      } as unknown as Account);
      const pool = accountEventConnections({
        opened: vi.fn(),
        closed: vi.fn(),
        notice: vi.fn(),
      });
      const lease = await pool.acquire("north", "u");
      const mounted = new AbortController();
      const post = vi.fn().mockRejectedValue("network");
      const watching = lease.observeChannelEvents(async (n) => {
        if (n.kind === "posts") await post();
      }, mounted.signal);
      await vi.advanceTimersByTimeAsync(0);
      await receive(
        {
          kind: "posts",
          changes: [
            {
              ...(kind === "created"
                ? {
                    kind,
                    audience: { mentioned: true, following: false },
                    notification: {},
                  }
                : { kind }),
              postId: "p",
              channelId: "c",
              rootId: null,
            },
          ],
        },
        lifetime,
      );
      await vi.advanceTimersByTimeAsync(1000);
      expect(post).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1000);
      expect(post).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1000);
      expect(post).toHaveBeenCalledTimes(3);
      mounted.abort();
      await watching;
      await lease.close();
      pool.close();
    } finally {
      vi.useRealTimers();
    }
  },
);
test("background route retries release per-attempt listeners on the older WebView", async () => {
  vi.useFakeTimers();
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any");
  Reflect.deleteProperty(AbortSignal, "any");
  installAbortSignalMethods();
  const lifetime = new AbortController().signal;
  const add = vi.spyOn(lifetime, "addEventListener"),
    remove = vi.spyOn(lifetime, "removeEventListener");
  const pool = accountEventConnections({
    opened: vi.fn(),
    closed: vi.fn(),
    notice: vi.fn(),
  });
  try {
    const policy = vi.fn().mockRejectedValue("network");
    vi.mocked(getCurrentAccountId).mockResolvedValue("u");
    vi.mocked(openAccountRestConnection).mockResolvedValue({
      lifetime,
      refreshWorkspaceServerPolicy: policy,
      observeChannelEvents: () => new Promise<void>(() => {}),
      close: async () => {},
    } as unknown as Account);
    pool.reconcile(["north", "south"], "north");
    await vi.advanceTimersByTimeAsync(0);
    const baseline = add.mock.calls.length - remove.mock.calls.length;
    await vi.advanceTimersByTimeAsync(15000);
    expect(policy).toHaveBeenCalledTimes(5);
    expect(add.mock.calls.length - remove.mock.calls.length).toBe(baseline);
  } finally {
    pool.close();
    add.mockRestore();
    remove.mockRestore();
    if (descriptor) Object.defineProperty(AbortSignal, "any", descriptor);
    else Reflect.deleteProperty(AbortSignal, "any");
    vi.useRealTimers();
  }
});

test.each([false, true])(
  "activity reaches the workspace independently of filtered channel history (history held: %s)",
  async (busy) => {
    let receive!: Parameters<Account["observeChannelEvents"]>[0];
    const owner = new AbortController();
    vi.mocked(openAccountRestConnection).mockResolvedValue({
      lifetime: owner.signal,
      close: async () => {},
      observeChannelEvents: (apply: typeof receive) => {
        receive = apply;
        return new Promise<void>(() => {});
      },
    } as unknown as Account);
    const pool = accountEventConnections({
      opened: vi.fn(),
      closed: vi.fn(),
      notice: vi.fn(),
    });
    const lease = await pool.acquire("north", "u");
    const held = deferred<void>();
    const apply = vi.fn<typeof receive>().mockImplementation(async (notice) => {
      if (busy && notice.kind === "posts") await held.promise;
    });
    const watching = lease.observeChannelEvents(
      apply,
      owner.signal,
      undefined,
      undefined,
      undefined,
      () => "open",
    );
    const other = {
      kind: "created" as const,
      channelId: "other",
      postId: "p",
      rootId: null,
      audience: { mentioned: true, following: false },
      notification: {},
    };
    const shown = { ...other, channelId: "open", postId: "shown" };
    const raw = {
      kind: "posts",
      changes: [shown],
      activityDelivered: true,
    } as const;
    try {
      if (busy) {
        await receive({ kind: "posts", changes: [shown] }, owner.signal);
        await vi.waitFor(() =>
          expect(apply).toHaveBeenCalledWith(raw, expect.any(AbortSignal)),
        );
      }
      const deletion = {
        kind: "deleted" as const,
        channelId: "open",
        rootId: "root",
        postId: "gone",
      };
      await receive(
        {
          kind: "posts",
          changes: [other, { ...other, postId: "p2" }, shown, deletion],
        },
        owner.signal,
      );
      const activity = {
        kind: "postActivity",
        channelIds: ["other", "open"],
        deletedReply: true,
      };
      await vi.waitFor(() =>
        expect(apply).toHaveBeenCalledWith(activity, expect.any(AbortSignal)),
      );
      const reply = {
        kind: "followedThreadsChanged",
        change: "updated",
      } as const;
      const membership = {
        kind: "followedThreadsChanged",
        change: "following",
        threadId: "root",
        following: false,
      } as const;
      await receive(reply, owner.signal);
      await receive(membership, owner.signal);
      await vi.waitFor(() =>
        expect(apply).toHaveBeenCalledWith(membership, expect.any(AbortSignal)),
      );
      expect(apply).toHaveBeenCalledWith(reply, expect.any(AbortSignal));
      const removed = {
        kind: "postActivity",
        channelIds: [],
        deletedReply: false,
        post: {
          kind: "deleted",
          channelId: "open",
          rootId: null,
          postId: "shown",
        },
      } as const;
      await receive({ ...removed, channelIds: [] }, owner.signal);
      expect(apply).toHaveBeenCalledWith(removed, expect.any(AbortSignal));
      const background = {
        ...removed,
        channelIds: [],
        post: { ...removed.post, channelId: "other" },
      };
      await receive(background, owner.signal);
      expect(apply).toHaveBeenCalledWith(background, expect.any(AbortSignal));
      const personal = {
        scope: "channelViews",
        channelTimes: { open: 120 },
      } as const;
      const intent = { kind: "channelReadIntent", ...personal } as const;
      const receipt = { kind: "ownReadChange", ...personal } as const;
      await receive(intent, owner.signal);
      await receive(receipt, owner.signal);
      expect(apply).toHaveBeenCalledWith(intent, expect.any(AbortSignal));
      if (busy)
        expect(apply).not.toHaveBeenCalledWith(
          receipt,
          expect.any(AbortSignal),
        );
      if (busy)
        expect(
          apply.mock.calls.filter(([n]) => n.kind === "posts"),
        ).toHaveLength(1);
      held.resolve();
      const mixed = {
        kind: "posts",
        changes: [shown, deletion],
        activityDelivered: true,
      };
      await vi.waitFor(() =>
        expect(apply).toHaveBeenCalledWith(mixed, expect.any(AbortSignal)),
      );
      await vi.waitFor(() =>
        expect(apply).toHaveBeenCalledWith(receipt, expect.any(AbortSignal)),
      );
      expect(
        apply.mock.calls.filter(([n]) => n.kind === "channelReadIntent"),
      ).toHaveLength(1);
      expect(
        apply.mock.calls.filter(
          ([n]) => n.kind === "postActivity" && n.deletedReply,
        ),
      ).toHaveLength(1);
    } finally {
      held.resolve();
      owner.abort();
      await watching;
      await lease.close();
      pool.close();
    }
  },
);

test("a reconnect that crosses desktop view detachment retires confirmed mentions once", async () => {
  let events!: Parameters<Account["observeChannelEvents"]>;
  const lifetime = new AbortController().signal;
  vi.mocked(openAccountRestConnection).mockResolvedValue({
    lifetime,
    close: async () => {},
    observeChannelEvents: (...args: typeof events) => {
      events = args;
      return new Promise<void>(() => {});
    },
  } as unknown as Account);
  const pool = accountEventConnections({
    opened: vi.fn(),
    closed: vi.fn(),
    notice: vi.fn(),
  });
  const lease = await pool.acquire("north", "u");
  const authors = accountProfilesFor(lease.lifetime);
  const owner = new AbortController();
  const watching = lease.observeChannelEvents(async () => {}, owner.signal);
  try {
    events[2]?.("connected");
    events[4]?.(true);
    events[3]?.({
      kind: "policyChanged",
      policyGeneration: 1,
      freshQueue: true,
    });
    events[3]?.({ kind: "policyChanged", policyGeneration: 2 });
    const vera = channelProfile({ id: "v".repeat(26), username: "vera" });
    authors.rememberMention("vera", authors.nextMentionOrder(), vera, true);
    const select = authors.selectMentionOwners(new Set(["vera"]));
    expect(select().get("vera")?.verified).toBe(true);
    const invalidate = vi.spyOn(authors, "invalidateMentions");
    events[4]?.(false);
    events[2]?.(null);
    owner.abort();
    await watching;
    events[2]?.("resumed");
    events[4]?.(true);
    expect(select().get("vera")?.profile).toBeFalsy();
    expect(invalidate).toHaveBeenCalledOnce();
  } finally {
    owner.abort();
    await watching;
    await lease.close();
    pool.close();
  }
});

test("directory notices bypass desktop history compaction while the initial snapshot is held", async () => {
  vi.useFakeTimers();
  try {
    let receive!: Parameters<Account["observeChannelEvents"]>[0];
    const lifetime = new AbortController().signal;
    vi.mocked(openAccountRestConnection).mockResolvedValue({
      lifetime,
      close: async () => {},
      observeChannelEvents: (apply: typeof receive) => {
        receive = apply;
        return new Promise<void>(() => {});
      },
    } as unknown as Account);
    const pool = accountEventConnections({
      opened: vi.fn(),
      closed: vi.fn(),
      notice: vi.fn(),
    });
    const lease = await pool.acquire("north", "u");
    const authors = accountProfilesFor(lease.lifetime);
    const vera = channelProfile({ id: "v".repeat(26), username: "vera" });
    const sam = channelProfile({ id: "s".repeat(26), username: "sam" });
    const owners = authors.selectMentionOwners(new Set(["vera", "sam"]));
    for (const profile of [vera, sam])
      authors.rememberMention(
        profile.username,
        authors.nextMentionOrder(),
        profile,
        true,
      );
    expect(owners().get("vera")?.verified).toBe(true);
    await receive(
      { kind: "profileChanged", userId: vera.id, username: "renamed" },
      lifetime,
    );
    expect(owners().get("vera")?.profile).toBeFalsy();
    expect(owners().get("sam")?.verified).toBe(true);
    const mounted = new AbortController();
    const snapshot = deferred<void>();
    const seen: string[] = [];
    const watching = lease.observeChannelEvents(async (notice) => {
      if (notice.kind === "reconcile") await snapshot.promise;
      else seen.push(notice.kind);
    }, mounted.signal);
    try {
      await vi.advanceTimersByTimeAsync(0);
      for (let i = 0; i < 65; i++)
        await receive({ kind: "reconcile" }, lifetime);
      await receive(
        { kind: "profileChanged", userId: "v".repeat(26), username: "renamed" },
        lifetime,
      );
      await receive({ kind: "directoryExpanded" }, lifetime);
      await receive({ kind: "directoryAccessChanged" }, lifetime);
      expect(seen).toEqual([
        "profileChanged",
        "directoryExpanded",
        "directoryAccessChanged",
      ]);
    } finally {
      snapshot.resolve();
      mounted.abort();
      await watching;
      await lease.close();
      pool.close();
    }
  } finally {
    vi.useRealTimers();
  }
});

test("personal events bypass a busy desktop snapshot, respect cancellation and finish before acknowledgement", async () => {
  vi.useFakeTimers();
  try {
    let receive!: Parameters<Account["observeChannelEvents"]>[0];
    const lifetime = new AbortController().signal;
    vi.mocked(openAccountRestConnection).mockResolvedValue({
      lifetime,
      close: async () => {},
      observeChannelEvents: (apply: typeof receive) => {
        receive = apply;
        return new Promise<void>(() => {});
      },
    } as unknown as Account);
    const pool = accountEventConnections({
      opened: vi.fn(),
      closed: vi.fn(),
      notice: vi.fn(),
    });
    const lease = await pool.acquire("north", "u");
    const mounted = new AbortController();
    const snapshot = deferred<void>(),
      removal = deferred<void>();
    const seen: string[] = [];
    const first = new AbortController();
    const watching = lease.observeChannelEvents(async (notice, delivery) => {
      if (notice.kind === "reconcile") await snapshot.promise;
      if (notice.kind === "personalPost") {
        if (notice.change === "created" && !first.signal.aborted) {
          seen.push("waiting");
          await new Promise<void>((resolve) =>
            delivery.addEventListener("abort", () => resolve(), { once: true }),
          );
          seen.push("cancelled");
          return;
        }
        if (notice.postId === "j".repeat(26)) {
          await new Promise<void>((resolve) =>
            delivery.addEventListener("abort", () => resolve(), { once: true }),
          );
          delivery.throwIfAborted();
        }
        seen.push(notice.change);
        if (notice.change === "deleted") await removal.promise;
      }
    }, mounted.signal);
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 65; i++) await receive({ kind: "reconcile" }, lifetime);
    const personal = {
      kind: "personalPost",
      postId: "p".repeat(26),
      channelId: "c".repeat(26),
      rootId: null,
      userId: null,
      username: null,
      at: 1,
      message: "Build",
      attachments: [],
    } as const;

    const cancelled = receive(
      { ...personal, change: "created", attachments: [] },
      first.signal,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual(["waiting"]);
    first.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.splice(0, 2)).toEqual(["waiting", "cancelled"]);
    await cancelled;
    await receive(
      { ...personal, change: "created", attachments: [] },
      lifetime,
    );
    await receive({ ...personal, change: "edited", attachments: [] }, lifetime);
    let acknowledged = false;
    const sent = receive(
      { kind: "personalPost", change: "deleted", postId: personal.postId },
      lifetime,
    ).then(() => {
      acknowledged = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual(["created", "edited", "deleted"]);
    expect(acknowledged).toBe(false);
    removal.resolve();
    await sent;
    snapshot.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toHaveLength(3);
    const pending = deferred<{ kind: "accepted" }>();
    const owner = {
      executeCardAction: vi.fn().mockReturnValue(pending.promise),
    };
    const attachments = [{ actions: [{ id: "action", cookie: "token" }] }];
    const handle = takePersonalActions(
      "j".repeat(26),
      attachments,
      owner.executeCardAction,
    );
    const detached = receive(
      {
        ...personal,
        postId: "j".repeat(26),
        change: "created",
        commands: handle,
        attachments,
      },
      lifetime,
    );
    await vi.advanceTimersByTimeAsync(0);
    const sending = handle?.send(owner, "action");
    mounted.abort();
    await detached;
    await watching;
    await lease.close();
    pending.resolve({ kind: "accepted" });
    expect((await sending)?.kind).toBe("unavailable");
    expect((await handle?.send(owner, "action"))?.kind).toBe("unavailable");
    expect(owner.executeCardAction).toHaveBeenCalledOnce();
    pool.close();
  } finally {
    vi.useRealTimers();
  }
});
