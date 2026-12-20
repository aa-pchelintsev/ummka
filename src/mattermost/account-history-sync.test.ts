import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { expect, test, vi } from "vitest";
import { ChannelsApi, ResponseError } from "../../vendor/mattermost/index.js";
import {
  accountHistorySync,
  type QueuedHistory,
  type ReactionWork,
} from "./account-history-sync.ts";
import type { QuoteLoad } from "./background-quotes.ts";
import type {
  ChannelRefreshRequest,
  HistoryPageReceipt,
} from "./channel-history-refresh.ts";
import type { HistoryPostAddress } from "./channel-post-event-history.ts";
import { channelPostChange } from "./channel-post-records.ts";
import { openAccountRestConnection } from "./native-rest.ts";
import { waitForActiveRead } from "./read-reconciliation.ts";
import {
  bindAccountDirectoryReads,
  sidebarReadsFor,
} from "./sidebar-read-queue.ts";

function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

function fixture(initial: number | null = null) {
  const lifetime = new AbortController();
  const channelId = "c".repeat(26),
    rootId = "r".repeat(26),
    teamId = "t".repeat(26);
  const address = { rootId, teamId, channelId, collapsedThreads: true };
  type Row = HistoryPostAddress & { revision: string };
  const pending = new Map<string, Row>();
  let version = 0,
    mark = initial === null ? null : { updated: initial, ids: [] as string[] };
  const store = {
    pendingReactions: vi.fn(
      async (
        _except: string[],
        _exceptPosts: string[],
      ): Promise<ReactionWork[]> => [],
    ),
    finishReaction: vi.fn(
      async (_work: ReactionWork, _ownershipOnly?: boolean) => true,
    ),
    queue: vi.fn(
      async (changes: HistoryPostAddress[]): Promise<QueuedHistory> => {
        version++;
        for (const r of changes)
          pending.set(r.postId, { ...r, revision: String(version) });
        return { revision: String(version), deletions: {} };
      },
    ),
    pending: vi.fn(async (except: string[]) =>
      [...pending.values()].filter((r) => !except.includes(r.channelId)),
    ),
    finish: vi.fn(async (row: Row) => {
      if (pending.get(row.postId)?.revision === row.revision)
        pending.delete(row.postId);
    }),
    retain: vi.fn(async () => {}),
    forget: vi.fn(async (channel: string) => {
      for (const [id, row] of pending)
        if (row.channelId === channel) pending.delete(id);
      mark = null;
    }),
    checkpoint: vi.fn(async () => mark),
    advance: vi.fn(
      async (
        _c: string,
        _m: boolean,
        expected: typeof mark,
        updated: NonNullable<typeof mark>,
      ) => {
        if (expected !== mark) return false;
        mark = updated;
        return true;
      },
    ),
    unreadContinuation: vi
      .fn<
        (
          _id: string,
          _mode: boolean,
          at: number,
        ) => Promise<{
          postId: string | null;
          oldest: number;
          windowId: string;
        } | null>
      >()
      .mockResolvedValue(null),
    oldestMember: vi.fn(
      async (_channel: string, _mode: boolean): Promise<number | null> => null,
    ),
    oldestThreadMember: vi.fn(
      async (_address: typeof address): Promise<number | null> =>
        initial ?? 100,
    ),
    members: vi.fn(
      async (
        _channel: string,
        _root: string | null,
        _after: string,
      ): Promise<{ id: string; reply: boolean }[]> => [],
    ),
  };
  const owner = {
    quote: vi.fn<QuoteLoad>().mockResolvedValue("requested"),
    probeReaction: vi.fn(
      async (_row: ReactionWork, _signal: AbortSignal, _onPeer: () => void) =>
        false,
    ),
    reaction: vi.fn(async () => {}),
    captureActivity: vi.fn(async () => ({
      captured: 10,
      recovered: 0,
      membership: "0",
    })),
    initializeActivity: vi.fn(async () => true),
    isMember: vi.fn(
      async (_team: string, _channel: string, _signal: AbortSignal) => true,
    ),
    confirmAbsent: vi.fn(
      async (_team: string, _channel: string, _signal: AbortSignal) => false,
    ),
    following: vi.fn(async () => false),
    catalog: vi.fn(async () => ({
      collapsed: true,
      visits: new Map<string, { at: number; unread: boolean }>(),
      channels: new Map([[channelId, teamId]]),
      threads: new Map([[rootId, address]]),
    })),
    page: vi.fn(
      async (
        q: ChannelRefreshRequest,
        _signal: AbortSignal,
      ): Promise<HistoryPageReceipt> => ({
        order: [] as string[],
        changes: [],
        oldest: 100,
        updated: q.kind === "since" ? 0 : 100,
        limited: false,
      }),
    ),

    tail: vi.fn(async (): Promise<string | undefined> => undefined),
    post: vi.fn(async (_channelId: string) => ({
      result: { kind: "applied" as const },
      changes: [],
    })),
    verifyPost: vi.fn(
      async (_channelId: string, _postId: string, _signal: AbortSignal) => {},
    ),
    thread: vi.fn(async (_address: typeof address) => {}),
    summary: vi.fn(
      async (_address: typeof address, _owner?: AbortSignal) => {},
    ),
    resumeVisit: vi.fn(async (_address: typeof address) => {}),
    cancel: vi.fn(
      (
        _matches: (a: typeof address, visit: boolean) => boolean,
      ): (typeof address)[] => [],
    ),
  };
  const sync = accountHistorySync(store, owner, lifetime.signal);
  const created = (id: string) => ({
    channelId,
    rootId,
    postId: id.padStart(26, "0"),
    kind: "created" as const,
    audience: { mentioned: false, following: true },
    notification: {},
  });
  return {
    sync,
    owner,
    store,
    address,
    lifetime,
    created,
    channelId,
    rootId,
    pending,
    teamId,
  };
}
test("a cold account prepares its followed threads and channel head before the first visit", async () => {
  const { sync, owner, store, lifetime, address, channelId } = fixture();
  sync.online(true);
  await vi.waitFor(() => expect(store.pending).toHaveBeenCalled());
  expect(owner.thread).toHaveBeenCalledExactlyOnceWith(address, false, true);
  expect(owner.page.mock.calls.map(([q]) => q)).toEqual([
    { channelId, collapsedThreads: true, kind: "latest" },
    {
      channelId,
      collapsedThreads: false,
      skipFetchThreads: true,
      kind: "since",
      since: 99,
    },
  ]);
  lifetime.abort();
});
test("a quiet migrated unread channel verifies its head in the background", async () => {
  const { sync, owner, store, channelId, lifetime } = fixture(200);
  const state = await owner.catalog();
  state.visits.set(channelId, { at: 100, unread: true });
  owner.catalog.mockResolvedValue(state);
  store.unreadContinuation.mockResolvedValueOnce({
    postId: null,
    oldest: 200,
    windowId: "1",
  });
  sync.online(true);
  await vi.waitFor(() =>
    expect(store.unreadContinuation).toHaveBeenCalledTimes(2),
  );
  expect(owner.page.mock.calls.map(([q]) => q.kind)).toEqual([
    "since",
    "latest",
  ]);
  lifetime.abort();
});

test("prepares every unread page before a visit and resumes from SQLite on reconnect", async () => {
  const { sync, owner, store, channelId, lifetime } = fixture(100);
  const catalog = await owner.catalog();
  owner.catalog.mockResolvedValue(
    Object.assign(catalog, {
      visits: new Map([[channelId, { at: 10, unread: true }]]),
    }),
  );
  const posts = Array.from({ length: 209 }, (_, i) => ({
    id: String(209 - i).padStart(26, "0"),
    channelId,
    userId: "peer",
    rootId: null,
    createAt: 209 - i,
    updateAt: 209 - i,
    editAt: 0,
    message: "sample",
    messageSource: null,
    type: "",
    hashtags: "",
    isPinned: false,
  }));
  let saved = 60;
  store.unreadContinuation.mockImplementation(async (_id, _mode, at) => {
    const edge = posts[saved - 1];
    return edge.createAt > at && saved < posts.length
      ? { postId: posts[saved - 2].id, oldest: edge.createAt, windowId: "1" }
      : null;
  });
  const ordinary = owner.page.getMockImplementation();
  if (!ordinary) throw Error("Missing fixture page");
  owner.page.mockImplementation(async (q, signal) => {
    if (q.kind !== "before") return ordinary(q, signal);
    const i = posts.findIndex((p) => p.id === q.postId);
    expect(i).toBe(saved - 2);
    saved = Math.min(i + 1 + 60, posts.length);
    return ordinary(q, signal);
  });
  sync.online(true);
  await vi.waitFor(() => expect(saved).toBe(posts.length));
  expect(
    owner.page.mock.calls.filter(([q]) => q.kind === "before"),
  ).toHaveLength(3);
  sync.online(false);
  store.unreadContinuation.mockClear();
  sync.online(true);
  await vi.waitFor(() => expect(store.unreadContinuation).toHaveBeenCalled());
  expect(
    owner.page.mock.calls.filter(([q]) => q.kind === "before"),
  ).toHaveLength(3);
  lifetime.abort();
});

test("a live channel head prepares its unread span even when the channel was read at startup", async () => {
  const { sync, owner, store, channelId, created, lifetime } = fixture(100);
  const catalog = await owner.catalog();
  catalog.visits.set(channelId, { at: 10, unread: false });
  owner.catalog.mockResolvedValue(catalog);
  sync.online(true);
  await vi.waitFor(() => expect(owner.page).toHaveBeenCalled());
  expect(store.unreadContinuation).not.toHaveBeenCalled();
  await sync.notice({
    kind: "ownReadChange",
    scope: "channelViews",
    channelTimes: { [channelId]: 20 },
  });
  store.unreadContinuation.mockResolvedValueOnce({
    windowId: "1",
    postId: "p".repeat(26),
    oldest: 50,
  });
  await sync.notice({
    kind: "posts",
    changes: [{ ...created("3"), rootId: null }],
  });
  await vi.waitFor(() =>
    expect(store.unreadContinuation).toHaveBeenCalledTimes(2),
  );
  expect(store.unreadContinuation).toHaveBeenCalledWith(channelId, true, 20);
  expect(
    owner.page.mock.calls.filter(([q]) => q.kind === "before"),
  ).toHaveLength(1);
  lifetime.abort();
});

test.each(["unchanged", "viewed", "marked unread"] as const)(
  "a held catalog preserves live work and ordered read state (%s)",
  async (change) => {
    const { sync, owner, store, channelId, created, lifetime } = fixture(100);
    const initial = await owner.catalog();
    initial.visits.set(channelId, { at: 10, unread: false });
    owner.catalog.mockResolvedValue(initial);
    sync.online(true);
    await vi.waitFor(() => expect(owner.page).toHaveBeenCalled());
    const held = pending<void>(),
      entered = pending<void>();
    owner.catalog.mockImplementationOnce(async () => {
      const snapshot = {
        ...initial,
        visits: new Map([[channelId, { at: 10, unread: false }]]),
      };
      entered.resolve();
      await held.promise;
      return snapshot;
    });
    await sync.notice({ kind: "reconcile" });
    await entered.promise;
    if (change !== "unchanged")
      await sync.notice({
        kind: "ownReadChange",
        scope: "channelViews",
        channelTimes: { [channelId]: 90 },
      });
    store.unreadContinuation.mockImplementationOnce(async (_id, _mode, at) =>
      at < 50 ? { windowId: "1", postId: "p".repeat(26), oldest: 50 } : null,
    );
    await sync.notice({
      kind: "posts",
      changes: [{ ...created("3"), rootId: null }],
    });
    await vi.waitFor(() => expect(store.finish).toHaveBeenCalledOnce());
    if (change === "marked unread") {
      owner.catalog.mockResolvedValueOnce({
        ...initial,
        visits: new Map([[channelId, { at: 5, unread: true }]]),
      });
      await sync.notice({
        kind: "ownReadChange",
        scope: "channelUnread",
        channelId,
        postId: created("3").postId,
        lastViewedAt: 5,
        msgCount: 0,
        msgCountRoot: 0,
        mentionCount: 0,
        mentionCountRoot: 0,
        urgentMentionCount: 0,
      });
    }
    held.resolve();
    const expected =
      change === "marked unread" ? 5 : change === "viewed" ? 90 : 10;
    await vi.waitFor(() =>
      expect(store.unreadContinuation).toHaveBeenCalledWith(
        channelId,
        true,
        expected,
      ),
    );
    expect(
      owner.page.mock.calls.filter(([q]) => q.kind === "before"),
    ).toHaveLength(change === "viewed" ? 0 : 1);
    lifetime.abort();
  },
);

test("a rate-limited live unread fill survives retry with stale read counters", async () => {
  const { sync, owner, store, channelId, created, lifetime } = fixture(100);
  const state = await owner.catalog();
  state.visits.set(channelId, { at: 10, unread: false });
  owner.catalog.mockResolvedValue(state);
  const ordinary = owner.page.getMockImplementation();
  if (!ordinary) throw Error("Missing fixture page");
  let pages = 0;
  store.unreadContinuation.mockImplementation(async () =>
    pages < 2 ? { postId: "p".repeat(26), oldest: 100, windowId: "1" } : null,
  );
  owner.page.mockImplementation(async (q, signal) => {
    if (q.kind === "before" && ++pages === 1)
      throw new ResponseError(
        new Response(null, { status: 429, headers: { "Retry-After": "1" } }),
      );
    return ordinary(q, signal);
  });
  vi.useFakeTimers();
  try {
    sync.online(true);
    await vi.waitFor(() => expect(owner.page).toHaveBeenCalled());
    await sync.notice({
      kind: "posts",
      changes: [{ ...created("3"), rootId: null }],
    });
    await vi.waitFor(() => expect(pages).toBe(1));
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(pages).toBe(2));
    expect(store.finish).toHaveBeenCalledOnce();
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});

test.each(["live", "foreground", "repopulated"] as const)(
  "%s replacement of a queued unread window starts from the new continuation",
  async (source) => {
    const { sync, owner, store, channelId, teamId, created, lifetime } =
      fixture(100);
    const state = await owner.catalog();
    const second = "b".repeat(26),
      third = "z".repeat(26);
    for (const id of [channelId, second, third]) {
      state.channels.set(id, teamId);
      state.visits.set(id, { at: 10, unread: true });
    }
    owner.catalog.mockResolvedValue(state);
    let oldest = 50;
    let completed = false;
    store.unreadContinuation.mockImplementation(async (id) =>
      id === channelId && !completed
        ? {
            postId: String(oldest),
            oldest,
            windowId: source === "repopulated" ? "1" : String(oldest),
          }
        : null,
    );
    const ordinary = owner.page.getMockImplementation();
    if (!ordinary) throw Error("Missing fixture page");
    owner.page.mockImplementation(async (q, signal) => {
      if (q.channelId === second && oldest === 50) {
        if (source === "live")
          await sync.notice({
            kind: "posts",
            changes: [{ ...created("3"), rootId: null }],
          });
        oldest = 200;
      }
      if (q.kind === "before" && q.postId === "200") completed = true;
      return ordinary(q, signal);
    });
    sync.online(true);
    await vi.waitFor(() => expect(completed).toBe(true));
    expect(
      owner.page.mock.calls.flatMap(([q]) =>
        q.kind === "before" ? [q.postId] : [],
      ),
    ).toEqual(["50", "200"]);
    lifetime.abort();
  },
);

test.each([false, true])(
  "a failed live read retries before the next unread page (new live head: %s)",
  async (reset) => {
    const { sync, owner, store, teamId, created, lifetime } = fixture(100);
    const channel = "b".repeat(26);
    const state = await owner.catalog();
    state.channels.set(channel, teamId);
    state.visits.set(channel, { at: 10, unread: true });
    owner.catalog.mockResolvedValue(state);
    const second = pending<void>();
    let fills = 0;
    store.unreadContinuation.mockImplementation(async (id) =>
      id === channel && fills < 2
        ? { postId: String(50 - fills), oldest: 50 - fills, windowId: "1" }
        : null,
    );
    const ordinary = owner.page.getMockImplementation();
    if (!ordinary) throw Error("Missing fixture page");
    owner.post.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    owner.page.mockImplementation(async (q, signal) => {
      if (q.kind === "before") {
        if (++fills === 1)
          await sync.notice({
            kind: "posts",
            changes: [
              created("3"),
              ...(reset
                ? [{ ...created("4"), channelId: channel, rootId: null }]
                : []),
            ],
          });
        else await second.promise;
      }
      return ordinary(q, signal);
    });
    vi.useFakeTimers();
    try {
      sync.online(true);
      await vi.waitFor(() =>
        expect(owner.post.mock.calls.length).toBe(reset ? 2 : 1),
      );
      await vi.advanceTimersByTimeAsync(1000);
      await vi.waitFor(() =>
        expect(store.finish).toHaveBeenCalledTimes(reset ? 2 : 1),
      );
      expect(owner.post).toHaveBeenCalledTimes(reset ? 3 : 2);
    } finally {
      second.resolve();
      lifetime.abort();
      vi.useRealTimers();
    }
  },
);

