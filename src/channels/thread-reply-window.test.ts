import { expect, test, vi } from "vitest";
import {
  Configuration,
  FetchError,
  type PostList,
  PostsApi,
  PostToJSON,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { applyChannelReactionPublication } from "../mattermost/live-post-reactions.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { PostObservationSuperseded } from "../mattermost/message-anchors.ts";
import {
  readThreadPage,
  type ThreadPageRequest,
} from "../mattermost/thread-page.ts";
import { applyOpenChannelEvents } from "./open-channel-events.ts";
import {
  openThreadReplyWindow as openWithProfiles,
  threadHistorySeed,
} from "./thread-reply-window.ts";
import { authorsFor } from "./warm-author-profiles.ts";

type ThreadAccount = Parameters<typeof openWithProfiles>[0];
function openThreadReplyWindow(
  account: Pick<ThreadAccount, "readThreadPage"> &
    Partial<
      Pick<
        ThreadAccount,
        "lifetime" | "readSavedProfiles" | "readLatestThreadWindow"
      >
    >,
  ...position: Parameters<typeof openWithProfiles> extends [
    unknown,
    ...infer Args,
  ]
    ? Args
    : never
) {
  return openWithProfiles(
    {
      lifetime: new AbortController().signal,
      prepareOpeningPosts: vi.fn(),
      readSavedProfiles: async () => ({ profiles: {}, usernames: {} }),
      ...account,
    },
    ...position,
  );
}

const channelId = "c".repeat(26),
  rootId = "r".repeat(26);
const scope = { channelId, rootId, collapsedThreads: true };
function local(id: string, time: number): LocalPost {
  return {
    id: id.repeat(26),
    channelId,
    rootId,
    userId: "u".repeat(26),
    createAt: time,
    updateAt: time,
    editAt: 0,
    message: id,
    type: "",
    hashtags: "",
    isPinned: false,
    messageSource: null,
  };
}
const focus = local("m", 100);
const unreadFromStart = { lastViewedAt: 0, userId: "u".repeat(26) };
function wire(row: LocalPost) {
  return {
    ...row,
    rootId: row.rootId ?? "",
    messageSource: row.messageSource ?? undefined,
    deleteAt: 0,
  };
}
const root = wire({ ...local("r", 120), rootId: null });
function page(
  rows: LocalPost[],
  next: ThreadPageRequest["cursor"] = undefined,
  updateAt = 120,
) {
  return {
    kind: "page" as const,
    root: { ...root, updateAt, message: "root " + updateAt },
    replies: rows.map(wire),
    next: next ?? null,
  };
}
test.each([false, true])(
  "a stationary pending tail is checked once more and remains retryable on repeated stalls (%s)",
  async (stallAgain) => {
    const prior = local("p", 130),
      next = local("n", 140);
    const parent = { ...root, rootId: null, messageSource: null };
    const seed = threadHistorySeed(
      {
        kind: "ready",
        root: parent,
        replies: [prior],
        up: { kind: "end" },
        down: {
          kind: "pendingTail",
          cursor: { id: prior.id, createAt: prior.createAt },
        },
      },
      async () => ({ kind: "missing" }),
      true,
    );
    let checks = 0;
    const readThreadPage = vi.fn<ThreadAccount["readThreadPage"]>(async () => {
      checks++;
      return checks <= (stallAgain ? 2 : 1)
        ? { ...page([]), stored: seed }
        : page([next]);
    });
    const reader = openThreadReplyWindow(
      { readThreadPage },
      scope,
      undefined,
      parent,
      seed,
    );
    await reader.open();
    expect(checks).toBe(2);
    expect(readThreadPage.mock.calls.map((call) => call[2])).toEqual([
      true,
      true,
    ]);
    if (stallAgain) {
      expect(reader.getSnapshot().down.status).toBe("error");
      expect(reader.pendingTailCursor()).toBe(prior.id);
      await reader.retry("down");
      expect(checks).toBe(3);
    }
    expect(reader.getSnapshot().down.status).toBe("end");
    expect(reader.getSnapshot().replies.map((row) => row.id)).toEqual([
      prior.id,
      next.id,
    ]);
  },
);
test.each([true, false])(
  "a saved thread verifies its terminal reply only if the page includes it (present %s)",
  async (present) => {
    const previous = local("p", 130);
    const last = local("q", 130);
    const parent = { ...root, rootId: null, messageSource: null };
    const seed = threadHistorySeed(
      {
        kind: "ready",
        root: parent,
        replies: [previous, last],
        up: { kind: "end" },
        down: { kind: "end" },
      },
      async () => ({ kind: "missing" }),
    );
    const reads = vi
      .fn<ThreadAccount["readThreadPage"]>()
      .mockResolvedValue(page(present ? [last] : []));
    const reader = openThreadReplyWindow(
      { readThreadPage: reads },
      scope,
      undefined,
      parent,
      seed,
    );
    await reader.open();
    expect(reads).toHaveBeenCalledOnce();
    expect(reads.mock.calls[0][0]).toEqual({
      ...scope,
      direction: "down",
      cursor: cursor(previous),
      verifyTail: true,
    });
    expect(reader.readReceiptWindow()).toMatchObject({
      atEnd: present,
      through: present ? last.createAt : 0,
      rows: present ? [expect.objectContaining({ id: last.id })] : [],
    });
    reader.close();
  },
);
test("the first pending reply in a previously empty thread reaches the signed page API", async () => {
  const first = local("p", 130);
  const api = {
    getPostThread: vi.fn().mockResolvedValue({
      order: [rootId, first.id],
      posts: { [rootId]: root, [first.id]: wire(first) },
      hasNext: false,
    }),
  };
  const saved = { ...root, rootId: null, messageSource: null };
  const seed = threadHistorySeed(
    {
      kind: "ready",
      root: saved,
      replies: [],
      up: { kind: "end" },
      down: { kind: "pendingTail", cursor: null },
    },
    async () => ({ kind: "missing" }),
    true,
  );
  const reader = openThreadReplyWindow(
    { readThreadPage: (query, signal) => readThreadPage(api, query, signal) },
    scope,
    undefined,
    saved,
    seed,
  );
  await reader.open();
  expect(api.getPostThread).toHaveBeenCalledOnce();
  expect(api.getPostThread.mock.calls[0][0]).toMatchObject({
    direction: "down",
    fromCreateAt: undefined,
    fromPost: undefined,
  });
  expect(reader.getSnapshot().replies.map((post) => post.id)).toEqual([
    first.id,
  ]);
  expect(reader.getSnapshot().down.status).toBe("end");
  reader.close();
});

test("removes a committed reply from an open event discussion before the count refresh", async () => {
  const known = {
    ...local("r", 120),
    rootId: null,
    type: "system_displayname_change",
  };
  const lastReply = local("p", 130);
  const loaded = page([lastReply]);
  const readThreadPage = vi.fn(async () => ({
    ...loaded,
    root: { ...loaded.root, type: known.type },
  }));
  const reader = openThreadReplyWindow(
    { readThreadPage },
    scope,
    undefined,
    known,
  );
  await reader.open();
  expect(reader.getSnapshot().replies.map((row) => row.id)).toEqual([
    lastReply.id,
  ]);
  const failure = new FetchError(new TypeError("fetch", { cause: "network" }));
  const refreshChannelHistory = vi.fn(async () => {
    expect(reader.getSnapshot().replies).toEqual([]);
    throw failure;
  });
  await expect(
    applyOpenChannelEvents(
      {
        refreshChannelHistory,
        readSavedPost: async () => known,
        readThreadPage,
        applyChannelPostEvents: async () => ({
          result: { kind: "applied" },
          changes: [{ kind: "remove", id: lastReply.id, channelId }],
        }),
      },
      {
        channelId,
        collapsedThreads: false,
        page: null,
        visibleIds: [],
        thread: reader,
      },
      {
        kind: "posts",
        changes: [{ kind: "deleted", channelId, rootId, postId: lastReply.id }],
      },
      new AbortController().signal,
    ),
  ).resolves.toBeUndefined();
  expect(reader.getSnapshot().replies).toEqual([]);
  expect(refreshChannelHistory).toHaveBeenCalledOnce();
  reader.close();
});

test("retains a known event and prepares the subject's saved profile on the first thread read", async () => {
  const data = {
    kind: "member" as const,
    memberId: "b".repeat(26),
    memberName: "bob",
    actorName: "actor",
  };
  const known = {
    ...local("r", 120),
    rootId: null,
    type: "system_add_to_channel",
    channelEvent: data,
  };
  const result = page([]);
  const readSavedProfiles = vi.fn(async () => ({
    profiles: {},
    usernames: {},
  }));
  const reader = openThreadReplyWindow(
    {
      readThreadPage: async () => ({
        ...result,
        root: { ...result.root, type: known.type, props: {} },
      }),
      readSavedProfiles,
    },
    scope,
    undefined,
    known,
  );
  await reader.open();
  expect(reader.getSnapshot().root?.channelEvent).toEqual(data);
  expect(readSavedProfiles).toHaveBeenCalledWith({
    ids: [known.userId, data.memberId],
    usernames: [],
  });
  reader.close();
});

function pendingPage<T = ReturnType<typeof page>>() {
  let resolve!: (result: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { resolve, reject, promise };
}
const cursor = (row: LocalPost) => ({ id: row.id, createAt: row.createAt });
const messages = (view: ReturnType<typeof openThreadReplyWindow>) =>
  view.getSnapshot().replies.map((r) => r.message);

const diskAuthor = "v".repeat(26);
const savedAuthor = channelProfile({
  id: diskAuthor,
  username: "saved",
  updateAt: 100,
});
const savedProfiles = {
  profiles: { [diskAuthor]: savedAuthor },
  usernames: {},
};

test("a cold ordinary thread opens its newest 60 replies with one request", async () => {
  const lastPage = pendingPage();
  const olderPage = pendingPage();
  const reply = (n: number) => ({
    ...local("x", n === 441 ? 440 : n),
    id: `reply${String(n).padStart(21, "0")}`,
    message: `Reply ${n}`,
  });
  const newest = Array.from({ length: 60 }, (_, index) => reply(500 - index));
  const older = Array.from({ length: 60 }, (_, index) => reply(440 - index));
  const firstCursor = { id: reply(441).id, createAt: reply(441).createAt };
  const account = {
    readThreadPage: vi
      .fn()
      .mockReturnValueOnce(lastPage.promise)
      .mockReturnValueOnce(olderPage.promise),
  };
  const view = openThreadReplyWindow(account, scope);
  const opening = view.open();
  await Promise.resolve();
  expect(account.readThreadPage).toHaveBeenCalledExactlyOnceWith(
    { ...scope, direction: "up", cursor: undefined },
    expect.any(AbortSignal),
    false,
  );
  lastPage.resolve(page(newest, firstCursor));
  await opening;
  expect(view.getSnapshot().replies.map(({ id }) => id)).toEqual(
    newest.map(({ id }) => id).reverse(),
  );
  expect(view.getSnapshot().down.status).toBe("end");
  expect(view.getSnapshot().up.status).toBe("ready");
  await view.more("down");
  expect(account.readThreadPage).toHaveBeenCalledTimes(1);
  const loadingOlder = view.more("up");
  await Promise.resolve();
  expect(account.readThreadPage.mock.calls[1][0]).toEqual({
    ...scope,
    direction: "up",
    cursor: firstCursor,
  });
  olderPage.resolve(
    page(older, { id: reply(381).id, createAt: reply(381).createAt }),
  );
  await loadingOlder;
  const repeatedTime = view
    .getSnapshot()
    .replies.filter(({ createAt }) => createAt === 440);
  expect(repeatedTime.map(({ id }) => id)).toEqual([
    reply(440).id,
    reply(441).id,
  ]);
  view.close();
});

test("a live thread keeps signed reaction rows across a partial root and clears only on another full read", async () => {
  const reply = local("a", 130);
  const reaction = {
    userId: "u".repeat(26),
    postId: rootId,
    emojiName: "wave",
    channelId,
    createAt: 123,
    updateAt: 123,
    deleteAt: 0,
    remoteId: "",
  };
  const api = {
    getPostThread: vi
      .fn()
      .mockResolvedValueOnce({
        order: [rootId, reply.id],
        posts: {
          [rootId]: {
            ...root,
            hasReactions: true,
            metadata: { reactions: [reaction] },
          },
          [reply.id]: { ...wire(reply), hasReactions: true },
        },
        hasNext: false,
      })
      .mockResolvedValueOnce({
        order: [rootId, reply.id],
        posts: {
          [rootId]: { ...root, updateAt: 140 },
          [reply.id]: wire(reply),
        },
        hasNext: false,
      }),
  };
  const reader = openThreadReplyWindow(
    {
      readThreadPage: (query, signal) => readThreadPage(api, query, signal),
    },
    scope,
  );
  await reader.open();
  expect(reader.getSnapshot().root?.reactions).toEqual([reaction]);
  expect(reader.getSnapshot().replies[0].reactions).toBeUndefined();
  reader.confirmRoot({ ...local("r", 120), rootId: null, updateAt: 139 });
  expect(reader.getSnapshot().root?.reactions).toEqual([reaction]);

  await reader.refreshEvents(true, [], [], new AbortController().signal);
  expect(reader.getSnapshot().root?.reactions).toEqual([]);
  expect(reader.getSnapshot().replies[0].reactions).toEqual([]);
  expect(api.getPostThread).toHaveBeenCalledTimes(2);
});

test("a late older thread request cannot clear a newer complete reaction list at the same post timestamp", async () => {
  const update = {
    userId: "u".repeat(26),
    postId: rootId,
    emojiName: "+1",
    channelId,
    createAt: 123,
    updateAt: 123,
    deleteAt: 0,
    remoteId: "",
  };
  const older = pendingPage();
  const newer = pendingPage();
  const first = page([]);
  const readThreadPage = vi
    .fn<ThreadAccount["readThreadPage"]>()
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(newer.promise);
  const reader = openThreadReplyWindow({ readThreadPage }, scope, focus);
  const opened = reader.open();
  newer.resolve({ ...first, root: { ...first.root, reactions: [update] } });
  await vi.waitFor(() =>
    expect(reader.getSnapshot().root?.reactions).toEqual([update]),
  );
  older.resolve({ ...first, root: { ...first.root, reactions: [] } });
  await opened;
  expect(reader.getSnapshot().root?.reactions).toEqual([update]);
  expect(readThreadPage).toHaveBeenCalledTimes(2);
});

test("a committed reaction revision survives a late higher-version page, another channel and a stale root correction", async () => {
  const late = pendingPage();
  const initial = page([]);
  const reaction = {
    userId: "u".repeat(26),
    postId: rootId,
    channelId,
    emojiName: "wave",
    createAt: 123,
    updateAt: 123,
    deleteAt: 0,
    remoteId: "",
  };
  const readThreadPage = vi
    .fn<ThreadAccount["readThreadPage"]>()
    .mockResolvedValueOnce({
      ...initial,
      root: { ...initial.root, reactions: [], reactionObservation: "17" },
    })
    .mockReturnValueOnce(late.promise);
  const reader = openThreadReplyWindow({ readThreadPage }, scope);
  await reader.open();
  expect(reader.getSnapshot().root?.reactionObservation).toBe("17");
  const pending = reader.refreshEvents(
    true,
    [],
    [],
    new AbortController().signal,
  );
  const first = reader.getSnapshot().root;
  if (!first) throw Error("Missing root");
  const end = { kind: "end" } as const;
  let channel = {
    posts: [first],
    newer: end,
    older: end,
    firstInaccessiblePostTime: 0,
  };
  for (const publication of [
    { channelId, postId: rootId, reactions: [reaction], observation: "19" },
    { channelId, postId: rootId, reactions: [], observation: "18" },
    { channelId, postId: rootId, reactions: [], observation: "19" },
    {
      channelId: "x".repeat(26),
      postId: rootId,
      reactions: [],
      observation: "21",
    },
  ]) {
    const before = reader.getSnapshot();
    const page = applyChannelReactionPublication(channel, publication);
    reader.applyReactionSnapshot(publication);
    if (publication.reactions.length === 0) {
      expect(reader.getSnapshot()).toBe(before);
      expect(page).toBe(channel);
    }
    expect(reader.getSnapshot().root).toEqual(page.posts[0]);
    channel = { ...channel, posts: page.posts };
  }
  const staleRoot = {
    ...initial.root,
    updateAt: 400,
    reactions: [],
    reactionObservation: "18",
  };
  late.resolve({ ...initial, root: staleRoot });
  await pending;
  expect(reader.getSnapshot().root).toMatchObject({
    updateAt: 400,
    reactions: [reaction],
    reactionObservation: "19",
  });
  const current = reader.getSnapshot().root;
  if (!current) throw Error("Missing committed thread root");
  reader.confirmRoot({
    ...current,
    updateAt: 401,
    reactions: [],
    reactionObservation: "18",
  });
  expect(reader.getSnapshot().root).toMatchObject({
    updateAt: 401,
    reactions: [reaction],
    reactionObservation: "19",
  });
  const removal = {
    channelId,
    postId: rootId,
    reactions: [],
    observation: "20",
  };
  const cleared = applyChannelReactionPublication(channel, removal);
  reader.applyReactionSnapshot(removal);
  for (const row of [cleared.posts[0], reader.getSnapshot().root]) {
    expect(row).toMatchObject({ reactions: [], reactionObservation: "20" });
  }
  const persisted = reader.getSnapshot();
  if (!persisted.root) throw Error("Missing committed root");
  const restored = openThreadReplyWindow(
    { readThreadPage },
    scope,
    undefined,
    undefined,
    {
      root: persisted.root,
      replies: persisted.replies,
      up: { status: "end" },
      down: { status: "end" },
    },
  );
  restored.applyReactionSnapshot({
    channelId,
    postId: rootId,
    reactions: [reaction],
    observation: "19",
  });
  expect(restored.getSnapshot().root).toMatchObject({
    reactions: [],
    reactionObservation: "20",
  });
  expect(readThreadPage).toHaveBeenCalledTimes(2);
});

test("publishes replies with only one local batch for the unknown visible authors", async () => {
  const disk = { ...local("b", 130), userId: diskAuthor };
  const unknown = { ...local("e", 160), userId: "w".repeat(26) };
  const hidden = { ...local("f", 170), userId: "x".repeat(26) };
  const stored = pendingPage<typeof savedProfiles>();
  const account = {
    readThreadPage: vi.fn(async () =>
      page([
        hidden,
        unknown,
        { ...disk, id: "d".repeat(26) },
        disk,
        local("a", 125),
      ]),
    ),
    lifetime: new AbortController().signal,
    prepareOpeningPosts: vi.fn(),
    readSavedProfiles: vi.fn(() => stored.promise),
  };
  const authors = authorsFor(account);
  const observed = authors.begin([root.userId]);
  const catalog = channelProfile({ id: root.userId, username: "catalog" });
  observed.publish([catalog.id], () => catalog, "server");
  observed.stop();
  const reader = openWithProfiles(account, scope);
  reader.restrictHistory({ kind: "unavailable", postId: hidden.id });
  const labels = authors.select([catalog.id, diskAuthor, unknown.userId]);
  const frames: (string | undefined)[][] = [];
  reader.subscribe(() => {
    const { replies } = reader.getSnapshot();
    if (replies.length)
      frames.push(replies.map(({ userId }) => labels().get(userId)?.username));
  });
  const loading = reader.open();
  await vi.waitFor(() =>
    expect(account.readSavedProfiles).toHaveBeenCalledOnce(),
  );
  expect(account.readSavedProfiles).toHaveBeenCalledWith({
    ids: [unknown.userId, diskAuthor],
    usernames: [],
  });
  expect(frames).toEqual([]);
  stored.resolve(savedProfiles);
  await loading;
  expect(reader.getSnapshot().savedAuthorsPrepared).toBe(true);
  expect(frames).toEqual([["catalog", "saved", "saved", undefined]]);

  const snapshot = reader.getSnapshot();
  if (!snapshot.root) throw Error("Missing root");
  const kept = {
    root: snapshot.root,
    replies: snapshot.replies,
    up: { status: "end" as const },
    down: { status: "end" as const },
  };
  reader.close();
  account.readThreadPage.mockResolvedValueOnce(page([]));
  const reopened = openWithProfiles(
    account,
    scope,
    undefined,
    undefined,
    kept ?? undefined,
  );
  expect(reopened.getSnapshot().replies).toHaveLength(4);
  expect(labels().get(diskAuthor)?.username).toBe("saved");
  await reopened.open();
  expect(account.readSavedProfiles).toHaveBeenCalledTimes(2);
  reopened.close();
});

test("a later profile receipt and a reply deletion stay effective during a held local read", async () => {
  const removed = { ...local("e", 160), userId: "w".repeat(26) };
  const stored = pendingPage<typeof savedProfiles>();
  const account = {
    readThreadPage: async () =>
      page([{ ...local("b", 130), userId: diskAuthor }, removed]),
    lifetime: new AbortController().signal,
    prepareOpeningPosts: vi.fn(),
    readSavedProfiles: vi.fn(() => stored.promise),
  };
  const reader = openWithProfiles(account, scope);
  const loading = reader.open();
  await vi.waitFor(() =>
    expect(account.readSavedProfiles).toHaveBeenCalledOnce(),
  );
  reader.restrictHistory({ kind: "unavailable", postId: removed.id });
  const authors = authorsFor(account);
  const visible = authors.begin([diskAuthor]);
  const newer = { ...savedAuthor, firstName: "New", nameObservation: "8" };
  visible.publish([diskAuthor], () => newer, "server");
  visible.stop();
  const inaccessible = channelProfile({
    id: removed.userId,
    username: "removed",
  });
  stored.resolve({
    ...savedProfiles,
    profiles: { ...savedProfiles.profiles, [removed.userId]: inaccessible },
  });
  await loading;
  expect(messages(reader)).toEqual(["b"]);
  expect(authors.select([diskAuthor])().get(diskAuthor)).toBe(newer);
  expect(authors.select([removed.userId])().has(removed.userId)).toBe(false);
  reader.close();
});

test.each(["close", "forbidden"] as const)(
  "drops the prepared page and its profiles after %s",
  async (outcome) => {
    const stored = pendingPage<typeof savedProfiles>();
    const account = {
      readThreadPage: async () =>
        page([{ ...local("b", 130), userId: diskAuthor }]),
      lifetime: new AbortController().signal,
      prepareOpeningPosts: vi.fn(),
      readSavedProfiles: vi.fn(() => stored.promise),
    };
    const reader = openWithProfiles(account, scope);
    const loading = reader.open();
    await vi.waitFor(() =>
      expect(account.readSavedProfiles).toHaveBeenCalledOnce(),
    );
    if (outcome === "close") reader.close();
    else reader.unavailable("forbidden");
    stored.resolve(savedProfiles);
    await loading;
    expect(reader.getSnapshot().replies).toEqual([]);
    expect(authorsFor(account).knows(diskAuthor)).toBe(false);
  },
);

test("keeps accepted replies when local profiles are unavailable and stops on account retirement", async () => {
  const readThreadPage = async () =>
    page([{ ...local("b", 130), userId: diskAuthor }]);
  const degraded = openWithProfiles(
    {
      readThreadPage,
      lifetime: new AbortController().signal,
      prepareOpeningPosts: vi.fn(),
      readSavedProfiles: vi
        .fn()
        .mockRejectedValue("history_storage_unavailable"),
    },
    scope,
  );
  await degraded.open();
  expect(messages(degraded)).toEqual(["b"]);
  expect(degraded.getSnapshot().savedAuthorsPrepared).toBe(true);
  degraded.close();

  const retired = openWithProfiles(
    {
      readThreadPage,
      lifetime: new AbortController().signal,
      prepareOpeningPosts: vi.fn(),
      readSavedProfiles: vi.fn().mockRejectedValue("session_unavailable"),
    },
    scope,
  );
  await retired.open();
  expect(retired.getSnapshot()).toMatchObject({
    unavailable: "session",
    replies: [],
  });
});

test("parks a bounded interval around the visible reply and quietly reads after its last cursor", async () => {
  const rows = Array.from({ length: 180 }, (_, index) => ({
    ...local("m", 200 + index),
    id: String(1000 + index).padStart(26, "0"),
    message: String(index),
  }));
  const account = {
    readThreadPage: vi
      .fn<(query: ThreadPageRequest) => Promise<ReturnType<typeof page>>>()
      .mockResolvedValueOnce(page(rows.slice(120).reverse(), cursor(rows[120])))
      .mockResolvedValueOnce(
        page(rows.slice(60, 120).reverse(), cursor(rows[60])),
      )
      .mockResolvedValueOnce(page(rows.slice(0, 60).reverse())),
  };
  const original = openThreadReplyWindow(account, scope);
  await original.open();
  await original.more("up");
  await original.more("up");
  const root = original.getSnapshot().root;
  if (!root) throw Error("Missing root");
  const kept = {
    root,
    replies: rows.slice(35, 155),
    up: { status: "ready" as const, cursor: cursor(rows[35]) },
    down: { status: "ready" as const, cursor: cursor(rows[154]) },
  };
  original.close();
  const request = pendingPage();
  account.readThreadPage.mockReturnValueOnce(request.promise);
  const reopened = openThreadReplyWindow(
    account,
    scope,
    undefined,
    undefined,
    kept ?? undefined,
  );
  const initial = reopened.getSnapshot();
  const refreshing = reopened.open();
  await Promise.resolve();
  expect(account.readThreadPage.mock.lastCall?.[0]).toMatchObject({
    direction: "down",
    cursor: cursor(rows[154]),
  });
  expect(reopened.getSnapshot()).toBe(initial);
  request.resolve(page(rows.slice(155)));
  await refreshing;
  expect(reopened.getSnapshot().replies.map(({ id }) => id)).toEqual(
    rows.slice(35).map(({ id }) => id),
  );
});

test("an earlier edge denial hides a resumed window and discards its pending latest answer", async () => {
  const positive = local("p", 110);
  const oldest = local("a", 90);
  const previous = openThreadReplyWindow(
    {
      readThreadPage: async ({ direction }) =>
        direction === "up" ? page([oldest], cursor(oldest)) : page([positive]),
    },
    scope,
    focus,
  );
  await previous.open();
  const snapshot = previous.getSnapshot();
  if (!snapshot.root) throw Error("Missing root");
  const seed = {
    root: snapshot.root,
    replies: snapshot.replies,
    up: { status: "ready" as const, cursor: cursor(oldest) },
    down: { status: "end" as const },
  };
  previous.close();
  const stale = pendingPage();
  const account = {
    readThreadPage: vi.fn(async (request: ThreadPageRequest) => {
      if (request.direction === "up")
        throw new ResponseError(
          new Response(null, { status: 403 }),
          "Access revoked",
        );
      return stale.promise;
    }),
  };
  const resumed = openThreadReplyWindow(
    account,
    scope,
    undefined,
    undefined,
    seed ?? undefined,
  );
  const checking = resumed.open();
  await resumed.more("up");
  expect(resumed.getSnapshot()).toMatchObject({
    unavailable: "forbidden",
    root: null,
    replies: [],
  });
  stale.resolve(page([local("q", 130)]));
  await checking;
  expect(resumed.getSnapshot()).toMatchObject({
    unavailable: "forbidden",
    root: null,
    replies: [],
  });
  expect(resumed.getSnapshot().root).toBeNull();
});

test.each(["up", "down"] as const)(
  "keeps the selected reply when %s arrives first, including tied times",
  async (first) => {
    const older = pendingPage(),
      newer = pendingPage();
    const readThreadPage = vi.fn((query: ThreadPageRequest) =>
      query.direction === "up" ? older.promise : newer.promise,
    );
    const view = openThreadReplyWindow({ readThreadPage }, scope, focus);
    const changed = vi.fn();
    const unsubscribe = view.subscribe(changed);
    expect(messages(view)).toEqual(["m"]);
    const opening = view.open();
    expect(view.open()).toBe(opening);
    await Promise.resolve();
    expect(readThreadPage.mock.calls.map(([query]) => query)).toEqual(
      ["up", "down"].map((direction) => ({
        ...scope,
        direction,
        cursor: cursor(focus),
      })),
    );
    const a = local("a", 100),
      b = local("b", 100),
      x = local("x", 100);
    if (first === "up") {
      older.resolve(page([b, a], undefined, 123));
      await view.more("up");
      expect(messages(view)).toEqual(["a", "b", "m"]);
    } else {
      newer.resolve(page([x], undefined, 122));
      await view.more("down");
      expect(messages(view)).toEqual(["m", "x"]);
    }
    older.resolve(page([b, a], undefined, 123));
    newer.resolve(page([x], undefined, 122));
    await opening;
    expect(messages(view)).toEqual(["a", "b", "m", "x"]);
    expect(view.getSnapshot().root?.message).toBe("root 123");
    await view.more("down");
    expect(readThreadPage).toHaveBeenCalledTimes(2);
    const notifications = changed.mock.calls.length;
    unsubscribe();
    view.close();
    expect(changed).toHaveBeenCalledTimes(notifications);
  },
);

test("keeps each boundary independent, retries the same cursor only on request after a network error", async () => {
  const reason = new Error("offline");
  const readThreadPage = vi
    .fn(async (query: ThreadPageRequest) => {
      if (query.direction === "down") return page([]);
      return page([local("a", 99)]);
    })
    .mockRejectedValueOnce(reason);
  const view = openThreadReplyWindow({ readThreadPage }, scope, focus);
  await view.open();
  expect(view.getSnapshot()).toMatchObject({
    up: { status: "error", error: reason },
    down: { status: "end" },
  });
  await view.more("up");
  await view.more("down");
  expect(readThreadPage).toHaveBeenCalledTimes(2);
  await view.retry("up");
  expect(readThreadPage.mock.calls[2]?.[0]).toEqual({
    ...scope,
    direction: "up",
    cursor: cursor(focus),
  });
  expect(messages(view)).toEqual(["a", "m"]);
  expect(view.getSnapshot().down).toEqual({
    status: "end",
  });
});

test.each(["up", "down"] as const)(
  "a server history limit on %s also hides the other side and the root",
  async (direction) => {
    const peer = pendingPage();
    const readThreadPage = vi.fn(async (query: ThreadPageRequest) =>
      query.direction === direction
        ? { kind: "inaccessible" as const, firstInaccessiblePostTime: 33 }
        : peer.promise,
    );
    const view = openThreadReplyWindow({ readThreadPage }, scope, focus);
    const opening = view.open();
    await vi.waitFor(() =>
      expect(view.getSnapshot().unavailable).toBe("limited"),
    );
    peer.resolve(page([local("x", 160)]));
    await opening;
    await view.more(direction);
    expect(view.getSnapshot()).toEqual({
      unavailable: "limited",
      firstInaccessiblePostTime: 33,
      root: null,
      replies: [],
      up: { status: "end" },
      down: { status: "end" },
    });
    expect(readThreadPage).toHaveBeenCalledTimes(2);
  },
);

test("a root-only page can advance without reading past the requested page", async () => {
  const first = pendingPage();
  const readThreadPage = vi
    .fn<(query: ThreadPageRequest) => Promise<ReturnType<typeof page>>>()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(page([local("z", 120)]));
  const view = openThreadReplyWindow(
    { readThreadPage },
    { ...scope, collapsedThreads: false },
    unreadFromStart,
  );
  const open = view.open();
  const pending = view.more("down");
  expect(view.more("down")).toBe(pending);
  first.resolve(page([], { id: rootId, createAt: 120 }));
  await open;
  expect(view.getSnapshot()).toMatchObject({
    up: { status: "end" },
    down: { status: "ready" },
    replies: [],
  });
  expect(readThreadPage).toHaveBeenCalledTimes(1);
  await view.more("down");
  expect(readThreadPage.mock.calls[1]?.[0].cursor).toEqual({
    id: rootId,
    createAt: 120,
  });
  expect(messages(view)).toEqual(["z"]);
});

test("retains a loaded root and its replies during a retryable outage", async () => {
  const first = local("a", 140);
  const error = new ResponseError(new Response(null, { status: 503 }));
  const readThreadPage = vi
    .fn()
    .mockResolvedValueOnce(page([first], cursor(first)))
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce(page([local("z", 130)]));
  const view = openThreadReplyWindow({ readThreadPage }, scope);
  await view.open();
  const loaded = view.getSnapshot();
  await view.more("up");
  expect(view.getSnapshot()).toEqual({
    ...loaded,
    up: { status: "error", error, reason: "server" },
  });
  await view.retry("up");
  expect(messages(view)).toEqual(["z", "a"]);
});

test("closing a thread aborts outstanding reads and clears the text even if the server answers late", async () => {
  const response = pendingPage();
  const readThreadPage = vi.fn(
    (_query: ThreadPageRequest, _signal?: AbortSignal) => response.promise,
  );
  const view = openThreadReplyWindow({ readThreadPage }, scope, focus);
  const opened = view.open();
  await Promise.resolve();
  view.close();
  expect(readThreadPage.mock.calls.every(([, signal]) => signal?.aborted)).toBe(
    true,
  );
  response.resolve(page([local("a", 90)]));
  await opened;
  await view.retry("up");
  expect(view.getSnapshot()).toEqual({
    root: null,
    replies: [],
    up: { status: "end" },
    down: { status: "end" },
  });
  expect(readThreadPage).toHaveBeenCalledTimes(2);
});

test.each([
  ["up", new ResponseError(new Response(null, { status: 403 })), "forbidden"],
  ["down", new ResponseError(new Response(null, { status: 404 })), "forbidden"],
  [
    "up",
    new ResponseError(new Response(null, { status: 401 })),
    "unauthorized",
  ],
  ["down", "unknown_connection", "session"],
  [
    "up",
    new FetchError(new TypeError("fetch", { cause: "session_unavailable" })),
    "session",
  ],
] as const)(
  "clears the whole thread when the %s page fails with %o",
  async (direction, error, unavailable) => {
    const older = local("a", 90);
    const newer = local("z", 150);
    const readThreadPage = vi.fn(
      async (query: ThreadPageRequest, _signal?: AbortSignal) => {
        const row = query.direction === "up" ? older : newer;
        return page([row], cursor(row));
      },
    );
    const view = openThreadReplyWindow({ readThreadPage }, scope, focus);
    await view.open();
    expect(view.getSnapshot().root?.id).toBe(rootId);
    expect(messages(view)).toEqual(["a", "m", "z"]);
    const failed = pendingPage();
    const late = pendingPage();
    const other = direction === "up" ? "down" : "up";
    readThreadPage.mockImplementation((query) =>
      query.direction === direction ? failed.promise : late.promise,
    );
    const failing = view.more(direction);
    const sibling = view.more(other);
    await Promise.resolve();
    failed.reject(error);
    await failing;
    const denied = view.getSnapshot();
    expect(denied).toEqual({
      unavailable,
      root: null,
      replies: [],
      up: { status: "end" },
      down: { status: "end" },
    });
    expect(readThreadPage.mock.calls[3]?.[1]?.aborted).toBe(true);
    late.resolve(page([local("b", 80)]));
    await sibling;
    await view.open();
    await view.retry(direction);
    await view.more(other);
    expect(readThreadPage).toHaveBeenCalledTimes(4);
    expect(view.getSnapshot()).toBe(denied);
  },
);

test("rejects foreign focus before starting a request and invalid page content without partial publication", async () => {
  const readThreadPage = vi.fn().mockResolvedValue({
    ...page([]),
    replies: [wire(local("a", 90)), { ...wire(local("b", 91)), message: 42 }],
  });
  expect(() =>
    openThreadReplyWindow({ readThreadPage }, scope, {
      ...focus,
      channelId: "d".repeat(26),
    }),
  ).toThrow(TypeError);
  expect(readThreadPage).not.toHaveBeenCalled();
  const view = openThreadReplyWindow({ readThreadPage }, scope);
  await view.open();
  expect(view.getSnapshot()).toMatchObject({
    root: null,
    replies: [],
    up: { status: "error" },
  });
});

test("a moved reply appearing again is rendered once at its newer position", async () => {
  const a = local("a", 50),
    b = local("b", 60),
    c = local("z", 80);
  const moved = { ...a, createAt: 70, updateAt: 150, message: "edited" };
  const readThreadPage = vi
    .fn()
    .mockResolvedValueOnce(page([a, b], cursor(b)))
    .mockResolvedValueOnce(page([moved, c]));
  const view = openThreadReplyWindow(
    { readThreadPage },
    scope,
    unreadFromStart,
  );
  await view.open();
  await view.more("down");
  expect(messages(view)).toEqual(["b", "edited", "z"]);
});

test("thread pages reconcile root and repeated reply origin by version", async () => {
  const webhook = { from_webhook: "true" };
  const malformed = { from_webhook: "false" };
  const reply = local("a", 100);
  const observations = [
    {
      at: 200,
      rootProps: webhook,
      replyProps: malformed,
      origins: [true, undefined],
    },
    { at: 200, rootProps: {}, replyProps: webhook, origins: [true, true] },
    {
      at: 201,
      rootProps: malformed,
      replyProps: malformed,
      origins: [true, true],
    },
    { at: 199, rootProps: {}, replyProps: {}, origins: [true, true] },
    { at: 202, rootProps: {}, replyProps: {}, origins: [false, false] },
  ];
  const fetchApi = vi.fn<typeof fetch>();
  observations.forEach(({ at, rootProps, replyProps }, index) => {
    const createAt = reply.createAt + index * 2;
    const cursor = local("b", createAt + 1);
    const edge = { ...cursor, id: String(index).repeat(26) };
    fetchApi.mockResolvedValueOnce(
      Response.json({
        order: [rootId, reply.id, edge.id],
        has_next: index < observations.length - 1,
        posts: {
          [rootId]: PostToJSON({ ...root, updateAt: at, props: rootProps }),
          [reply.id]: PostToJSON({
            ...wire(reply),
            createAt,
            updateAt: at,
            props: replyProps,
          }),
          [edge.id]: PostToJSON(wire(edge)),
        },
      }),
    );
  });
  const posts = new PostsApi(
    new Configuration({
      basePath: "https://fixture.test",
      fetchApi,
    }),
  );
  const view = openThreadReplyWindow(
    {
      readThreadPage: (query, signal) => readThreadPage(posts, query, signal),
    },
    scope,
    unreadFromStart,
  );
  for (const [index, { origins }] of observations.entries()) {
    if (index === 0) await view.open();
    else await view.more("down");
    const snapshot = view.getSnapshot();
    const matched = snapshot.replies.filter((row) => row.id === reply.id);
    expect(matched).toHaveLength(1);
    expect([snapshot.root?.fromWebhook, matched[0].fromWebhook]).toEqual(
      origins,
    );
  }
  expect(view.getSnapshot().down.status).toBe("end");
  expect(fetchApi).toHaveBeenCalledTimes(observations.length);
});

test.each(["up", "down"] as const)(
  "latest started full observation wins for an equal-version thread when %s returns first",
  async (first) => {
    const afterFocus = wire(local("x", 101));
    const beforeFocus = { ...afterFocus, createAt: 99 };
    const priority = { priority: { priority: "important" } };
    const important: PostList = {
      order: [rootId, afterFocus.id],
      posts: {
        [rootId]: { ...root, metadata: priority },
        [afterFocus.id]: beforeFocus,
      },
      hasNext: true,
    };
    const standard: PostList = {
      ...important,
      posts: { [rootId]: root, [afterFocus.id]: afterFocus },
    };
    const up = pendingPage<PostList>();
    const down = pendingPage<PostList>();
    const next = wire(local("z", 102));
    const getPostThread = vi
      .fn()
      .mockReturnValueOnce(up.promise)
      .mockReturnValueOnce(down.promise)
      .mockResolvedValueOnce({
        order: [rootId, next.id],
        posts: { [rootId]: important.posts?.[rootId], [next.id]: next },
        hasNext: false,
      });
    const view = openThreadReplyWindow(
      {
        readThreadPage: (query, signal) =>
          readThreadPage({ getPostThread }, query, signal),
      },
      scope,
      focus,
    );
    const settledPriority = () => [
      view.getSnapshot().root?.displayPriority,
      view.getSnapshot().replies.find((r) => r.id === afterFocus.id)
        ?.displayPriority,
    ];
    const opening = view.open();
    await Promise.resolve();
    expect(getPostThread.mock.calls.map(([query]) => query.direction)).toEqual([
      "up",
      "down",
    ]);
    if (first === "up") up.resolve(important);
    else down.resolve(standard);
    await view.more(first);
    expect(settledPriority()).toEqual([
      first === "up" ? "important" : "standard",
      "standard",
    ]);
    up.resolve(important);
    down.resolve(standard);
    await opening;
    expect(settledPriority()).toEqual(["standard", "standard"]);
    await view.more("down");
    expect(settledPriority()).toEqual(["important", "standard"]);
    expect(getPostThread).toHaveBeenCalledTimes(3);
    view.close();
  },
);

test.each([false, true])(
  "refreshes a visible reply's channel mentions without a body edit (initial link=%s)",
  async (linked) => {
    const reply = { ...local("a", 100), message: "Ask in ~ummka." };
    const mentions = { ummka: { displayName: "Ummka", teamName: "workspace" } };
    const initial = page(
      [
        {
          ...reply,
          channelMentions: linked ? mentions : {},
          channelMentionsObservation: "1",
        },
      ],
      cursor(reply),
    );
    const changed = page(
      [
        {
          ...reply,
          channelMentions: linked ? {} : mentions,
          channelMentionsObservation: "2",
        },
      ],
      cursor(reply),
    );
    const reconciled = page(
      [
        {
          ...reply,
          channelMentions: linked ? mentions : {},
          channelMentionsObservation: "4",
        },
      ],
      cursor(reply),
    );
    const held = pendingPage();
    const readThreadPage = vi
      .fn()
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(changed)
      .mockReturnValueOnce(held.promise)
      .mockResolvedValueOnce(reconciled);
    const view = openThreadReplyWindow({ readThreadPage }, scope);
    const visible = () =>
      view.getSnapshot().replies.find(({ id }) => id === reply.id);
    await view.open();
    expect(visible()?.channelMentions).toEqual(
      initial.replies[0].channelMentions,
    );
    await view.more("up");
    expect(visible()?.channelMentions).toEqual(
      changed.replies[0].channelMentions,
    );

    const slow = view.more("up");
    await Promise.resolve();
    expect(readThreadPage).toHaveBeenCalledTimes(3);
    await view.refreshEvents(true, [], [], new AbortController().signal);
    expect(visible()?.channelMentions).toEqual(
      initial.replies[0].channelMentions,
    );
    held.resolve(changed);
    await slow;
    expect(visible()).toMatchObject({
      updateAt: reply.updateAt,
      message: reply.message,
    });
    expect(visible()?.channelMentions).toEqual(
      initial.replies[0].channelMentions,
    );
    expect(readThreadPage).toHaveBeenCalledTimes(4);
    view.close();
  },
);

test.each([false, true])(
  "applies a signed edit's channel mentions over a late equal-version page (initial link=%s)",
  async (linked) => {
    const mentions = { ummka: { displayName: "Ummka", teamName: "workspace" } };
    const reply = {
      ...local("a", 100),
      message: "Ask in ~ummka.",
      channelMentions: linked ? mentions : {},
      channelMentionsObservation: "10",
    };
    const held = pendingPage();
    const signedEdit = {
      ...reply,
      kind: "save" as const,
      channelMentions: linked ? {} : mentions,
      channelMentionsObservation: "12",
    };
    const readThreadPage = vi
      .fn()
      .mockResolvedValueOnce(page([reply], cursor(reply)))
      .mockReturnValueOnce(held.promise);
    const view = openThreadReplyWindow({ readThreadPage }, scope);
    const visible = () =>
      view.getSnapshot().replies.find(({ id }) => id === reply.id);
    await view.open();
    const loading = view.more("up");
    await Promise.resolve();
    expect(readThreadPage).toHaveBeenCalledTimes(2);
    await view.refreshEvents(
      false,
      [{ kind: "edited", channelId, rootId, postId: reply.id }],
      [signedEdit],
      new AbortController().signal,
    );
    expect(visible()?.channelMentions).toEqual(signedEdit.channelMentions);
    held.resolve(page([{ ...reply, channelMentionsObservation: "11" }]));
    await loading;
    expect(visible()?.channelMentions).toEqual(signedEdit.channelMentions);
    expect(visible()?.channelMentionsObservation).toBe("12");
    expect(visible()?.updateAt).toBe(reply.updateAt);
    view.close();
  },
);

test("a committed removal invalidates an adjacent page still preparing its first author labels", async () => {
  const reply = { ...local("a", 100), userId: diskAuthor };
  const labels = pendingPage<typeof savedProfiles>();
  const recheckAccess = vi.fn(async () => page([]));
  const readSavedProfiles = vi.fn(() => labels.promise);
  const reader = openThreadReplyWindow(
    {
      readThreadPage: async () => ({ ...page([reply]), recheckAccess }),
      readSavedProfiles,
    },
    scope,
  );
  const opening = reader.open();
  await vi.waitFor(() => expect(readSavedProfiles).toHaveBeenCalledOnce());
  reader.confirmBodies([{ kind: "remove", id: reply.id, channelId }]);
  labels.resolve(savedProfiles);
  await opening;
  expect(recheckAccess).toHaveBeenCalledOnce();
  expect(reader.getSnapshot().replies).toEqual([]);
  reader.close();
});

test.each([false, true])(
  "keeps a signed edit while a reply waits for its author (initial link=%s)",
  async (linked) => {
    const mentions = { ummka: { displayName: "Ummka", teamName: "workspace" } };
    const reply = {
      ...local("a", 100),
      userId: diskAuthor,
      message: "Ask in ~ummka.",
      channelMentions: linked ? mentions : {},
      channelMentionsObservation: "19",
    };
    const edited = {
      ...reply,
      kind: "save" as const,
      channelMentions: linked ? {} : mentions,
      channelMentionsObservation: "20",
    };
    const labels = pendingPage<typeof savedProfiles>();
    const readThreadPage = vi.fn(async () => page([reply]));
    const readSavedProfiles = vi.fn(() => labels.promise);
    const view = openThreadReplyWindow(
      { readThreadPage, readSavedProfiles },
      scope,
    );
    const opening = view.open();
    await vi.waitFor(() => expect(readSavedProfiles).toHaveBeenCalledOnce());
    expect(view.getSnapshot().replies).toHaveLength(0);
    const applyChannelPostEvents = vi.fn(async () => ({
      result: { kind: "applied" as const },
      changes: [edited],
    }));
    await applyOpenChannelEvents(
      {
        refreshChannelHistory: vi.fn(),
        readSavedPost: async () => reply,
        readThreadPage,
        applyChannelPostEvents,
      },
      {
        channelId,
        collapsedThreads: true,
        page: null,
        visibleIds: [],
        thread: view,
        threadOnly: true,
      },
      {
        kind: "posts",
        changes: [{ kind: "edited", channelId, rootId, postId: reply.id }],
      },
      new AbortController().signal,
    );
    expect(applyChannelPostEvents).toHaveBeenCalledOnce();
    labels.resolve(savedProfiles);
    await opening;
    const visible = view.getSnapshot().replies[0];
    expect(visible.message).toBe(reply.message);
    expect(visible.channelMentions).toEqual(edited.channelMentions);
    expect(visible.channelMentionsObservation).toBe("20");
    expect(readThreadPage).toHaveBeenCalledOnce();
    view.close();
  },
);

test("a subscriber can request the next page when the first page finishes", async () => {
  const a = local("a", 130),
    b = local("b", 125);
  const readThreadPage = vi
    .fn()
    .mockResolvedValueOnce(page([a], cursor(a)))
    .mockResolvedValueOnce(page([b]));
  const view = openThreadReplyWindow({ readThreadPage }, scope);
  let next: Promise<void> | undefined;
  view.subscribe(() => {
    if (view.getSnapshot().up.status === "ready") next = view.more("up");
  });
  await view.open();
  await next;
  expect(messages(view)).toEqual(["b", "a"]);
  expect(readThreadPage).toHaveBeenCalledTimes(2);
});

test("the read boundary includes tied read rows and waits beyond own replies for the first other author", async () => {
  const original = { lastViewedAt: 100, userId: "u".repeat(26) };
  const read1 = local("a", 100),
    read2 = local("b", 100),
    own = local("c", 101);
  const foreign = { ...local("d", 101), userId: "v".repeat(26) };
  const readThreadPage = vi.fn(async (q: ThreadPageRequest) => {
    if (q.direction === "up") return page([read2, read1]);
    return q.cursor ? page([foreign]) : page([own], cursor(own));
  });
  const view = openThreadReplyWindow({ readThreadPage }, scope, original);
  original.lastViewedAt = 101;
  expect(view.getUnreadPosition()).toEqual({ kind: "pending" });
  await view.open();
  expect(readThreadPage.mock.calls.map(([q]) => q)).toEqual([
    { ...scope, direction: "up", fromCreateAt: 101 },
    { ...scope, direction: "down", fromCreateAt: 100 },
  ]);
  expect(view.getSnapshot().replies.map((p) => p.id)).toEqual([
    read1.id,
    read2.id,
    own.id,
  ]);
  expect(view.getUnreadPosition()).toEqual({ kind: "pending" });
  await view.more("down");
  expect(readThreadPage.mock.lastCall?.[0].cursor).toEqual(cursor(own));
  expect(view.getUnreadPosition()).toEqual({
    kind: "found",
    postId: foreign.id,
  });
  view.close();
  expect(view.getUnreadPosition()).toBe(null);
});
test.each([
  [0, "down"],
  [Number.MAX_SAFE_INTEGER, "up"],
] as const)(
  "boundary %s has only one reachable direction",
  async (lastViewedAt, direction) => {
    const readThreadPage = vi.fn(async (_query: ThreadPageRequest) =>
      page([local("a", 50)]),
    );
    const view = openThreadReplyWindow({ readThreadPage }, scope, {
      lastViewedAt,
      userId: "u".repeat(26),
    });
    await view.open();
    expect(readThreadPage).toHaveBeenCalledExactlyOnceWith(
      { ...scope, direction, cursor: undefined },
      expect.any(AbortSignal),
      false,
    );
    expect(view.getUnreadPosition()).toEqual({ kind: "none" });
    view.close();
  },
);
test("failed unread lookup is not a confirmed end and a late response cannot publish after close", async () => {
  const delayed = pendingPage();
  const readThreadPage = vi.fn(async (query: ThreadPageRequest) =>
    query.direction === "up" ? page([]) : Promise.reject(Error("offline")),
  );
  const view = openThreadReplyWindow({ readThreadPage }, scope, {
    lastViewedAt: 200,
    userId: "u".repeat(26),
  });
  await view.open();
  expect(view.getSnapshot().down.status).toBe("error");
  expect(view.getUnreadPosition()).toEqual({ kind: "pending" });
  readThreadPage.mockImplementation(() => delayed.promise);
  const retry = view.retry("down");
  await Promise.resolve();
  view.close();
  delayed.resolve(page([{ ...local("z", 201), userId: "v".repeat(26) }]));
  await retry;
  expect(view.getSnapshot().replies).toEqual([]);
  expect(view.getUnreadPosition()).toBe(null);
});

test("an inaccessible unread window exposes the server limit without claiming no foreign answers", async () => {
  const readThreadPage = vi
    .fn()
    .mockResolvedValue({ kind: "inaccessible", firstInaccessiblePostTime: 33 });
  const view = openThreadReplyWindow({ readThreadPage }, scope, {
    lastViewedAt: 100,
    userId: "u".repeat(26),
  });
  await view.open();
  expect(view.getUnreadPosition()).toBe(null);
  expect(view.getSnapshot()).toMatchObject({
    unavailable: "limited",
    firstInaccessiblePostTime: 33,
  });
});

test("a newly created reply sorting before the old tail in the same millisecond appears from the actual thread end", async () => {
  const first = local("z", 100),
    last = local("a", 100);
  const readThreadPage = vi
    .fn()
    .mockResolvedValueOnce(page([first]))
    .mockResolvedValueOnce(page([first, last]));
  const view = openThreadReplyWindow({ readThreadPage }, scope);
  await view.open();
  const signal = new AbortController().signal;
  await view.refreshEvents(
    false,
    [
      {
        kind: "created",
        audience: { mentioned: false, following: false },
        notification: { image: false, otherFile: false },
        channelId,
        postId: last.id,
        rootId,
      },
    ],
    [],
    signal,
  );
  expect(readThreadPage.mock.calls[1][0]).toMatchObject({
    direction: "up",
    cursor: undefined,
  });
  expect(messages(view)).toEqual(["a", "z"]);
  await view.refreshEvents(
    false,
    [{ kind: "edited", channelId, postId: first.id, rootId }],
    [{ kind: "save", ...first, message: "updated", updateAt: 201 }],
    signal,
  );
  expect(messages(view)).toEqual(["a", "updated"]);
  expect(readThreadPage).toHaveBeenCalledTimes(2);
});

test("a superseded live thread read obtains a fresh permit before publishing its reply", async () => {
  const first = local("a", 100);
  const reply = local("z", 110);
  const readThreadPage = vi
    .fn()
    .mockResolvedValueOnce(page([first]))
    .mockRejectedValueOnce(new PostObservationSuperseded())
    .mockResolvedValueOnce(page([reply, first]));
  const view = openThreadReplyWindow({ readThreadPage }, scope);
  await view.open();
  await view.refreshEvents(
    false,
    [
      {
        kind: "created",
        audience: { mentioned: false, following: false },
        notification: { image: false, otherFile: false },
        channelId,
        postId: reply.id,
        rootId,
      },
    ],
    [],
    new AbortController().signal,
  );
  expect(readThreadPage).toHaveBeenCalledTimes(3);
  expect(view.getSnapshot().unavailable).toBeUndefined();
  expect(messages(view)).toEqual(["a", "z"]);
});

test("a committed root deletion keeps the current visit readonly until access is revoked", async () => {
  const view = openThreadReplyWindow(
    {
      readThreadPage: async () => ({ kind: "unavailable", reason: "deleted" }),
    },
    scope,
    undefined,
    { ...local("r", 120), rootId: null },
  );
  await view.open();
  expect(view.getSnapshot()).toMatchObject({
    unavailable: "deleted",
    root: null,
    replies: [],
  });
  view.unavailable("forbidden");
  expect(view.getSnapshot().unavailable).toBe("forbidden");
  expect(
    view.deleteRoot({
      kind: "deleted",
      channelId,
      postId: rootId,
      rootId: null,
    }),
  ).toBe(false);
});

test("a confirmed root deletion clears the thread and a delayed page cannot restore it", async () => {
  const next = pendingPage(),
    first = local("a", 100);
  const readThreadPage = vi
    .fn()
    .mockResolvedValueOnce(page([first]))
    .mockReturnValueOnce(next.promise);
  const view = openThreadReplyWindow({ readThreadPage }, scope);
  await view.open();
  const signal = new AbortController().signal;
  const late = view.refreshEvents(
    false,
    [
      {
        kind: "created",
        audience: { mentioned: false, following: false },
        notification: { image: false, otherFile: false },
        channelId,
        postId: local("z", 110).id,
        rootId,
      },
    ],
    [],
    signal,
  );
  await view.refreshEvents(
    false,
    [{ kind: "deleted", channelId, postId: rootId, rootId: null }],
    [{ kind: "remove", id: rootId, channelId }],
    signal,
  );
  next.resolve(page([local("z", 110)]));
  await late;
  expect(view.getSnapshot()).toMatchObject({
    unavailable: "deleted",
    root: null,
    replies: [],
  });
  expect(view.signal.aborted).toBe(true);
  view.unavailable("forbidden");
  expect(view.getSnapshot().unavailable).toBe("forbidden");
});

test.each(["forbidden", "deleted"] as const)(
  "closing a reader with an unavailable root (%s) keeps its final snapshot and detaches observers",
  async (unavailable) => {
    const readThreadPage = vi
      .fn()
      .mockRejectedValue(
        new ResponseError(new Response(null, { status: 404 })),
      );
    const view = openThreadReplyWindow({ readThreadPage }, scope);
    const removed = {
      kind: "deleted" as const,
      channelId,
      postId: rootId,
      rootId: null,
    };
    await view.open();
    if (unavailable === "deleted") expect(view.deleteRoot(removed)).toBe(true);
    const final = view.getSnapshot();
    expect(final.unavailable).toBe(unavailable);
    const prior = vi.fn();
    view.subscribe(prior);

    view.close();

    expect(prior).not.toHaveBeenCalled();
    expect(view.getSnapshot()).toBe(final);
    const late = vi.fn();
    view.subscribe(late);
    expect(view.deleteRoot(removed)).toBe(false);
    view.restrictHistory({ kind: "cutoff", time: root.createAt + 1 });
    expect(view.getSnapshot()).toBe(final);
    expect(late).not.toHaveBeenCalled();
  },
);

test("reconciling a bounded reply interval removes vanished replies inside the interval and keeps both neighboring rows", async () => {
  const [first, missing, last] = ["a", "b", "z"].map((k) => local(k, 100));
  const next = local("y", 100);
  const readThreadPage = vi
    .fn()
    .mockResolvedValueOnce(page([last, missing, first]))
    .mockResolvedValueOnce(page([next], cursor(next)));
  const view = openThreadReplyWindow({ readThreadPage }, scope);
  await view.open();
  await view.refreshEvents(
    true,
    [],
    [],
    new AbortController().signal,
    missing.id,
  );
  expect(readThreadPage.mock.calls[1][0].cursor).toEqual(cursor(first));
  expect(messages(view)).toEqual(["a", "y", "z"]);
  expect(view.getSnapshot().down.status).toBe("end");
});

test("a created reply beyond an unloaded edge waits for the user's forward page", async () => {
  const first = local("a", 100),
    last = local("z", 100);
  const readThreadPage = vi
    .fn()
    .mockResolvedValueOnce(page([first], cursor(first)))
    .mockResolvedValueOnce(page([last]));
  const view = openThreadReplyWindow(
    { readThreadPage },
    scope,
    unreadFromStart,
  );
  await view.open();
  await view.refreshEvents(
    false,
    [
      {
        kind: "created",
        audience: { mentioned: false, following: false },
        notification: { image: false, otherFile: false },
        channelId,
        postId: last.id,
        rootId,
      },
    ],
    [],
    new AbortController().signal,
  );
  expect(readThreadPage).toHaveBeenCalledTimes(1);
  await view.more("down");
  expect(messages(view)).toEqual(["a", "z"]);
});

test("a newer full thread page disconnected from the prior end leaves a real forward gap", async () => {
  const first = local("a", 80),
    next = local("f", 100),
    far = local("z", 200);
  const readThreadPage = vi
    .fn()
    .mockResolvedValueOnce(page([first]))
    .mockResolvedValueOnce(page([far], cursor(far)))
    .mockResolvedValueOnce(page([next, far]));
  const view = openThreadReplyWindow({ readThreadPage }, scope);
  await view.open();
  await view.refreshEvents(
    false,
    [
      {
        kind: "created",
        audience: { mentioned: false, following: false },
        notification: { image: false, otherFile: false },
        channelId,
        postId: far.id,
        rootId,
      },
    ],
    [],
    new AbortController().signal,
  );
  expect(messages(view)).toEqual(["a"]);
  expect(view.getSnapshot().down.status).toBe("ready");
  await view.more("down");
  expect(readThreadPage.mock.calls[2][0]).toMatchObject({
    direction: "down",
    cursor: cursor(first),
  });
  expect(messages(view)).toEqual(["a", "f", "z"]);
});

test("opens reminders in the root and replies with the committed targets of the signed page", async () => {
  const target = {
    kind: "target" as const,
    postId: "x".repeat(26),
    teamName: "north",
  };
  const replyTarget = { ...target, teamName: "" };
  const signed = {
    ...page([
      { ...local("p", 121), type: "reminder", reminderTarget: replyTarget },
    ]),
    root: { ...root, type: "reminder", reminderTarget: target },
  };
  const reader = openThreadReplyWindow(
    { readThreadPage: async () => signed },
    scope,
  );
  await reader.open();
  expect(reader.getSnapshot().root?.reminderTarget).toEqual(target);
  expect(reader.getSnapshot().replies[0]?.reminderTarget).toEqual(replyTarget);
});

test.each([
  [120, { kind: "unavailable" as const }],
  [124, { kind: "unavailable" as const }],
  [124, undefined],
] as const)(
  "merges a committed reminder target at version %i with observation %j",
  async (updateAt, observed) => {
    const target = {
      kind: "target" as const,
      postId: "x".repeat(26),
      teamName: "north",
    };
    const signed = {
      ...page([]),
      root: {
        ...root,
        type: "reminder",
        updateAt,
        ...(observed !== undefined && { reminderTarget: observed }),
      },
    };
    const reader = openThreadReplyWindow(
      { readThreadPage: async () => signed },
      scope,
    );
    reader.confirmRoot({
      ...local("r", 120),
      rootId: null,
      type: "reminder",
      reminderTarget: target,
    });
    expect(reader.getSnapshot().root?.reminderTarget).toEqual(target);
    await reader.open();
    expect(reader.getSnapshot().root?.reminderTarget).toEqual(
      observed ?? target,
    );
  },
);

test.each(["visible", "waiting for author labels"])(
  "edit receipts order reminder targets while root and reply are %s",
  async (timing) => {
    const target = {
      kind: "target" as const,
      postId: "x".repeat(26),
      teamName: "north",
    };
    const make = (id: string, parent: string | null) => ({
      ...local(id, 120),
      rootId: parent,
      type: "reminder",
      reminderTarget: target,
      reminderObservation: "19",
    });
    const rows = [make("r", null), make("p", rootId)];
    const readThreadPage = vi.fn(async () => ({
      ...page([rows[1]]),
      root: wire(rows[0]),
    }));
    const labels = pendingPage<typeof savedProfiles>();
    const readSavedProfiles = vi.fn(() => labels.promise);
    const reader = openThreadReplyWindow(
      { readThreadPage, readSavedProfiles },
      scope,
    );
    const opening = reader.open();
    await vi.waitFor(() => expect(readSavedProfiles).toHaveBeenCalledOnce());
    if (timing === "visible") {
      labels.resolve(savedProfiles);
      await opening;
    } else {
      expect(reader.getSnapshot().root).toBeNull();
      expect(reader.getSnapshot().replies).toHaveLength(0);
    }
    const addresses = rows.map((row) => ({
      kind: "edited" as const,
      channelId,
      postId: row.id,
      rootId: row.rootId,
    }));
    const signal = new AbortController().signal;
    const committed = rows.map((row) => ({
      ...row,
      kind: "save" as const,
      message: "same-revision text",
      reminderTarget: { kind: "unavailable" as const },
      reminderObservation: "20",
    }));
    await reader.refreshEvents(false, addresses, committed, signal);
    const stale = rows.map((row) => ({ ...row, kind: "save" as const }));
    await reader.refreshEvents(false, addresses, stale, signal);
    if (timing !== "visible") {
      labels.resolve(savedProfiles);
      await opening;
    }
    const snapshot = reader.getSnapshot();
    for (const [index, post] of [
      snapshot.root,
      ...snapshot.replies,
    ].entries()) {
      expect(post).toMatchObject({
        id: rows[index].id,
        message: rows[index].message,
        reminderTarget: { kind: "unavailable" },
        reminderObservation: "20",
      });
    }
    expect(snapshot.replies).toHaveLength(1);
    expect(readThreadPage).toHaveBeenCalledTimes(1);
  },
);

test("late author labels cannot restore a retired reminder link at the same post revision", async () => {
  const held = pendingPage<typeof savedProfiles>();
  const next =
    pendingPage<Awaited<ReturnType<ThreadAccount["readThreadPage"]>>>();
  const target = {
    kind: "target" as const,
    postId: "x".repeat(26),
    teamName: "north",
  };
  const wentFirst = { ...local("a", 97), userId: diskAuthor };
  const account = {
    readThreadPage: vi.fn(async ({ direction }: ThreadPageRequest) =>
      direction === "up"
        ? {
            ...page([wentFirst]),
            root: {
              ...root,
              type: "reminder",
              reminderTarget: target,
              reminderObservation: "19",
            },
          }
        : next.promise,
    ),
    readSavedProfiles: vi.fn(async ({ ids }: { ids: readonly string[] }) =>
      ids.includes(diskAuthor) ? held.promise : { profiles: {}, usernames: {} },
    ),
  };
  const reader = openThreadReplyWindow(account, scope, focus);
  const opening = reader.open();
  try {
    await vi.waitFor(() =>
      expect(
        account.readSavedProfiles.mock.calls.some(([query]) =>
          query.ids.includes(diskAuthor),
        ),
      ).toBe(true),
    );
    next.resolve({
      ...page([local("z", 101)]),
      root: {
        ...root,
        type: "reminder",
        reminderTarget: { kind: "unavailable" },
        reminderObservation: "20",
      },
    });
    await vi.waitFor(() =>
      expect(reader.getSnapshot().root?.reminderTarget).toEqual({
        kind: "unavailable",
      }),
    );
    held.resolve(savedProfiles);
    await opening;
    expect(reader.getSnapshot().replies.map((post) => post.message)).toEqual([
      "a",
      "m",
      "z",
    ]);
    expect(reader.getSnapshot().root).toMatchObject({
      reminderTarget: { kind: "unavailable" },
      reminderObservation: "20",
    });
  } finally {
    held.resolve(savedProfiles);
    reader.close();
  }
});

test.each(["close", "forbidden", "deleted"] as const)(
  "a signed body cannot restore an archived visit after %s or revive its old request",
  async (reason) => {
    const pending = pendingPage();
    const reader = openThreadReplyWindow(
      { readThreadPage: () => pending.promise },
      scope,
      focus,
    );
    const opening = reader.open();
    await Promise.resolve();
    reader.restrictHistory({ kind: "body", postId: rootId });
    expect(reader.getSnapshot().unavailable).toBe("archived");
    if (reason === "close") reader.close();
    else if (reason === "forbidden") reader.unavailable("forbidden");
    else reader.restoredWindow([{ kind: "remove", channelId, id: rootId }]);
    expect(
      reader.restoredWindow([
        { ...local("r", 120), kind: "save", rootId: null },
      ]),
    ).toBeUndefined();
    pending.resolve(page([local("a", 90)]));
    await opening;
    expect(reader.getSnapshot().root).toBeNull();
    expect(reader.getSnapshot().replies).toEqual([]);
  },
);

test("a full reconciliation recovers the first unread page after an opening failure", async () => {
  const prior = local("p", 199),
    unread = local("a", 201),
    tail = local("z", 322);
  const mark = { lastViewedAt: 200, userId: "v".repeat(26) };
  const readThreadPage = vi.fn(async (query: ThreadPageRequest) => {
    if (query.direction === "up") return page([prior]);
    if (query.fromCreateAt === 200) throw new TypeError("Connection lost");
    expect(query.cursor).toBeUndefined();
    return page([prior, unread, tail]);
  });
  const reader = openThreadReplyWindow(
    { readThreadPage },
    scope,
    undefined,
    undefined,
    {
      root: { ...local("r", 120), rootId: null },
      replies: [tail],
      awaitingBody: [],
    },
  );
  await reader.open(mark);
  expect(reader.getSnapshot().down.status).toBe("error");
  expect(reader.getUnreadPosition(mark)).toEqual({ kind: "pending" });
  await reader.refreshEvents(true, [], [], new AbortController().signal);
  expect(reader.getSnapshot().down.status).toBe("end");
  expect(reader.getUnreadPosition(mark)).toEqual({
    kind: "found",
    postId: unread.id,
  });
});

test("reconciling visible restored replies preserves the earlier signed paging cursor", async () => {
  const edge = local("a", 260),
    firstUnread = local("b", 262);
  const tail = local("x", 321),
    last = local("y", 322);
  const userId = "v".repeat(26);
  const readThreadPage = vi.fn(async (query: ThreadPageRequest) => {
    if (query.direction === "up") return page([]);
    if (query.fromCreateAt === 200) return page([edge], cursor(edge));
    if (query.fromCreateAt === 261 || query.cursor?.id === edge.id)
      return page([firstUnread, tail, last]);
    expect(query.cursor).toEqual(cursor(tail));
    return page([last]);
  });
  const reader = openThreadReplyWindow(
    { readThreadPage },
    scope,
    undefined,
    undefined,
    {
      root: { ...local("r", 120), rootId: null },
      replies: [tail, last],
      awaitingBody: [],
    },
  );
  await reader.open({ lastViewedAt: 200, userId });
  await reader.refreshEvents(
    true,
    [],
    [],
    new AbortController().signal,
    last.id,
  );
  expect(reader.getSnapshot().down.status).toBe("ready");
  await reader.more("down");
  expect(readThreadPage.mock.lastCall?.[0].cursor).toEqual(cursor(edge));
  reader.close();
  const reopened = openThreadReplyWindow(
    { readThreadPage },
    scope,
    undefined,
    undefined,
    undefined,
  );
  const mark = { lastViewedAt: 261, userId };
  await reopened.open(mark);
  expect(reopened.getUnreadPosition(mark)).toEqual({
    kind: "found",
    postId: firstUnread.id,
  });
});

test("a restored pane keeps a cached page winner hidden until the reply itself is confirmed", async () => {
  const prior = { ...local("a", 160), updateAt: 245, message: "Cached edit" };
  const old = openThreadReplyWindow(
    { readThreadPage: async () => page([prior]) },
    scope,
  );
  await old.open();
  old.restrictHistory({ kind: "body", postId: rootId });
  const saved = old.restoredWindow([
    { ...local("r", 120), rootId: null, kind: "save" },
  ]);
  expect(saved?.awaitingBody).toEqual([prior.id]);
  const next = cursor(prior);
  const readThreadPage = vi
    .fn()
    .mockResolvedValueOnce({
      ...page([], next),
      replies: [{ ...wire(prior), storedBody: prior }],
    })
    .mockResolvedValueOnce(page([local("z", 140)]));
  const reader = openThreadReplyWindow(
    { readThreadPage },
    scope,
    undefined,
    undefined,
    saved,
  );
  await reader.open();
  expect(messages(reader)).toEqual([]);
  await reader.more("up");
  expect(readThreadPage.mock.calls[1][0].cursor).toEqual(next);
  expect(messages(reader)).toEqual(["z"]);
  reader.confirmBodies([
    { ...prior, kind: "save", message: "Newly confirmed edit" },
  ]);
  expect(messages(reader)).toEqual(["z", "Newly confirmed edit"]);
  reader.close();
  old.close();
});

test("a current committed reply returns to its mounted thread after an archive refusal", async () => {
  const hidden = local("a", 160);
  const other = local("b", 170);
  const reader = openThreadReplyWindow(
    { readThreadPage: async () => page([other, hidden]) },
    scope,
  );
  await reader.open();
  reader.restrictHistory({ kind: "unavailable", postId: hidden.id });
  expect(messages(reader)).toEqual(["b"]);
  reader.confirmBodies([{ ...other, kind: "save" }]);
  expect(messages(reader)).toEqual(["b"]);
  reader.confirmBodies([
    { ...hidden, kind: "save", updateAt: 180, message: "current text" },
  ]);
  expect(messages(reader)).toEqual(["current text", "b"]);
  reader.close();
});

test.each(["reading", "prepared", "applying"] as const)(
  "a reaction committed while a local page is %s reaches an unmounted reply",
  async (phase) => {
    const parent = { ...local("r", 100), rootId: null };
    const anchor = local("a", 130);
    const older = {
      ...local("b", 120),
      reactions: [],
      reactionObservation: "17",
    };
    const read = vi.fn<Parameters<typeof threadHistorySeed>[1]>(async () => ({
      kind: "ready",
      root: parent,
      replies: [older],
      up: { kind: "end" },
      down: { kind: "end" },
    }));
    const reader = openThreadReplyWindow(
      { readThreadPage: vi.fn() },
      scope,
      undefined,
      parent,
      {
        root: parent,
        replies: [anchor],
        up: { status: "ready", cursor: anchor, local: read },
        down: { status: "end" },
      },
    );
    reader.prepareLocal("up");
    if (phase !== "reading") await read.mock.results[0].value;
    const pending = phase === "applying" ? reader.more("up") : undefined;
    if (pending) await Promise.resolve();
    const reaction = {
      userId: older.userId,
      postId: older.id,
      channelId,
      emojiName: "wave",
      createAt: 123,
      updateAt: 123,
      deleteAt: 0,
      remoteId: "",
    };
    const publication = {
      channelId,
      postId: older.id,
      reactions: [reaction],
      observation: "19",
    };
    reader.applyReactionSnapshot(publication);
    reader.applyReactionSnapshot({
      ...publication,
      observation: "18",
      reactions: [],
    });
    reader.applyReactionSnapshot({
      ...publication,
      channelId: "x".repeat(26),
      observation: "20",
      reactions: [],
    });
    expect(reader.getSnapshot().replies).toEqual([anchor]);
    await (pending ?? reader.more("up"));
    expect(read).toHaveBeenCalledOnce();
    expect(reader.getSnapshot().replies[0]).toMatchObject({
      reactionObservation: "19",
      reactions: [reaction],
    });
    reader.close();
  },
);

test("preparation never changes the window on reversal, failure, access change or close", async () => {
  const parent = { ...local("r", 100), rootId: null };
  const anchor = local("a", 130);
  const read = vi.fn<Parameters<typeof threadHistorySeed>[1]>(async () => ({
    kind: "ready",
    root: parent,
    replies: [local("b", 120)],
    up: { kind: "end" },
    down: { kind: "end" },
  }));
  const readThreadPage = vi.fn<ThreadAccount["readThreadPage"]>();
  const reader = openThreadReplyWindow(
    { readThreadPage },
    scope,
    undefined,
    parent,
    {
      root: parent,
      replies: [anchor],
      up: { status: "ready", cursor: anchor, local: read },
      down: { status: "ready", cursor: anchor, local: read },
    },
  );
  reader.prepareLocal("down");
  reader.prepareLocal("up");
  expect(read.mock.calls[0][2].aborted).toBe(true);
  await reader.more("up", () => 0);
  expect(reader.getSnapshot().replies).toEqual([anchor]);
  expect(reader.getSnapshot().up.status).toBe("ready");
  reader.prepareLocal("down");
  reader.restrictHistory({ kind: "unavailable", postId: local("x", 110).id });
  expect(read.mock.calls[2][2].aborted).toBe(true);
  read.mockRejectedValueOnce(Error("storage"));
  reader.prepareLocal("up");
  await Promise.resolve();
  expect(reader.getSnapshot().up.status).toBe("ready");
  await reader.more("up");
  expect(reader.getSnapshot().up.status).toBe("error");
  expect(read).toHaveBeenCalledTimes(4);
  await reader.retry("up");
  expect(reader.getSnapshot().up.status).toBe("end");
  reader.prepareLocal("down");
  reader.close();
  expect(read).toHaveBeenCalledTimes(6);
  expect(read.mock.calls[5][2].aborted).toBe(true);
  expect(readThreadPage).not.toHaveBeenCalled();
});

test.each(["up", "down"] as const)(
  "a tall viewport grows by one saved page %s and shrinks on the next swap after resize",
  async (direction) => {
    const root = { ...local("r", 1), rootId: null };
    const rows = Array.from({ length: 360 }, (_, i) => ({
      ...local("a", i + 2),
      id: String(i + 1).padStart(26, "0"),
    }));
    const up = direction === "up";
    const opening = up ? rows.slice(240) : rows.slice(0, 120);
    const read = vi.fn<Parameters<typeof threadHistorySeed>[1]>(
      async (_side, cursor) => {
        const index = rows.findIndex((row) => row.id === cursor.id);
        const page = up
          ? rows.slice(index - 120, index)
          : rows.slice(index + 1, index + 121);
        return {
          kind: "ready",
          root,
          replies: page,
          up:
            up && index > 120
              ? { kind: "local", cursor: page[0] }
              : { kind: "end" },
          down:
            !up && index < 239
              ? { kind: "local", cursor: page[119] }
              : { kind: "end" },
        };
      },
    );
    const reader = openThreadReplyWindow(
      { readThreadPage: vi.fn() },
      scope,
      undefined,
      root,
      {
        root,
        replies: opening,
        up: { status: "end" },
        down: { status: "end" },
        [direction]: {
          status: "ready",
          cursor: up ? opening[0] : opening[119],
          local: read,
        },
      },
    );
    await reader.more(direction, () => 240);
    expect(reader.getSnapshot().replies.map((row) => row.id)).toEqual(
      (up ? rows.slice(120) : rows.slice(0, 240)).map((row) => row.id),
    );
    await reader.more(direction, () => 180);
    expect(reader.getSnapshot().replies.map((row) => row.id)).toEqual(
      (up ? rows.slice(0, 180) : rows.slice(180)).map((row) => row.id),
    );
    expect(reader.getSnapshot()[direction].status).toBe("end");
    reader.close();
  },
);

test("paging backward and returning across stored replies keeps only a bounded visible slice", async () => {
  const rows = Array.from({ length: 180 }, (_, i) => ({
    ...local("a", i + 1),
    id: String(i + 1).padStart(26, "0"),
    userId: (i < 60 ? "y" : "z").repeat(26),
  }));
  const root = { ...local("r", 1), rootId: null };
  const read = vi.fn<Parameters<typeof threadHistorySeed>[1]>(
    async (dir, cursor) => ({
      kind: "ready",
      root,
      replies: dir === "up" ? rows.slice(0, 60) : rows.slice(120),
      up: dir === "up" ? { kind: "end" } : { kind: "local", cursor },
      down: dir === "down" ? { kind: "end" } : { kind: "local", cursor },
    }),
  );
  const readThreadPage = vi.fn<ThreadAccount["readThreadPage"]>();
  const readSavedProfiles = vi.fn(async () => ({
    profiles: {},
    usernames: {},
  }));
  const reader = openThreadReplyWindow(
    { readThreadPage, readSavedProfiles },
    scope,
    undefined,
    root,
    {
      root,
      replies: rows.slice(60),
      up: { status: "ready", cursor: rows[60], local: read },
      down: { status: "end" },
    },
  );
  const opening = reader.getSnapshot();
  reader.prepareLocal("down");
  expect(read).not.toHaveBeenCalled();
  reader.prepareLocal("up");
  reader.prepareLocal("up");
  expect(read).toHaveBeenCalledOnce();
  expect(reader.getSnapshot()).toBe(opening);
  expect(readSavedProfiles).not.toHaveBeenCalled();
  await reader.more("up");
  expect(read).toHaveBeenCalledOnce();
  expect(readSavedProfiles).toHaveBeenCalledWith(
    expect.objectContaining({ ids: expect.arrayContaining(["y".repeat(26)]) }),
  );
  expect(reader.getSnapshot().replies.map((r) => r.id)).toEqual(
    rows.slice(0, 120).map((r) => r.id),
  );
  await reader.more("down");
  expect(reader.getSnapshot().replies.map((r) => r.id)).toEqual(
    rows.slice(60).map((r) => r.id),
  );
  expect(readThreadPage).not.toHaveBeenCalled();
  reader.close();
});

test.each([
  ["up", "near"],
  ["up", "far"],
  ["down", "near"],
  ["down", "far"],
] as const)(
  "a deletion inside a saved %s page at its %s side keeps accessible replies and the next cursor",
  async (direction, side) => {
    const sign = direction === "up" ? -1 : 1;
    const anchor = local("a", 130);
    const nearer = local("n", 130 + sign);
    const farther = local("f", 130 + sign * 2);
    const last = local("l", 130 + sign * 3);
    const parent = { ...local("r", 100), rootId: null };
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read = vi.fn<Parameters<typeof threadHistorySeed>[1]>(
      async (_dir, at) => {
        await hold;
        const first = at.id === anchor.id;
        return {
          kind: "ready",
          root: parent,
          replies: first
            ? direction === "up"
              ? [farther, nearer]
              : [nearer, farther]
            : [last],
          up: { kind: "end" },
          down: { kind: "end" },
          [direction]: first
            ? { kind: "local", cursor: farther }
            : { kind: "end" },
        };
      },
    );
    const reader = openThreadReplyWindow(
      { readThreadPage: vi.fn() },
      scope,
      undefined,
      parent,
      {
        root: parent,
        replies: [anchor],
        up: { status: "end" },
        down: { status: "end" },
        [direction]: { status: "ready", local: read, cursor: anchor },
      },
    );
    const pending = reader.more(direction);
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(1);
    const [removed, remaining] =
      side === "near" ? [nearer, farther] : [farther, nearer];
    reader.confirmBodies([{ kind: "remove", channelId, id: removed.id }]);
    release();
    await pending;
    expect(
      reader
        .getSnapshot()
        .replies.map((r) => r.id)
        .sort(),
    ).toEqual([anchor.id, remaining.id].sort());
    expect(reader.getSnapshot()[direction].status).toBe("ready");
    await reader.more(direction);
    expect(read.mock.calls[1][1].id).toBe(farther.id);
    expect(reader.getSnapshot().replies.map((r) => r.id)).toContain(last.id);
    expect(reader.getSnapshot()[direction].status).toBe("end");
    reader.close();
  },
);

test.each([
  ["up", "captured"],
  ["down", "captured"],
  ["up", "missing"],
  ["down", "missing"],
  ["up", "empty"],
  ["down", "empty"],
] as const)(
  "deleting the request cursor on a saved %s page (%s)",
  async (direction, snapshot) => {
    const sign = direction === "up" ? -1 : 1;
    const anchor = local("a", 130);
    const neighbor = local("b", 130 - sign);
    const adjacent = local("c", 130 + sign);
    const parent = { ...local("r", 100), rootId: null };
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read = vi.fn<Parameters<typeof threadHistorySeed>[1]>(
      async (_dir, at) => {
        await hold;
        if (at.id === anchor.id && snapshot === "missing")
          return { kind: "missing" };
        return {
          kind: "ready",
          root: parent,
          replies: [adjacent],
          up: { kind: "end" },
          down: { kind: "end" },
          [direction]: { kind: "local", cursor: adjacent },
        };
      },
    );
    const remote = vi.fn(async () => {
      if (snapshot !== "missing") throw Error("offline");
      return page([adjacent]);
    });
    const reader = openThreadReplyWindow(
      { readThreadPage: remote },
      scope,
      undefined,
      parent,
      {
        root: parent,
        replies:
          snapshot === "empty"
            ? [anchor]
            : direction === "up"
              ? [anchor, neighbor]
              : [neighbor, anchor],
        up: { status: "end" },
        down: { status: "end" },
        [direction]: { status: "ready", local: read, cursor: cursor(anchor) },
      },
    );
    const pending = reader.more(direction);
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(1);
    reader.confirmBodies([{ kind: "remove", channelId, id: anchor.id }]);
    release();
    await pending;
    if (snapshot === "missing") {
      expect(reader.hasLocalEdge(direction)).toBe(false);
      expect(reader.getSnapshot()[direction].status).toBe("ready");
      expect(remote).not.toHaveBeenCalled();
      await reader.more(direction);
    }
    expect(reader.getSnapshot().replies.map((row) => row.id)).toContain(
      adjacent.id,
    );
    expect(reader.getSnapshot().replies.map((row) => row.id)).not.toContain(
      anchor.id,
    );
    if (snapshot === "missing") {
      expect(remote).toHaveBeenCalledWith(
        expect.objectContaining({ direction, cursor: cursor(anchor) }),
        expect.any(AbortSignal),
        true,
      );
    } else {
      expect(remote).not.toHaveBeenCalled();
      expect(read.mock.calls.map(([, at]) => at.id)).toEqual([anchor.id]);
      expect(reader.getSnapshot()[direction].status).toBe("ready");
      await reader.more(direction);
      expect(read.mock.calls.at(-1)?.[1].id).toBe(adjacent.id);
    }
    reader.close();
  },
);

test.each(["up", "down"] as const)(
  "a captured signed %s page survives deletion of its request cursor",
  async (direction) => {
    const sign = direction === "up" ? -1 : 1;
    const anchor = local("a", 130);
    const neighbor = local("b", 130 - sign);
    const adjacent = local("c", 130 + sign);
    const parent = { ...local("r", 100), rootId: null };
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const remote = vi.fn(async () => {
      await hold;
      return {
        ...page([adjacent], cursor(adjacent)),
        continuation: cursor(anchor),
      };
    });
    const reader = openThreadReplyWindow(
      { readThreadPage: remote },
      scope,
      undefined,
      parent,
      {
        root: parent,
        replies: direction === "up" ? [anchor, neighbor] : [neighbor, anchor],
        up: { status: "end" },
        down: { status: "end" },
        [direction]: { status: "ready", cursor: anchor },
      },
    );
    const pending = reader.more(direction);
    await Promise.resolve();
    expect(remote).toHaveBeenCalledTimes(1);
    reader.confirmBodies([{ kind: "remove", channelId, id: anchor.id }]);
    release();
    await pending;
    expect(
      reader
        .getSnapshot()
        .replies.map((row) => row.id)
        .sort(),
    ).toEqual([neighbor.id, adjacent.id].sort());
    expect(reader.getSnapshot()[direction].status).toBe("ready");
    reader.close();
  },
);

test("losing a refreshed reply cursor keeps the root live for a later signed deletion", async () => {
  const hidden = local("p", 130);
  const older = local("o", 129);
  const parent = { ...local("r", 100), rootId: null };
  const view = openThreadReplyWindow(
    {
      readThreadPage: async () => ({
        kind: "unavailable",
        reason: "reply",
        cursor: hidden,
      }),
    },
    scope,
    undefined,
    parent,
    {
      root: parent,
      replies: [older, hidden],
      up: { status: "end" },
      down: { status: "end" },
    },
  );
  await view.open();
  expect(view.getSnapshot()).toMatchObject({
    root: parent,
    replies: [older],
    down: { status: "restricted" },
  });
  expect(
    view.deleteRoot({
      kind: "deleted",
      channelId,
      postId: rootId,
      rootId: null,
    }),
  ).toBe(true);
  expect(view.getSnapshot().unavailable).toBe("deleted");
  view.unavailable("forbidden");
  expect(view.getSnapshot().unavailable).toBe("forbidden");
});

test("a saved latest window opens at the end before a signed refresh and reports a retryable SQLite failure", async () => {
  const row = local("x", 130);
  const seed = {
    root: { ...row, id: scope.rootId, rootId: null },
    replies: [row],
    opensAtEnd: true,
    up: { status: "end" as const },
    down: { status: "ready" as const, cursor: row, local: vi.fn() },
  };
  const reads = vi
    .fn()
    .mockRejectedValueOnce("history_storage_unavailable")
    .mockResolvedValueOnce(page([]));
  const view = openThreadReplyWindow(
    { readThreadPage: reads },
    scope,
    undefined,
    undefined,
    seed,
  );
  expect(view.opensAtEnd).toBe(true);
  expect(view.hasReadPage()).toBe(false);
  await view.open();
  expect(view.getSnapshot()).toMatchObject({
    replies: [row],
    down: { status: "error", error: "history_storage_unavailable" },
  });
  await view.retry("down");
  expect(view.getSnapshot().down.status).toBe("end");
  expect(reads).toHaveBeenCalledTimes(2);
  expect(reads.mock.calls[0][2]).toBe(true);
  expect(reads.mock.calls[1]).toEqual(reads.mock.calls[0]);
  expect(seed.down.local).not.toHaveBeenCalled();
});

test("returning to reply 211 keeps its window while the unread boundary before reply 21 is pending", async () => {
  const parent = { ...local("r", 1), rootId: null };
  const rows = Array.from({ length: 120 }, (_, i) => ({
    ...local("x", 151 + i),
    id: String(151 + i).padStart(26, "x"),
  }));
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seed = {
    root: parent,
    replies: rows,
    up: { status: "ready" as const, cursor: rows[0] },
    down: { status: "ready" as const, cursor: rows[119] },
  };
  const readThreadPage = vi.fn(async () => {
    await held;
    return { ...page([]), stored: seed };
  });
  const view = openThreadReplyWindow(
    { readThreadPage },
    scope,
    undefined,
    parent,
    seed,
  );
  const opening = view.open({ lastViewedAt: 20, userId: "u".repeat(26) });
  expect(view.getSnapshot().replies).toContain(rows[60]);
  await Promise.resolve();
  expect(readThreadPage).toHaveBeenCalledTimes(2);
  for (const [direction, fromCreateAt] of [
    ["up", 21],
    ["down", 20],
  ]) {
    expect(readThreadPage).toHaveBeenCalledWith(
      expect.objectContaining({ direction, fromCreateAt }),
      expect.any(AbortSignal),
      "openingUnread",
    );
  }
  release();
  await opening;
  expect(view.getSnapshot().replies.map((r) => r.id)).toContain(rows[60].id);
  expect(view.getUnreadPosition()).toEqual({ kind: "pending" });
  view.close();
});

test("a superseded opening page cannot put the unread divider back in the old range", async () => {
  const prior = pendingPage();
  const first = local("a", 181);
  const old = local("b", 188);
  const readThreadPage = vi.fn(async (query: ThreadPageRequest) => {
    if (query.fromCreateAt === 190 || query.fromCreateAt === 191)
      return prior.promise;
    return query.direction === "down" ? page([first]) : page([]);
  });
  const reader = openThreadReplyWindow({ readThreadPage }, scope);
  const mark = { userId: "v".repeat(26), lastViewedAt: 190 };
  const initial = reader.open(mark);
  await vi.waitFor(() => expect(readThreadPage).toHaveBeenCalledTimes(2));
  const next = { ...mark, lastViewedAt: 180 };
  expect(reader.open(next, { pendingUnread: false })).toBe(initial);
  expect(readThreadPage).toHaveBeenCalledTimes(2);
  await reader.open(next, { pendingUnread: true });
  expect(reader.getUnreadPosition(next)).toEqual({
    kind: "found",
    postId: first.id,
  });
  prior.resolve(page([old]));
  await initial;
  expect(reader.getSnapshot().replies).toEqual([
    expect.objectContaining({ id: first.id }),
  ]);
  reader.close();
});

test.each([180, 189])(
  "a confirmed mark at %i reuses the latest page when it covers the first unread",
  async (lastViewedAt) => {
    const prior = local("p", 188),
      tail = local("t", 190),
      first = local("f", 181);
    const readThreadPage = vi.fn(async (query: ThreadPageRequest) => {
      if (query.fromCreateAt === undefined)
        return page([tail, prior], cursor(prior));
      return query.direction === "down" ? page([first, prior, tail]) : page([]);
    });
    const reader = openThreadReplyWindow({ readThreadPage }, scope);
    await reader.open();
    const boundary = { userId: "v".repeat(26), lastViewedAt };
    await reader.open(boundary, { pendingUnread: true });
    const covered = lastViewedAt === 189;
    expect(readThreadPage).toHaveBeenCalledTimes(covered ? 1 : 3);
    expect(reader.getUnreadPosition(boundary)).toEqual({
      kind: "found",
      postId: covered ? tail.id : first.id,
    });
    reader.close();
  },
);

test.each(["online", "cancel", "failed", "offline"] as const)(
  "a latest window jump replaces only a successful current destination (%s)",
  async (path) => {
    const parent = { ...root, rootId: null, messageSource: null };
    const first = local("a", 130);
    const last = local("z", 990);
    const attempt = new AbortController();
    const stored = threadHistorySeed(
      {
        kind: "ready",
        root: parent,
        replies: [last],
        up: { kind: "remote", cursor: cursor(last) },
        down: { kind: "end" },
      },
      async () => ({ kind: "missing" }),
    );
    const readThreadPage = vi.fn<ThreadAccount["readThreadPage"]>(async () => {
      if (path === "cancel") attempt.abort();
      if (path === "failed") throw Error("offline");
      return { ...page([last]), stored };
    });
    const reader = openThreadReplyWindow(
      {
        readThreadPage,
        readLatestThreadWindow: async () => ({ kind: "missing" }),
      },
      scope,
      first,
      parent,
    );
    const before = reader.getSnapshot();
    expect(await reader.jumpToLatest(attempt.signal, path !== "offline")).toBe(
      path === "online" || path === "offline",
    );
    expect(readThreadPage.mock.calls.map(([request]) => request)).toEqual(
      path === "offline" ? [] : [{ ...scope, direction: "up" }],
    );
    if (path === "online") {
      expect(reader.getSnapshot().replies.map((row) => row.id)).toEqual([
        last.id,
      ]);
      expect(reader.readReceiptWindow()).toMatchObject({
        atEnd: true,
        through: last.createAt,
      });
    } else {
      expect(reader.getSnapshot()).toBe(before);
      expect(reader.isReplyVerified(last.id)).toBe(false);
    }
    reader.close();
  },
);

test("a latest window with an isolated reply keeps an intervening unfollow and verifies the newest page", async () => {
  const parent = { ...root, rootId: null, messageSource: null };
  const last = local("z", 990);
  const seed = threadHistorySeed(
    {
      kind: "ready",
      root: parent,
      replies: [last],
      up: { kind: "remote", cursor: cursor(last) },
      down: { kind: "end" },
    },
    async () => ({ kind: "missing" }),
  );
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const readSavedProfiles = vi.fn<ThreadAccount["readSavedProfiles"]>(
    async () => {
      await wait;
      return { profiles: {}, usernames: {} };
    },
  );
  const readThreadPage = vi.fn<ThreadAccount["readThreadPage"]>(
    async (request) => ({
      ...page(request.direction === "up" ? [last] : []),
      stored: seed,
    }),
  );
  const reader = openThreadReplyWindow(
    {
      readThreadPage,
      readSavedProfiles,
      readLatestThreadWindow: async () => ({ kind: "ready", seed }),
    },
    scope,
    { ...unreadFromStart, lastViewedAt: 125 },
    parent,
  );
  reader.rememberFollowing(true);
  const jumped = reader.jumpToLatest(new AbortController().signal, true);
  await vi.waitFor(() => expect(readSavedProfiles).toHaveBeenCalled());
  reader.rememberFollowing(false);
  reader.confirmRoot({
    ...parent,
    message: "Updated during jump",
    updateAt: 300,
  });
  release();
  expect(await jumped).toBe(true);
  expect(reader.getSnapshot().root?.message).toBe("Updated during jump");
  expect(reader.getSnapshot().isFollowing).toBe(false);
  expect(readThreadPage.mock.calls.map(([request]) => request)).toEqual([
    { ...scope, direction: "up" },
  ]);
  expect(reader.readReceiptWindow()).toMatchObject({
    atEnd: true,
    through: 990,
  });
  expect(reader.getSnapshot().isFollowing).toBe(false);
  reader.close();
});

test.each([true, false])(
  "a latest window publishes an empty discussion only with both edges confirmed (%s)",
  async (complete) => {
    const parent = { ...root, rootId: null, messageSource: null };
    const stored = threadHistorySeed(
      {
        kind: "ready",
        root: parent,
        replies: [],
        up: complete ? { kind: "end" } : { kind: "restricted" },
        down: { kind: "end" },
      },
      async () => ({ kind: "missing" }),
    );
    const reader = openThreadReplyWindow(
      {
        readThreadPage: async () => ({ ...page([]), stored }),
        readLatestThreadWindow: async () => ({ kind: "missing" }),
      },
      scope,
      focus,
      parent,
    );
    expect(reader.getSnapshot().replies).toHaveLength(1);
    expect(await reader.jumpToLatest(new AbortController().signal, true)).toBe(
      complete,
    );
    const state = reader.getSnapshot();
    if (complete) {
      expect(state).toMatchObject({
        replies: [],
        up: { status: "end" },
        down: { status: "end" },
      });
      expect(reader.hasReadPage()).toBe(true);
    } else expect(state.replies).toHaveLength(1);
    reader.close();
  },
);

test("committed card edits reach a mounted root and reply without socket events", async () => {
  const post = (body: LocalPost, dispatch: number, name: string) => ({
    ...body,
    cardRevision: { updateAt: body.updateAt, dispatch },
    cards: [
      {
        fields: [],
        actions: [
          { kind: "button" as const, id: "daily", name, disabled: false },
        ],
      },
    ],
  });
  const reply = local("a", 160);
  const parent = { ...local("r", 120), rootId: null };
  const page1 = {
    ...page([post(reply, 1, "Anna")]),
    root: {
      ...wire(post(parent, 1, "Anna")),
      reactions: [],
      reactionObservation: "17",
    },
  };
  const reader = openThreadReplyWindow(
    { readThreadPage: async () => page1 },
    scope,
  );
  await reader.open();
  const names = () =>
    [reader.getSnapshot().root, ...reader.getSnapshot().replies].map(
      (row) => row?.cards?.[0].actions?.[0].name,
    );
  expect(names()).toEqual(["Anna", "Anna"]);
  const update = (dispatch: number, name: string) =>
    reader.confirmBodies(
      [parent, reply].map((row) => ({
        ...post(row, dispatch, name),
        kind: "save" as const,
      })),
    );
  update(3, "Nikita");
  expect(names()).toEqual(["Nikita", "Nikita"]);
  expect(reader.getSnapshot().root?.reactionObservation).toBe("17");
  update(2, "Anna");
  expect(names()).toEqual(["Nikita", "Nikita"]);
  const verified = {
    ...post(
      { ...reply, message: "Anna checked in", updateAt: 170 },
      4,
      "Nikita",
    ),
    kind: "save" as const,
  };
  reader.confirmBodies([{ ...verified, cachedProjection: true }]);
  expect(reader.getSnapshot().replies[0]).toMatchObject({
    message: reply.message,
    updateAt: reply.updateAt,
    cardRevision: verified.cardRevision,
  });
  reader.confirmBodies([verified]);
  expect(reader.getSnapshot().replies[0]).toMatchObject({
    message: verified.message,
    updateAt: verified.updateAt,
    cardRevision: verified.cardRevision,
  });
  reader.close();
});

test.each(["visible", "opening", "older", "verified"] as const)(
  "a committed card wins during author preparation (%s reply)",
  async (position) => {
    const parent = { ...local("r", 120), rootId: null };
    const empty = {
      ...local("a", 160),
      userId: diskAuthor,
      cards: [],
      cardRevision: { updateAt: 160, dispatch: 1 },
    };
    const button = {
      ...empty,
      cards: [
        {
          fields: [],
          actions: [
            {
              kind: "button" as const,
              id: "daily",
              name: "Anna",
              disabled: false,
            },
          ],
        },
      ],
      cardRevision: { updateAt: 160, dispatch: 2 },
    };
    const labels = pendingPage<typeof savedProfiles>();
    const newer = local("b", 170);
    const readSavedProfiles = vi.fn(
      async ({ ids }: { ids: readonly string[] }) =>
        ids.includes(diskAuthor)
          ? labels.promise
          : { profiles: {}, usernames: {} },
    );
    const reader = openThreadReplyWindow(
      {
        readThreadPage: async (request) =>
          position === "older" && !request.cursor
            ? page([newer], cursor(newer))
            : page([button]),
        readSavedProfiles,
      },
      scope,
      undefined,
      parent,
      position === "visible"
        ? {
            root: parent,
            replies: [empty],
            up: { status: "end" },
            down: { status: "end" },
          }
        : undefined,
    );
    if (position === "older") await reader.open();
    const loading = position === "older" ? reader.more("up") : reader.open();
    await vi.waitFor(() =>
      expect(
        readSavedProfiles.mock.calls.some(([query]) =>
          query.ids.includes(diskAuthor),
        ),
      ).toBe(true),
    );
    const verified =
      position === "verified"
        ? {
            ...empty,
            message: "Anna checked in",
            updateAt: 170,
            cards: [
              {
                fields: [],
                actions: [
                  {
                    kind: "button" as const,
                    id: "next",
                    name: "Nikita",
                    disabled: false,
                  },
                ],
              },
            ],
          }
        : empty;
    const change = {
      ...verified,
      kind: "save" as const,
      cardRevision: { updateAt: verified.updateAt, dispatch: 3 },
    };
    reader.confirmBodies([{ ...change, cachedProjection: true }]);
    reader.confirmBodies([change]);
    reader.confirmBodies([{ ...button, kind: "save" }]);
    if (position !== "visible")
      expect(
        reader.getSnapshot().replies.some((row) => row.id === empty.id),
      ).toBe(false);
    labels.resolve(savedProfiles);
    await loading;
    expect(reader.getSnapshot().replies[0]).toMatchObject({
      id: empty.id,
      message: verified.message,
      updateAt: verified.updateAt,
      cards: verified.cards,
      cardRevision: change.cardRevision,
    });
    reader.close();
  },
);

test.each([true, false])(
  "the card and its revision stay paired across a signed page and its stored body (stored newer %s)",
  async (storedNewer) => {
    const reply = local("a", 160);
    const older = {
      ...reply,
      cards: [{ fields: [], title: "old" }],
      cardRevision: { updateAt: 160, dispatch: 2 },
    };
    const cleared = {
      ...reply,
      cards: [],
      cardRevision: { updateAt: 160, dispatch: 3 },
    };
    const reader = openThreadReplyWindow(
      {
        readThreadPage: async () => ({
          ...page([]),
          replies: [
            {
              ...wire(storedNewer ? older : cleared),
              storedBody: storedNewer ? cleared : older,
            },
          ],
        }),
      },
      scope,
    );
    await reader.open();
    expect(reader.getSnapshot().replies[0]).toMatchObject({
      cards: [],
      cardRevision: cleared.cardRevision,
    });
    reader.close();
  },
);
