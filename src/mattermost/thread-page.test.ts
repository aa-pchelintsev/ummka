import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, test, vi } from "vitest";
import {
  type PostList,
  PostsApi,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import * as history from "./account-history-sync.ts";
import { PostObservationSuperseded } from "./message-anchors.ts";
import { openAccountRestConnection } from "./native-rest.ts";
import { readThreadPage, type ThreadPageRequest } from "./thread-page.ts";

const rootId = "r".repeat(26),
  channelId = "c".repeat(26);
const idA = "a".repeat(26),
  idB = "b".repeat(26);
const request: ThreadPageRequest = {
  channelId,
  rootId,
  collapsedThreads: true,
  direction: "down",
};
function post(id: string, root: string) {
  return {
    id,
    rootId: root,
    channelId,
    createAt: 1000,
    deleteAt: 0,
    message: id,
  };
}
const root = post(rootId, ""),
  first = post(idA, rootId),
  last = post(idB, rootId);
function page(order: string[], hasNext = false): PostList {
  return {
    order,
    posts: { [rootId]: root, [idA]: first, [idB]: last },
    hasNext,
  };
}
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(invoke).mockReset();
});

test("one signed thread page projects active reactions on the root and each reply", async () => {
  const reaction = {
    userId: "u".repeat(26),
    postId: rootId,
    emojiName: "wave",
    channelId,
    createAt: 1001,
    updateAt: 1001,
    deleteAt: 0,
    remoteId: "",
  };
  const api = {
    getPostThread: vi.fn().mockResolvedValue({
      order: [rootId, idA, idB],
      hasNext: false,
      posts: {
        [rootId]: {
          ...root,
          hasReactions: true,
          metadata: { reactions: [reaction] },
        },
        [idA]: {
          ...first,
          hasReactions: true,
          metadata: { reactions: [{ ...reaction, postId: idA }] },
        },
        [idB]: last,
      },
    }),
  };
  await expect(readThreadPage(api, request)).resolves.toMatchObject({
    kind: "page",
    root: { reactions: [reaction] },
    replies: [{ reactions: [{ ...reaction, postId: idA }] }, { reactions: [] }],
  });
  expect(api.getPostThread).toHaveBeenCalledOnce();
});

test("passes both cursor fields and reads one page even when reply times are identical", async () => {
  const api = {
    getPostThread: vi
      .fn()
      .mockResolvedValueOnce(page([rootId, idA], true))
      .mockResolvedValueOnce(page([rootId, idB])),
  };
  const controller = new AbortController();
  const initial = await readThreadPage(api, request, controller.signal);
  expect(initial).toEqual({
    kind: "page",
    root: { ...root, isFollowing: false, reactions: [] },
    replies: [{ ...first, reactions: [] }],
    next: { id: idA, createAt: 1000 },
  });
  expect(api.getPostThread).toHaveBeenCalledTimes(1);
  if (initial.kind !== "page" || !initial.next) throw Error("Missing cursor");
  const next = await readThreadPage(
    api,
    { ...request, cursor: initial.next },
    controller.signal,
  );
  expect(api.getPostThread).toHaveBeenLastCalledWith(
    {
      postId: rootId,
      collapsedThreads: true,
      direction: "down",
      perPage: 60,
      fromPost: idA,
      fromCreateAt: 1000,
    },
    { signal: controller.signal },
  );
  expect(next).toEqual({
    kind: "page",
    root: { ...root, isFollowing: false, reactions: [] },
    replies: [{ ...last, reactions: [] }],
    next: null,
  });
});
test("distinguishes an empty thread, a flat first page and a retention limit", async () => {
  const api = {
    getPostThread: vi
      .fn()
      .mockResolvedValueOnce(page([rootId]))
      .mockResolvedValueOnce(page([rootId], true))
      .mockResolvedValueOnce({ order: [], firstInaccessiblePostTime: 42 }),
  };
  expect(await readThreadPage(api, request)).toEqual({
    kind: "page",
    root: { ...root, isFollowing: false, reactions: [] },
    replies: [],
    next: null,
  });
  expect(
    await readThreadPage(api, {
      ...request,
      collapsedThreads: false,
      perPage: 1,
    }),
  ).toEqual({
    kind: "page",
    root: { ...root, reactions: [] },
    replies: [],
    next: { id: rootId, createAt: 1000 },
  });
  expect(await readThreadPage(api, request)).toEqual({
    kind: "inaccessible",
    firstInaccessiblePostTime: 42,
  });
});
test.each([true, false, undefined])(
  "only a collapsed root supplies a personal following state (%s)",
  async (isFollowing) => {
    const api = {
      getPostThread: vi.fn().mockResolvedValue({
        ...page([rootId, idA, idB]),
        posts: {
          [rootId]: { ...root, isFollowing },
          [idA]: { ...first, isFollowing: true },
          [idB]: { ...last, isFollowing: false },
        },
      }),
    };
    for (const collapsedThreads of [true, false]) {
      const result = await readThreadPage(api, {
        ...request,
        collapsedThreads,
      });
      expect(result.kind === "page" && result.root.isFollowing).toBe(
        collapsedThreads ? (isFollowing ?? false) : undefined,
      );
      expect(
        result.kind === "page" &&
          result.replies.map((reply) => Object.hasOwn(reply, "isFollowing")),
      ).toEqual([false, false]);
    }
    expect(api.getPostThread).toHaveBeenCalledTimes(2);
  },
);