test("the background sweep fetches unread history before a read channel at the top of the catalog", async () => {
  const { sync, owner, store, channelId, teamId, lifetime } = fixture(100);
  const unread = "u".repeat(26);
  const catalog = await owner.catalog();
  catalog.channels.set(unread, teamId);
  catalog.visits.set(unread, { at: 10, unread: true });
  owner.catalog.mockResolvedValue(catalog);
  const held = pending<void>();
  const fetch = owner.page.getMockImplementation();
  if (!fetch) throw Error("Missing fixture page");
  owner.page.mockImplementation(async (q, signal) => {
    if (q.channelId === channelId) await held.promise;
    return fetch(q, signal);
  });
  try {
    sync.online(true);
    await vi.waitFor(() =>
      expect(
        owner.page.mock.calls.some(([q]) => q.channelId === channelId),
      ).toBe(true),
    );
    expect(owner.page.mock.calls[0][0].channelId).toBe(unread);
    expect(
      store.unreadContinuation.mock.calls.some(([id]) => id === unread),
    ).toBe(true);
  } finally {
    held.resolve();
    lifetime.abort();
  }
});

test.each(["maintenance", "unread fill"])(
  "a retried sweep promotes a newly unread channel ahead of retained %s work",
  async (previous) => {
    const { sync, owner, store, channelId, teamId, lifetime } = fixture(100);
    const state = await owner.catalog(),
      unread = "u".repeat(26);
    state.channels.set(unread, teamId);
    if (previous === "unread fill")
      state.visits.set(channelId, { at: 10, unread: true });
    owner.catalog.mockResolvedValue(state);
    owner.page.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 429 })),
    );
    vi.useFakeTimers();
    try {
      sync.online(true);
      await vi.waitFor(() => expect(owner.page).toHaveBeenCalledOnce());
      state.visits.set(channelId, { at: 10, unread: false });
      state.visits.set(unread, { at: 10, unread: true });
      await vi.advanceTimersByTimeAsync(2000);
      await vi.waitFor(() =>
        expect(owner.page.mock.calls.length).toBeGreaterThan(1),
      );
      expect(owner.page.mock.calls[1][0].channelId).toBe(unread);
      expect(
        owner.page.mock.calls.some(
          ([q], index) => index > 1 && q.channelId === channelId,
        ),
      ).toBe(true);
      if (previous === "unread fill")
        expect(store.unreadContinuation).toHaveBeenCalledWith(
          channelId,
          state.collapsed,
          10,
        );
    } finally {
      lifetime.abort();
      vi.useRealTimers();
    }
  },
);

test("unread fills rotate between channels and leave a stationary time cursor for the next sweep", async () => {
  const { sync, owner, store, channelId, teamId, lifetime } = fixture(100);
  const other = "q".repeat(26);
  const state = await owner.catalog();
  state.channels.set(other, teamId);
  owner.catalog.mockResolvedValue(
    Object.assign(state, {
      visits: new Map([
        [channelId, { at: 10, unread: true }],
        [other, { at: 20, unread: true }],
      ]),
    }),
  );
  store.unreadContinuation.mockResolvedValue({
    windowId: "1",
    postId: "p".repeat(26),
    oldest: 30,
  });
  sync.online(true);
  await vi.waitFor(() =>
    expect(store.unreadContinuation).toHaveBeenCalledTimes(4),
  );
  expect(store.unreadContinuation.mock.calls.map(([id]) => id)).toEqual([
    channelId,
    other,
    channelId,
    other,
  ]);
  expect(
    owner.page.mock.calls.filter(([q]) => q.kind === "before"),
  ).toHaveLength(2);
  lifetime.abort();
});

test("disconnected receipts survive until the channel and subscription catalog is confirmed", async () => {
  const { sync, owner, store, address, created, channelId, lifetime, pending } =
    fixture(150);
  const rows = [created("1"), created("2")];
  await sync.notice({ kind: "posts", changes: rows });
  expect(store.queue).toHaveBeenCalledOnce();
  expect(owner.post).not.toHaveBeenCalled();
  sync.online(true);
  await vi.waitFor(() => expect(pending.size).toBe(0));
  expect(owner.post).toHaveBeenCalledOnce();
  expect(owner.thread.mock.calls).toContainEqual([address, true]);
  expect(owner.page.mock.calls.map(([q]) => q.kind)).toEqual(["since"]);
  await sync.notice({
    kind: "followedThreadsChanged",
    change: "updated",
    address: { channelId, threadId: address.rootId },
  });
  await vi.waitFor(() =>
    expect(
      owner.thread.mock.calls.filter((args: unknown[]) => args[1] === true),
    ).toHaveLength(2),
  );
  lifetime.abort();
});

test("a saturated channel with a whole page at one timestamp retains an open checkpoint", async () => {
  const { sync, owner, store, channelId, lifetime } = fixture(100);
  const changes = Array.from({ length: 60 }, (_, n) => {
    const id = String(n).padStart(26, "0");
    return { id, rootId: id, version: 120, createAt: 120 };
  });
  const page = {
    order: changes.map((r) => r.id),
    changes,
    oldest: 120,
    updated: 120,
    limited: false,
  };
  owner.page.mockImplementation(async (q) => {
    if (q.kind === "since") return { ...page, limited: true };
    if (q.kind === "latest") return page;
    throw Error("A strict time cursor cannot verify the other posts at 120");
  });
  sync.online(true);
  await vi.waitFor(() => expect(store.pending).toHaveBeenCalledOnce());
  expect(store.advance).toHaveBeenCalledExactlyOnceWith(
    channelId,
    true,
    { updated: 100, ids: [] },
    { updated: 100, ids: [], incomplete: true },
  );
  sync.online(false);
  sync.online(true);
  await vi.waitFor(() => expect(store.pending).toHaveBeenCalledTimes(2));
  expect(
    owner.page.mock.calls.filter(([q]) => q.kind === "since").map(([q]) => q),
  ).toEqual([
    expect.objectContaining({ since: 99 }),
    expect.objectContaining({ since: 99 }),
  ]);
  expect(store.advance).toHaveBeenCalledOnce();
  lifetime.abort();
});

test("the open view receives the signed journal result for its actual event", async () => {
  const { sync, owner, created, lifetime } = fixture(100);
  const event = created("3");
  const { readEventReceipt } = await import("./channel-event-receipts.ts");
  await sync.notice({ kind: "posts", changes: [event] });
  const result = readEventReceipt([event], lifetime.signal);
  expect(result).toBeDefined();
  sync.online(true);
  await expect(result).resolves.toMatchObject({ result: { kind: "applied" } });
  expect(owner.post).toHaveBeenCalledOnce();
  lifetime.abort();
});

test.each(["old tail", "head saved before interruption"])(
  "reconnect joins three pages of 131 missed channel posts with %s",
  async (saved) => {
    const { sync, owner, store, lifetime, channelId } = fixture(150);
    const rows = Array.from({ length: 132 }, (_, i) => {
      const id = String(i + 1).padStart(26, "0");
      return { id, rootId: id, version: i + 150, createAt: i + 150 };
    }).reverse();
    const old = rows[rows.length - 1];
    owner.tail.mockResolvedValue(saved === "old tail" ? old.id : rows[0].id);
    owner.page.mockImplementation(async (q) => {
      let changes = rows;
      if (q.kind === "latest") changes = rows.slice(0, 60);
      if (q.kind === "before") {
        const cursor = rows.find((row) => row.id === q.postId);
        if (!cursor) throw Error("Unknown channel cursor");
        changes = rows
          .filter((row) => row.createAt < cursor.createAt)
          .slice(0, 60);
      }
      return {
        order: changes.map((r) => r.id),
        changes,
        oldest: changes[changes.length - 1].createAt,
        updated: changes[0].version,
        limited: false,
      };
    });
    sync.online(true);
    await vi.waitFor(() => expect(store.advance).toHaveBeenCalled());
    expect(owner.page.mock.calls.map(([q]) => q.kind)).toEqual([
      "since",
      "latest",
      "before",
      "before",
    ]);
    expect(store.advance).toHaveBeenCalledExactlyOnceWith(
      channelId,
      true,
      { updated: 150, ids: [] },
      { updated: 281, ids: [rows[0].id], threads: { ["r".repeat(26)]: 281 } },
    );
    lifetime.abort();
  },
);

test("the open channel shares the signed head for the announced root and receives its cutoff", async () => {
  const { sync, owner, created, lifetime, pending } = fixture(100);
  const event = { ...created("3"), rootId: null };
  const { readEventReceipt } = await import("./channel-event-receipts.ts");
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const response = {
    order: [],
    changes: [],
    oldest: 100,
    updated: 100,
    limited: true,
    cutoff: 75,
  } as HistoryPageReceipt & { cutoff: number };
  owner.page.mockImplementation(async (q) => {
    if (q.kind === "latest") {
      await held;
      return response;
    }
    return { ...response, limited: false };
  });
  await sync.notice({ kind: "posts", changes: [event] });
  const result = readEventReceipt([event], lifetime.signal, true);
  sync.online(true);
  await vi.waitFor(() =>
    expect(owner.page).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "latest" }),
      expect.any(AbortSignal),
    ),
  );
  expect(pending.has(event.postId)).toBe(true);
  release();
  await expect(result).resolves.toMatchObject({
    head: { collapsed: true, cutoff: 75 },
  });
  expect(
    owner.page.mock.calls.filter(([q]) => q.kind === "latest"),
  ).toHaveLength(1);
  expect(
    (await readEventReceipt([event], lifetime.signal, false))?.head,
  ).toBeUndefined();
  lifetime.abort();
});

test("a signed channel refusal reaches the open draft before an unrelated channel finishes", async () => {
  const { sync, owner, created, channelId, address, lifetime } = fixture(100);
  const other = "b".repeat(26);
  owner.catalog.mockResolvedValue({
    collapsed: true,
    channels: new Map([
      [channelId, address.teamId],
      [other, address.teamId],
    ]),
    visits: new Map(),
    threads: new Map(),
  });
  const hold = pending<void>();
  const started = pending<void>();
  owner.page.mockImplementation(async (q) => {
    if (q.kind === "latest" && q.channelId === channelId)
      throw new ResponseError(new Response(null, { status: 403 }));
    if (q.kind === "latest" && q.channelId === other) {
      started.resolve();
      await hold.promise;
    }
    return {
      order: [],
      changes: [],
      updated: 100,
      oldest: 100,
      limited: false,
    };
  });
  const root = { ...created("1"), rootId: null };
  const peer = { ...created("2"), rootId: null, channelId: other };
  await sync.notice({ kind: "posts", changes: [root, peer] });
  const { readEventReceipt } = await import("./channel-event-receipts.ts");
  sync.online(true);
  try {
    await started.promise;
    await expect(
      readEventReceipt([root], lifetime.signal, true),
    ).resolves.toMatchObject({
      channelDenied: true,
      refused: [root.postId],
    });
  } finally {
    hold.resolve();
    lifetime.abort();
  }
});

test("62 changes at the same millisecond keep the old mark until every live ID is accounted for", async () => {
  const { sync, owner, store, lifetime, channelId } = fixture(100);
  const changes = Array.from({ length: 62 }, (_, index) => {
    const id = String(index + 1).padStart(26, "0");
    return { id, rootId: id, version: 120, createAt: 120 };
  });
  let removed = false;
  owner.page.mockImplementation(async (query) => {
    let rows = changes.slice(0, 60);
    if (query.kind === "since") {
      rows = changes.map((row, index) =>
        removed && index >= 60 ? { ...row, version: 125, deleted: true } : row,
      );
    } else if (query.kind !== "latest")
      throw Error("A strict time cursor cannot cross this page");
    return {
      order: rows.map((r) => r.id),
      changes: rows,
      oldest: 120,
      updated: Math.max(...rows.map((r) => r.version)),
      limited: false,
    };
  });
  sync.online(true);
  await vi.waitFor(() => expect(store.advance).toHaveBeenCalledOnce());
  const open = { updated: 100, ids: [], incomplete: true };
  expect(store.advance).toHaveBeenLastCalledWith(
    channelId,
    true,
    { updated: 100, ids: [] },
    open,
  );
  sync.online(false);
  removed = true;
  sync.online(true);
  await vi.waitFor(() => expect(store.advance).toHaveBeenCalledTimes(2));
  expect(store.advance).toHaveBeenLastCalledWith(channelId, true, open, {
    updated: 125,
    ids: changes.slice(60).map((r) => r.id),
    threads: { ["r".repeat(26)]: 125 },
  });
  lifetime.abort();
});

test("returning online resumes a partially filled followed thread without a new event", async () => {
  const { sync, owner, store, lifetime, address } = fixture(100);
  let stop!: (error: Error) => void;
  owner.thread.mockImplementationOnce(
    () =>
      new Promise<void>((_, reject) => {
        stop = reject;
      }),
  );
  owner.cancel.mockImplementation(() => {
    stop?.(new DOMException("Offline", "AbortError"));
    return [];
  });
  sync.online(true);
  await vi.waitFor(() => expect(store.checkpoint).toHaveBeenCalledOnce());
  sync.online(false);
  await Promise.resolve();
  sync.online(true);
  await vi.waitFor(() =>
    expect(owner.thread.mock.calls).toEqual([
      [address, false, true],
      [address, false, true],
    ]),
  );
  lifetime.abort();
});

test("an unfollow notice removes only the background reason for its root", async () => {
  const { sync, owner, address, lifetime } = fixture();
  await sync.notice({
    kind: "followedThreadsChanged",
    change: "following",
    threadId: address.rootId,
    following: false,
  });
  const predicate = owner.cancel.mock.calls[0][0];
  expect(predicate(address, false)).toBe(true);
  expect(predicate(address, true)).toBe(false);
  expect(predicate({ ...address, rootId: "another" }, false)).toBe(false);
  lifetime.abort();
});

test("leaving a channel stops its visited threads and preserves a visit elsewhere", async () => {
  const { sync, owner, store, address, lifetime } = fixture();
  await sync.notice({
    kind: "ownChannelMembership",
    change: "left",
    channelId: address.channelId,
  });
  expect(store.forget).toHaveBeenCalledWith(address.channelId);
  expect(owner.cancel).toHaveBeenCalledOnce();
  const predicate = owner.cancel.mock.calls[0][0];
  expect(predicate(address, true)).toBe(true);
  expect(predicate({ ...address, channelId: "another" }, true)).toBe(false);
  lifetime.abort();
});

test("upgrading a complete older followed thread reconciles its edit before publishing channel and thread marks", async () => {
  const { sync, owner, store, channelId, address, lifetime } = fixture();
  store.oldestThreadMember.mockResolvedValue(100);
  owner.page.mockImplementation(async (q) => {
    const changes =
      q.kind === "since"
        ? [
            {
              id: "p".repeat(26),
              rootId: address.rootId,
              version: 150,
              createAt: 70,
            },
          ]
        : [];
    return {
      order: changes.map((r) => r.id),
      changes,
      oldest: 200,
      updated: q.kind === "latest" ? 200 : 150,
      limited: false,
    };
  });
  sync.online(true);
  await vi.waitFor(async () =>
    expect(await store.checkpoint()).toMatchObject({
      threads: { [address.rootId]: 200 },
    }),
  );
  expect(owner.thread).toHaveBeenCalledWith(address, false, true);
  expect(owner.page).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "since", since: 99 }),
    expect.any(AbortSignal),
  );
  expect(owner.thread).toHaveBeenCalledWith(address, true);
  expect(store.advance).toHaveBeenLastCalledWith(
    channelId,
    true,
    { updated: 200, ids: [] },
    { updated: 200, ids: [], threads: { [address.rootId]: 200 } },
  );
  lifetime.abort();
});

test("a first fresh socket after REST preparation reconciles once for its generation", async () => {
  const { sync, owner, store, lifetime } = fixture(150);
  sync.online(true);
  await vi.waitFor(() => expect(store.advance).toHaveBeenCalledTimes(1));
  sync.freshQueue(2);
  sync.freshQueue(2);
  await vi.waitFor(() => expect(store.advance).toHaveBeenCalledTimes(2));
  expect(
    owner.page.mock.calls.filter(([q]) => q.kind === "since"),
  ).toHaveLength(2);
  lifetime.abort();
});

