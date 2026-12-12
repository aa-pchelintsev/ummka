import { expect, test, vi } from "vitest";
import {
  Configuration,
  FetchError,
  PostsApi,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import type { ChannelPostChange } from "../mattermost/account-channel-events.ts";
import { refreshChannelHistory } from "../mattermost/channel-history-refresh.ts";
import type {
  LocalChannelWindow,
  LocalPost,
} from "../mattermost/local-history.ts";
import { applyOpenChannelEvents } from "./open-channel-events.ts";
import { readTimelineEdge } from "./workspace-data.ts";

const id = (s: string) => s.repeat(26);
const channelId = id("c"),
  rootId = id("r"),
  postId = id("p");
const opened = {
  channelId,
  collapsedThreads: true,
  page: null,
  visibleIds: [],
  thread: null,
};
const signal = new AbortController().signal;
const change = (
  kind: ChannelPostChange["kind"],
  post = postId,
  root: string | null = null,
): ChannelPostChange => ({
  ...(kind === "created"
    ? {
        kind,
        audience: { mentioned: null, following: true },
        notification: { image: false, otherFile: false },
      }
    : { kind }),
  postId: post,
  rootId: root,
  channelId,
});
function account() {
  return {
    subscribeToChannelHistory: vi.fn(() => () => {}),
    readPostAnchor:
      vi.fn<Parameters<typeof readTimelineEdge>[0]["readPostAnchor"]>(),
    refreshChannelHistory: vi
      .fn<
        Parameters<typeof applyOpenChannelEvents>[0]["refreshChannelHistory"]
      >()
      .mockResolvedValue({ kind: "applied" }),
    applyChannelPostEvents: vi
      .fn<
        Parameters<typeof applyOpenChannelEvents>[0]["applyChannelPostEvents"]
      >()
      .mockResolvedValue({ result: { kind: "applied" }, changes: [] }),
    readThreadPage:
      vi.fn<Parameters<typeof applyOpenChannelEvents>[0]["readThreadPage"]>(),
    readSavedPost: vi
      .fn<Parameters<typeof applyOpenChannelEvents>[0]["readSavedPost"]>()
      .mockResolvedValue(null),
  };
}
test("overflow recovery reads the signed unread window and latest history only for its own channel", async () => {
  const a = account();
  for (const recoverUnreadChannel of [id("x"), channelId]) {
    await applyOpenChannelEvents(
      a,
      opened,
      { kind: "reconcile", recoverUnreadChannel },
      signal,
    );
  }
  expect(
    a.refreshChannelHistory.mock.calls.map(([query]) => query.kind),
  ).toEqual(["latest", "latest", "unread"]);
});
test("a group of new IDs in an empty open channel reads a single real page in the selected mode", async () => {
  const a = account();
  const batch = [
    change("created"),
    change("created"),
    change("created", rootId),
    { ...change("created"), channelId: id("x") },
  ];
  await applyOpenChannelEvents(
    a,
    opened,
    { kind: "posts", changes: batch },
    signal,
  );
  expect(a.refreshChannelHistory.mock.calls).toEqual([
    [{ kind: "latest", channelId, collapsedThreads: true }, signal],
  ]);
  expect(a.applyChannelPostEvents).not.toHaveBeenCalled();
});
test("a reply deletion refreshes the flat system event even if the discussion only had one reply", async () => {
  const a = account();
  const root = {
    id: rootId,
    type: "system_displayname_change",
    threadSummary: { replyCount: 1, lastReplyAt: 0, participantIds: null },
  } as LocalPost;
  await applyOpenChannelEvents(
    a,
    {
      ...opened,
      collapsedThreads: false,
      visibleIds: [root.id],
      page: {
        posts: [root],
        older: { kind: "end" },
        newer: { kind: "end" },
        firstInaccessiblePostTime: 0,
      },
    },
    { kind: "posts", changes: [change("deleted", postId, rootId)] },
    signal,
  );
  expect(a.refreshChannelHistory).toHaveBeenCalledWith(
    {
      kind: "focused",
      channelId,
      postId: rootId,
      perPage: 1,
      collapsedThreads: false,
    },
    signal,
  );
  expect(a.applyChannelPostEvents).toHaveBeenCalledWith(
    channelId,
    [change("deleted", postId, rootId)],
    signal,
  );
});

test.each([true, false])(
  "refreshes a paged-out saved event once for reply changes (collapsed %s)",
  async (collapsedThreads) => {
    const a = account();
    let cached = {
      id: rootId,
      channelId,
      type: "system_displayname_change",
      threadSummary: { replyCount: 1, lastReplyAt: 0, participantIds: null },
    } as LocalPost;
    const boundary = { id: id("b"), channelId, type: "" } as LocalPost;
    const current: LocalChannelWindow = {
      posts: [boundary],
      newer: { kind: "end" },
      older: { kind: "more", postId: boundary.id },
      firstInaccessiblePostTime: 0,
    };
    a.readSavedPost.mockImplementation(async () => cached);
    a.refreshChannelHistory.mockImplementation(async () => {
      cached = {
        ...cached,
        threadSummary: { replyCount: 0, lastReplyAt: 0, participantIds: null },
      };
      return { kind: "applied" };
    });
    await applyOpenChannelEvents(
      a,
      { ...opened, collapsedThreads, page: current },
      {
        kind: "posts",
        changes: [
          change("deleted", postId, rootId),
          change("deleted", id("q"), rootId),
        ],
      },
      signal,
    );
    expect(a.readSavedPost).toHaveBeenCalledExactlyOnceWith(channelId, rootId);
    expect(a.refreshChannelHistory).toHaveBeenCalledExactlyOnceWith(
      {
        kind: "focused",
        channelId,
        postId: rootId,
        perPage: 1,
        collapsedThreads,
      },
      signal,
    );
    expect(a.applyChannelPostEvents).toHaveBeenCalledTimes(1);
    const returned = await readTimelineEdge(
      {
        ...a,
        prepareOpeningPosts: vi.fn(),
        readChannelWindow: async () => ({
          ...current,
          posts: [boundary, cached],
        }),
      },
      channelId,
      collapsedThreads,
      current,
      "older",
      boundary.id,
      false,
      signal,
    );
    expect(returned).toMatchObject({
      status: "ready",
      page: {
        posts: [boundary, { id: rootId, threadSummary: { replyCount: 0 } }],
      },
    });
  },
);

test("returning online to a cached event observes its first reply after a failed count refresh", async () => {
  const a = account();
  let count = 0;
  const event = (): LocalPost =>
    ({
      id: rootId,
      channelId,
      type: "system_add_to_channel",
      createAt: 123,
      threadSummary: {
        replyCount: count,
        lastReplyAt: 0,
        participantIds: null,
      },
    }) as LocalPost;
  const boundary = {
    id: id("b"),
    channelId,
    type: "",
    createAt: 123,
  } as LocalPost;
  const current: LocalChannelWindow = {
    posts: [boundary],
    newer: { kind: "end" },
    older: { kind: "more", postId: boundary.id },
    firstInaccessiblePostTime: 0,
  };
  const connection = {
    ...a,
    prepareOpeningPosts: vi.fn(),
    readChannelWindow: async () => ({ ...current, posts: [boundary, event()] }),
  };
  a.readSavedPost.mockImplementation(async () => event());
  a.refreshChannelHistory.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 503 })),
  );
  await applyOpenChannelEvents(
    connection,
    { ...opened, page: current },
    {
      kind: "posts",
      changes: [change("created", postId, rootId)],
    },
    signal,
  );
  const revisit = (online: boolean) =>
    readTimelineEdge(
      connection,
      channelId,
      true,
      current,
      "older",
      boundary.id,
      online,
      signal,
    );
  const oldCount = {
    status: "ready",
    page: {
      posts: [boundary, { id: rootId, threadSummary: { replyCount: 0 } }],
    },
  };
  expect(await revisit(false)).toMatchObject(oldCount);
  expect(a.refreshChannelHistory).toHaveBeenCalledTimes(1);
  a.refreshChannelHistory.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 429 })),
  );
  expect(await revisit(true)).toMatchObject(oldCount);
  // The range request succeeds but its strict timestamp predicate omits the tied event.
  a.refreshChannelHistory.mockImplementation(
    async (_query, _signal, confirmed) => {
      confirmed?.(id("q"));
      return { kind: "applied" };
    },
  );
  a.readPostAnchor.mockImplementation(async (postId) => {
    count = 1;
    return { postId, channelId, rootId: null, post: event() };
  });
  const result = await revisit(true);
  expect(a.readPostAnchor).toHaveBeenCalledExactlyOnceWith(rootId, signal);
  expect(result).toMatchObject({
    status: "ready",
    page: {
      posts: [boundary, { id: rootId, threadSummary: { replyCount: 1 } }],
    },
  });
});