test("rejects a malformed subscription on a visible collapsed root", async () => {
  const api = {
    getPostThread: vi.fn().mockResolvedValue({
      ...page([rootId]),
      posts: { [rootId]: { ...root, isFollowing: "false" } },
    }),
  };
  await expect(readThreadPage(api, request)).rejects.toThrow(TypeError);
});

test("rejects a different thread, repeated or missing rows and a stalled cursor", async () => {
  const visible = page([rootId, idA]);
  for (const invalid of [
    page([idA, rootId]),
    page([rootId, idA, idA]),
    page([rootId, "z".repeat(26)]),
    { ...visible, posts: { [rootId]: root, [idA]: { ...first, rootId: idB } } },
    {
      ...visible,
      posts: { [rootId]: { ...root, channelId: idB }, [idA]: first },
    },
    { ...visible, posts: { [rootId]: root, [idA]: { ...first, deleteAt: 1 } } },
    { ...visible, firstInaccessiblePostTime: -1 },
    page([rootId], true),
  ])
    await expect(
      readThreadPage(
        { getPostThread: vi.fn().mockResolvedValue(invalid) },
        request,
      ),
    ).rejects.toThrow();
  await expect(
    readThreadPage(
      { getPostThread: vi.fn().mockResolvedValue(visible) },
      { ...request, cursor: { id: idA, createAt: 1000 } },
    ),
  ).rejects.toThrow();
});
test("validates the query before requesting the root", async () => {
  const api = { getPostThread: vi.fn() };
  for (const change of [
    { rootId: "bad" },
    { channelId: "" },
    { perPage: 201 },
    { perPage: 0 },
    { cursor: { id: idA, createAt: 0 } },
  ])
    await expect(
      readThreadPage(api, { ...request, ...change }),
    ).rejects.toThrow();
  expect(api.getPostThread).not.toHaveBeenCalled();
});
test.each(["applied", "cancelled", "superseded"] as const)(
  "a signed thread publishes committed reactions and queues eligible quotes when its page is %s",
  async (outcome) => {
    const factory = vi.spyOn(history, "accountHistorySync");
    const snapshot = {
      updateAt: 1002,
      dispatch: 2,
      cards: [
        {
          fields: [],
          linkPreview: {
            kind: "permalink",
            postId: "p".repeat(26),
            channelId,
            team: "team",
            channelType: "O",
            channelName: "releases",
          },
        },
      ],
    };
    const reactor = "u".repeat(26);
    const baseRow = {
      userId: reactor,
      updateAt: 1002,
      editAt: 0,
      type: "",
      hashtags: "",
      isPinned: false,
    };
    const reaction = {
      userId: reactor,
      postId: rootId,
      channelId,
      emojiName: "thumbsup_tone3",
      createAt: 1001,
      updateAt: 1001,
      deleteAt: 0,
      remoteId: null,
    };
    vi.spyOn(PostsApi.prototype, "getPostThread").mockResolvedValue({
      ...page([rootId, idA, idB]),
      posts: {
        [rootId]: {
          ...root,
          ...baseRow,
          replyCount: 7,
          lastReplyAt: 1002,
          participants: [{ id: reactor }],
          metadata: {
            reactions: [reaction],
            priority: { requestedAck: true },
            acknowledgements: [
              {
                userId: reactor,
                channelId,
                postId: rootId,
                acknowledgedAt: 1002,
              },
            ],
          },
        },
        [idA]: { ...first, ...baseRow, hasReactions: true },
        [idB]: { ...last, ...baseRow },
      },
    });
    const controller = new AbortController();
    const reason = new Error("left thread");
    const reactionUpdates = { postIds: [idB], observation: "25" };
    vi.mocked(invoke)
      .mockResolvedValueOnce(21)
      .mockResolvedValueOnce(22)
      .mockImplementationOnce(async () => {
        if (outcome === "cancelled") controller.abort(reason);
        if (outcome === "superseded")
          return {
            kind: "superseded",
            confirmed: [idB],
            cardSnapshots: { [idB]: snapshot },
            reactionUpdates,
          };
        return {
          kind: "thread",
          confirmed: [rootId, idA, idB],
          threadSummarySnapshots: {
            [rootId]: {
              threadSummary: {
                replyCount: 8,
                lastReplyAt: 1003,
                participantIds: [],
              },
              threadSummaryObservation: "17",
            },
          },
          reactionUpdates,
          cards: [null, null, snapshot],
          reactions: [
            { reactions: [], observation: "26" },
            null,
            { reactions: [], observation: "25" },
          ],
          acknowledgements: [
            { kind: "requested", participants: [] },
            null,
            { kind: "notRequested" },
          ],
        };
      });
    const account = await openAccountRestConnection(
      "https://fixture.test",
      reactor,
    );
    const observe = vi.spyOn(factory.mock.results[0].value, "observeQuotes");
    const notify = vi.fn();
    account.subscribeToChannelHistory(channelId, notify);
    const committed = account.readThreadPage(request, controller.signal);
    if (outcome === "cancelled") await expect(committed).rejects.toBe(reason);
    else if (outcome === "superseded")
      await expect(committed).rejects.toBeInstanceOf(PostObservationSuperseded);
    else
      await expect(committed).resolves.toMatchObject({
        kind: "page",
        root: {
          reactions: [],
          reactionObservation: "26",
          acknowledgements: { kind: "requested", participants: [] },
        },
        replies: [
          {
            reactions: undefined,
            acknowledgements: undefined,
          },
          {
            reactions: [],
            reactionObservation: "25",
            acknowledgements: { kind: "notRequested" },
          },
        ],
      });
    if (outcome === "cancelled") expect(observe).not.toHaveBeenCalled();
    else {
      expect(observe).toHaveBeenCalledOnce();
      const [confirmed] = observe.mock.calls[0];
      expect(confirmed).toContainEqual(
        expect.objectContaining({ id: idB, cards: snapshot.cards }),
      );
      expect(confirmed).toHaveLength(outcome === "superseded" ? 1 : 3);
    }
    if (outcome !== "superseded")
      expect(
        notify.mock.calls.find((call) => Array.isArray(call[1]))?.[1],
      ).toContainEqual(
        expect.objectContaining({
          id: rootId,
          threadSummaryObservation: "17",
          threadSummary: {
            replyCount: 8,
            lastReplyAt: 1003,
            participantIds: [],
          },
        }),
      );
    expect(notify.mock.calls.filter((call) => call[4])).toEqual([
      [
        account.lifetime,
        undefined,
        undefined,
        expect.any(Number),
        { channelId, postId: idB, reactions: [], observation: "25" },
      ],
    ]);
    expect(invoke).toHaveBeenNthCalledWith(2, "begin_channel_history_load", {
      rid: 21,
      channelId,
    });
    expect(invoke).toHaveBeenNthCalledWith(
      3,
      "store_channel_history_page",
      expect.objectContaining({
        rid: 21,
        load: 22,
        page: expect.objectContaining({
          source: {
            kind: "thread",
            rootId,
            page: {
              direction: request.direction,
              collapsed: request.collapsedThreads,
              limit: request.perPage ?? 60,
              next: null,
            },
          },
          changes: [
            expect.objectContaining({
              id: rootId,
              reactions: [reaction],
              threadSummary: {
                replyCount: 7,
                lastReplyAt: 1002,
                participantIds: [reactor],
              },
            }),
            expect.objectContaining({ id: idA }),
            expect.objectContaining({ id: idB, reactions: [] }),
          ],
        }),
      }),
    );
    const write = vi.mocked(invoke).mock.calls[2]?.[1] as {
      page: { changes: { reactions?: unknown }[] };
    };
    expect(write.page.changes[1]).not.toHaveProperty("reactions");
    await account.close();
  },
);