test("an event-triggered fill retries only after the server's two-minute delay", async () => {
  vi.useFakeTimers();
  const { sync, owner, address, lifetime } = fixture(150);
  try {
    sync.online(true);
    await vi.advanceTimersByTimeAsync(0);
    owner.thread.mockClear();
    owner.thread.mockRejectedValueOnce(
      new ResponseError(
        new Response(null, { status: 429, headers: { "retry-after": "120" } }),
      ),
    );
    await sync.notice({
      kind: "followedThreadsChanged",
      change: "updated",
      address: { channelId: address.channelId, threadId: address.rootId },
    });
    await vi.advanceTimersByTimeAsync(119999);
    expect(owner.thread).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(owner.thread).toHaveBeenCalledTimes(2);
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});

test("a fresh queue delivers a confirmed channel's live receipt while another team's directory is held", async () => {
  const {
    sync,
    owner,
    store,
    created,
    channelId,
    address: { teamId },
    lifetime,
  } = fixture(200);
  const { readEventReceipt } = await import("./channel-event-receipts.ts");
  const other = "o".repeat(26),
    visibleTeam = "b".repeat(26);
  const view = new AbortController();
  for (const handle of [view, lifetime])
    bindAccountDirectoryReads("https://chat.test", "viewer", handle.signal);
  const state = {
    collapsed: true,
    channels: new Map([
      [channelId, teamId],
      [other, visibleTeam],
    ]),
    visits: new Map(),
    threads: new Map(),
  };
  owner.catalog.mockResolvedValue(state);
  const held = pending<void>();
  const started = pending<void>();
  try {
    sync.online(true);
    await vi.waitFor(() => expect(owner.page).toHaveBeenCalled());
    const visible = sidebarReadsFor(view.signal, visibleTeam).action(
      view.signal,
      () => held.promise,
    );
    owner.catalog.mockImplementationOnce(async () => {
      started.resolve();
      await sidebarReadsFor(lifetime.signal, visibleTeam).background(
        lifetime.signal,
        async () => {},
      );
      return { ...state, channels: new Map([[channelId, teamId]]) };
    });
    sync.freshQueue(2);
    await started.promise;
    owner.isMember.mockImplementation(async (_team, id) => id === channelId);
    const allowed = created("1");
    const uncertain = { ...created("2"), channelId: other };
    await sync.notice({ kind: "posts", changes: [uncertain, allowed] });
    await expect(
      readEventReceipt([allowed], lifetime.signal),
    ).resolves.toMatchObject({ result: { kind: "applied" } });
    expect(owner.isMember).toHaveBeenCalledWith(
      teamId,
      channelId,
      expect.any(AbortSignal),
    );
    expect(owner.post.mock.calls.map(([id]) => id)).toEqual([channelId]);
    expect(store.finish).toHaveBeenCalledTimes(1);
    held.resolve();
    await visible;
    await expect(
      readEventReceipt([uncertain], lifetime.signal),
    ).resolves.toMatchObject({ channelDenied: true });
  } finally {
    held.resolve();
    view.abort();
    lifetime.abort();
  }
});

test.each([true, false])(
  "a completed catalog cancels a held membership probe and settles the pending row (member=%s)",
  async (member) => {
    const { sync, owner, store, created, channelId, address, lifetime } =
      fixture(200);
    const { readEventReceipt } = await import("./channel-event-receipts.ts");
    const directory = pending<void>(),
      entered = pending<void>(),
      probe = pending<boolean>();
    try {
      sync.online(true);
      await vi.waitFor(() => expect(owner.page).toHaveBeenCalled());
      owner.catalog.mockImplementationOnce(async () => {
        entered.resolve();
        await directory.promise;
        return {
          collapsed: true,
          channels: new Map(member ? [[channelId, address.teamId]] : []),
          visits: new Map(),
          threads: new Map(),
        };
      });
      sync.freshQueue(2);
      await entered.promise;
      owner.isMember.mockImplementationOnce((_team, _channel, signal) =>
        waitForActiveRead(signal, probe.promise),
      );
      const event = created("1");
      await sync.notice({ kind: "posts", changes: [event] });
      await vi.waitFor(() => expect(owner.isMember).toHaveBeenCalledOnce());
      const receipt = readEventReceipt([event], lifetime.signal);
      directory.resolve();
      await vi.waitFor(() =>
        expect(owner.isMember.mock.calls[0][2].aborted).toBe(true),
      );
      await expect(receipt).resolves.toMatchObject(
        member ? { result: { kind: "applied" } } : { channelDenied: true },
      );
      expect(owner.post).toHaveBeenCalledTimes(Number(member));
      if (member)
        await vi.waitFor(() => expect(store.finish).toHaveBeenCalledOnce());
      probe.resolve(!member);
      await new Promise((done) => setTimeout(done, 0));
      expect(owner.post).toHaveBeenCalledTimes(Number(member));
    } finally {
      directory.resolve();
      probe.resolve(false);
      lifetime.abort();
    }
  },
);

test.each([
  [503, false],
  [429, false],
  [429, true],
] as const)(
  "a warm membership probe returning %i respects the signed catalog and account deadline (same turn=%s)",
  async (status, sameTurn) => {
    vi.useFakeTimers();
    const { sync, owner, store, created, lifetime } = fixture(200);
    const { readEventReceipt } = await import("./channel-event-receipts.ts");
    const directory = pending<void>();
    try {
      sync.online(true);
      await vi.advanceTimersByTimeAsync(0);
      const state = await owner.catalog.mock.results[0].value;
      owner.catalog.mockImplementationOnce(async () => {
        await directory.promise;
        return state;
      });
      sync.freshQueue(2);
      await vi.advanceTimersByTimeAsync(0);
      let refuse!: (error: unknown) => void;
      const membership = new Promise<boolean>((_, reject) => {
        refuse = reject;
      });
      owner.isMember.mockReturnValueOnce(membership);
      const event = created("7");
      await sync.notice({ kind: "posts", changes: [event] });
      const receipt = readEventReceipt([event], lifetime.signal);
      await vi.advanceTimersByTimeAsync(0);
      expect(owner.isMember).toHaveBeenCalledOnce();
      refuse(
        new ResponseError(
          new Response(null, { status, headers: { "Retry-After": "120" } }),
        ),
      );
      if (!sameTurn) await vi.advanceTimersByTimeAsync(0);
      directory.resolve();
      await vi.advanceTimersByTimeAsync(0);
      if (status === 429) {
        await vi.advanceTimersByTimeAsync(119999);
        expect(owner.post).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
      }
      expect(store.finish).toHaveBeenCalledOnce();
      await expect(receipt).resolves.toMatchObject({
        result: { kind: "applied" },
      });
    } finally {
      directory.resolve();
      lifetime.abort();
      vi.useRealTimers();
    }
  },
);

test.each([true, false])(
  "a confirmed live head survives catalog completion only while its membership holds (member=%s)",
  async (member) => {
    const { sync, owner, created, lifetime, store } = fixture(200);
    const { readEventReceipt } = await import("./channel-event-receipts.ts");
    const directory = pending<void>(),
      head = pending<void>(),
      started = pending<AbortSignal>();
    try {
      sync.online(true);
      await vi.waitFor(() => expect(store.advance).toHaveBeenCalled());
      const previous = await owner.catalog.mock.results[0].value;
      owner.catalog.mockImplementationOnce(async () => {
        await directory.promise;
        return {
          ...previous,
          channels: member ? previous.channels : new Map(),
          visits: new Map(),
          threads: new Map(),
        };
      });
      sync.freshQueue(2);
      await vi.waitFor(() => expect(owner.catalog).toHaveBeenCalledTimes(2));
      const page = owner.page.getMockImplementation();
      if (!page) throw Error("Missing signed page fixture");
      owner.page.mockImplementation(async (q, signal) => {
        if (q.kind === "latest") {
          started.resolve(signal);
          await head.promise;
          signal.throwIfAborted();
        }
        return page(q, signal);
      });
      const event = { ...created("6"), rootId: null };
      await sync.notice({ kind: "posts", changes: [event] });
      const receipt = readEventReceipt([event], lifetime.signal, true);
      const signal = await started.promise;
      directory.resolve();
      await new Promise((done) => setTimeout(done, 0));
      expect(signal.aborted).toBe(!member);
      head.resolve();
      await expect(receipt).resolves.toMatchObject(
        member ? { head: { collapsed: true } } : { channelDenied: true },
      );
      expect(owner.post).toHaveBeenCalledOnce();
      expect(
        owner.page.mock.calls.filter(([q]) => q.kind === "latest"),
      ).toHaveLength(1);
    } finally {
      directory.resolve();
      head.resolve();
      lifetime.abort();
    }
  },
);

test("a native membership rate limit received before catalog cancellation delays live work", async () => {
  vi.useFakeTimers();
  const { sync, owner, created, store, lifetime } = fixture(200);
  const { readEventReceipt } = await import("./channel-event-receipts.ts");
  const directory = pending<void>();
  const user = "v".repeat(26);
  mockIPC(async (command) => {
    if (
      command === "open_rest_connection" ||
      command === "prepare_rest_request"
    )
      return 17;
    if (command === "send_rest_request")
      return { status: 429, headers: [["Retry-After", "120"]], hasBody: false };
  });
  const account = await openAccountRestConnection(
    "https://rate-limit.test",
    user,
  );
  const generated = ChannelsApi.prototype.getChannelMembersForUserRaw;
  const signed = vi
    .spyOn(ChannelsApi.prototype, "getChannelMembersForUserRaw")
    .mockImplementation(async function (this: ChannelsApi, ...args) {
      try {
        return await generated.apply(this, args);
      } catch (error) {
        expect(error).toBeInstanceOf(ResponseError);
        directory.resolve();
        throw error;
      }
    });
  try {
    sync.online(true);
    await vi.advanceTimersByTimeAsync(0);
    const previous = await owner.catalog.mock.results[0].value;
    owner.catalog.mockImplementationOnce(async () => {
      await directory.promise;
      return previous;
    });
    sync.freshQueue(2);
    await vi.advanceTimersByTimeAsync(0);
    owner.isMember.mockImplementation(
      async (team, channel, signal) =>
        (await account.readOwnChannelMembership(team, channel, signal)) ===
        "member",
    );
    const event = created("7");
    await sync.notice({ kind: "posts", changes: [event] });
    const receipt = readEventReceipt([event], lifetime.signal);
    await vi.advanceTimersByTimeAsync(119999);
    expect(signed).toHaveBeenCalledOnce();
    expect(owner.post).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(store.finish).toHaveBeenCalledOnce();
    await expect(receipt).resolves.toMatchObject({
      result: { kind: "applied" },
    });
  } finally {
    directory.resolve();
    lifetime.abort();
    signed.mockRestore();
    await account.close();
    clearMocks();
    vi.useRealTimers();
  }
});

test.each([403, 404])(
  "a previous team's %i leaves a shared channel for the new team's signed directory",
  async (status) => {
    vi.useFakeTimers();
    const { sync, owner, channelId, created, store, lifetime } = fixture(200);
    const directory = pending<void>();
    try {
      sync.online(true);
      await vi.advanceTimersByTimeAsync(0);
      const previous = await owner.catalog.mock.results[0].value;
      owner.catalog.mockImplementationOnce(async () => {
        await directory.promise;
        return {
          ...previous,
          channels: new Map([[channelId, "z".repeat(26)]]),
        };
      });
      sync.freshQueue(2);
      await vi.advanceTimersByTimeAsync(0);
      owner.isMember.mockRejectedValueOnce(
        new ResponseError(new Response(null, { status })),
      );
      await sync.notice({ kind: "posts", changes: [created("7")] });
      await vi.advanceTimersByTimeAsync(0);
      expect(owner.post).not.toHaveBeenCalled();
      directory.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.finish).toHaveBeenCalledOnce();
    } finally {
      directory.resolve();
      lifetime.abort();
      vi.useRealTimers();
    }
  },
);

test("the foreground receives each post only from its accepted journal revision", async () => {
  const { created, lifetime } = fixture();
  const { accountPostReceipts, readEventReceipt } = await import(
    "./channel-event-receipts.ts"
  );
  const journal = accountPostReceipts();
  const events = ["1", "2", "3"].map(created);
  for (const receipt of journal.track(events)) receipt.revision = "1";
  const result = readEventReceipt(events, lifetime.signal);
  const updated = { ...events[2], kind: "edited" as const };
  const [newer] = journal.track([updated]);
  newer.revision = "2";
  journal.commit(
    events.map((e) => ({ ...e, revision: "1" })),
    {
      result: { kind: "applied" },
      changes: [],
      refused: events.map((e) => e.postId),
    },
  );
  journal.commit([{ ...updated, revision: "2" }], {
    result: { kind: "applied" },
    changes: [],
    archived: [updated.postId],
  });
  await expect(result).resolves.toMatchObject({
    refused: events.slice(0, 2).map((e) => e.postId),
    archived: [updated.postId],
  });
  lifetime.abort();
});

test("a cold restricted channel prepares followed threads and rechecks omitted bodies", async () => {
  const { sync, owner, store, address, lifetime } = fixture();
  const omitted = "o".repeat(26);
  store.members.mockImplementation(async (_channel, _root, after) =>
    after ? [] : [{ id: omitted, reply: true }],
  );
  owner.page.mockResolvedValue({
    order: [address.rootId],
    changes: [],
    updated: 200,
    oldest: 200,
    limited: true,
  });
  sync.online(true);
  await vi.waitFor(() =>
    expect(owner.thread).toHaveBeenCalledExactlyOnceWith(address, false, true),
  );
  expect(store.advance.mock.calls.at(-1)?.[3]).toEqual({
    updated: 0,
    incomplete: true,
    ids: [],
  });
  sync.online(false);
  sync.online(true);
  await vi.waitFor(() => expect(owner.thread).toHaveBeenCalledTimes(2));
  expect(owner.page.mock.calls.map(([q]) => q.kind)).toEqual([
    "latest",
    "latest",
  ]);
  await vi.waitFor(() => expect(owner.verifyPost.mock.calls).toHaveLength(2));
  lifetime.abort();
});

test("the first channel watermark includes edits to pre-upgrade windows", async () => {
  const { sync, owner, store, lifetime, channelId } = fixture();
  const id = "o".repeat(26);
  store.oldestMember.mockResolvedValue(100);
  const edited = { id, rootId: id, createAt: 100, version: 150 };
  const head = Array.from({ length: 60 }, (_, i) => {
    const id = String(i).padStart(26, "0");
    return { id, rootId: id, createAt: 200 - i, version: 200 - i };
  });
  owner.page.mockImplementation(async (q) => {
    const changes =
      q.kind === "since"
        ? [...head, edited]
        : q.kind === "before"
          ? [edited]
          : head;
    return {
      order: changes.map((r) => r.id),
      changes,
      updated: Math.max(...changes.map((r) => r.version)),
      oldest: Math.min(...changes.map((r) => r.createAt)),
      limited: false,
    };
  });
  const catalog = await owner.catalog();
  catalog.threads.clear();
  owner.catalog.mockResolvedValue(catalog);
  sync.online(true);
  await vi.waitFor(() => expect(store.advance).toHaveBeenCalledTimes(2));
  expect(owner.page.mock.calls[1][0]).toMatchObject({
    kind: "since",
    since: 99,
  });
  expect(store.advance.mock.calls[0][3].updated).toBe(100);
  expect(owner.page.mock.calls.some(([q]) => q.kind === "before")).toBe(true);
  expect(store.advance.mock.calls[1][3].updated).toBe(200);
  expect(store.oldestMember).toHaveBeenCalledWith(channelId, true);
  lifetime.abort();
});

test("a replacement queue takes the next sweep after a held final SQLite checkpoint", async () => {
  const { sync, owner, store, lifetime } = fixture(100);
  const started = pending<void>(),
    finish = pending<boolean>();
  store.advance.mockImplementationOnce(async () => {
    started.resolve();
    return finish.promise;
  });
  sync.online(true);
  await started.promise;
  await sync.notice({ kind: "reconcile" });
  finish.resolve(true);
  await vi.waitFor(() => expect(owner.catalog).toHaveBeenCalledTimes(2));
  const signals = vi.mocked(owner.catalog).mock.calls as unknown as [
    AbortSignal,
  ][];
  expect(signals[0][0].aborted).toBe(true);
  expect(signals[1][0].aborted).toBe(false);
  lifetime.abort();
});

test("a replaced queue resumes a visited unfollowed thread only after confirming its channel", async () => {
  const { sync, owner, store, address, lifetime } = fixture(100);
  const visit = { ...address, rootId: "v".repeat(26) };
  const missing = {
    ...visit,
    channelId: "x".repeat(26),
    rootId: "z".repeat(26),
  };
  sync.online(true);
  await vi.waitFor(() => expect(store.advance).toHaveBeenCalled());
  owner.cancel.mockReturnValueOnce([visit, missing]);
  await sync.notice({ kind: "reconcile" });
  await vi.waitFor(() =>
    expect(owner.resumeVisit).toHaveBeenCalledExactlyOnceWith(visit),
  );
  lifetime.abort();
});