test.each([
  new FetchError(new TypeError("fetch", { cause: "network" })),
  new ResponseError(new Response(null, { status: 503 })),
  new ResponseError(
    new Response(null, { status: 429, headers: { "Retry-After": "5" } }),
  ),
  new ResponseError(new Response(null, { status: 408 })),
])(
  "delivers other signed changes when refreshing an event count fails (%s)",
  async (failure) => {
    const a = account();
    const deleted = change("deleted", postId, rootId);
    const edited = change("edited", id("e"));
    a.readSavedPost.mockResolvedValue({
      id: rootId,
      type: "system_displayname_change",
    } as LocalPost);
    a.refreshChannelHistory.mockRejectedValue(failure);
    await applyOpenChannelEvents(
      a,
      { ...opened, collapsedThreads: false, visibleIds: [edited.postId] },
      { kind: "posts", changes: [edited, deleted] },
      signal,
    );
    expect(a.applyChannelPostEvents.mock.calls).toEqual([
      [channelId, [deleted], signal],
      [channelId, [edited], signal],
    ]);
    expect(a.applyChannelPostEvents.mock.invocationCallOrder[0]).toBeLessThan(
      a.refreshChannelHistory.mock.invocationCallOrder[0],
    );
  },
);

test.each([
  new ResponseError(new Response(null, { status: 401 })),
  new FetchError(new TypeError("fetch", { cause: "session_unavailable" })),
  new Error("storage"),
])(
  "propagates account and storage errors from event count refresh (%s)",
  async (failure) => {
    const a = account();
    a.readSavedPost.mockResolvedValue({
      id: rootId,
      type: "system_join_channel",
    } as LocalPost);
    a.refreshChannelHistory.mockRejectedValue(failure);
    await expect(
      applyOpenChannelEvents(
        a,
        { ...opened, collapsedThreads: false },
        { kind: "posts", changes: [change("deleted", postId, rootId)] },
        signal,
      ),
    ).rejects.toBe(failure);
  },
);