test("a delayed thread page keeps its cursor and uses only visible committed versions", async () => {
  const author = "u".repeat(26);
  const fields = {
    userId: author,
    updateAt: 1100,
    editAt: 0,
    type: "",
    hashtags: "",
    isPinned: false,
  };
  let release!: (response: PostList) => void;
  vi.spyOn(PostsApi.prototype, "getPostThread").mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const current = (row: typeof root, message: string) => ({
    ...row,
    ...fields,
    rootId: row.rootId || null,
    updateAt: 2100,
    message,
    messageSource: null,
  });
  vi.mocked(invoke)
    .mockResolvedValueOnce(21)
    .mockResolvedValueOnce(22)
    .mockResolvedValueOnce({
      kind: "thread",
      confirmed: [],
      newerBodies: {
        [rootId]: current(root, "Edited root"),
        [idA]: current(first, "Edited reply"),
      },
      cards: [null, null, null],
      reactions: [null, null, null],
      acknowledgements: [null, null, null],
    });
  const account = await openAccountRestConnection(
    "https://fixture.test",
    author,
  );
  const notify = vi.fn();
  account.subscribeToChannelHistory(channelId, notify);
  const loading = account.readThreadPage(request);
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  release({
    order: [rootId, idA, idB],
    hasNext: true,
    posts: {
      [rootId]: { ...root, ...fields, isFollowing: true },
      [idA]: { ...first, ...fields },
      [idB]: { ...last, ...fields },
    },
  });
  expect(await loading).toMatchObject({
    kind: "page",
    root: {
      id: rootId,
      message: "Edited root",
      updateAt: 2100,
      isFollowing: true,
    },
    replies: [{ id: idA, message: "Edited reply", updateAt: 2100 }],
    next: { id: idB, createAt: 1000 },
  });
  // Rendering a newer cached body never confirms an older server revision.
  expect(notify.mock.calls.flatMap((call) => call[1] ?? [])).toEqual([]);
});