test("capped recovery rechecks the signed bodies outside the channel head", async () => {
  const { sync, owner, store, address, lifetime } = fixture(100);
  const id = "o".repeat(26);
  store.members.mockImplementation(async (_c, _m, after) =>
    after ? [] : [{ id, reply: false }],
  );
  owner.page.mockImplementation(async (q) => ({
    changes: [],
    order: [],
    oldest: 200,
    updated: 200,
    limited: q.kind === "since",
  }));
  sync.online(true);
  await vi.waitFor(() =>
    expect(owner.summary).toHaveBeenCalledWith(
      { ...address, rootId: id },
      expect.any(AbortSignal),
    ),
  );
  expect(store.advance.mock.calls.at(-1)?.[3]).toMatchObject({
    updated: 100,
    incomplete: true,
  });
  lifetime.abort();
});

test("a deleted event publishes its local removal while another post waits for REST", async () => {
  const { sync, owner, store, created, channelId, lifetime } = fixture(100);
  const begun = pending<void>(),
    release = pending<void>();
  owner.post.mockImplementationOnce(async () => {
    begun.resolve();
    await release.promise;
    return { result: { kind: "applied" }, changes: [] };
  });
  const first = created("7");
  await sync.notice({ kind: "posts", changes: [first] });
  sync.online(true);
  await begun.promise;
  const deleted = {
    channelId,
    rootId: first.rootId,
    postId: created("8").postId,
    kind: "deleted" as const,
  };
  const removed = { kind: "remove" as const, id: deleted.postId, channelId };
  store.queue.mockResolvedValueOnce({
    revision: "2",
    deletions: {
      [channelId]: { kind: "applied", confirmed: [], changes: [removed] },
    },
  });
  await sync.notice({ kind: "posts", changes: [deleted] });
  const { readEventReceipt } = await import("./channel-event-receipts.ts");
  await expect(
    readEventReceipt([deleted], lifetime.signal),
  ).resolves.toMatchObject({ changes: [removed] });
  expect(owner.post).toHaveBeenCalledOnce();
  release.resolve();
  lifetime.abort();
});

test("connections to one account share a background slot and another account can proceed", async () => {
  const { accountBackgroundPages } = await import("./thread-history-sync.ts");
  const thread = accountBackgroundPages("https://chat.test", "reader");
  const channel = accountBackgroundPages("https://chat.test", "reader");
  const peer = accountBackgroundPages("https://chat.test", "other");
  const started = pending<void>(),
    release = pending<void>();
  const signal = new AbortController().signal;
  const filling = thread(signal, async () => {
    started.resolve();
    await release.promise;
  });
  await started.promise;
  const page = vi.fn(async () => 42);
  const next = channel(signal, page);
  await expect(peer(signal, async () => 7)).resolves.toBe(7);
  expect(page).not.toHaveBeenCalled();
  release.resolve();
  await filling;
  await expect(next).resolves.toBe(42);
});

test("acknowledged journal receipts survive a transient read and receive subsequent notices", async () => {
  vi.useFakeTimers();
  const { sync, owner, created, lifetime, store } = fixture(100);
  try {
    owner.post.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 503 })),
    );
    const first = created("1");
    await sync.notice({ kind: "posts", changes: [first] });
    const { readEventReceipt } = await import("./channel-event-receipts.ts");
    const received = readEventReceipt([first], lifetime.signal);
    sync.online(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(owner.post).toHaveBeenCalledOnce();
    const next = created("2");
    await sync.notice({ kind: "posts", changes: [next] });
    const following = readEventReceipt([next], lifetime.signal);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(received).resolves.toMatchObject({
      result: { kind: "applied" },
    });
    await expect(following).resolves.toMatchObject({
      result: { kind: "applied" },
    });
    expect(store.finish).toHaveBeenCalledTimes(2);
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});

test("visiting an unfollowed upgraded thread reconciles edits and deletions below the channel mark", async () => {
  const { sync, owner, store, address, lifetime } = fixture(200);
  store.oldestThreadMember.mockResolvedValue(100);
  const old = [
    { id: "z".repeat(26), rootId: address.rootId, version: 150, createAt: 100 },
    {
      id: "x".repeat(26),
      rootId: address.rootId,
      version: 151,
      createAt: 90,
      deleted: true,
    },
  ];
  owner.page.mockImplementation(async (q) => {
    if (q.kind !== "since")
      throw Error("Expected channel delta including deletions");
    const changes = old.filter((r) => r.version >= q.since);
    return {
      changes,
      order: changes.map((r) => r.id),
      updated: changes.at(-1)?.version ?? 0,
      oldest: 90,
      limited: false,
    };
  });
  const visit = await sync.reconcileVisit(address, lifetime.signal);
  expect(visit.verify).toBe(false);
  expect(store.advance).not.toHaveBeenCalled();
  await visit.afterFill?.();
  expect(owner.page.mock.calls[0][0]).toMatchObject({
    kind: "since",
    since: 99,
    collapsedThreads: false,
    skipFetchThreads: true,
  });
  expect(store.advance.mock.calls.at(-1)?.[3]).toMatchObject({
    updated: 200,
    threads: { [address.rootId]: 151 },
  });
  expect((await sync.reconcileVisit(address, lifetime.signal)).verify).toBe(
    false,
  );
  expect(owner.page.mock.calls[1][0]).toMatchObject({
    kind: "since",
    since: 150,
  });
  expect(store.oldestThreadMember).toHaveBeenCalledOnce();
  lifetime.abort();
});
test("channel repairs do not wait for a held followed-thread backfill", async () => {
  const { sync, owner, store, lifetime, address } = fixture(200);
  const held = pending<void>();
  owner.thread.mockImplementation(() => held.promise);
  sync.online(true);
  try {
    await vi.waitFor(() => expect(store.advance).toHaveBeenCalled());
    expect(owner.page.mock.calls.map(([q]) => q.kind)).toEqual(["since"]);
    expect(owner.thread).toHaveBeenCalledWith(address, false, true);
  } finally {
    held.resolve();
    lifetime.abort();
  }
});

test("a stale joined channel cannot reject a live receipt in another channel", async () => {
  const { sync, owner, store, address, channelId, created, lifetime } =
    fixture(200);
  const peer = "n".repeat(26);
  owner.catalog.mockResolvedValue({
    collapsed: true,
    channels: new Map([
      [channelId, address.teamId],
      [peer, address.teamId],
    ]),
    visits: new Map(),
    threads: new Map(),
  });
  const started = pending<void>(),
    release = pending<void>();
  owner.confirmAbsent.mockResolvedValue(true);
  owner.page.mockImplementation(async (q) => {
    if (q.channelId === channelId) {
      started.resolve();
      await release.promise;
      throw new ResponseError(new Response(null, { status: 403 }));
    }
    return {
      changes: [],
      order: [],
      oldest: 200,
      updated: 200,
      limited: false,
    };
  });
  sync.online(true);
  await started.promise;
  const event = { ...created("7"), channelId: peer };
  await sync.notice({ kind: "posts", changes: [event] });
  const { readEventReceipt } = await import("./channel-event-receipts.ts");
  const receipt = readEventReceipt([event], lifetime.signal);
  release.resolve();
  await expect(receipt).resolves.toMatchObject({ result: { kind: "applied" } });
  expect(store.forget).toHaveBeenCalledExactlyOnceWith(channelId);
  expect(owner.confirmAbsent).toHaveBeenCalledWith(
    address.teamId,
    channelId,
    expect.any(AbortSignal),
  );
  lifetime.abort();
});
test("a new visit gets a turn between individual checks of a capped delta", async () => {
  const { accountThreadHistorySync } = await import("./thread-history-sync.ts");
  const { sync, store, owner, address, lifetime } = fixture(100);
  const other = {
    ...address,
    rootId: "b".repeat(26),
    channelId: "d".repeat(26),
  };
  const held = pending<void>(),
    started = pending<void>();
  const trace: string[] = [];
  const ids = Array.from({ length: 60 }, (_, i) => String(i).padStart(26, "0"));
  store.members.mockImplementation(async (_, root, after) =>
    root === address.rootId && !after
      ? ids.map((id) => ({ id, reply: true }))
      : [],
  );
  owner.page.mockImplementation(async (q) => {
    trace.push(q.channelId);
    return {
      changes: [],
      order: [],
      oldest: 100,
      updated: 100,
      limited: q.channelId === address.channelId,
    };
  });
  owner.verifyPost.mockImplementation(async (_, id) => {
    trace.push(id);
    started.resolve();
    await held.promise;
  });
  const worker = accountThreadHistorySync(
    lifetime.signal,
    async () => ({ kind: "unavailable", reason: "root" }),
    async () => ({ kind: "page", next: null }),
    sync.reconcileVisit,
  );
  const first = worker.ensure(address, false, false, true);
  await started.promise;
  const second = worker.ensure(other, false, false, true);
  held.resolve();
  await Promise.all([first, second]);
  expect(trace).toEqual([
    address.channelId,
    ids[0],
    other.channelId,
    ...ids.slice(1),
  ]);
  expect(store.advance).not.toHaveBeenCalled();
  lifetime.abort();
});

test("a failed body check retries the same ID and stops on cancellation", async () => {
  const { sync, store, owner, address, lifetime } = fixture(100);
  store.members.mockResolvedValueOnce(
    ["a".repeat(26), "b".repeat(26)].map((id) => ({ id, reply: true })),
  );
  owner.page.mockResolvedValue({
    changes: [],
    order: [],
    oldest: 100,
    updated: 100,
    limited: true,
  });
  owner.verifyPost.mockRejectedValueOnce(new Error("offline"));
  const { checkNext } = await sync.reconcileVisit(address, lifetime.signal);
  if (!checkNext) throw Error("Expected a capped visit");
  await expect(checkNext()).rejects.toThrow("offline");
  await checkNext();
  lifetime.abort();
  await expect(checkNext()).rejects.toThrow();
  expect(owner.verifyPost.mock.calls.map(([, id]) => id)).toEqual([
    "a".repeat(26),
    "a".repeat(26),
  ]);
  expect(store.advance).not.toHaveBeenCalled();
});

test("a capped visit checks thread-only bodies omitted by the signed delta", async () => {
  const { sync, owner, store, address, lifetime } = fixture(200);
  const saved = "d".repeat(26);
  store.members.mockImplementation(async (_channel, root, after) =>
    root === address.rootId && !after ? [{ id: saved, reply: true }] : [],
  );
  owner.page.mockResolvedValue({
    changes: [],
    order: [],
    oldest: 100,
    updated: 200,
    limited: true,
  });
  const visit = await sync.reconcileVisit(address, lifetime.signal);
  expect(visit.verify).toBe(true);
  expect(await visit.checkNext?.()).toBe(false);
  expect(await visit.checkNext?.()).toBe(true);
  expect(owner.verifyPost).toHaveBeenCalledExactlyOnceWith(
    address.channelId,
    saved,
    lifetime.signal,
  );
  expect(store.advance).not.toHaveBeenCalled();
  lifetime.abort();
});

test.each([
  [503, 1000],
  [429, 120000],
])(
  "a wrapped catalog %i preserves the waiting journal through its retry deadline",
  async (status, wait) => {
    vi.useFakeTimers();
    const { sync, owner, created, lifetime } = fixture(200);
    try {
      const { atDirectoryStep } = await import("./account-directory-error.ts");
      const { readEventReceipt } = await import("./channel-event-receipts.ts");
      const held = pending<void>(),
        started = pending<void>();
      owner.catalog.mockImplementationOnce(() =>
        atDirectoryStep("teams", async () => {
          started.resolve();
          await held.promise;
          throw new ResponseError(
            new Response(null, { status, headers: { "Retry-After": "120" } }),
          );
        }),
      );
      sync.online(true);
      await started.promise;
      const event = created("7");
      await sync.notice({ kind: "posts", changes: [event] });
      const receipt = readEventReceipt([event], lifetime.signal);
      held.resolve();
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(owner.catalog).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      await expect(receipt).resolves.toMatchObject({
        result: { kind: "applied" },
      });
      expect(owner.catalog).toHaveBeenCalledTimes(2);
    } finally {
      lifetime.abort();
      vi.useRealTimers();
    }
  },
);

test("a rate-limited thread delays a channel page for the same login", async () => {
  vi.useFakeTimers();
  try {
    const { accountBackgroundPages } = await import("./thread-history-sync.ts");
    const queue = accountBackgroundPages("https://chat.test", "limited");
    const signal = new AbortController().signal;
    const limited = new ResponseError(
      new Response(null, { status: 429, headers: { "retry-after": "120" } }),
    );
    await expect(
      queue(signal, async () => {
        throw limited;
      }),
    ).rejects.toBe(limited);
    const read = vi.fn(async () => 42);
    const channel = queue(signal, read);
    await vi.advanceTimersByTimeAsync(119999);
    expect(read).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(channel).resolves.toBe(42);
  } finally {
    vi.useRealTimers();
  }
});

test.each(["unfollow", "archive"] as const)(
  "a held catalog cannot restore background eligibility after %s",
  async (event) => {
    const { sync, owner, store, address, lifetime } = fixture(100);
    const stale = await owner.catalog();
    const fresh = {
      ...stale,
      threads: new Map(stale.threads),
      channels: new Map(stale.channels),
    };
    fresh.threads.clear();
    if (event === "archive") fresh.channels.clear();
    const held = pending<typeof stale>();
    owner.catalog
      .mockClear()
      .mockImplementationOnce(() => held.promise)
      .mockResolvedValue(fresh);
    sync.online(true);
    await vi.waitFor(() => expect(owner.catalog).toHaveBeenCalledOnce());
    await sync.notice(
      event === "archive"
        ? {
            kind: "channelStateChanged",
            archived: true,
            channelId: address.channelId,
          }
        : {
            kind: "followedThreadsChanged",
            change: "following",
            following: false,
            threadId: address.rootId,
          },
    );
    const predicate = owner.cancel.mock.calls[0][0];
    expect(predicate(address, false)).toBe(true);
    expect(predicate(address, true)).toBe(false);
    held.resolve(stale);
    await vi.waitFor(() => expect(store.retain).toHaveBeenCalledOnce());
    expect(owner.catalog).toHaveBeenCalledTimes(2);
    expect(owner.thread).not.toHaveBeenCalled();
    lifetime.abort();
  },
);

test("archiving a channel retires active subscription work while preserving a visit", async () => {
  const { sync, owner, address, lifetime } = fixture(100);
  const fill = pending<void>();
  owner.thread.mockImplementation(() => fill.promise);
  sync.online(true);
  await vi.waitFor(() => expect(owner.thread).toHaveBeenCalledOnce());
  owner.catalog.mockResolvedValue({
    collapsed: true,
    channels: new Map(),
    visits: new Map(),
    threads: new Map(),
  });
  await sync.notice({
    kind: "channelStateChanged",
    channelId: address.channelId,
    archived: true,
  });
  const [predicate] =
    owner.cancel.mock.calls[owner.cancel.mock.calls.length - 1];
  expect(predicate(address, false)).toBe(true);
  expect(predicate(address, true)).toBe(false);
  expect(predicate({ ...address, channelId: "another" }, false)).toBe(false);
  fill.resolve();
  await vi.waitFor(() => expect(owner.catalog).toHaveBeenCalledTimes(2));
  expect(owner.thread).toHaveBeenCalledOnce();
  lifetime.abort();
});