test("CRT refreshes a visible root once whereas the flat stream refreshes its latest page", async () => {
  const a = account(),
    batch = {
      kind: "posts" as const,
      changes: [
        change("created", postId, rootId),
        change("created", id("q"), rootId),
      ],
    };
  await applyOpenChannelEvents(
    a,
    { ...opened, visibleIds: [rootId] },
    batch,
    signal,
  );
  expect(a.refreshChannelHistory.mock.calls.map(([q]) => q)).toEqual([
    {
      kind: "focused",
      channelId,
      collapsedThreads: true,
      postId: rootId,
      perPage: 1,
    },
  ]);
  a.refreshChannelHistory.mockClear();
  await applyOpenChannelEvents(
    a,
    { ...opened, collapsedThreads: false },
    batch,
    signal,
  );
  expect(a.refreshChannelHistory.mock.calls.map(([q]) => q.kind)).toEqual([
    "latest",
  ]);
});
test("a final deletion wins over an earlier create and stale edit of the same ID", async () => {
  const a = account();
  await applyOpenChannelEvents(
    a,
    opened,
    {
      kind: "posts",
      changes: [change("created"), change("deleted"), change("edited")],
    },
    signal,
  );
  expect(a.applyChannelPostEvents.mock.calls).toEqual([
    [channelId, [change("deleted")], signal],
  ]);
  expect(a.refreshChannelHistory).not.toHaveBeenCalled();
});
test("other channels do not touch the account and unknown edits cannot populate the stored timeline", async () => {
  const a = account();
  await applyOpenChannelEvents(
    a,
    opened,
    { kind: "posts", changes: [{ ...change("edited"), channelId: id("x") }] },
    signal,
  );
  expect(a.readSavedPost).not.toHaveBeenCalled();
  await applyOpenChannelEvents(
    a,
    opened,
    { kind: "posts", changes: [change("edited")] },
    signal,
  );
  expect(a.readSavedPost).toHaveBeenCalledWith(channelId, postId);
  expect(a.applyChannelPostEvents).not.toHaveBeenCalled();
});
test("replacing the server queue reconciles the live end and changes since the oldest visible version", async () => {
  const a = account();
  const rows = [
    { id: rootId, updateAt: 180 },
    { id: postId, updateAt: 100 },
    { id: id("x"), updateAt: 50 },
  ] as LocalPost[];
  await applyOpenChannelEvents(
    a,
    {
      ...opened,
      visibleIds: [rootId, postId],
      page: {
        posts: rows,
        newer: { kind: "more", postId },
        older: { kind: "end" },
        firstInaccessiblePostTime: 0,
      },
    },
    { kind: "reconcile" },
    signal,
  );
  expect(a.refreshChannelHistory.mock.calls.map(([q]) => q)).toEqual([
    { kind: "latest", channelId, collapsedThreads: true },
    { kind: "since", channelId, collapsedThreads: true, since: 99 },
  ]);
});
test("superseded local permits are retried before acknowledging delivery", async () => {
  const a = account();
  a.refreshChannelHistory.mockResolvedValueOnce({ kind: "superseded" });
  await expect(
    applyOpenChannelEvents(
      a,
      opened,
      { kind: "posts", changes: [change("created")] },
      signal,
    ),
  ).resolves.toBeUndefined();
  expect(a.refreshChannelHistory).toHaveBeenCalledTimes(2);
  a.applyChannelPostEvents.mockResolvedValueOnce({
    result: { kind: "superseded" },
    changes: [],
  });
  await expect(
    applyOpenChannelEvents(
      a,
      opened,
      { kind: "posts", changes: [change("deleted")] },
      signal,
    ),
  ).resolves.toBeUndefined();
  expect(a.applyChannelPostEvents).toHaveBeenCalledTimes(2);
});