test.each(["abort", "close"] as const)(
  "discards an in-flight page on %s",
  async (action) => {
    vi.mocked(invoke).mockResolvedValueOnce(21);
    const account = await openAccountRestConnection(
      "https://fixture.test",
      "u".repeat(26),
    );
    const controller = new AbortController();
    let resolve!: (value: PostList) => void;
    const promise = new Promise<PostList>((done) => {
      resolve = done;
    });
    const reason = new Error("left thread");
    vi.spyOn(PostsApi.prototype, "getPostThread").mockReturnValueOnce(promise);
    const reading = account.readThreadPage(request, controller.signal);
    if (action === "close") await account.close();
    else void promise.then(() => controller.abort(reason));
    resolve(page([rootId]));
    await expect(reading).rejects.toBe(
      action === "close" ? "cancelled" : reason,
    );
  },
);

test("rejects backward continuations, reversed replies and an impossible root-only page", async () => {
  const flat = { ...request, collapsedThreads: false };
  for (const [query, data] of [
    [{ ...flat, perPage: 3 }, page([rootId], true)],
    [
      { ...flat, perPage: 1, cursor: { id: idA, createAt: 1100 } },
      page([rootId], true),
    ],
    [
      { ...request, cursor: { id: idB, createAt: 1000 } },
      page([rootId, idA], true),
    ],
    [request, page([rootId, idB, idA], false)],
  ] as const) {
    await expect(
      readThreadPage({ getPostThread: vi.fn().mockResolvedValue(data) }, query),
    ).rejects.toThrow();
  }
});