test("replacing the socket preserves a signed catalog rate limit", async () => {
  vi.useFakeTimers();
  const { sync, owner, lifetime } = fixture(100);
  try {
    owner.catalog.mockRejectedValueOnce(
      new ResponseError(
        new Response(null, { status: 429, headers: { "retry-after": "120" } }),
      ),
    );
    sync.online(true);
    await vi.advanceTimersByTimeAsync(1000);
    await sync.notice({ kind: "reconcile" });
    await vi.advanceTimersByTimeAsync(118999);
    expect(owner.catalog).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(owner.catalog).toHaveBeenCalledTimes(2);
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});

test("archive interrupts a held channel head before the next page or point verification", async () => {
  const { sync, owner, store, address, lifetime } = fixture(100);
  const started = pending<void>(),
    head = pending<void>();
  const rows = Array.from({ length: 61 }, (_, i) => {
    const id = String(i).padStart(26, "0");
    return { id, rootId: id, createAt: 200 - i, version: 200 - i };
  });
  const base = {
    order: rows.map((r) => r.id),
    changes: rows,
    oldest: 140,
    updated: 200,
    limited: true,
  };
  owner.page.mockImplementation(async (q) => {
    if (q.kind === "since") return base;
    started.resolve();
    await head.promise;
    return {
      ...base,
      order: base.order.slice(0, 60),
      changes: rows.slice(0, 60),
      oldest: 141,
      limited: false,
    };
  });
  sync.online(true);
  await started.promise;
  owner.catalog.mockResolvedValue({
    collapsed: true,
    channels: new Map(),
    visits: new Map(),
    threads: new Map(),
  });
  await sync.notice({
    kind: "channelStateChanged",
    channelId: address.channelId,
    archived: true,
  });
  head.resolve();
  await vi.waitFor(() => expect(owner.catalog).toHaveBeenCalledTimes(2));
  expect(owner.page.mock.calls.map(([q]) => q.kind)).toEqual([
    "since",
    "latest",
  ]);
  expect(store.members).not.toHaveBeenCalled();
  lifetime.abort();
});

test("a restart after the channel checkpoint resumes the uncommitted thread tail", async () => {
  const { sync, owner, store, address, lifetime } = fixture(200);
  const old = { updated: 200, ids: [], threads: { [address.rootId]: 200 } };
  await store.advance(address.channelId, true, await store.checkpoint(), old);
  store.advance.mockClear();
  const reply = {
    id: "p".repeat(26),
    rootId: address.rootId,
    createAt: 300,
    version: 300,
  };
  owner.page.mockResolvedValue({
    changes: [reply],
    order: [reply.id],
    oldest: 300,
    updated: 300,
    limited: false,
  });
  const held = pending<void>();
  owner.thread
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(() => held.promise);
  sync.online(true);
  await vi.waitFor(() => expect(store.advance).toHaveBeenCalledOnce());
  expect(await store.checkpoint()).toEqual({
    updated: 300,
    ids: [reply.id],
    threads: { [address.rootId]: 200 },
  });
  lifetime.abort();
  held.resolve();
  const next = new AbortController();
  const restarted = accountHistorySync(store, owner, next.signal);
  owner.thread.mockClear();
  restarted.online(true);
  await vi.waitFor(() =>
    expect(owner.thread).toHaveBeenCalledWith(address, true),
  );
  await vi.waitFor(async () =>
    expect(await store.checkpoint()).toMatchObject({
      threads: { [address.rootId]: 300 },
    }),
  );
  next.abort();
});

test.each(["post", "head"])(
  "archiving while the journal %s read is pending retires its head request",
  async (step) => {
    const { sync, owner, store, address, created, lifetime } = fixture(200);
    const event = { ...created("7"), rootId: null };
    const started = pending<void>(),
      held = pending<void>();
    let headSignal: AbortSignal | undefined;
    if (step === "post")
      owner.post.mockImplementationOnce(async () => {
        started.resolve();
        await held.promise;
        return { result: { kind: "applied" }, changes: [] };
      });
    const page = owner.page.getMockImplementation();
    if (!page) throw Error("Missing signed page fixture");
    owner.page.mockImplementation(async (q, signal) => {
      if (q.kind === "latest") {
        headSignal = signal;
        started.resolve();
        await held.promise;
        signal.throwIfAborted();
      }
      return page(q, signal);
    });
    await sync.notice({ kind: "posts", changes: [event] });
    const { readEventReceipt } = await import("./channel-event-receipts.ts");
    const receipt = readEventReceipt([event], lifetime.signal, true);
    sync.online(true);
    await started.promise;
    owner.catalog.mockResolvedValue({
      collapsed: true,
      channels: new Map(),
      visits: new Map(),
      threads: new Map(),
    });
    await sync.notice({
      kind: "channelStateChanged",
      channelId: address.channelId,
      archived: true,
    });
    if (step === "head") expect(headSignal?.aborted).toBe(true);
    held.resolve();
    expect(await receipt).toMatchObject({ result: { kind: "applied" } });
    expect((await receipt)?.head).toBeUndefined();
    await vi.waitFor(() => expect(store.finish).toHaveBeenCalledOnce());
    expect(
      owner.page.mock.calls.filter(([q]) => q.kind === "latest"),
    ).toHaveLength(step === "head" ? 1 : 0);
    lifetime.abort();
  },
);

test.each([false, true])(
  "a visit with initial refresh=%s fetches a newly discovered reply and preserves its root mark across restart",
  async (refresh) => {
    const { accountThreadHistorySync } = await import(
      "./thread-history-sync.ts"
    );
    const { store, owner, address } = fixture(200);
    const old = { updated: 200, ids: [], threads: { [address.rootId]: 200 } };
    await store.advance(address.channelId, true, await store.checkpoint(), old);
    const reply = {
      id: "p".repeat(26),
      rootId: address.rootId,
      version: 300,
      createAt: 300,
    };
    owner.page.mockResolvedValue({
      changes: [reply],
      order: [reply.id],
      oldest: 300,
      updated: 300,
      limited: false,
    });
    function start(hold: boolean) {
      const lifetime = new AbortController();
      const tail = pending<void>(),
        started = pending<void>();
      let history: ReturnType<typeof accountHistorySync>;
      const worker = accountThreadHistorySync(
        lifetime.signal,
        async () => ({
          kind: "ready",
          root: {
            id: address.rootId,
            createAt: 100,
          } as import("./local-history.ts").LocalPost,
          replies: [
            {
              id: "old",
              createAt: 200,
            } as import("./local-history.ts").LocalPost,
          ],
          up: { kind: "end" },
          down: { kind: "end" },
        }),
        async (query, signal) => {
          expect(query.direction).toBe("down");
          started.resolve();
          if (hold) await tail.promise;
          signal.throwIfAborted();
          return { kind: "page", next: null };
        },
        (a, signal) => history.reconcileVisit(a, signal),
      );
      history = accountHistorySync(
        store,
        { ...owner, thread: worker.ensure, cancel: worker.cancel },
        lifetime.signal,
      );
      return { worker, history, lifetime, tail, started };
    }
    const first = start(true);
    const visit = first.worker.ensure(address, refresh, false, true);
    await first.started.promise;
    first.history.online(true);
    await vi.waitFor(async () =>
      expect(await store.checkpoint()).toEqual({
        updated: 300,
        ids: [reply.id],
        threads: { [address.rootId]: 200 },
      }),
    );
    first.lifetime.abort();
    first.tail.resolve();
    await expect(visit).rejects.toMatchObject({ name: "AbortError" });
    const next = start(false);
    next.history.online(true);
    await next.started.promise;
    await vi.waitFor(async () =>
      expect(await store.checkpoint()).toMatchObject({
        threads: { [address.rootId]: 300 },
      }),
    );
    next.lifetime.abort();
  },
);

test("a live post is projected between two exact reads of an unrelated capped channel", async () => {
  const { sync, owner, store, channelId, address, created, lifetime } =
    fixture(200);
  const peer = "n".repeat(26);
  owner.catalog.mockResolvedValue({
    collapsed: true,
    channels: new Map([
      [channelId, address.teamId],
      [peer, address.teamId],
    ]),
    visits: new Map(),
    threads: new Map(),
  });
  owner.page.mockImplementation(async (q) => ({
    updated: 200,
    oldest: 200,
    order: [],
    changes: [],
    limited: q.kind === "since" && q.channelId === channelId,
  }));
  const ids = ["1".repeat(26), "2".repeat(26)];
  store.members.mockImplementation(async (c, _root, after) =>
    c === channelId && !after ? ids.map((id) => ({ id, reply: true })) : [],
  );
  const started = pending<void>(),
    held = pending<void>();
  const calls: string[] = [];
  owner.verifyPost.mockImplementation(async (_channel, id) => {
    calls.push(id);
    if (id === ids[0]) {
      started.resolve();
      await held.promise;
    }
  });
  owner.post.mockImplementation(async () => {
    calls.push("live");
    return { result: { kind: "applied" }, changes: [] };
  });
  sync.online(true);
  await started.promise;
  await sync.notice({
    kind: "posts",
    changes: [{ ...created("7"), channelId: peer }],
  });
  held.resolve();
  await vi.waitFor(() => expect(calls).toEqual([ids[0], "live", ids[1]]));
  expect(store.finish).toHaveBeenCalledOnce();
  lifetime.abort();
});

test("resumes durable reactions and checks missing bodies once per channel before falling back to individual posts", async () => {
  const { sync, owner, store, channelId, rootId, teamId, lifetime } =
    fixture(200);
  const known: ReactionWork = {
    channelId,
    postId: rootId,
    revision: "1",
    peer: false,
    action: "dirty",
  };
  const missing: ReactionWork = {
    ...known,
    postId: "m".repeat(26),
    peer: false,
    action: "body",
  };
  const other = { ...missing, postId: "o".repeat(26) };
  // Only the journal delta contributes the newer observation.
  owner.page.mockImplementation(async () => ({
    order: [],
    changes: [],
    oldest: 100,
    updated: store.pendingReactions.mock.calls.length ? 250 : 0,
    limited: false,
  }));
  store.pendingReactions
    .mockResolvedValueOnce([missing, other, known])
    .mockResolvedValueOnce([{ ...missing, action: "done" }, other, known]);
  sync.online(true);
  await vi.waitFor(() =>
    expect(owner.initializeActivity).toHaveBeenCalledWith(teamId, {
      captured: 10,
      recovered: 250,
      membership: "0",
    }),
  );
  expect(owner.captureActivity.mock.invocationCallOrder[0]).toBeLessThan(
    owner.reaction.mock.invocationCallOrder[0],
  );
  expect(store.finishReaction).toHaveBeenCalledTimes(3);
  expect(owner.reaction).toHaveBeenCalledTimes(2);
  expect(owner.reaction).toHaveBeenNthCalledWith(
    1,
    other,
    expect.any(AbortSignal),
  );
  expect(owner.reaction).toHaveBeenNthCalledWith(
    2,
    known,
    expect.any(AbortSignal),
  );
  expect(owner.page.mock.calls[0][0]).toMatchObject({
    kind: "since",
    since: 199,
    collapsedThreads: false,
    skipFetchThreads: true,
  });
  const next = { ...known, revision: "2" };
  store.pendingReactions.mockResolvedValueOnce([next]);
  await sync.notice({
    kind: "reactions",
    addresses: [{ channelId, postId: rootId }],
  });
  await vi.waitFor(() =>
    expect(store.finishReaction).toHaveBeenCalledWith(next),
  );
  expect(owner.reaction).toHaveBeenCalledTimes(3);
  expect(store.queue).not.toHaveBeenCalled();
  lifetime.abort();
});

test.each([403, 404])(
  "a %i on an exact reaction read and an incomplete body probe keep the revision pending",
  async (status) => {
    const { sync, owner, store, channelId, rootId, lifetime } = fixture(200);
    const row: ReactionWork = {
      channelId,
      postId: rootId,
      revision: "1",
      peer: false,
      action: "exact",
    };
    store.pendingReactions.mockResolvedValueOnce([row]);
    owner.reaction.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status })),
    );
    sync.online(true);
    await vi.waitFor(() => expect(owner.probeReaction).toHaveBeenCalledOnce());
    expect(store.finishReaction).not.toHaveBeenCalled();
    expect(owner.initializeActivity).not.toHaveBeenCalled();
    sync.online(false);
    store.pendingReactions.mockResolvedValueOnce([row]);
    owner.reaction.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status })),
    );
    owner.probeReaction.mockResolvedValueOnce(true);
    sync.online(true);
    await vi.waitFor(
      () => expect(store.finishReaction).toHaveBeenCalledWith(row),
      { timeout: 2500 },
    );
    expect(owner.captureActivity).toHaveBeenCalledOnce();
    lifetime.abort();
  },
);

test.each([null, 25])(
  "a cold team starts at its first signed page even with an older history edge (%s)",
  async (earliest) => {
    const { sync, owner, teamId, lifetime, store } = fixture();
    store.oldestMember.mockResolvedValue(earliest);
    sync.online(true);
    await vi.waitFor(() =>
      expect(owner.initializeActivity).toHaveBeenCalledWith(teamId, {
        captured: 10,
        recovered: 100,
        membership: "0",
      }),
    );
    expect(owner.captureActivity).toHaveBeenCalledOnce();
    lifetime.abort();
  },
);

test("rejoining during recovery requires a fresh capture before initialization", async () => {
  const { sync, owner, teamId, lifetime } = fixture(200);
  owner.initializeActivity.mockResolvedValueOnce(false);
  owner.captureActivity
    .mockResolvedValueOnce({ captured: 10, recovered: 0, membership: "0" })
    .mockResolvedValueOnce({ captured: 52, recovered: 0, membership: "12" });
  sync.online(true);
  await vi.waitFor(
    () =>
      expect(owner.initializeActivity).toHaveBeenCalledWith(teamId, {
        captured: 52,
        recovered: 0,
        membership: "12",
      }),
    { timeout: 2500 },
  );
  expect(owner.captureActivity).toHaveBeenCalledTimes(2);
  lifetime.abort();
});

test.each(["held", "failed"])(
  "a %s background reaction cannot block unread history or a later live post in another channel",
  async (mode) => {
    const { sync, owner, store, channelId, teamId, rootId, created, lifetime } =
      fixture(100);
    const unread = "u".repeat(26);
    const catalog = await owner.catalog();
    catalog.channels.set(unread, teamId);
    catalog.visits.set(unread, { at: 10, unread: true });
    owner.catalog.mockResolvedValue(catalog);
    const held = pending<void>();
    const row: ReactionWork = {
      channelId,
      postId: rootId,
      revision: "1",
      peer: false,
      action: "dirty",
    };
    store.pendingReactions.mockResolvedValueOnce([row]);
    if (mode === "held") owner.reaction.mockReturnValueOnce(held.promise);
    else owner.reaction.mockRejectedValueOnce(new TypeError("network"));
    try {
      sync.online(true);
      await vi.waitFor(() => expect(owner.reaction).toHaveBeenCalledOnce());
      expect(store.unreadContinuation).toHaveBeenCalledWith(unread, true, 10);
      await sync.notice({
        kind: "posts",
        changes: [{ ...created("7"), channelId: unread, rootId: null }],
      });
      await vi.waitFor(() => expect(store.finish).toHaveBeenCalledOnce(), {
        timeout: 500,
      });
      expect(store.finishReaction).not.toHaveBeenCalled();
      expect(owner.catalog).toHaveBeenCalledTimes(2);
    } finally {
      held.resolve();
      lifetime.abort();
    }
  },
);