test("a persistently superseded write leaves the group unconfirmed after one fresh permit", async () => {
  const a = account();
  a.refreshChannelHistory.mockResolvedValue({ kind: "superseded" });
  await expect(
    applyOpenChannelEvents(
      a,
      opened,
      { kind: "posts", changes: [change("created")] },
      signal,
    ),
  ).rejects.toThrow("superseded");
  expect(a.refreshChannelHistory).toHaveBeenCalledTimes(2);
});

test("a denied channel read withdraws its open content and a rejected session is reported to the owner", async () => {
  const a = account(),
    batch = { kind: "posts" as const, changes: [change("created")] };
  a.refreshChannelHistory.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  expect(await applyOpenChannelEvents(a, opened, batch, signal)).toBe(
    "forbidden",
  );
  a.refreshChannelHistory.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 401 })),
  );
  await expect(
    applyOpenChannelEvents(a, opened, batch, signal),
  ).rejects.toMatchObject({ response: { status: 401 } });
});

test.each([403, 404])(
  "a denied history page still closes the channel when its HTTP body is aborted (%s)",
  async (status) => {
    const a = account();
    const cancelled = vi.fn(async () => {});
    const api = new PostsApi(
      new Configuration({
        basePath: "https://example.test/api/v4",
        fetchApi: async (_input, init) => {
          const attempt = init?.signal;
          if (!attempt) throw Error("The signed read did not bind a signal");
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              attempt.addEventListener(
                "abort",
                () => controller.error(attempt.reason),
                { once: true },
              );
            },
          });
          return new Response(body, { status });
        },
      }),
    );
    a.refreshChannelHistory.mockImplementation((req, signal) =>
      refreshChannelHistory(
        api,
        {
          publishAfterCommit: (operation) => operation(),
          begin: async () => 1,
          cancel: cancelled,
          store: vi.fn(),
        },
        req,
        signal,
      ),
    );
    expect(
      await applyOpenChannelEvents(
        a,
        opened,
        { kind: "posts", changes: [change("created")] },
        signal,
      ),
    ).toBe("forbidden");
    expect(cancelled).toHaveBeenCalledOnce();
  },
);

test("an exact edit refusal leaves the confirmed readable channel open and withholds only the known target", async () => {
  const a = account();
  const onHistoryAccess = vi.fn();
  a.applyChannelPostEvents.mockResolvedValueOnce({
    result: { kind: "applied" },
    changes: [],
    refused: [postId],
  });
  expect(
    await applyOpenChannelEvents(
      a,
      { ...opened, visibleIds: [postId], onHistoryAccess },
      { kind: "posts", changes: [change("edited")] },
      signal,
    ),
  ).toBeUndefined();
  expect(a.refreshChannelHistory).toHaveBeenCalledOnce();
  expect(onHistoryAccess).toHaveBeenCalledExactlyOnceWith({
    kind: "unavailable",
    postId,
  });
});

test("a focused thread denial restricts only that root above the channel cutoff", async () => {
  const a = account();
  const onHistoryAccess = vi.fn();
  a.refreshChannelHistory.mockResolvedValueOnce({
    kind: "inaccessible",
    firstInaccessiblePostTime: 120,
    channelCutoff: 30,
  });
  await applyOpenChannelEvents(
    a,
    { ...opened, visibleIds: [rootId, id("n")], onHistoryAccess },
    { kind: "posts", changes: [change("created", postId, rootId)] },
    signal,
  );
  expect(onHistoryAccess.mock.calls).toEqual([
    [{ kind: "cutoff", time: 30 }],
    [{ kind: "body", postId: rootId }],
  ]);
});

test("a limited latest result does not skip another confirmed deletion in the group", async () => {
  const a = account();
  const onHistoryAccess = vi.fn();
  a.refreshChannelHistory.mockResolvedValueOnce({
    kind: "inaccessible",
    firstInaccessiblePostTime: 500,
  });
  const deleted = change("deleted", rootId);
  await applyOpenChannelEvents(
    a,
    { ...opened, onHistoryAccess },
    { kind: "posts", changes: [change("created"), deleted] },
    signal,
  );
  expect(onHistoryAccess).toHaveBeenCalledExactlyOnceWith({
    kind: "cutoff",
    time: 500,
  });
  expect(a.applyChannelPostEvents).toHaveBeenCalledExactlyOnceWith(
    channelId,
    [deleted],
    signal,
  );
});