test.each(["up", "down"] as const)(
  "time-only %s page enforces its strict side even at equal timestamps",
  async (direction) => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(page([rootId, idA], true))
      .mockResolvedValueOnce(page([rootId, idA]));
    const api = { getPostThread: read };
    const edge = direction === "up" ? 1001 : 999;
    const received = await readThreadPage(api, {
      ...request,
      direction,
      fromCreateAt: edge,
    });
    expect(read.mock.calls[0][0]).toMatchObject({
      fromCreateAt: edge,
      fromPost: undefined,
      direction,
    });
    expect(received.kind === "page" && received.next).toEqual({
      id: idA,
      createAt: 1000,
    });
    await expect(
      readThreadPage(api, { ...request, direction, fromCreateAt: 1000 }),
    ).rejects.toThrow(/advance/);
  },
);
test("rejects ambiguous, unsupported or zero time-only boundaries before issuing requests", async () => {
  const api = { getPostThread: vi.fn() };
  for (const fromCreateAt of [-1, 0, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(
      readThreadPage(api, { ...request, fromCreateAt }),
    ).rejects.toThrow();
  }
  await expect(
    readThreadPage(api, {
      ...request,
      fromCreateAt: 123,
      cursor: { id: idA, createAt: 100 },
    }),
  ).rejects.toThrow();
  expect(api.getPostThread).not.toHaveBeenCalled();
});

test("a held SQLite receipt reaches the thread before a later permalink denial on the same account", async () => {
  const author = "m".repeat(26);
  const fields = {
    userId: author,
    updateAt: 1100,
    editAt: 0,
    type: "",
    hashtags: "",
    isPinned: false,
  };
  vi.spyOn(PostsApi.prototype, "getPostThread").mockResolvedValue({
    order: [rootId, idA],
    hasNext: true,
    posts: { [rootId]: { ...root, ...fields }, [idA]: { ...first, ...fields } },
  });
  const denied = new ResponseError(
    new Response(null, {
      status: 403,
      headers: { "first-inaccessible-post-time": "1" },
    }),
  );
  const pointRequest = vi
    .spyOn(PostsApi.prototype, "getPost")
    .mockRejectedValue(denied);
  const trace: string[] = [];
  let release!: () => void;
  const receipt = new Promise<void>((resolve) => {
    release = resolve;
  });
  let nextRid = 0;
  let stored = false;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    switch (command) {
      case "open_rest_connection":
        return ++nextRid;
      case "close_rest_connection":
        return;
      case "begin_channel_history_load":
      case "begin_cached_post_observation":
        return 7;
      case "store_channel_history_page":
        stored = true;
        trace.push("page committed");
        await receipt;
        return {
          kind: "thread",
          confirmed: [rootId, idA],
          cards: [null, null],
          reactions: [null, null],
          acknowledgements: [null, null],
        };
      case "finish_cached_post_observation":
        expect(args).toMatchObject({ observation: "archived" });
        if ((args as { rid: number }).rid === 2) {
          stored = false;
          trace.push("denial committed");
        }
        return { kind: "archived", channelId };
      default:
        throw new Error(command);
    }
  });
  const server = "https://order.fixture.test";
  const pageReader = await openAccountRestConnection(server, author);
  const linkReader = await openAccountRestConnection(server, author);
  const other = await openAccountRestConnection(server, "z".repeat(26));
  let shown = false;
  linkReader.subscribeToChannelHistory(
    channelId,
    (_source, changes, _order, _start, _reaction, access) => {
      if (changes?.some((p) => p.id === rootId)) {
        shown = true;
        trace.push("page shown");
      }
      if (access?.some((a) => a.kind === "body" && a.postId === rootId)) {
        shown = false;
        trace.push("denial shown");
      }
    },
  );
  const loading = pageReader.readThreadPage(request);
  try {
    await vi.waitFor(() => expect(stored).toBe(true));
    const hiding = expect(linkReader.readPostAnchor(rootId)).rejects.toBe(
      denied,
    );
    await vi.waitFor(() => expect(pointRequest).toHaveBeenCalledTimes(1));
    await expect(other.readPostAnchor(rootId)).rejects.toBe(denied);
    const beforeReceipt = [...trace];
    release();
    await Promise.all([loading, hiding]);
    expect(beforeReceipt).toEqual(["page committed"]);
    expect(trace).toEqual([
      "page committed",
      "page shown",
      "denial committed",
      "denial shown",
    ]);
    expect(shown).toBe(stored);
  } finally {
    release();
    await Promise.all([pageReader.close(), linkReader.close(), other.close()]);
  }
});