test("a failed reaction in one team does not suppress activity in another", async () => {
  const { sync, owner, store, channelId, teamId, rootId, lifetime } =
    fixture(100);
  const channel = "d".repeat(26),
    team = "s".repeat(26);
  const catalog = await owner.catalog();
  catalog.channels.set(channel, team);
  owner.catalog.mockResolvedValue(catalog);
  const failed: ReactionWork = {
    channelId,
    postId: rootId,
    revision: "1",
    peer: false,
    action: "dirty",
  };
  const healthy: ReactionWork = {
    channelId: channel,
    postId: "p".repeat(26),
    revision: "2",
    peer: false,
    action: "dirty",
  };
  store.pendingReactions.mockResolvedValueOnce([failed, healthy]);
  owner.reaction.mockRejectedValueOnce(new TypeError("network"));
  vi.useFakeTimers();
  try {
    sync.online(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(owner.initializeActivity).toHaveBeenCalledWith(
      team,
      expect.anything(),
    );
    expect(store.finishReaction).toHaveBeenCalledExactlyOnceWith(healthy);
    store.pendingReactions.mockResolvedValueOnce([failed]);
    await vi.advanceTimersByTimeAsync(999);
    expect(owner.initializeActivity).not.toHaveBeenCalledWith(
      teamId,
      expect.anything(),
    );
    await vi.advanceTimersByTimeAsync(1);
    expect(store.finishReaction).toHaveBeenLastCalledWith(failed);
    expect(owner.initializeActivity).toHaveBeenCalledWith(
      teamId,
      expect.anything(),
    );
    expect(owner.initializeActivity).toHaveBeenCalledTimes(2);
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});

test.each([true, false])(
  "a reaction in an unknown conversation needs a newer catalog before retirement (joined %s)",
  async (joined) => {
    const { sync, owner, store, teamId, rootId, lifetime } = fixture();
    const channelId = "g".repeat(26);
    const work: ReactionWork = {
      channelId,
      postId: rootId,
      revision: "12",
      peer: false,
      action: "dirty",
    };
    try {
      sync.online(true);
      await vi.waitFor(() =>
        expect(owner.initializeActivity).toHaveBeenCalledOnce(),
      );
      const refresh = owner.catalog.getMockImplementation();
      if (!refresh) throw Error();
      const next = await refresh();
      if (joined) next.channels.set(channelId, teamId);
      owner.catalog.mockResolvedValue(next);
      let queued = true;
      store.pendingReactions.mockImplementation(async (except) =>
        queued && !except.includes(channelId) ? [work] : [],
      );
      store.finishReaction.mockImplementation(async () => {
        queued = false;
        return true;
      });
      await sync.notice({
        kind: "reactions",
        addresses: [{ channelId, postId: rootId }],
      });
      await vi.waitFor(() =>
        expect(store.finishReaction).toHaveBeenCalledOnce(),
      );
      expect(owner.catalog).toHaveBeenCalledTimes(2);
      expect(owner.catalog.mock.invocationCallOrder[1]).toBeLessThan(
        store.finishReaction.mock.invocationCallOrder[0],
      );
      expect(owner.reaction).toHaveBeenCalledTimes(joined ? 1 : 0);
    } finally {
      lifetime.abort();
    }
  },
);

test.each([502, 429])(
  "a %s on a reaction delta only permits an exact fallback outside rate limits",
  async (status) => {
    const { sync, owner, store, channelId, rootId, lifetime } = fixture(200);
    const row: ReactionWork = {
      channelId,
      postId: rootId,
      revision: "1",
      peer: false,
      action: "body",
    };
    try {
      sync.online(true);
      await vi.waitFor(() =>
        expect(owner.initializeActivity).toHaveBeenCalledOnce(),
      );
      owner.page
        .mockClear()
        .mockRejectedValueOnce(
          new ResponseError(
            new Response(null, { status, headers: { "retry-after": "3" } }),
          ),
        );
      store.pendingReactions.mockResolvedValueOnce([row]);
      owner.probeReaction.mockResolvedValueOnce(true);
      await sync.notice({
        kind: "reactions",
        addresses: [{ channelId, postId: rootId }],
      });
      await vi.waitFor(() => expect(owner.page).toHaveBeenCalledOnce());
      expect(owner.probeReaction).toHaveBeenCalledTimes(status === 502 ? 1 : 0);
      expect(store.finishReaction).toHaveBeenCalledTimes(
        status === 502 ? 1 : 0,
      );
    } finally {
      lifetime.abort();
    }
  },
);

test("one shared conversation initializes both teams from one recovery sweep and defers both on failure", async () => {
  const { sync, owner, store, channelId, rootId, teamId, lifetime } = fixture();
  const second = "s".repeat(26);
  const catalog = await owner.catalog();
  const shared = {
    ...catalog,
    sharedTeams: new Map([[channelId, [teamId, second]]]),
  };
  owner.catalog.mockResolvedValue(shared);
  store.pendingReactions.mockResolvedValueOnce([
    { channelId, postId: rootId, peer: false, action: "dirty", revision: "2" },
  ]);
  owner.reaction.mockRejectedValueOnce(new TypeError("network"));
  try {
    sync.online(true);
    await vi.waitFor(() => expect(owner.reaction).toHaveBeenCalledOnce());
    expect(owner.initializeActivity).not.toHaveBeenCalled();
    await vi.waitFor(
      () => expect(owner.initializeActivity).toHaveBeenCalledTimes(2),
      { timeout: 2500 },
    );
    for (const id of [teamId, second])
      expect(owner.initializeActivity).toHaveBeenCalledWith(
        id,
        expect.objectContaining({ recovered: 100 }),
      );
    expect(owner.page.mock.calls.map(([q]) => q.kind)).toEqual([
      "latest",
      "since",
    ]);
  } finally {
    lifetime.abort();
  }
});

test.each(["cleanup", "finish"])(
  "a post interrupting %s keeps the signed peer result",
  async (step) => {
    const { sync, owner, store, channelId, rootId, created, lifetime } =
      fixture(200);
    const row: ReactionWork = {
      channelId,
      postId: rootId,
      peer: false,
      action: "body",
      revision: "9",
    };
    const held = pending<void>();
    let queued = true;
    store.pendingReactions.mockImplementation(async (_, excluded) =>
      queued && !excluded.includes(rootId) ? [row] : [],
    );
    owner.probeReaction.mockImplementation(async (_, signal, onPeer) => {
      onPeer();
      if (step === "cleanup") await waitForActiveRead(signal, held.promise);
      return true;
    });
    if (step === "finish")
      store.finishReaction.mockImplementationOnce(async () => {
        await held.promise;
        throw "history_storage_unavailable";
      });
    store.finishReaction.mockImplementation(async () => {
      queued = false;
      return true;
    });
    try {
      sync.online(true);
      await vi.waitFor(() =>
        expect(
          step === "cleanup" ? owner.probeReaction : store.finishReaction,
        ).toHaveBeenCalledOnce(),
      );
      await sync.notice({ kind: "posts", changes: [created("2")] });
      if (step === "cleanup")
        await vi.waitFor(() => expect(store.finish).toHaveBeenCalledOnce());
      held.resolve();
      await vi.waitFor(() => expect(queued).toBe(false));
      expect(store.finish).toHaveBeenCalledOnce();
      expect(store.finishReaction).toHaveBeenLastCalledWith(row, true);
      expect(owner.probeReaction).toHaveBeenCalledOnce();
    } finally {
      lifetime.abort();
      held.resolve();
    }
  },
);

test("a late shared reaction rate limit still gates recovery after live preemption", async () => {
  const { sync, owner, store, channelId, rootId, created, lifetime } =
    fixture(200);
  const row: ReactionWork = {
    channelId,
    postId: rootId,
    peer: false,
    action: "dirty",
    revision: "9",
  };
  let reject!: (e: unknown) => void;
  owner.reaction.mockImplementationOnce(
    () =>
      new Promise<void>((_, fail) => {
        reject = fail;
      }),
  );
  store.pendingReactions
    .mockResolvedValueOnce([row])
    .mockResolvedValueOnce([row]);
  try {
    sync.online(true);
    await vi.waitFor(() => expect(owner.reaction).toHaveBeenCalledOnce());
    await sync.notice({ kind: "posts", changes: [created("2")] });
    await vi.waitFor(() => expect(store.finish).toHaveBeenCalledOnce());
    expect(owner.reaction).toHaveBeenCalledOnce();
    vi.useFakeTimers();
    reject(
      new ResponseError(
        new Response(null, { status: 429, headers: { "retry-after": "120" } }),
      ),
    );
    await vi.advanceTimersByTimeAsync(0);
    await sync.notice({
      kind: "reactions",
      addresses: [{ channelId, postId: rootId }],
    });
    await vi.advanceTimersByTimeAsync(119999);
    expect(owner.reaction).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(owner.reaction).toHaveBeenCalledTimes(2);
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});

test.each([502, 403])(
  "a %s on one channel head still recovers and initializes another team",
  async (status) => {
    const { sync, owner, store, channelId, rootId, lifetime, teamId } =
      fixture(200);
    const channel = "d".repeat(26),
      team = "s".repeat(26);
    const catalog = await owner.catalog();
    catalog.channels.set(channel, team);
    owner.catalog.mockResolvedValue(catalog);
    const fetch = owner.page.getMockImplementation();
    if (!fetch) throw Error();
    owner.page.mockImplementation(async (q, signal) => {
      if (q.channelId === channelId)
        throw new ResponseError(new Response(null, { status }));
      sync.observeQuotes([
        linkedPost(channel, rootId, channel, "p".repeat(26)),
      ]);
      return fetch(q, signal);
    });
    const healthy: ReactionWork = {
      channelId: channel,
      postId: rootId,
      peer: false,
      action: "dirty",
      revision: "9",
    };
    store.pendingReactions.mockResolvedValueOnce([healthy]);
    try {
      sync.online(true);
      await vi.waitFor(() =>
        expect(owner.initializeActivity).toHaveBeenCalledWith(
          team,
          expect.anything(),
        ),
      );
      expect(owner.quote).toHaveBeenCalledOnce();
      expect(store.finishReaction).toHaveBeenCalledExactlyOnceWith(healthy);
      expect(owner.initializeActivity).not.toHaveBeenCalledWith(
        teamId,
        expect.anything(),
      );
    } finally {
      lifetime.abort();
    }
  },
);

test("failed reaction work skips only that post across multiple batches", async () => {
  const { sync, owner, store, channelId, lifetime } = fixture(200);
  const rows = Array.from(
    { length: 34 },
    (_, i): ReactionWork => ({
      channelId,
      postId: String(i).padStart(26, "0"),
      revision: "1",
      peer: false,
      action: "dirty",
    }),
  );
  const pending = new Set(rows);
  store.pendingReactions.mockImplementation(async (except, posts) =>
    [...pending]
      .filter(
        (row) => !except.includes(row.channelId) && !posts.includes(row.postId),
      )
      .slice(0, 32),
  );
  store.finishReaction.mockImplementation(async (row: ReactionWork) => {
    pending.delete(row);
    return true;
  });
  owner.reaction.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 502 })),
  );
  try {
    sync.online(true);
    await vi.waitFor(() =>
      expect(store.finishReaction).toHaveBeenCalledTimes(33),
    );
    expect([...pending]).toEqual([rows[0]]);
  } finally {
    lifetime.abort();
  }
});

test.each([true, false])(
  "a new reaction bypasses a retry and only own work holds the baseline (peer: %s)",
  async (peer) => {
    vi.useFakeTimers();
    const { sync, owner, store, channelId, lifetime } = fixture(200);
    const failed: ReactionWork = {
      channelId,
      postId: "a".repeat(26),
      action: "dirty",
      peer,
      revision: "1",
    };
    const healthy: ReactionWork = {
      ...failed,
      peer: false,
      postId: "b".repeat(26),
      revision: "2",
    };
    const pending = new Set([failed]);
    store.pendingReactions.mockImplementation(async (_, posts) =>
      [...pending].filter((row) => !posts.includes(row.postId)),
    );
    store.finishReaction.mockImplementation(async (row: ReactionWork) => {
      pending.delete(row);
      return true;
    });
    owner.reaction.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 502 })),
    );
    try {
      sync.online(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(owner.reaction).toHaveBeenCalledTimes(1);
      expect(owner.initializeActivity).toHaveBeenCalledTimes(peer ? 1 : 0);
      pending.add(healthy);
      await sync.notice({
        kind: "reactions",
        addresses: [{ channelId, postId: healthy.postId }],
      });
      await vi.advanceTimersByTimeAsync(999);
      expect([...pending]).toEqual([failed]);
      expect(owner.reaction).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(pending.size).toBe(0);
      expect(owner.initializeActivity).toHaveBeenCalledOnce();
    } finally {
      lifetime.abort();
      vi.useRealTimers();
    }
  },
);

test.each([true, false])(
  "hidden work waits for a new channel commit, including one racing the queue read (racing: %s)",
  async (racing) => {
    const { sync, owner, store, lifetime, channelId, rootId } = fixture(100);
    const row: ReactionWork = {
      action: "hidden",
      channelId,
      postId: rootId,
      revision: "1",
      peer: true,
    };
    let visible = false,
      finished = false;
    function restore() {
      visible = true;
      sync.historyChanged(channelId);
    }
    store.pendingReactions.mockImplementation(async (_, excluded) => {
      if (finished || excluded.includes(rootId)) return [];
      if (visible) return [{ ...row, action: "dirty" }];
      if (racing) restore();
      return [row];
    });
    store.finishReaction.mockImplementation(async () => {
      finished = true;
      return true;
    });
    sync.online(true);
    if (!racing) {
      await vi.waitFor(() =>
        expect(owner.initializeActivity).toHaveBeenCalledOnce(),
      );
      expect(owner.reaction).not.toHaveBeenCalled();
      expect(store.finishReaction).not.toHaveBeenCalled();
      sync.historyChanged("z".repeat(26));
      expect(store.pendingReactions).toHaveBeenCalledTimes(2);
      restore();
    }
    await vi.waitFor(() => expect(store.finishReaction).toHaveBeenCalledOnce());
    expect(store.finishReaction).toHaveBeenCalledWith({
      ...row,
      action: "dirty",
    });
    expect(owner.reaction).toHaveBeenCalledOnce();
    lifetime.abort();
  },
);

test.each([
  "exact",
  "done",
  "cancel",
  "repeat",
  "initial failure",
  "retry failure",
  "unrelated departure",
  "reconcile",
  "threadModeChanged",
  "disconnect",
] as const)(
  "a page still in flight after a peer probe is rechecked without blocking other reactions (%s)",
  async (outcome) => {
    vi.useFakeTimers();
    const { sync, owner, store, channelId, rootId, lifetime } = fixture(100);
    const missing: ReactionWork = {
      channelId,
      postId: rootId,
      action: "body",
      peer: false,
      revision: "2",
    };
    const other: ReactionWork = {
      ...missing,
      postId: "o".repeat(26),
      action: "exact",
    };
    const rows = new Map([
      [rootId, missing],
      [other.postId, other],
    ]);
    let held = true;
    store.pendingReactions.mockImplementation(async (_, excluded) =>
      [...rows.values()].filter((row) => !excluded.includes(row.postId)),
    );
    owner.probeReaction.mockImplementation(async (_, _signal, onPeer) => {
      onPeer();
      return true;
    });
    store.finishReaction.mockImplementation(async (row, ownershipOnly) => {
      if (ownershipOnly && held) {
        const attempt = store.finishReaction.mock.calls.length;
        if (attempt > 4) throw Error("busy loop");
        if (
          (outcome === "initial failure" && attempt === 1) ||
          (outcome === "retry failure" && attempt === 3)
        )
          throw "history_storage_unavailable";
        return false;
      }
      return rows.delete(row.postId);
    });
    try {
      sync.online(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(store.finishReaction.mock.calls).toEqual([
        [missing, true],
        [other],
      ]);
      expect(owner.initializeActivity).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1000);
      expect(owner.probeReaction).toHaveBeenCalledOnce();
      expect(store.finishReaction).toHaveBeenCalledTimes(3);
      held = false;
      if (outcome === "repeat") {
        rows.set(rootId, { ...missing, revision: "3" });
        await sync.notice({
          kind: "reactions",
          addresses: [{ channelId, postId: rootId }],
        });
      } else if (outcome === "unrelated departure") {
        await sync.notice({
          kind: "ownChannelMembership",
          channelId: "z".repeat(26),
          change: "left",
        });
      } else if (outcome === "reconcile" || outcome === "threadModeChanged") {
        await sync.notice({ kind: outcome });
      } else if (outcome === "disconnect") {
        sync.online(false);
        sync.online(true);
      } else if (outcome === "done" || outcome === "exact") {
        rows.set(rootId, { ...missing, action: outcome, peer: true });
        sync.historyChanged(channelId);
      }
      await vi.advanceTimersByTimeAsync(
        outcome === "cancel" || outcome.endsWith("failure") ? 1000 : 0,
      );
      expect(rows.size).toBe(0);
      expect(owner.probeReaction).toHaveBeenCalledTimes(
        outcome === "repeat" || outcome === "disconnect" ? 2 : 1,
      );
      expect(owner.reaction).toHaveBeenCalledTimes(outcome === "exact" ? 2 : 1);
      expect(store.finishReaction).toHaveBeenCalledTimes(4);
    } finally {
      lifetime.abort();
      vi.useRealTimers();
    }
  },
);

test("a peer first cached during the ownership probe gets an exact confirmation", async () => {
  const { sync, owner, store, lifetime, channelId, rootId } = fixture(100);
  const missing: ReactionWork = {
    action: "body",
    postId: rootId,
    channelId,
    peer: false,
    revision: "2",
  };
  const cached: ReactionWork = { ...missing, action: "exact", peer: true };
  const probe = pending<void>();
  owner.probeReaction.mockImplementationOnce(async (_, _signal, onPeer) => {
    await probe.promise;
    onPeer();
    return true;
  });
  // The initial recovery delta is followed by the missing-body probe delta.
  store.pendingReactions
    .mockResolvedValueOnce([missing])
    .mockResolvedValueOnce([missing])
    .mockResolvedValueOnce([cached]);
  sync.online(true);
  await vi.waitFor(() => expect(owner.probeReaction).toHaveBeenCalledOnce());
  probe.resolve();
  await vi.waitFor(() =>
    expect(owner.reaction).toHaveBeenCalledWith(
      cached,
      expect.any(AbortSignal),
    ),
  );
  expect(store.finishReaction.mock.calls).toEqual([[missing, true], [cached]]);
  lifetime.abort();
});

test("shared reaction reads leave the page slot free but apply their rate limit across connections", async () => {
  const { accountBackgroundPages } = await import("./thread-history-sync.ts");
  const account = accountBackgroundPages("https://chat.test", "shared");
  const peer = accountBackgroundPages("https://chat.test", "shared");
  const signal = new AbortController().signal;
  vi.useFakeTimers();
  try {
    const held = pending<void>();
    const reaction = account.concurrent(signal, async () => {
      await held.promise;
      throw new ResponseError(
        new Response(null, { status: 429, headers: { "retry-after": "120" } }),
      );
    });
    expect(await peer(signal, async () => 42)).toBe(42);
    held.resolve();
    await expect(reaction).rejects.toBeInstanceOf(ResponseError);
    const read = vi.fn(async () => 43);
    const pages = Promise.all([
      peer(signal, read),
      peer.concurrent(signal, read),
    ]);
    await vi.advanceTimersByTimeAsync(119999);
    expect(read).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await pages).toEqual([43, 43]);
  } finally {
    vi.useRealTimers();
  }
});

test("live replies outside subscriptions refresh a saved summary without filling that discussion", async () => {
  const { sync, owner, created, store, lifetime, address, channelId } =
    fixture(100);
  const rootId = "o".repeat(26);
  const row = { ...created("7"), rootId };
  sync.online(true);
  await vi.waitFor(() => expect(store.advance).toHaveBeenCalled());
  await sync.notice({
    kind: "posts",
    changes: [row, { ...created("8"), rootId }, created("9")],
  });
  await vi.waitFor(() => expect(store.finish).toHaveBeenCalledTimes(3));
  expect(owner.summary.mock.calls).toEqual([[{ ...address, rootId }]]);
  expect(
    owner.thread.mock.calls.every(([a]) => a.rootId === address.rootId),
  ).toBe(true);
  await sync.notice({
    kind: "posts",
    changes: [{ kind: "edited", channelId, rootId, postId: row.postId }],
  });
  await vi.waitFor(() => expect(store.finish).toHaveBeenCalledTimes(4));
  expect(owner.summary).toHaveBeenCalledOnce();
  store.queue.mockResolvedValueOnce({
    revision: "3",
    deletions: {
      [channelId]: {
        kind: "applied",
        confirmed: [],
        changes: [{ kind: "remove", id: row.postId, channelId }],
      },
    },
  });
  await sync.notice({
    kind: "posts",
    changes: [{ kind: "deleted", channelId, rootId, postId: row.postId }],
  });
  await vi.waitFor(() => expect(owner.summary).toHaveBeenCalledTimes(2));
  expect(owner.summary).toHaveBeenLastCalledWith({ ...address, rootId });
  lifetime.abort();
});

test.each([true, false])(
  "recover missed replies once per root, collapsed=%s",
  async (collapsed) => {
    const { sync, owner, store, address, lifetime, created } = fixture(100);
    const rootId = "o".repeat(26);
    const catalog = await owner.catalog();
    owner.catalog.mockResolvedValue({
      ...catalog,
      collapsed,
      threads: new Map(),
    });
    const changes = [101, 102].map((createAt) => ({
      id: created(String(createAt)).postId,
      rootId,
      createAt,
      version: createAt,
    }));
    const deleted = {
      ...changes[0],
      rootId: "d".repeat(26),
      id: created("103").postId,
      createAt: 70,
      version: 103,
      deleted: true,
    };
    const edited = {
      ...deleted,
      rootId: "e".repeat(26),
      id: created("104").postId,
      version: 104,
      deleted: false,
    };
    const release = pending<void>();
    owner.summary.mockReturnValueOnce(release.promise);
    owner.page.mockResolvedValue({
      changes: [...changes, deleted, edited],
      order: changes.map((r) => r.id),
      oldest: 70,
      updated: 104,
      limited: false,
    });
    sync.online(true);
    await vi.waitFor(() => expect(owner.initializeActivity).toHaveBeenCalled());
    expect(owner.summary.mock.calls).toEqual(
      collapsed
        ? [[{ ...address, rootId }], [{ ...address, rootId: deleted.rootId }]]
        : [],
    );
    expect(owner.thread).not.toHaveBeenCalled();
    if (collapsed) expect(store.advance).not.toHaveBeenCalled();
    release.resolve();
    await vi.waitFor(() =>
      expect(store.advance.mock.calls.at(-1)?.[3].updated).toBe(104),
    );
    lifetime.abort();
  },
);

test("a disconnect during summary recovery leaves the changed root eligible for replay", async () => {
  const { sync, owner, store, lifetime, created } = fixture(100);
  const release = pending<void>();
  owner.summary.mockReturnValueOnce(release.promise);
  owner.page.mockResolvedValue({
    changes: [
      {
        id: created("7").postId,
        rootId: "o".repeat(26),
        createAt: 101,
        version: 101,
      },
    ],
    order: [],
    oldest: 101,
    updated: 101,
    limited: false,
  });
  sync.online(true);
  await vi.waitFor(() => expect(owner.summary).toHaveBeenCalledOnce());
  sync.online(false);
  release.resolve();
  await release.promise;
  expect(store.advance).not.toHaveBeenCalled();
  sync.online(true);
  await vi.waitFor(() => expect(store.advance).toHaveBeenCalledOnce());
  expect(owner.summary).toHaveBeenCalledTimes(2);
  lifetime.abort();
});

test("failed summary storage retries the recovery delta without a reconnect", async () => {
  vi.useFakeTimers();
  const { sync, owner, store, lifetime, created } = fixture(100);
  owner.summary.mockRejectedValueOnce("history_storage_unavailable");
  owner.page.mockResolvedValue({
    changes: [
      {
        id: created("7").postId,
        rootId: "o".repeat(26),
        createAt: 101,
        version: 101,
      },
    ],
    order: [],
    oldest: 101,
    updated: 101,
    limited: false,
  });
  try {
    sync.online(true);
    await vi.advanceTimersByTimeAsync(999);
    expect(owner.summary).toHaveBeenCalledOnce();
    expect(store.advance).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(owner.summary).toHaveBeenCalledTimes(2);
    expect(store.advance.mock.calls.at(-1)?.[3].updated).toBe(101);
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});

test("a capped delta verifies older roots even if their flat bodies were in the delta", async () => {
  const { sync, owner, store, lifetime, address } = fixture(100);
  const older = "a".repeat(26),
    signed = "b".repeat(26),
    missing = "c".repeat(26);
  const row = (id: string) => ({ id, rootId: id, createAt: 80, version: 103 });
  store.members.mockImplementation(async (_channel, _root, after) =>
    after ? [] : [older, signed, missing].map((id) => ({ id, reply: false })),
  );
  owner.page.mockImplementation(async (q) => ({
    order: [signed],
    changes: q.kind === "since" ? [row(older)] : [row(signed)],
    limited: q.kind === "since",
    oldest: 80,
    updated: 103,
  }));
  sync.online(true);
  await vi.waitFor(() => expect(owner.summary).toHaveBeenCalledTimes(2));
  for (const rootId of [older, missing])
    expect(owner.summary).toHaveBeenCalledWith(
      { ...address, rootId },
      expect.any(AbortSignal),
    );
  expect(owner.verifyPost).not.toHaveBeenCalled();
  lifetime.abort();
});

test("deleting a root during recovery replays the delta for surviving roots while online", async () => {
  vi.useFakeTimers();
  const { sync, owner, store, channelId, created, lifetime } = fixture(100);
  const removed = "m".repeat(26),
    survivor = "s".repeat(26);
  const changes = [removed, survivor].map((rootId, i) => ({
    rootId,
    id: created(String(i + 1)).postId,
    createAt: 101 + i,
    version: 101 + i,
  }));
  let deleted = false;
  owner.page.mockImplementation(async () => ({
    changes: deleted ? changes.slice(1) : changes,
    order: [],
    oldest: 101,
    updated: 102,
    limited: false,
  }));
  const active = new AbortController();
  owner.summary.mockImplementation(async (a) => {
    if (a.rootId === removed)
      await new Promise<void>((_, reject) =>
        active.signal.addEventListener("abort", () =>
          reject(active.signal.reason),
        ),
      );
  });
  owner.cancel.mockImplementation((matches) => {
    if (
      matches(
        {
          teamId: "t".repeat(26),
          channelId,
          rootId: removed,
          collapsedThreads: true,
        },
        false,
      )
    )
      active.abort();
    return [];
  });
  try {
    sync.online(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(owner.summary).toHaveBeenCalledTimes(2);
    expect(store.advance).not.toHaveBeenCalled();
    deleted = true;
    store.queue.mockResolvedValueOnce({
      revision: "3",
      deletions: {
        [channelId]: {
          kind: "applied",
          confirmed: [],
          changes: [{ kind: "remove", id: removed, channelId }],
        },
      },
    });
    await sync.notice({
      kind: "posts",
      changes: [{ kind: "deleted", channelId, postId: removed, rootId: null }],
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.advance.mock.calls.at(-1)?.[3].updated).toBe(102);
    expect(owner.summary.mock.calls.map(([a]) => a.rootId)).toEqual([
      removed,
      survivor,
      survivor,
    ]);
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});

test("a capped check waiting on a full fill cannot block recovery or reject a live receipt when deleted", async () => {
  const { accountThreadHistorySync } = await import("./thread-history-sync.ts");
  const { readEventReceipt } = await import("./channel-event-receipts.ts");
  const { sync, owner, store, channelId, created, address, lifetime } =
    fixture(100);
  const other = "p".repeat(26),
    omitted = "o".repeat(26);
  const catalog = await owner.catalog();
  catalog.channels.set(other, address.teamId);
  owner.catalog.mockResolvedValue(catalog);
  const held = pending<void>(),
    queued = pending<void>();
  const worker = accountThreadHistorySync(
    lifetime.signal,
    async () => {
      await held.promise;
      return { kind: "unavailable", reason: "root" };
    },
    vi.fn(),
  );
  owner.thread.mockImplementation((a) => worker.ensure(a));
  owner.cancel.mockImplementation(worker.cancel);
  owner.page.mockImplementation(async (q) => ({
    order: [],
    changes: [],
    updated: 102,
    oldest: 101,
    limited: q.kind === "since" && q.channelId === channelId,
  }));
  const before = "b".repeat(26),
    afterRoot = "z".repeat(26);
  store.members.mockImplementation(async (c, _r, after) => {
    if (c !== channelId) return [];
    if (!after)
      return [
        { id: before, reply: true },
        { id: omitted, reply: false },
      ];
    return after === omitted ? [{ id: afterRoot, reply: true }] : [];
  });
  const read = vi.fn(async () => {});
  owner.summary.mockImplementation(async (a, signal) => {
    queued.resolve();
    await worker.summary(a, read, signal);
  });
  try {
    sync.online(true);
    await queued.promise;
    await vi.waitFor(() =>
      expect(owner.verifyPost.mock.calls.map(([, id]) => id)).toEqual([
        before,
        afterRoot,
      ]),
    );
    await vi.waitFor(() =>
      expect(
        owner.page.mock.calls.some(([query]) => query.channelId === other),
      ).toBe(true),
    );
    const first = { ...created("7"), channelId: other, rootId: null };
    await sync.notice({ kind: "posts", changes: [first] });
    await vi.waitFor(() => expect(store.finish).toHaveBeenCalledOnce());
    const second = { ...created("8"), rootId: null };
    const writing = pending<void>();
    owner.post.mockImplementationOnce(async () => {
      await writing.promise;
      return { result: { kind: "applied" }, changes: [] };
    });
    await sync.notice({ kind: "posts", changes: [second] });
    const receipt = readEventReceipt([second], lifetime.signal);
    store.queue.mockResolvedValueOnce({
      revision: "3",
      deletions: {
        [channelId]: {
          kind: "applied",
          confirmed: [],
          changes: [{ kind: "remove", id: omitted, channelId }],
        },
      },
    });
    await sync.notice({
      kind: "posts",
      changes: [{ kind: "deleted", channelId, postId: omitted, rootId: null }],
    });
    writing.resolve();
    await expect(receipt).resolves.toMatchObject({
      result: { kind: "applied" },
    });
    expect(read).not.toHaveBeenCalled();
  } finally {
    held.resolve();
    lifetime.abort();
  }
});

test("a capped scan keeps both cursors while a second channel retries, and stops on exclusion", async () => {
  const { accountThreadHistorySync } = await import("./thread-history-sync.ts");
  vi.useFakeTimers();
  const { sync, owner, store, channelId, address, lifetime } = fixture(100);
  const other = "p".repeat(26);
  const roots = Array.from({ length: 240 }, (_, i) =>
    String(i).padStart(26, "0"),
  );
  let joined = true;
  const read = vi.fn(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 500));
  });
  const worker = accountThreadHistorySync(lifetime.signal, vi.fn(), vi.fn());
  owner.summary.mockImplementation((a, signal) =>
    worker.summary(a, read, signal),
  );
  owner.cancel.mockImplementation(worker.cancel);
  owner.catalog.mockImplementation(async () => ({
    collapsed: true,
    visits: new Map(),
    threads: new Map(),
    channels: new Map(
      (joined ? [channelId, other] : [other]).map((id) => [id, address.teamId]),
    ),
  }));
  owner.page.mockImplementation(async (q) => {
    if (q.channelId === other)
      throw new ResponseError(new Response(null, { status: 503 }));
    return {
      order: [],
      changes: [],
      updated: 102,
      oldest: 101,
      limited: q.kind === "since",
    };
  });
  store.members.mockImplementation(async (_channel, _root, after) => {
    const start = after ? roots.indexOf(after) + 1 : 0;
    return roots.slice(start, start + 40).map((id) => ({ id, reply: false }));
  });
  try {
    sync.online(true);
    await vi.advanceTimersByTimeAsync(121000);
    expect(owner.catalog.mock.calls.length).toBeGreaterThan(5);
    expect(owner.summary.mock.calls.map(([a]) => a.rootId)).toEqual(roots);
    expect(
      store.members.mock.calls.filter(([, , after]) => !after),
    ).toHaveLength(2);
    expect(store.advance).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(3000);
    const active = owner.summary.mock.calls.at(-1)?.[1];
    expect(active?.aborted).toBe(false);
    joined = false;
    await vi.advanceTimersByTimeAsync(60000);
    expect(active?.aborted).toBe(true);
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});

test("a fresh queue replaces the confirmed set even before a capped head returns", async () => {
  const { sync, owner, store, lifetime, address } = fixture(100);
  const started = pending<void>(),
    head = pending<void>();
  const root = "a".repeat(26),
    reply = "b".repeat(26);
  store.members.mockImplementation(async (_channel, _root, after) =>
    after
      ? []
      : [
          { id: root, reply: false },
          { id: reply, reply: true },
        ],
  );
  let first = true;
  owner.page.mockImplementation(async (q) => {
    const since = q.kind === "since";
    const id = since ? reply : root;
    const changes = first
      ? [{ id, rootId: root, createAt: 80, version: 102 }]
      : [];
    if (!since && first) {
      started.resolve();
      await head.promise;
      first = false;
    }
    return {
      changes,
      order: changes.map((row) => row.id),
      updated: 102,
      oldest: 80,
      limited: since,
    };
  });
  try {
    sync.online(true);
    await started.promise;
    sync.freshQueue(2);
    head.resolve();
    await vi.waitFor(() => {
      expect(owner.verifyPost).toHaveBeenCalledWith(
        address.channelId,
        reply,
        expect.any(AbortSignal),
      );
      expect(owner.summary).toHaveBeenCalledWith(
        { ...address, rootId: root },
        expect.any(AbortSignal),
      );
    });
    expect(owner.catalog).toHaveBeenCalledTimes(2);
    expect(store.advance).toHaveBeenCalledOnce();
  } finally {
    lifetime.abort();
    head.resolve();
  }
});

function cappedPassFixture() {
  const account = fixture(100);
  const { owner, store } = account;
  owner.page.mockImplementation(async (q) => ({
    order: [],
    changes: [],
    updated: 102,
    oldest: 101,
    limited: q.kind === "since",
  }));
  const first = "a".repeat(26),
    root = "b".repeat(26),
    last = "c".repeat(26);
  store.members.mockImplementation(async (_channel, _root, after) =>
    after
      ? []
      : [
          { id: first, reply: true },
          { id: root, reply: false },
          { id: last, reply: true },
        ],
  );
  return { ...account, first, last };
}

test("a failing summary cannot starve the later reply checks of a capped channel", async () => {
  const { accountThreadHistorySync } = await import("./thread-history-sync.ts");
  vi.useFakeTimers();
  const { sync, owner, store, lifetime, first, last } = cappedPassFixture();
  const worker = accountThreadHistorySync(lifetime.signal, vi.fn(), vi.fn());
  const read = vi.fn(async () => {
    throw "history_storage_unavailable";
  });
  owner.summary.mockImplementation((a, signal) =>
    worker.summary(a, read, signal),
  );
  owner.cancel.mockImplementation(worker.cancel);
  owner.verifyPost.mockImplementation(async (_channel, _id, signal) => {
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    signal.throwIfAborted();
  });
  try {
    sync.online(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(owner.verifyPost.mock.calls.map(([, id]) => id)).toEqual([
      first,
      last,
    ]);
    expect(read).toHaveBeenCalledOnce();
    expect(store.advance).toHaveBeenCalledOnce();
    expect(owner.initializeActivity).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(owner.verifyPost).toHaveBeenCalledTimes(2);
    expect(store.advance).toHaveBeenCalledOnce();
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});

test("a capped reply retries at its own cursor while a summary waits behind a full fill", async () => {
  vi.useFakeTimers();
  const { sync, owner, store, lifetime, first, last } = cappedPassFixture();
  const held = pending<void>();
  owner.summary.mockReturnValue(held.promise);
  owner.verifyPost
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 503 })),
    );
  try {
    sync.online(true);
    await vi.advanceTimersByTimeAsync(1100);
    expect(owner.verifyPost.mock.calls.map(([, id]) => id)).toEqual([
      first,
      last,
      last,
    ]);
    expect(owner.summary).toHaveBeenCalledOnce();
    expect(store.advance).toHaveBeenCalledOnce();
    expect(owner.initializeActivity).not.toHaveBeenCalled();
    held.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(owner.initializeActivity).toHaveBeenCalledOnce();
  } finally {
    lifetime.abort();
    held.resolve();
    vi.useRealTimers();
  }
});