test("superseding a destination refusal releases its native response stream", async () => {
  const cancel = vi.fn();
  const response = new Response(new ReadableStream({ cancel }), {
    status: 403,
  });
  vi.spyOn(PostsApi.prototype, "getPostInfo").mockRejectedValue(
    new ResponseError(response),
  );
  vi.mocked(invoke).mockImplementation(async (op) => {
    switch (op) {
      case "open_rest_connection":
      case "begin_cached_post_observation":
        return 7;
      case "finish_cached_post_observation":
        return { kind: "superseded" };
      case "close_rest_connection":
        return;
      default:
        throw Error("Unexpected native call " + op);
    }
  });
  const reader = await openAccountRestConnection(
    "https://destination.fixture.test",
    "m".repeat(26),
  );
  try {
    await expect(reader.readPostDestination(rootId)).rejects.toBeInstanceOf(
      PostObservationSuperseded,
    );
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    await reader.close();
  }
});

test("replacing a signed thread refusal with a failed SQLite write releases the response", async () => {
  const cancel = vi.fn();
  const failed = Error("SQLite commit failed");
  vi.spyOn(PostsApi.prototype, "getPostThread").mockRejectedValue(
    new ResponseError(
      new Response(new ReadableStream({ cancel }), { status: 403 }),
    ),
  );
  vi.mocked(invoke).mockImplementation(async (op) => {
    switch (op) {
      case "open_rest_connection":
      case "begin_channel_history_load":
        return 7;
      case "store_channel_history_changes":
        throw failed;
      case "close_rest_connection":
        return;
      default:
        throw Error("Unexpected native call " + op);
    }
  });
  const reader = await openAccountRestConnection(
    "https://refusal.fixture.test",
    "m".repeat(26),
  );
  try {
    await expect(reader.readThreadPage(request)).rejects.toBe(failed);
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    await reader.close();
  }
});

test.each(["summary", "capped"] as const)(
  "a %s read checks saved visibility and requests just the signed thread head",
  async (mode) => {
    const factory = vi.spyOn(history, "accountHistorySync");
    const userId = "u".repeat(26);
    vi.mocked(invoke).mockResolvedValueOnce(21);
    const account = await openAccountRestConnection(
      "https://fixture.test",
      userId,
    );
    const owner = factory.mock.calls[0][1];
    const address = {
      rootId,
      channelId,
      teamId: "t".repeat(26),
      collapsedThreads: true,
    };
    const check = () =>
      mode === "summary"
        ? owner.summary(address)
        : owner.summary(address, account.lifetime);
    const signed = vi
      .spyOn(PostsApi.prototype, "getPostThread")
      .mockResolvedValue({
        order: [rootId],
        hasNext: false,
        posts: {
          [rootId]: {
            ...root,
            userId,
            updateAt: 1001,
            editAt: 0,
            type: "",
            hashtags: "",
            isPinned: false,
            replyCount: 0,
            lastReplyAt: 0,
          },
        },
      });
    try {
      vi.mocked(invoke).mockResolvedValueOnce(null);
      await check();
      expect(invoke).toHaveBeenLastCalledWith(
        "read_saved_post",
        expect.objectContaining({
          postId: rootId,
          channelId,
          requireMembership: true,
        }),
      );
      expect(signed).not.toHaveBeenCalled();
      vi.mocked(invoke)
        .mockResolvedValueOnce({ ...root, rootId: null })
        .mockResolvedValueOnce(22)
        .mockResolvedValueOnce({
          kind: "thread",
          confirmed: [rootId],
          reactions: [null],
          cards: [null],
          acknowledgements: [null],
        });
      await check();
      expect(signed).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          postId: rootId,
          direction: "up",
          perPage: 1,
          collapsedThreads: true,
        }),
        expect.anything(),
      );
    } finally {
      await account.close();
    }
  },
);