test.each([503, 429])(
  "capped retries respect backoff without another catalog after %s",
  async (status) => {
    vi.useFakeTimers();
    const { sync, owner, store, lifetime, first, last } = cappedPassFixture();
    const held = pending<void>();
    owner.summary.mockReturnValue(held.promise);
    const catalog = await owner.catalog();
    owner.catalog
      .mockClear()
      .mockResolvedValueOnce(catalog)
      .mockRejectedValue(
        new ResponseError(new Response(null, { status: 503 })),
      );
    owner.verifyPost.mockRejectedValueOnce(
      new ResponseError(
        new Response(null, { status, headers: { "retry-after": "3" } }),
      ),
    );
    try {
      sync.online(true);
      const wait = status === 429 ? 3000 : 1000;
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(owner.verifyPost).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      expect(owner.verifyPost.mock.calls.map(([, id]) => id)).toEqual([
        first,
        first,
        last,
      ]);
      expect(owner.catalog).toHaveBeenCalledOnce();
      expect(store.advance).toHaveBeenCalledOnce();
      expect(owner.initializeActivity).not.toHaveBeenCalled();
    } finally {
      lifetime.abort();
      held.resolve();
      vi.useRealTimers();
    }
  },
);
test.each(["queue", "archive", "disconnect"])(
  "a %s change retires a delayed point retry",
  async (change) => {
    vi.useFakeTimers();
    const { sync, owner, lifetime, channelId } = cappedPassFixture();
    owner.verifyPost.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 503 })),
    );
    try {
      sync.online(true);
      await vi.advanceTimersByTimeAsync(10);
      expect(owner.verifyPost).toHaveBeenCalledOnce();
      const empty = await owner.catalog();
      empty.channels.clear();
      empty.threads.clear();
      owner.catalog.mockResolvedValue(empty);
      if (change === "queue") sync.freshQueue(2);
      else if (change === "archive")
        await sync.notice({
          kind: "channelStateChanged",
          channelId,
          archived: true,
        });
      else sync.online(false);
      await vi.advanceTimersByTimeAsync(5000);
      expect(owner.verifyPost).toHaveBeenCalledOnce();
    } finally {
      lifetime.abort();
      vi.useRealTimers();
    }
  },
);

test("an earlier summary cannot close an open cursor during a replacement queue scan", async () => {
  vi.useFakeTimers();
  const { sync, owner, store, created, channelId, lifetime } = fixture(100);
  const old = pending<void>(),
    point = pending<void>();
  const open = { updated: 100, ids: [], incomplete: true };
  await store.advance(channelId, true, await store.checkpoint(), open);
  store.advance.mockClear();
  const catalog = await owner.catalog();
  catalog.threads.clear();
  owner.catalog.mockResolvedValue(catalog);
  owner.summary.mockReturnValueOnce(old.promise);
  owner.verifyPost.mockReturnValueOnce(point.promise);
  const id = created("7").postId;
  store.members.mockImplementation(async (_channel, _root, after) =>
    after ? [] : [{ id, reply: true }],
  );
  let replaced = false;
  owner.page.mockImplementation(async (q) => ({
    changes: replaced
      ? []
      : [{ id, rootId: "o".repeat(26), createAt: 101, version: 101 }],
    order: [],
    oldest: 101,
    updated: 101,
    limited: replaced && q.kind === "since",
  }));
  try {
    sync.online(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(owner.summary).toHaveBeenCalledOnce();
    replaced = true;
    sync.freshQueue(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(owner.verifyPost).toHaveBeenCalledOnce();
    old.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(await store.checkpoint()).toEqual(open);
    expect(store.advance).not.toHaveBeenCalled();
  } finally {
    lifetime.abort();
    old.resolve();
    point.resolve();
    vi.useRealTimers();
  }
});

test("an uncapped batch commits once while another channel repeatedly retries its catalog", async () => {
  const { accountThreadHistorySync } = await import("./thread-history-sync.ts");
  vi.useFakeTimers();
  const { sync, owner, store, channelId, address, lifetime } = fixture(100);
  const other = "p".repeat(26);
  const open = { updated: 100, ids: [], incomplete: true };
  await store.advance(channelId, true, await store.checkpoint(), open);
  const changes = Array.from({ length: 240 }, (_, i) => ({
    id: String(i + 500).padStart(26, "0"),
    rootId: String(i).padStart(26, "0"),
    createAt: 101,
    version: 101,
  }));
  const read = vi.fn(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 500));
  });
  const worker = accountThreadHistorySync(lifetime.signal, vi.fn(), vi.fn());
  owner.summary.mockImplementation((a, signal) =>
    worker.summary(a, read, signal),
  );
  owner.cancel.mockImplementation(worker.cancel);
  owner.catalog.mockImplementation(async () => ({
    collapsed: true,
    visits: new Map(),
    threads: new Map(),
    channels: new Map([
      [channelId, address.teamId],
      [other, address.teamId],
    ]),
  }));
  owner.page.mockImplementation(async (q) => {
    if (q.channelId === other)
      throw new ResponseError(new Response(null, { status: 503 }));
    return { order: [], changes, updated: 101, oldest: 101, limited: false };
  });
  try {
    sync.online(true);
    await vi.advanceTimersByTimeAsync(250000);
    expect(owner.catalog.mock.calls.length).toBeGreaterThan(5);
    expect(read).toHaveBeenCalledTimes(240);
    expect(await store.checkpoint()).toEqual({
      updated: 101,
      ids: changes.map((r) => r.id),
    });
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});

function linkedPost(
  channelId: string,
  id: string,
  source: string,
  original: string,
  rootId = "",
) {
  return channelPostChange(channelId, id, {
    id,
    channelId,
    rootId,
    userId: "u".repeat(26),
    createAt: 1,
    updateAt: 1,
    editAt: 0,
    deleteAt: 0,
    type: "",
    message: `https://chat.test/team/pl/${original}`,
    hashtags: "",
    isPinned: false,
    metadata: {
      embeds: [
        {
          type: "permalink",
          data: {
            post_id: original,
            channel_id: source,
            team_name: "source",
            channel_type: "P",
            post: { message: "incomplete" },
          },
        },
      ],
    },
  });
}

test("committed channel and thread quotes wait for membership and never block history recovery", async () => {
  const { sync, owner, channelId, rootId, teamId, lifetime, store } = fixture();
  const source = "s".repeat(26),
    original = "p".repeat(26),
    reply = "q".repeat(26);
  const channel = linkedPost(channelId, rootId, source, original);
  const thread = linkedPost(channelId, reply, source, "t".repeat(26), rootId);
  const state = await owner.catalog();
  state.channels.set(source, teamId);
  owner.catalog.mockResolvedValue(state);
  const gate = pending<void>();
  owner.quote.mockReturnValueOnce(
    gate.promise.then(() => "requested" as const),
  );
  sync.online(true);
  sync.observeQuotes([
    channel,
    thread,
    channel,
    linkedPost(channelId, "b".repeat(26), "x".repeat(26), original),
  ]);
  expect(owner.quote).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(store.pending).toHaveBeenCalled());
  sync.observeQuotes([channel]);
  expect(owner.quote).toHaveBeenCalledExactlyOnceWith(
    {
      channelId,
      postId: rootId,
      sourceChannelId: source,
      sourcePostId: original,
    },
    expect.any(AbortSignal),
  );
  gate.resolve();
  await vi.waitFor(() => expect(owner.quote).toHaveBeenCalledTimes(2));
  expect(owner.quote.mock.calls[1][0].postId).toBe(reply);
  lifetime.abort();
});

test("leaving another channel preserves pending originals through a catalog refresh", async () => {
  const { sync, owner, channelId, rootId, teamId, lifetime, store } =
    fixture(200);
  const other = "o".repeat(26);
  const state = await owner.catalog();
  state.channels.set(other, teamId);
  owner.catalog.mockResolvedValue(state);
  sync.online(true);
  await vi.waitFor(() => expect(store.pending).toHaveBeenCalled());
  const held = pending<"requested">();
  owner.quote.mockReturnValueOnce(held.promise);
  sync.observeQuotes([
    linkedPost(channelId, rootId, channelId, "z".repeat(26)),
    linkedPost(channelId, "j".repeat(26), other, "t".repeat(26)),
  ]);
  const [target, signal] = owner.quote.mock.calls[0];
  const next = pending<typeof state>();
  owner.catalog.mockReturnValueOnce(next.promise);
  await sync.notice({
    kind: "ownChannelMembership",
    channelId: other,
    change: "left",
  });
  expect(signal.aborted).toBe(true);
  held.resolve("requested");
  await held.promise;
  expect(owner.quote).toHaveBeenCalledOnce();
  state.channels.delete(other);
  next.resolve(state);
  await vi.waitFor(() => expect(owner.quote).toHaveBeenCalledTimes(2));
  expect(owner.quote.mock.calls[1][0]).toEqual(target);
  lifetime.abort();
});

test.each([true, false])(
  "collects committed quotes during membership cleanup only while connected (disconnect: %s)",
  async (disconnect) => {
    const { sync, owner, store, lifetime, channelId, rootId } = fixture(200);
    const other = "o".repeat(26);
    const held = pending<void>();
    store.forget.mockReturnValueOnce(held.promise);
    sync.online(true);
    await vi.waitFor(() => expect(store.pending).toHaveBeenCalled());
    owner.catalog.mockClear();
    store.pending.mockClear();
    const cleanup = sync.notice({
      kind: "ownChannelMembership",
      channelId: other,
      change: "left",
    });
    expect(store.forget).toHaveBeenCalledWith(other);
    sync.observeQuotes([
      linkedPost(channelId, rootId, channelId, "z".repeat(26)),
      linkedPost(other, "j".repeat(26), channelId, "t".repeat(26)),
    ]);
    if (disconnect) sync.online(false);
    expect(owner.quote).not.toHaveBeenCalled();
    held.resolve();
    await cleanup;
    if (disconnect) {
      expect(owner.catalog).not.toHaveBeenCalled();
      sync.online(true);
    }
    await vi.waitFor(() => expect(store.pending).toHaveBeenCalled());
    if (disconnect) expect(owner.quote).not.toHaveBeenCalled();
    else {
      await vi.waitFor(() => expect(owner.quote).toHaveBeenCalledOnce());
      expect(owner.quote.mock.calls[0][0].postId).toBe(rootId);
    }
    lifetime.abort();
  },
);

test.each(["disconnect", "archive", "logout"])(
  "a %s cancels active and queued original reads",
  async (reason) => {
    const { sync, owner, channelId, rootId, lifetime, store } = fixture();
    const gate = pending<void>();
    owner.quote.mockReturnValueOnce(
      gate.promise.then(() => "requested" as const),
    );
    sync.online(true);
    await vi.waitFor(() => expect(store.pending).toHaveBeenCalled());
    sync.observeQuotes([
      linkedPost(channelId, rootId, channelId, "p".repeat(26)),
      linkedPost(channelId, "j".repeat(26), channelId, "t".repeat(26)),
    ]);
    const signal = owner.quote.mock.calls[0][1];
    expect(signal.aborted).toBe(false);
    if (reason === "archive")
      await sync.notice({
        kind: "channelStateChanged",
        channelId,
        archived: true,
      });
    else if (reason === "disconnect") sync.online(false);
    else lifetime.abort();
    expect(signal.aborted).toBe(true);
    gate.resolve();
    await gate.promise;
    expect(owner.quote).toHaveBeenCalledOnce();
    lifetime.abort();
  },
);

test.each([true, false])(
  "a live channel head and receipt precede a held original on the shared page queue (already running: %s)",
  async (running) => {
    const { accountBackgroundPages } = await import("./thread-history-sync.ts");
    const { readEventReceipt } = await import("./channel-event-receipts.ts");
    const { sync, owner, created, lifetime, channelId, store } = fixture(100);
    const page = accountBackgroundPages("https://quotes.test", "a".repeat(26));
    const held = pending<void>();
    try {
      sync.online(true);
      await vi.waitFor(() => expect(store.pending).toHaveBeenCalled());
      const event = { ...created("7"), rootId: null };
      const original = linkedPost(
        channelId,
        event.postId,
        channelId,
        "z".repeat(26),
      );
      const turns: string[] = [];
      owner.quote.mockImplementation((_target, signal) =>
        page.quote(signal, async () => {
          turns.push("original");
          await waitForActiveRead(signal, held.promise);
          return "requested" as const;
        }),
      );
      if (running) {
        sync.observeQuotes([original]);
        await vi.waitFor(() => expect(turns).toEqual(["original"]));
        turns.length = 0;
      }
      owner.post.mockImplementationOnce(async () => {
        if (!running) sync.observeQuotes([original]);
        return { result: { kind: "applied" as const }, changes: [] };
      });
      owner.page.mockImplementationOnce((query, signal) =>
        page(signal, async () => {
          turns.push(query.kind);
          return {
            order: [],
            changes: [],
            oldest: 100,
            updated: 100,
            limited: false,
          };
        }),
      );
      await sync.notice({ kind: "posts", changes: [event] });
      const receipt = readEventReceipt([event], lifetime.signal);
      await vi.waitFor(() => expect(turns).toContain("original"));
      expect(turns).toEqual(["latest", "original"]);
      await expect(receipt).resolves.toMatchObject({
        result: { kind: "applied" },
      });
      expect(store.finish).toHaveBeenCalledOnce();
    } finally {
      held.resolve();
      lifetime.abort();
    }
  },
);

test("coalesce a failed original after checking alternate parents, then allow a later page to retry", async () => {
  const { sync, owner, channelId, store, lifetime } = fixture(200);
  const target = "t".repeat(26);
  const rows = ["a", "b", "c", "d"].map((id) =>
    linkedPost(
      channelId,
      id.repeat(26),
      channelId,
      id === "d" ? "z".repeat(26) : target,
    ),
  );
  try {
    sync.online(true);
    await vi.waitFor(() => expect(store.pending).toHaveBeenCalled());
    owner.quote
      .mockResolvedValueOnce("stale")
      .mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 503 })),
      );
    sync.observeQuotes(rows);
    await vi.waitFor(() =>
      expect(owner.quote.mock.calls.map(([r]) => r.postId[0])).toEqual([
        "a",
        "b",
        "d",
      ]),
    );
    sync.observeQuotes([rows[2]]);
    await vi.waitFor(() => expect(owner.quote).toHaveBeenCalledTimes(4));
    expect(owner.quote.mock.calls[3][0].sourcePostId).toBe(target);
  } finally {
    lifetime.abort();
  }
});

test("a stale snapshot cannot discard a restored link on the same parent", async () => {
  const { sync, owner, channelId, rootId, store, lifetime } = fixture(200);
  const first = pending<"stale">();
  const link = linkedPost(channelId, rootId, channelId, "z".repeat(26));
  try {
    sync.online(true);
    await vi.waitFor(() => expect(store.pending).toHaveBeenCalled());
    owner.quote.mockReturnValueOnce(first.promise);
    sync.observeQuotes([link]);
    expect(owner.quote).toHaveBeenCalledOnce();
    sync.observeQuotes([link]);
    first.resolve("stale");
    await vi.waitFor(() => expect(owner.quote).toHaveBeenCalledTimes(2));
    expect(owner.quote.mock.calls[1][0]).toEqual(owner.quote.mock.calls[0][0]);
    await expect(owner.quote.mock.results[1].value).resolves.toBe("requested");
  } finally {
    lifetime.abort();
  }
});
