import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { createChannelHistoryChanges } from "../mattermost/channel-history-changes.ts";
import type {
  LocalChannelWindow,
  LocalPost,
} from "../mattermost/local-history.ts";
import type {
  ChannelHistoryAccess,
  TimelineAccount,
  TimelineRequest,
} from "./timeline-reader.ts";
import { useChannelTimeline } from "./use-channel-timeline.ts";

afterEach(cleanup);

const teamId = "t".repeat(26);
const channelId = "c".repeat(26);
function post(key: string, rootId: string | null = null): LocalPost {
  return {
    id: key.repeat(26),
    rootId,
    channelId,
    userId: "u".repeat(26),
    message: key,
    createAt: 100,
    updateAt: 100,
    editAt: 0,
    type: "",
    hashtags: "",
    isPinned: false,
    messageSource: null,
  };
}
const root = post("r"),
  reply = post("p", root.id),
  old = post("o"),
  newer = post("n");
function page(...posts: LocalPost[]): LocalChannelWindow {
  return {
    posts,
    older: { kind: "more", postId: old.id },
    newer: { kind: "more", postId: newer.id },
    firstInaccessiblePostTime: 5,
  };
}
function focus(
  post: LocalPost = root,
  requestId = 1,
): Extract<TimelineRequest, { kind: "focus" }> {
  return { kind: "focus", rid: 1, teamId, post, requestId };
}
function account(rid = 1) {
  const changes = createChannelHistoryChanges();
  return {
    rid,
    readPostAnchor: vi.fn<TimelineAccount["readPostAnchor"]>(),
    subscribeToChannelHistory: changes.subscribe,
    notify: changes.notify,
    notifyReaction: changes.notifyReaction,
    prepareOpeningPosts: vi.fn(),
    readChannelWindow: vi.fn<TimelineAccount["readChannelWindow"]>(),
    refreshChannelHistory: vi
      .fn<TimelineAccount["refreshChannelHistory"]>()
      .mockResolvedValue({ kind: "applied" }),
  };
}
type Props = {
  visit?: { userId: string; lastViewedAt: number };
  request?: TimelineRequest;
  access?: ChannelHistoryAccess;
  collapsed?: boolean;
  online?: boolean;
  teamId?: string;
  channelId?: string;
  account?: TimelineAccount;
  visible?: boolean;
};
function open(native: TimelineAccount, props: Props = {}) {
  const ended = vi.fn();
  const view = renderHook(
    (p: Props) =>
      useChannelTimeline(
        p.account ?? native,
        p.teamId ?? teamId,
        p.channelId ?? channelId,
        p.collapsed ?? true,
        p.online ?? true,
        ended,
        p.request,
        p.access,
        p.visit,
        p.visible,
      ),
    { initialProps: props },
  );
  return { ...view, ended };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });
  return { promise, resolve, reject };
}
function denied(status: number) {
  return new ResponseError(new Response(null, { status }));
}

test.each([
  [root, true, root],
  [reply, false, reply],
  [reply, true, root],
] as const)(
  "opens the exact destination without latest or an extra post lookup %#",
  async (post, collapsed, anchor) => {
    const native = account(),
      stored = page(anchor);
    native.readChannelWindow
      .mockResolvedValueOnce(null)
      .mockResolvedValue(stored);
    const view = open(native, { request: focus(post), collapsed });
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    const destination = {
      requestId: 1,
      anchorId: anchor.id,
      ...(post === reply && collapsed && { focusedReply: reply }),
    };
    expect(view.result.current).toMatchObject({
      page: stored,
      focus: destination,
      latest: false,
      firstInaccessiblePostTime: 5,
    });
    expect(native.refreshChannelHistory.mock.calls.map(([q]) => q)).toEqual([
      {
        kind: "focused",
        channelId,
        collapsedThreads: collapsed,
        postId: anchor.id,
        ...(anchor.rootId && { parentId: anchor.rootId }),
        perPage: 30,
      },
    ]);
    for (const [q] of native.readChannelWindow.mock.calls)
      expect(q).toEqual({
        kind: "around",
        channelId,
        collapsedThreads: collapsed,
        postId: anchor.id,
        newer: 30,
        older: 30,
      });
    expect(native.readChannelWindow).toHaveBeenCalledTimes(2);
    view.rerender({ request: focus({ ...post }), collapsed });
    expect(native.readChannelWindow).toHaveBeenCalledTimes(2);
    view.rerender({ request: focus(post, 2), collapsed });
    await waitFor(() => expect(view.result.current.focus?.requestId).toBe(2));
    expect(native.readChannelWindow).toHaveBeenCalledTimes(3);
  },
);

test("paging a warm event permalink keeps the discussion confirmed by its point GET", async () => {
  const native = account();
  const event = {
    ...root,
    type: "system_displayname_change",
    threadSummary: { replyCount: 1, lastReplyAt: 0, participantIds: null },
  };
  const saved = page(event);
  const expanded = page(event, old);
  native.readChannelWindow
    .mockResolvedValueOnce(saved)
    .mockResolvedValueOnce(expanded);
  const view = open(native, { request: focus(event), collapsed: false });
  await waitFor(() => expect(view.result.current.page).toBe(saved));
  await act(async () => view.result.current.loadEdge("older", old.id));
  expect(view.result.current.page).toBe(expanded);
  expect(view.result.current.page?.posts[0].threadSummary?.replyCount).toBe(1);
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
});

test("checks the account, team and channel before touching any storage", async () => {
  const native = account(),
    stored = page(root);
  native.readChannelWindow.mockResolvedValue(stored);
  const view = open(native, { request: focus(), teamId: "elsewhere" });
  const other = account(2);
  for (const p of [
    { channelId: "other" },
    { account: other },
    { teamId: "elsewhere" },
  ]) {
    view.rerender({ request: focus(), ...p });
    expect(view.result.current).toMatchObject({
      page: null,
      focus: null,
      status: "unavailable",
      latest: false,
    });
  }
  expect(other.readChannelWindow).not.toHaveBeenCalled();
  expect(other.refreshChannelHistory).not.toHaveBeenCalled();
  expect(native.readChannelWindow).not.toHaveBeenCalled();
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
  view.rerender({ request: focus() });
  await waitFor(() => expect(view.result.current.page).toBe(stored));
});

test("missing offline focus resumes the same read on reconnect; a cached visible focus stays put", async () => {
  const native = account(),
    stored = page(root);
  native.readChannelWindow
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(null)
    .mockResolvedValue(stored);
  const view = open(native, { request: focus(), online: false });
  await waitFor(() => expect(view.result.current.status).toBe("offline"));
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
  view.rerender({ request: focus(), online: true });
  await waitFor(() => expect(view.result.current.page).toBe(stored));
  expect(native.refreshChannelHistory.mock.calls.map(([q]) => q.kind)).toEqual([
    "focused",
  ]);
  view.rerender({ request: focus(), online: false });
  view.rerender({ request: focus(), online: true });
  expect(native.readChannelWindow).toHaveBeenCalledTimes(3);
  view.rerender({ request: focus(root, 2), online: false });
  await waitFor(() => expect(view.result.current.focus?.requestId).toBe(2));
  expect(native.refreshChannelHistory).toHaveBeenCalledTimes(1);
});

test("recomputes the anchor from the original reply when thread mode changes; cancels late denials", async () => {
  const native = account(),
    delay = deferred<null>();
  native.readChannelWindow
    .mockResolvedValueOnce(null)
    .mockResolvedValue(page(reply));
  native.refreshChannelHistory.mockImplementationOnce(() =>
    delay.promise.then(() => ({ kind: "applied" })),
  );
  const view = open(native, { request: focus(reply) });
  await waitFor(() =>
    expect(native.refreshChannelHistory).toHaveBeenCalledTimes(1),
  );
  const signal = native.refreshChannelHistory.mock.calls[0][1];
  view.rerender({ request: focus(reply), collapsed: false });
  expect(signal?.aborted).toBe(true);
  await waitFor(() =>
    expect(view.result.current.focus).toEqual({
      requestId: 1,
      anchorId: reply.id,
    }),
  );
  await act(async () => delay.reject(denied(401)));
  expect(view.ended).not.toHaveBeenCalled();
  expect(view.result.current.page?.posts).toEqual([reply]);
  expect(
    native.readChannelWindow.mock.calls.map(
      ([q]) => q.kind === "around" && q.postId,
    ),
  ).toEqual([root.id, reply.id]);
});

test("default and explicit latest use the ordinary reader, including a return from a paged latest", async () => {
  const native = account(),
    latest = { ...page(newer), newer: { kind: "end" as const } },
    previous = page(newer, root),
    next = { ...latest, posts: [old] };
  native.readChannelWindow
    .mockResolvedValueOnce(latest)
    .mockResolvedValueOnce(latest)
    .mockResolvedValueOnce(previous)
    .mockResolvedValue(next);
  const view = open(native);
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  expect(view.result.current).toMatchObject({
    page: latest,
    focus: null,
    latest: true,
  });
  await act(async () => view.result.current.loadEdge("older", old.id));
  expect(view.result.current).toMatchObject({
    page: previous,
    focus: null,
    latest: false,
  });
  view.rerender({ request: { kind: "latest", requestId: 1 } });
  await waitFor(() => expect(view.result.current.page).toBe(next));
  expect(native.refreshChannelHistory.mock.calls.map(([q]) => q.kind)).toEqual([
    "latest",
    "latest",
  ]);
});

test("preserves server order at both edges and the focus command while advancing to the end", async () => {
  const native = account(),
    initial = page(root),
    before = page(root, old),
    after: LocalChannelWindow = {
      ...page(newer, root, old),
      newer: { kind: "end" },
      older: { kind: "unknown" },
    };
  native.readChannelWindow
    .mockResolvedValueOnce(initial)
    .mockResolvedValueOnce(initial)
    .mockResolvedValueOnce(before)
    .mockResolvedValueOnce(before)
    .mockResolvedValueOnce(after);
  const view = open(native, { request: focus() });
  await waitFor(() => expect(view.result.current.page).toBe(initial));
  const destination = view.result.current.focus;
  await act(async () => view.result.current.loadEdge("older", newer.id));
  expect(native.readChannelWindow).toHaveBeenCalledTimes(1);
  await act(async () => view.result.current.loadEdge("older", old.id));
  expect(view.result.current.page).toBe(before);
  expect(view.result.current.focus).toBe(destination);
  await act(async () => view.result.current.loadEdge("newer", newer.id));
  expect(view.result.current.page).toBe(after);
  expect(view.result.current.focus).toBe(destination);
  expect(view.result.current.latest).toBe(true);
  await act(async () => {
    await view.result.current.loadEdge("older", old.id);
    await view.result.current.loadEdge("newer", newer.id);
  });
  expect(native.readChannelWindow).toHaveBeenCalledTimes(5);
  expect(native.refreshChannelHistory.mock.calls.map(([q]) => q.kind)).toEqual([
    "before",
    "after",
  ]);
  view.rerender({ request: { kind: "latest", requestId: 2 } });
  await waitFor(() =>
    expect(native.refreshChannelHistory.mock.lastCall?.[0].kind).toBe("latest"),
  );
  expect(view.result.current.focus).toBeNull();
});

test.each([
  ["network", "unknown"],
  ["server", "server"],
  ["superseded", "unknown"],
  ["offline", "offline"],
] as const)(
  "retries the same failed edge after %s, keeping the last visible page",
  async (failure, reason) => {
    const native = account(),
      initial = page(root),
      advanced = page(root, old);
    native.readChannelWindow.mockResolvedValue(initial);
    if (failure === "network")
      native.refreshChannelHistory.mockRejectedValueOnce(Error("unreachable"));
    if (failure === "server")
      native.refreshChannelHistory.mockRejectedValueOnce(denied(503));
    if (failure === "superseded")
      native.refreshChannelHistory.mockResolvedValueOnce({
        kind: "superseded",
      });
    const view = open(native, {
      request: focus(),
      online: failure !== "offline",
    });
    await waitFor(() => expect(view.result.current.page).toBe(initial));
    await act(async () => view.result.current.loadEdge("older", old.id));
    expect(view.result.current).toMatchObject({
      page: initial,
      notice: null,
      edges: { older: { status: "error", reason, postId: old.id } },
      focus: { requestId: 1, anchorId: root.id },
    });
    expect(native.readChannelWindow).toHaveBeenCalledTimes(2);
    if (failure === "offline") {
      view.rerender({ request: focus(), online: true });
      expect(native.refreshChannelHistory).not.toHaveBeenCalled();
    }
    native.readChannelWindow
      .mockResolvedValueOnce(initial)
      .mockResolvedValue(advanced);
    await act(async () => view.result.current.loadEdge("older", old.id));
    await waitFor(() => expect(view.result.current.page).toBe(advanced));
    expect(view.result.current.edges).toEqual({});
    expect(
      native.refreshChannelHistory.mock.calls.map(([q]) => q.kind),
    ).toEqual(failure === "offline" ? ["before"] : ["before", "before"]);
  },
);

test("returning directly to a saved event position rechecks its channel page online", async () => {
  const native = account();
  const first = {
    ...old,
    type: "system_add_to_channel",
    threadSummary: { replyCount: 0, lastReplyAt: 0, participantIds: null },
  };
  const last = {
    ...first,
    threadSummary: { ...first.threadSummary, replyCount: 1 },
  };
  let cached = page(first);
  native.readChannelWindow.mockImplementation(async () => cached);
  const checking = deferred<void>();
  native.refreshChannelHistory.mockImplementation(async (_q, _s, confirmed) => {
    await checking.promise;
    confirmed?.(first.id);
    cached = page(last);
    return { kind: "applied" };
  });
  const request = {
    kind: "restore" as const,
    requestId: 3,
    position: [first.id],
  };
  const view = open(native, { request, online: false });
  await waitFor(() =>
    expect(view.result.current.page?.posts[0]).toEqual(first),
  );
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
  view.unmount();
  const back = open(native, { request, online: true });
  await waitFor(() =>
    expect(back.result.current.page?.posts[0]).toEqual(first),
  );
  expect(native.refreshChannelHistory).toHaveBeenCalledOnce();
  await act(async () => checking.resolve());
  await waitFor(() => expect(back.result.current.page?.posts[0]).toEqual(last));
  expect(native.refreshChannelHistory.mock.calls.map(([q]) => q.kind)).toEqual([
    "before",
  ]);
});

test.each(["archived", "recovered", "deleted", "lost channel"] as const)(
  "a denied event count checks the correct scope (%s)",
  async (mode) => {
    const native = account();
    const event = { ...old, type: "system_add_to_channel" };
    const saved = page(root, event);
    native.readChannelWindow.mockResolvedValue(saved);
    const archived = mode === "archived" || mode === "recovered";
    const recovered = {
      ...event,
      message: "Recovered",
      updateAt: event.updateAt + 1,
    };
    native.readPostAnchor.mockImplementation(async (_id, signal) => {
      if (archived) {
        native.notify(channelId, signal, undefined, undefined, undefined, [
          { kind: "body", postId: event.id },
        ]);
        if (mode === "recovered") {
          native.readChannelWindow.mockResolvedValue(page(root, recovered));
          native.notify(channelId, undefined, [{ ...recovered, kind: "save" }]);
        }
      }
      throw new ResponseError(
        new Response(
          null,
          archived
            ? { status: 403, headers: { "First-Inaccessible-Post-Time": "1" } }
            : { status: 404 },
        ),
      );
    });
    native.refreshChannelHistory.mockImplementation(async (q) => {
      if (q.kind === "latest" && mode === "lost channel")
        throw new ResponseError(new Response(null, { status: 403 }));
      return { kind: "applied" };
    });
    const view = open(native, {
      request: { kind: "restore", requestId: 1, position: [root.id] },
    });
    await waitFor(() => expect(native.readPostAnchor).toHaveBeenCalledOnce());
    if (mode === "lost channel")
      await waitFor(() => expect(view.result.current.status).toBe("forbidden"));
    else
      await waitFor(() =>
        expect(view.result.current.page?.posts).toEqual(
          mode === "recovered" ? [root, recovered] : [root],
        ),
      );
    expect(
      native.refreshChannelHistory.mock.calls.map(([q]) => q.kind),
    ).toEqual(archived ? ["before"] : ["before", "latest"]);
  },
);
test("a storage failure during a background count leaves the restored window visible", async () => {
  const native = account();
  const saved = page(root, { ...old, type: "system_add_to_channel" });
  native.readChannelWindow.mockResolvedValue(saved);
  const count = deferred<never>();
  native.refreshChannelHistory.mockReturnValueOnce(count.promise);
  const view = open(native, {
    request: { kind: "restore", requestId: 1, position: [root.id] },
  });
  await waitFor(() => expect(view.result.current.page).toBe(saved));
  await act(async () => count.reject("history_storage_unavailable"));
  expect(view.result.current).toMatchObject({
    status: "ready",
    notice: "storage",
    page: saved,
  });
});

test("a newer signed body survives an older unscoped refusal", async () => {
  const native = account();
  const event = { ...old, type: "system_add_to_channel" };
  const recovered = {
    ...event,
    message: "Recovered",
    updateAt: event.updateAt + 1,
  };
  native.readChannelWindow.mockResolvedValue(page(root, event));
  const point = deferred<never>();
  native.readPostAnchor.mockReturnValue(point.promise);
  const view = open(native, {
    request: { kind: "restore", requestId: 1, position: [root.id] },
  });
  await waitFor(() => expect(native.readPostAnchor).toHaveBeenCalledOnce());
  view.result.current.viewport.current = viewport([root.id, event.id]);
  native.readChannelWindow.mockResolvedValue(page(root, recovered));
  act(() =>
    native.notify(
      channelId,
      undefined,
      [{ ...recovered, kind: "save" }],
      undefined,
      performance.now(),
    ),
  );
  await waitFor(() =>
    expect(view.result.current.page?.posts).toEqual([root, recovered]),
  );
  await act(async () => point.reject(denied(403)));
  expect(native.refreshChannelHistory.mock.calls.map(([q]) => q.kind)).toEqual([
    "before",
    "latest",
  ]);
  expect(view.result.current.page?.posts).toEqual([root, recovered]);
});

function linkedPost(row: LocalPost): LocalPost {
  return {
    ...row,
    cards: [
      {
        fields: [],
        linkPreview: {
          kind: "permalink",
          postId: root.id,
          channelId,
          channelName: "General",
          channelType: "O",
          team: teamId,
        },
      },
    ],
  };
}

test("an unread jump prepares a restored candidate when the first selection loses access", async () => {
  const native = account();
  const initial = page(root);
  native.readChannelWindow.mockResolvedValue(initial);
  const view = open(native, { request: focus(), online: false });
  await waitFor(() => expect(view.result.current.page).toBe(initial));
  const read = deferred<LocalChannelWindow>();
  const quote = deferred<void>();
  const first = linkedPost(newer),
    second = linkedPost(old);
  native.readChannelWindow.mockReturnValueOnce(read.promise);
  const projected = [...(first.cards ?? [])];
  native.prepareOpeningPosts.mockImplementation(async (rows: LocalPost[]) => {
    await quote.promise;
    return rows.map((row) => ({ ...row, cards: projected }));
  });
  const jump = view.result.current.loadUnread([first.id, second.id]);
  act(() =>
    view.result.current.restrictHistory({
      kind: "unavailable",
      postId: first.id,
    }),
  );
  read.resolve(page(first, second));
  await waitFor(() =>
    expect(native.prepareOpeningPosts).toHaveBeenCalledOnce(),
  );
  await act(async () => {
    native.notify(channelId, undefined, [{ ...first, kind: "save" }]);
    view.result.current.restrictHistory({
      kind: "unavailable",
      postId: second.id,
    });
    quote.resolve();
    await expect(jump).resolves.toBe(true);
  });
  expect(
    native.prepareOpeningPosts.mock.calls.map(([rows]) =>
      rows.map((row: LocalPost) => row.id),
    ),
  ).toEqual([[second.id], [first.id]]);
  expect(view.result.current.page?.posts.map((row) => row.id)).toEqual([
    first.id,
  ]);
  expect(view.result.current.page?.posts[0].cards).toBe(projected);
});

test("paging drops the author lookup after scrolling outside the prepared page", async () => {
  const native = account();
  const initial = page(newer, root);
  native.readChannelWindow.mockResolvedValue(initial);
  const view = open(native, { request: focus(), online: false });
  await waitFor(() => expect(view.result.current.page).toBe(initial));
  view.result.current.viewport.current = viewport([root.id]);
  native.readChannelWindow.mockResolvedValueOnce(end(root, linkedPost(old)));
  const held = deferred<void>();
  const author = vi.fn();
  native.prepareOpeningPosts.mockImplementation(
    async (
      rows: LocalPost[],
      _signal: AbortSignal,
      isCurrent: () => boolean,
    ) => {
      await held.promise;
      if (isCurrent()) author();
      return rows;
    },
  );
  let load: Promise<void> | undefined;
  act(() => {
    load = view.result.current.loadEdge("older", old.id);
  });
  await waitFor(() =>
    expect(native.prepareOpeningPosts).toHaveBeenCalledOnce(),
  );
  expect(
    native.prepareOpeningPosts.mock.calls[0][0].map((row: LocalPost) => row.id),
  ).toEqual([root.id, old.id]);
  view.result.current.viewport.current = viewport([newer.id]);
  await act(async () => {
    held.resolve();
    await load;
  });
  expect(author).not.toHaveBeenCalled();
  expect(view.result.current.page?.posts).toEqual(initial.posts);
});

test.each([true, false])(
  "pending channel paging prepares only permitted links (visible link %s)",
  async (visibleLink) => {
    const native = account();
    const initial = page(root);
    const cards = [
      {
        fields: [],
        linkPreview: {
          kind: "permalink" as const,
          team: "",
          channelName: "",
          channelType: "D",
          channelId,
          postId: newer.id,
        },
      },
    ];
    const hidden = { ...post("h"), cards };
    const visible = visibleLink ? { ...old, cards } : old;
    const expanded = page(root, hidden, visible);
    const pending = deferred<void>();
    native.readChannelWindow
      .mockResolvedValueOnce(initial)
      .mockImplementation(async () => {
        await pending.promise;
        return expanded;
      });
    const projected = [...cards];
    native.prepareOpeningPosts.mockImplementation(async (posts: LocalPost[]) =>
      posts.map((row) =>
        row.id === old.id ? { ...row, cards: projected } : row,
      ),
    );
    const view = open(native, { request: focus(), online: false });
    await waitFor(() => expect(view.result.current.page).toBe(initial));
    view.result.current.viewport.current = viewport([root.id]);
    let load: Promise<void> | undefined;
    act(() => {
      load = view.result.current.loadEdge("older", old.id);
    });
    await waitFor(() =>
      expect(native.readChannelWindow.mock.calls.length).toBeGreaterThan(1),
    );
    act(() =>
      view.result.current.restrictHistory({
        kind: "unavailable",
        postId: hidden.id,
      }),
    );
    await act(async () => {
      pending.resolve();
      await load;
    });
    await waitFor(() =>
      expect(view.result.current.page?.posts.map((row) => row.id)).toEqual([
        root.id,
        old.id,
      ]),
    );
    if (visibleLink) {
      expect(native.prepareOpeningPosts).toHaveBeenCalled();
      for (const [rows] of native.prepareOpeningPosts.mock.calls)
        expect(rows).toEqual([root, visible]);
      expect(view.result.current.page?.posts.at(-1)?.cards).toBe(projected);
    } else expect(native.prepareOpeningPosts).not.toHaveBeenCalled();
  },
);
test("a mounted count refresh prepares saved and anchored links, skipping its discarded page", async () => {
  const native = account();
  const event = (message: string): LocalPost => ({
    ...old,
    message,
    type: "system_add_to_channel",
    cards: [
      {
        fields: [],
        linkPreview: {
          kind: "permalink",
          postId: newer.id,
          channelId,
          channelName: "General",
          channelType: "O",
          team: teamId,
        },
      },
    ],
  });
  const initial = page(root);
  const expanded = page(root, event("saved"));
  const discarded = page(root, event("discarded"));
  const final = page(root, event("anchored"));
  native.readChannelWindow
    .mockResolvedValueOnce(initial)
    .mockResolvedValue(expanded);
  native.prepareOpeningPosts.mockImplementation(
    async (posts: LocalPost[]) => posts,
  );
  const view = open(native, { request: focus(), online: false });
  await waitFor(() => expect(view.result.current.page).toBe(initial));
  view.rerender({ request: focus(), online: true });
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  const count = deferred<void>();
  native.refreshChannelHistory.mockImplementationOnce(
    async (_query, _signal, confirm) => {
      await count.promise;
      confirm?.(old.id);
      return { kind: "applied" };
    },
  );
  let pending: Promise<void> | undefined;
  act(() => {
    pending = view.result.current.loadEdge("older", old.id);
  });
  await waitFor(() =>
    expect(view.result.current.page?.posts).toEqual(expanded.posts),
  );
  view.result.current.viewport.current = viewport([old.id]);
  native.readChannelWindow.mockImplementation(async (q) =>
    q.kind === "around" && q.postId === root.id ? discarded : final,
  );
  await act(async () => {
    count.resolve();
    await pending;
  });
  await waitFor(() =>
    expect(view.result.current.page?.posts).toEqual(final.posts),
  );
  expect(
    native.prepareOpeningPosts.mock.calls.map(([rows]) => rows[1].message),
  ).toEqual(["saved", "anchored"]);
});

test("losing the old cursor during a background count keeps the surviving visible rows", async () => {
  const native = account();
  const event = { ...old, type: "system_add_to_channel" };
  const initial = page(root);
  const expanded = page(root, event);
  const survivor = page(event);
  native.readChannelWindow
    .mockResolvedValueOnce(initial)
    .mockResolvedValue(expanded);
  const view = open(native, { request: focus(), online: false });
  await waitFor(() => expect(view.result.current.page).toBe(initial));
  view.rerender({ request: focus(), online: true });
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  const count = deferred<{ kind: "superseded" }>();
  native.refreshChannelHistory.mockReturnValueOnce(count.promise);
  let edge: Promise<void> | undefined;
  act(() => {
    edge = view.result.current.loadEdge("older", old.id);
  });
  await waitFor(() => expect(view.result.current.page).toBe(expanded));
  view.result.current.viewport.current = viewport([event.id]);
  native.readChannelWindow.mockImplementation(async (q) =>
    q.kind === "around" && q.postId === root.id ? null : survivor,
  );
  act(() =>
    native.notify(channelId, undefined, [
      { kind: "remove", id: root.id, channelId },
    ]),
  );
  await waitFor(() => expect(view.result.current.page).toBe(survivor));
  await act(async () => {
    count.resolve({ kind: "superseded" });
    await edge;
  });
  expect(view.result.current).toMatchObject({
    status: "ready",
    page: survivor,
    edges: {},
  });
});

test("restoring an event without a paging cursor keeps its readable neighbor after a point 404", async () => {
  const native = account();
  const event = { ...old, type: "system_add_to_channel" };
  native.readChannelWindow.mockResolvedValue({
    ...page(root, event),
    newer: { kind: "unknown" },
    older: { kind: "unknown" },
  });
  native.refreshChannelHistory.mockImplementation(async (q) => {
    if (q.kind !== "latest")
      throw new ResponseError(new Response(null, { status: 404 }));
    return { kind: "applied" };
  });
  native.readPostAnchor.mockRejectedValue(
    new ResponseError(new Response(null, { status: 404 })),
  );
  const view = open(native, {
    request: { kind: "restore", requestId: 1, position: [root.id] },
  });
  await waitFor(() => expect(view.result.current.page?.posts).toEqual([root]));
  expect(native.readPostAnchor).toHaveBeenCalledOnce();
  expect(view.result.current.status).toBe("ready");
});

test("jumping to unread cancels a held count check after cached paging", async () => {
  const native = account();
  const initial = page(root);
  const expanded = page(root, { ...old, type: "system_add_to_channel" });
  const destination = page(newer);
  native.readChannelWindow
    .mockResolvedValueOnce(initial)
    .mockImplementation(async (q) =>
      q.kind === "aroundFirst" ? destination : expanded,
    );
  const view = open(native, { request: focus(), online: false });
  await waitFor(() => expect(view.result.current.page).toBe(initial));
  view.rerender({ request: focus(), online: true });
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  const count = deferred<{ kind: "applied" }>();
  native.refreshChannelHistory.mockReturnValueOnce(count.promise);
  let edge: Promise<void> | undefined;
  act(() => {
    edge = view.result.current.loadEdge("older", old.id);
  });
  await waitFor(() => expect(view.result.current.page).toBe(expanded));
  const signal = native.refreshChannelHistory.mock.lastCall?.[1];
  expect(signal?.aborted).toBe(false);
  await act(async () => {
    expect(await view.result.current.loadUnread([newer.id])).toBe(true);
  });
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    count.resolve({ kind: "applied" });
    await edge;
  });
  expect(view.result.current.page).toBe(destination);
});
test("a superseded count read opens the surviving cache and rechecks the boundary", async () => {
  const native = account();
  const event = { ...old, type: "system_add_to_channel" };
  const initial = page(root);
  const expanded = page(root, event);
  native.readChannelWindow
    .mockResolvedValueOnce(initial)
    .mockResolvedValue(expanded);
  const view = open(native, { request: focus(), online: false });
  await waitFor(() => expect(view.result.current.page).toBe(initial));
  view.rerender({ request: focus(), online: true });
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  native.refreshChannelHistory.mockResolvedValue({ kind: "superseded" });
  await act(async () => view.result.current.loadEdge("older", old.id));
  expect(view.result.current.page).toBe(expanded);
  expect(view.result.current.edges).toEqual({});
  expect(native.readPostAnchor).not.toHaveBeenCalled();
});
test("advances to an already saved edge window while offline", async () => {
  const native = account();
  const initial = page(root);
  const advanced = page(root, old);
  native.readChannelWindow
    .mockResolvedValueOnce(initial)
    .mockResolvedValueOnce(advanced);
  const view = open(native, { request: focus(), online: false });
  await waitFor(() => expect(view.result.current.page).toBe(initial));
  await act(async () => view.result.current.loadEdge("older", old.id));
  expect(view.result.current.page).toBe(advanced);
  expect(view.result.current.edges).toEqual({});
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
});

test("serializes channel edges and keeps a failure until its cursor changes", async () => {
  const native = account();
  const initial = page(root);
  const held =
    deferred<Awaited<ReturnType<TimelineAccount["refreshChannelHistory"]>>>();
  native.readChannelWindow.mockResolvedValue(initial);
  native.refreshChannelHistory.mockReturnValueOnce(held.promise);
  const view = open(native, { request: focus() });
  await waitFor(() => expect(view.result.current.page).toBe(initial));

  let pending: Promise<void> | undefined;
  act(() => {
    pending = view.result.current.loadEdge("older", old.id);
  });
  expect(view.result.current.edges).toEqual({
    older: { postId: old.id, status: "loading" },
  });
  await act(async () => {
    await view.result.current.loadEdge("older", old.id);
    await view.result.current.loadEdge("newer", newer.id);
    await view.result.current.retry();
  });
  expect(native.refreshChannelHistory).toHaveBeenCalledTimes(1);
  await act(async () => {
    held.reject(denied(503));
    await pending;
  });
  const failed = view.result.current.edges.older;

  const second = page(newer, root);
  native.readChannelWindow.mockResolvedValueOnce(second);
  await act(async () => view.result.current.loadEdge("newer", newer.id));
  expect(view.result.current.edges).toEqual({ older: failed });

  const replacement = {
    ...page(newer, root, old),
    older: { kind: "end" as const },
    newer: { kind: "end" as const },
  };
  native.readChannelWindow
    .mockResolvedValueOnce(second)
    .mockResolvedValueOnce(replacement);
  await act(async () => view.result.current.loadEdge("newer", newer.id));
  expect(view.result.current.page).toBe(replacement);
  expect(view.result.current.edges).toEqual({});
  await act(async () => view.result.current.loadEdge("older", old.id));
  expect(
    native.refreshChannelHistory.mock.calls.map(([query]) => query.kind),
  ).toEqual(["before", "after"]);
});

test("losing the connection cancels only the active page and keeps the explicit retry on reconnect", async () => {
  const native = account();
  const initial = page(root);
  const held =
    deferred<Awaited<ReturnType<TimelineAccount["refreshChannelHistory"]>>>();
  native.readChannelWindow.mockResolvedValue(initial);
  native.refreshChannelHistory.mockReturnValueOnce(held.promise);
  const view = open(native, { request: focus() });
  await waitFor(() => expect(view.result.current.page).toBe(initial));
  let pending: Promise<void> | undefined;
  act(() => {
    pending = view.result.current.loadEdge("older", old.id);
  });
  await waitFor(() =>
    expect(native.refreshChannelHistory).toHaveBeenCalledTimes(1),
  );
  view.rerender({ request: focus(), online: false });
  expect(native.refreshChannelHistory.mock.lastCall?.[1]?.aborted).toBe(true);
  expect(view.result.current.edges.older).toMatchObject({
    status: "error",
    reason: "offline",
  });

  view.rerender({ request: focus(), online: true });
  await act(async () => {
    held.resolve({ kind: "applied" });
    await pending;
  });
  expect(native.refreshChannelHistory).toHaveBeenCalledTimes(1);
  expect(view.result.current.page).toBe(initial);
  expect(view.result.current.edges.older).toMatchObject({
    status: "error",
    reason: "offline",
  });
});

test.each(["focus", "edge"] as const)(
  "retains the cutoff and closes the %s when the server archives its entire window",
  async (which) => {
    const native = account(),
      initial = page(root);
    if (which === "focus") native.readChannelWindow.mockResolvedValue(null);
    else native.readChannelWindow.mockResolvedValue(initial);
    native.refreshChannelHistory.mockResolvedValue({
      kind: "inaccessible",
      firstInaccessiblePostTime: 500,
    });
    const view = open(native, { request: focus() });
    if (which === "edge") {
      await waitFor(() => expect(view.result.current.page).toBe(initial));
      await act(async () => view.result.current.loadEdge("older", old.id));
    }
    await waitFor(() =>
      expect(view.result.current.status).toBe("inaccessible"),
    );
    expect(view.result.current).toMatchObject({
      focus: null,
      page: null,
      firstInaccessiblePostTime: 500,
      latest: false,
    });
    expect(native.readChannelWindow).toHaveBeenCalledTimes(
      which === "edge" ? 2 : 1,
    );
  },
);

test.each([403, 404, 401, "session_unavailable"] as const)(
  "withholds cached content on an active edge refusal %s",
  async (failure) => {
    const native = account(),
      initial = page(root);
    native.readChannelWindow.mockResolvedValue(initial);
    native.refreshChannelHistory.mockRejectedValue(
      typeof failure === "number" ? denied(failure) : failure,
    );
    const view = open(native, { request: focus() });
    await waitFor(() => expect(view.result.current.page).toBe(initial));
    await act(async () => view.result.current.loadEdge("newer", newer.id));
    const status =
      failure === 401
        ? "unauthorized"
        : failure === "session_unavailable"
          ? "session"
          : "forbidden";
    expect(view.result.current).toMatchObject({
      focus: null,
      page: null,
      latest: false,
      status,
    });
    if (status === "forbidden") expect(view.ended).not.toHaveBeenCalled();
    else expect(view.ended).toHaveBeenCalledExactlyOnceWith(status);
  },
);

test("withholds an unrelated cached and committed end window when the shared boundary disappears", async () => {
  const native = account(),
    initial = page(root),
    unrelated: LocalChannelWindow = { ...page(old), newer: { kind: "end" } };
  native.readChannelWindow
    .mockResolvedValueOnce(initial)
    .mockResolvedValue(unrelated);
  const view = open(native, { request: focus() });
  await waitFor(() => expect(view.result.current.page).toBe(initial));
  await act(async () => view.result.current.loadEdge("newer", newer.id));
  expect(
    native.refreshChannelHistory.mock.calls.map(([query]) => query.kind),
  ).toEqual(["after"]);
  expect(view.result.current).toMatchObject({
    page: null,
    focus: null,
    status: "unavailable",
    latest: false,
  });
});

test.each(["second target", "latest", "other account", "unmount"] as const)(
  "a delayed edge cannot restore old content or expire a session after %s",
  async (change) => {
    const native = account(),
      initial = page(root),
      second = page(old),
      delay = deferred<null>();
    native.readChannelWindow
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(initial)
      .mockResolvedValue(second);
    native.refreshChannelHistory.mockImplementationOnce(() =>
      delay.promise.then(() => ({ kind: "applied" })),
    );
    const view = open(native, { request: focus() });
    await waitFor(() => expect(view.result.current.page).toBe(initial));
    const original = view.result.current;
    let edge: Promise<void> | undefined;
    act(() => {
      edge = original.loadEdge("older", old.id);
    });
    await waitFor(() =>
      expect(native.refreshChannelHistory).toHaveBeenCalledTimes(1),
    );
    const signal = native.refreshChannelHistory.mock.calls[0][1];
    if (change === "unmount") view.unmount();
    else if (change === "latest")
      view.rerender({ request: { kind: "latest", requestId: 2 } });
    else if (change === "second target")
      view.rerender({ request: focus(old, 2) });
    else {
      const secondAccount = account(2);
      secondAccount.readChannelWindow.mockResolvedValue(second);
      view.rerender({
        account: secondAccount,
        request: { ...focus(old, 2), rid: 2 },
      });
    }
    expect(signal?.aborted).toBe(true);
    if (change !== "unmount")
      await waitFor(() => expect(view.result.current.page).toBe(second));
    await act(async () => {
      delay.reject(denied(401));
      await edge;
      await original.retry();
    });
    expect(view.ended).not.toHaveBeenCalled();
    if (change !== "unmount") expect(view.result.current.page).toBe(second);
  },
);

test("explicitly retries the original target after its write was displaced", async () => {
  const native = account(),
    stored = page(root);
  native.readChannelWindow
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(null)
    .mockResolvedValue(stored);
  native.refreshChannelHistory.mockResolvedValueOnce({ kind: "superseded" });
  const view = open(native, { request: focus(reply) });
  await waitFor(() => expect(view.result.current.status).toBe("superseded"));
  expect(view.result.current.page).toBeNull();
  expect(native.readChannelWindow).toHaveBeenCalledTimes(1);
  await act(async () => view.result.current.retry());
  expect(view.result.current).toMatchObject({
    page: stored,
    focus: { requestId: 1, anchorId: root.id, focusedReply: reply },
  });
  expect(native.refreshChannelHistory.mock.calls.map(([q]) => q.kind)).toEqual([
    "focused",
    "focused",
  ]);
});

test("a new focus hides cached latest immediately and ignores its later successful refresh", async () => {
  const native = account(),
    opening = page(newer),
    target = page(root);
  const previous = deferred<{ kind: "applied" }>(),
    delayedTarget = deferred<LocalChannelWindow>();
  native.readChannelWindow
    .mockResolvedValueOnce(opening)
    .mockReturnValueOnce(delayedTarget.promise);
  native.refreshChannelHistory.mockReturnValueOnce(previous.promise);
  const view = open(native);
  await waitFor(() => expect(view.result.current.page).toBe(opening));
  const signal = native.refreshChannelHistory.mock.calls[0][1];
  view.rerender({ request: focus() });
  expect(view.result.current).toMatchObject({
    status: "loading",
    page: null,
    focus: null,
    latest: false,
  });
  expect(signal?.aborted).toBe(true);
  await act(async () => delayedTarget.resolve(target));
  await act(async () => previous.resolve({ kind: "applied" }));
  expect(view.result.current).toMatchObject({
    status: "ready",
    page: target,
    focus: { requestId: 1, anchorId: root.id },
  });
  expect(
    native.readChannelWindow.mock.calls.map(([query]) => query.kind),
  ).toEqual(["latest", "around"]);
});

test("a second target in the same channel owns the view even when its predecessor completes last", async () => {
  const native = account(),
    next = page(old),
    before = deferred<LocalChannelWindow>();
  native.readChannelWindow
    .mockReturnValueOnce(before.promise)
    .mockResolvedValueOnce(next);
  const view = open(native, { request: focus(root) });
  view.rerender({ request: focus(old, 2) });
  await waitFor(() => expect(view.result.current.page).toBe(next));
  await act(async () => before.resolve(page(root)));
  expect(view.result.current).toMatchObject({
    page: next,
    focus: { requestId: 2, anchorId: old.id },
  });
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
});

test("an old cached row cannot reopen a refused focused destination on retry or reconnect", async () => {
  const native = account(),
    initial = page(root);
  native.readChannelWindow.mockResolvedValue(initial);
  native.refreshChannelHistory.mockRejectedValueOnce(denied(403));
  const view = open(native, { request: focus() });
  await waitFor(() => expect(view.result.current.page).toBe(initial));
  await act(async () => view.result.current.loadEdge("older", old.id));
  expect(view.result.current).toMatchObject({
    status: "forbidden",
    canRetry: false,
    page: null,
    focus: null,
  });
  await act(async () => view.result.current.retry());
  view.rerender({ request: focus(), online: false });
  view.rerender({ request: focus(), online: true });
  expect(native.readChannelWindow).toHaveBeenCalledTimes(2);
  expect(view.result.current.page).toBeNull();
  view.rerender({ request: focus(root, 2) });
  await waitFor(() => expect(view.result.current.focus?.requestId).toBe(2));
  expect(view.result.current.page).toBe(initial);
});

function viewport(ids: string[], atBottom = false, scrollHeight = 400) {
  const pane = document.createElement("section");
  Object.defineProperties(pane, {
    scrollHeight: { value: scrollHeight },
    clientHeight: { value: 100, configurable: true },
  });
  pane.scrollTop = atBottom ? scrollHeight - 100 : 80;
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
  for (const [index, id] of ids.entries()) {
    const row = document.createElement("article");
    row.dataset.postId = id;
    row.getBoundingClientRect = () => new DOMRect(0, index * 27 - 3, 100, 27);
    pane.append(row);
  }
  return pane;
}
const end = (...posts: LocalPost[]): LocalChannelWindow => ({
  ...page(...posts),
  newer: { kind: "end" },
});

test.each([true, false])(
  "a delayed older page respects the current reading position (reversed: %s)",
  async (reversed) => {
    const native = account();
    const initial = page(newer, root);
    initial.newer = { kind: "end" };
    const previous = page(root, old);
    native.readChannelWindow.mockResolvedValue(initial);
    const view = open(native, { request: focus() });
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    view.result.current.viewport.current = viewport([root.id]);
    const signed =
      deferred<Awaited<ReturnType<TimelineAccount["refreshChannelHistory"]>>>();
    native.refreshChannelHistory.mockReturnValueOnce(signed.promise);
    let pending: Promise<void> | undefined;
    act(() => {
      pending = view.result.current.loadEdge("older", old.id);
    });
    await waitFor(() =>
      expect(native.refreshChannelHistory.mock.lastCall?.[0].kind).toBe(
        "before",
      ),
    );
    if (reversed) view.result.current.viewport.current = viewport([newer.id]);
    native.readChannelWindow.mockResolvedValueOnce(previous);
    await act(async () => {
      signed.resolve({ kind: "applied" });
      await pending;
    });
    expect(view.result.current.page?.posts).toEqual([newer, root, old]);
    expect(view.result.current.edges).toEqual({});
    expect(
      native.refreshChannelHistory.mock.calls.filter(
        ([q]) => q.kind === "before",
      ),
    ).toHaveLength(1);
  },
);

test("a pending newer window keeps a stationary reader outside the old twenty-post overlap", async () => {
  const native = account();
  const posts = Array.from({ length: 60 }, (_, i) => ({
    ...root,
    id: String(100 + i).padStart(26, "0"),
  })).reverse();
  const initial = page(...posts);
  const added = post("a");
  native.readChannelWindow.mockResolvedValue(initial);
  const view = open(native, { request: focus(posts[0]) });
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  view.result.current.viewport.current = viewport([posts[30].id, posts[29].id]);
  const signed =
    deferred<Awaited<ReturnType<TimelineAccount["refreshChannelHistory"]>>>();
  native.refreshChannelHistory.mockReturnValueOnce(signed.promise);
  let pending: Promise<void> | undefined;
  act(() => {
    pending = view.result.current.loadEdge("newer", newer.id);
  });
  await waitFor(() =>
    expect(native.refreshChannelHistory.mock.lastCall?.[0].kind).toBe("after"),
  );
  native.readChannelWindow.mockImplementation(async (q) =>
    q.kind === "around" ? page(added, ...posts.slice(0, 1 + q.older)) : initial,
  );
  await act(async () => {
    signed.resolve({ kind: "applied" });
    await pending;
  });
  expect(view.result.current.page?.posts).toContain(posts[30]);
  expect(view.result.current.page?.posts).toContain(added);
});

test("notifies only the scoped open account and coalesces commits during local reads", async () => {
  const native = account(),
    other = account(2);
  const one = end(root),
    two = end(newer, root);
  native.readChannelWindow.mockResolvedValue(one);
  native.refreshChannelHistory.mockImplementation(async (_request, signal) => {
    native.notify(channelId, signal);
    return { kind: "applied" };
  });
  const view = open(native);
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  expect(native.readChannelWindow).toHaveBeenCalledTimes(2);
  view.result.current.viewport.current = viewport([root.id], true);
  const first = deferred<LocalChannelWindow>();
  native.readChannelWindow
    .mockResolvedValue(two)
    .mockImplementationOnce(() => first.promise);
  act(() => {
    other.notify(channelId);
    native.notify("another-channel");
  });
  expect(native.readChannelWindow).toHaveBeenCalledTimes(2);
  act(() => {
    native.notify(channelId);
    native.notify(channelId);
    native.notify(channelId);
  });
  expect(native.readChannelWindow).toHaveBeenCalledTimes(3);
  await act(async () => first.resolve(one));
  expect(view.result.current.page).toBe(two);
  expect(native.readChannelWindow).toHaveBeenCalledTimes(4);
  expect(native.refreshChannelHistory).toHaveBeenCalledTimes(1);
});

test("a committed event invalidation keeps the action for another visible reply", async () => {
  const native = account();
  const event = {
    ...root,
    type: "system_join_channel",
    threadSummaryObservation: "10",
    threadSummary: { replyCount: 2, lastReplyAt: 200, participantIds: [] },
  };
  const held = deferred<LocalChannelWindow>();
  native.readChannelWindow.mockReturnValue(held.promise);
  const view = open(native, { request: retained(page(event)) });
  view.result.current.viewport.current = viewport([root.id], false);
  await waitFor(() => expect(native.readChannelWindow).toHaveBeenCalledOnce());
  const committed = {
    ...event,
    threadSummary: undefined,
    threadSummaryObservation: "12",
    hasSavedEventReply: true as const,
  };
  act(() =>
    native.notify(channelId, undefined, [
      { kind: "remove", channelId, id: reply.id },
      { ...committed, kind: "save" },
    ]),
  );
  expect(view.result.current.page?.posts[0]).toMatchObject(committed);
});

test("discussion and reaction commits keep the running offline edge probe", async () => {
  const native = account();
  const held = deferred<LocalChannelWindow>();
  const edge = deferred<LocalChannelWindow>();
  native.readChannelWindow.mockImplementation(async (q) =>
    (q.kind === "latest" && q.includeHistorical) ||
    (q.kind === "around" && q.newer === 1)
      ? edge.promise
      : held.promise,
  );
  const view = open(native, {
    request: retained(page(root)),
    online: false,
    visible: true,
  });
  view.result.current.viewport.current = viewport([root.id], false);
  const probes = () =>
    native.readChannelWindow.mock.calls.filter(
      ([q]) => q.kind === "latest" && q.includeHistorical,
    );
  await waitFor(() => expect(probes()).toHaveLength(1));
  const update = (v: string) =>
    native.notify(channelId, undefined, [
      {
        ...root,
        kind: "save",
        threadSummaryObservation: v,
        threadSummary: { replyCount: 3, lastReplyAt: 300, participantIds: [] },
      },
    ]);
  act(() => update("12"));
  expect(probes()).toHaveLength(1);
  expect(probes()[0][1]?.signal?.aborted).toBe(false);
  await act(async () => edge.resolve(page(newer, root)));
  expect(view.result.current.savedNewerEdge).toBe(true);
  act(() => {
    update("13");
    native.notifyReaction(new AbortController().signal, {
      channelId,
      postId: root.id,
      observation: "14",
      reactions: [],
    });
  });
  expect(view.result.current.savedNewer).toBe(true);
  expect(view.result.current.savedNewerEdge).toBe(true);
  expect(probes()).toHaveLength(1);
});

test("a fresh window owns system event visibility even with the same summary version", async () => {
  const native = account();
  const event = {
    ...root,
    type: "system_join_channel",
    threadSummaryObservation: "12",
  };
  native.readChannelWindow.mockResolvedValue(end(event));
  const view = open(native, {
    request: retained(end({ ...event, hasSavedEventReply: true }), []),
  });
  view.result.current.viewport.current = viewport([root.id], true);
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  expect(view.result.current.page?.posts[0].hasSavedEventReply).toBeUndefined();
});

test.each([true, false])(
  "a committed removal wins over the delayed return window (mounted: %s)",
  async (mounted) => {
    const native = account();
    const discussion = (n: number, v: string) => ({
      ...root,
      threadSummaryObservation: v,
      threadSummary: {
        replyCount: n,
        lastReplyAt: n * 100,
        participantIds: [],
      },
    });
    const previous = page(mounted ? discussion(2, "10") : old);
    const held = deferred<LocalChannelWindow>(),
      again = deferred<LocalChannelWindow>();
    native.readChannelWindow
      .mockReturnValueOnce(held.promise)
      .mockReturnValue(again.promise);
    const view = open(native, { request: retained(previous) });
    view.result.current.viewport.current = viewport(
      [previous.posts[0].id],
      false,
    );
    await waitFor(() =>
      expect(native.readChannelWindow).toHaveBeenCalledOnce(),
    );
    act(() =>
      native.notify(channelId, undefined, [
        { ...discussion(0, "12"), kind: "save" },
      ]),
    );
    if (mounted)
      expect(view.result.current.page?.posts[0].threadSummary?.replyCount).toBe(
        0,
      );
    await act(async () =>
      held.resolve(page({ ...discussion(3, "11"), message: "Edited" }, old)),
    );
    expect(
      view.result.current.page?.posts.find((p) => p.id === root.id),
    ).toMatchObject({
      message: "Edited",
      threadSummaryObservation: "12",
      threadSummary: { replyCount: 0 },
    });
  },
);

test.each(["latest", "unread"] as const)(
  "a %s jump keeps a committed discussion removal for an entering row",
  async (kind) => {
    const native = account();
    const current = page(root);
    native.readChannelWindow.mockResolvedValue(current);
    const channel = open(native, { request: focus(), online: false });
    await waitFor(() => expect(channel.result.current.page).toBe(current));
    const held = deferred<LocalChannelWindow>();
    native.readChannelWindow
      .mockReturnValueOnce(held.promise)
      .mockReturnValue(deferred<LocalChannelWindow>().promise);
    await act(async () => {
      const jump =
        kind === "latest"
          ? channel.result.current.loadLatest(new AbortController().signal)
          : channel.result.current.loadUnread([newer.id]);
      native.notify(channelId, undefined, [
        {
          ...newer,
          kind: "save",
          threadSummaryObservation: "12",
          threadSummary: { replyCount: 0, lastReplyAt: 0, participantIds: [] },
        },
      ]);
      held.resolve(
        end({
          ...newer,
          message: "Edited",
          threadSummaryObservation: "11",
          threadSummary: {
            replyCount: 3,
            lastReplyAt: 300,
            participantIds: [],
          },
        }),
      );
      await expect(jump).resolves.toBe(kind === "latest" ? newer.id : true);
    });
    expect(channel.result.current.page?.posts[0]).toMatchObject({
      message: "Edited",
      threadSummaryObservation: "12",
      threadSummary: { replyCount: 0 },
    });
  },
);

test("a late channel page can change the body without rewinding the retained discussion", async () => {
  const native = account();
  const summary = {
    replyCount: 4,
    lastReplyAt: 500,
    participantIds: [root.userId],
  };
  const previous = end({
    ...root,
    threadSummary: summary,
    threadSummaryObservation: "12",
  });
  native.readChannelWindow.mockResolvedValue(
    end({
      ...root,
      message: "Updated",
      threadSummary: { ...summary, replyCount: 2 },
      threadSummaryObservation: "11",
    }),
  );
  const view = open(native, { request: retained(previous, []) });
  view.result.current.viewport.current = viewport([root.id], true);
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  expect(view.result.current.page?.posts[0]).toMatchObject({
    message: "Updated",
    threadSummary: summary,
    threadSummaryObservation: "12",
  });
  native.readChannelWindow.mockResolvedValue(
    end({ ...root, threadSummary: undefined, threadSummaryObservation: "13" }),
  );
  await act(async () => native.notify(channelId));
  expect(view.result.current.page?.posts[0].threadSummaryObservation).toBe(
    "13",
  );
  expect(view.result.current.page?.posts[0].threadSummary).toBeUndefined();
});

test("a late channel page and old targeted notification cannot rewind a newer reaction", async () => {
  const native = account();
  const initial = end({ ...root, reactions: [], reactionObservation: "10" });
  native.readChannelWindow.mockResolvedValue(initial);
  const view = open(native);
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  view.result.current.viewport.current = viewport([root.id], true);
  const held = deferred<LocalChannelWindow>();
  native.readChannelWindow.mockReturnValueOnce(held.promise);
  act(() => native.notify(channelId));
  expect(native.readChannelWindow).toHaveBeenCalledTimes(3);

  const reaction = {
    channelId,
    postId: root.id,
    userId: root.userId,
    emojiName: "eyes",
    createAt: 1,
    updateAt: 1,
    deleteAt: 0,
    remoteId: null,
  };
  const signal = new AbortController().signal;
  const publish = (
    observation: string,
    reactions: (typeof initial.posts)[number]["reactions"],
  ) =>
    native.notifyReaction(signal, {
      channelId,
      postId: root.id,
      observation,
      reactions: reactions ?? [],
    });
  act(() => publish("12", [reaction]));
  expect(view.result.current.page?.posts[0]).toMatchObject({
    reactions: [reaction],
    reactionObservation: "12",
  });
  await act(async () =>
    held.resolve(
      end({
        ...root,
        message: "New text",
        reactions: [],
        reactionObservation: "11",
      }),
    ),
  );
  expect(view.result.current.page?.posts[0]).toMatchObject({
    message: "New text",
    reactions: [reaction],
    reactionObservation: "12",
  });
  act(() => publish("11", []));
  expect(view.result.current.page?.posts[0].reactions).toEqual([reaction]);

  native.readChannelWindow.mockResolvedValue(
    end({ ...root, reactions: [], reactionObservation: "13" }),
  );
  await act(async () => native.notify(channelId));
  expect(view.result.current.page?.posts[0]).toMatchObject({
    reactions: [],
    reactionObservation: "13",
  });
  act(() => publish("12", [reaction]));
  expect(view.result.current.page?.posts[0].reactions).toEqual([]);
  expect(native.refreshChannelHistory).toHaveBeenCalledOnce();
  expect(native.readChannelWindow).toHaveBeenCalledTimes(4);
});

test("a confirmed root deletion clears its flat reply before the hidden timeline returns", async () => {
  const native = account();
  const before = end(reply, root, old);
  const after = end(old);
  native.readChannelWindow.mockResolvedValue(before);
  const view = open(native, { collapsed: false, online: false });
  await waitFor(() => expect(view.result.current.page).toBe(before));

  const pane = document.createElement("section");
  const observer = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = observer;
      disconnect() {}
    },
  );
  try {
    view.result.current.viewport.current = pane;
    native.readChannelWindow.mockClear().mockResolvedValue(after);
    act(() => {
      native.notify(channelId, undefined, [
        { kind: "remove", id: root.id, channelId },
      ]);
    });
    expect(pane.clientHeight).toBe(0);
    expect(observer).toHaveBeenCalledWith(pane);
    expect(native.readChannelWindow).not.toHaveBeenCalled();
    expect(view.result.current.page?.posts.map((post) => post.id)).toEqual([
      old.id,
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("an outgoing row anchors scrolling without being queried as a published post", async () => {
  const native = account();
  const initial = end(root);
  native.readChannelWindow.mockResolvedValue(initial);
  const view = open(native, { online: false });
  await waitFor(() => expect(view.result.current.page).toBe(initial));
  const localId = "pending-on-this-device";
  for (const mixed of [true, false]) {
    const pane = viewport(mixed ? [localId, root.id] : [localId]);
    pane.querySelector("article")?.setAttribute("data-outgoing", "");
    view.result.current.viewport.current = pane;
    native.readChannelWindow.mockClear();
    await act(async () => native.notify(channelId));
    expect(
      native.readChannelWindow.mock.calls.map(([q]) =>
        q.kind === "around" ? q.postId : q.kind,
      ),
    ).toEqual([mixed ? root.id : "latest"]);
    expect(view.result.current.page).toBe(initial);
    expect(view.result.current.status).toBe("offline");
  }
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
});

test("a minimized live end keeps the 118 surviving visited posts after both visible anchors disappear", async () => {
  const native = account();
  const rows = Array.from({ length: 120 }, (_, i) => ({
    ...root,
    id: String(120 - i).padStart(26, "0"),
    createAt: 200 - i,
  }));
  native.readChannelWindow.mockImplementation(async (q) => {
    let first = 0,
      last = rows.length;
    if (q.kind === "latest") last = Math.min(rows.length, q.limit);
    else if (q.kind === "around") {
      const index = rows.findIndex((p) => p.id === q.postId);
      if (index < 0) return null;
      first = Math.max(0, index - q.newer);
      last = Math.min(rows.length, index + 1 + q.older);
    } else throw Error("Unexpected local query");
    return {
      ...end(...rows.slice(first, last)),
      newer: first
        ? { kind: "more", postId: rows[first - 1].id }
        : { kind: "end" },
      older: rows[last]
        ? { kind: "more", postId: rows[last].id }
        : { kind: "end" },
    };
  });
  const reader = open(native, { online: false });
  await waitFor(() =>
    expect(reader.result.current.page?.posts).toHaveLength(60),
  );
  reader.result.current.viewport.current = viewport([rows[59].id]);
  await act(async () => reader.result.current.loadEdge("older", rows[60].id));
  expect(reader.result.current.page?.posts).toHaveLength(120);
  const anchors = rows.splice(0, 2).map((p) => p.id);
  reader.result.current.viewport.current = viewport(anchors, true);
  const visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("hidden");
  try {
    await act(async () => native.notify(channelId));
    expect(reader.result.current.page?.posts).toEqual(rows);
  } finally {
    visibility.mockRestore();
  }
});

test("a message link at the latest edge projects the next committed arrival on restore", async () => {
  const native = account();
  const newerPosts = Array.from({ length: 260 }, (_, i) => ({
    ...root,
    id: `m${String(i).padStart(25, "0")}`,
    createAt: root.createAt + i + 1,
  }));
  let availableCount = 30;
  native.readChannelWindow.mockImplementation(async (query) => {
    if (query.kind !== "around" || query.postId !== root.id)
      throw Error("Unexpected address");
    const available = newerPosts.slice(0, availableCount);
    const visible = available.slice(0, query.newer);
    return {
      ...end(...visible.reverse(), root),
      newer:
        visible.length === available.length
          ? { kind: "end" }
          : { kind: "more", postId: newerPosts[visible.length].id },
    };
  });
  const reader = open(native, { request: focus(root), online: false });
  await waitFor(() =>
    expect(reader.result.current.page?.posts).toHaveLength(31),
  );
  reader.result.current.viewport.current = viewport([root.id], true);

  const visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("hidden");
  try {
    for (const count of [31, 91, 151, 211, 260]) {
      availableCount = count;
      await act(async () => native.notify(channelId));
      const mounted = Math.min(count, 199);
      expect(reader.result.current.page?.posts).toHaveLength(mounted + 1);
      expect(reader.result.current.page?.posts[0]).toEqual(
        newerPosts[mounted - 1],
      );
      expect(reader.result.current.page?.newer.kind).toBe(
        count > mounted ? "more" : "end",
      );
    }
  } finally {
    visibility.mockRestore();
  }
  expect(reader.result.current.focus?.anchorId).toBe(root.id);
});

test.each([0, 30])(
  "an anchored channel retains mounted history on both sides (older rows: %i)",
  async (anchor) => {
    const native = account();
    const rows = Array.from({ length: 202 }, (_, index) => ({
      ...root,
      id: `m${index.toString(36).padStart(25, "0")}`,
      createAt: 100 + index,
    }));
    let stored = rows.slice(0, 60);
    native.readChannelWindow.mockImplementation(async (query) => {
      if (query.kind === "latest")
        return end(...stored.slice(-query.limit).reverse());
      if (query.kind !== "around") throw Error("Unexpected anchor query");
      expect(query.postId).toBe(rows[anchor].id);
      expect(1 + query.newer + query.older).toBeLessThanOrEqual(200);
      const next = stored[anchor + query.newer + 1];
      return {
        ...end(
          ...stored
            .slice(Math.max(0, anchor - query.older), anchor + query.newer + 1)
            .reverse(),
        ),
        newer: next ? { kind: "more", postId: next.id } : { kind: "end" },
      };
    });
    const view = open(native, { online: false });
    await waitFor(() =>
      expect(view.result.current.page?.posts).toHaveLength(60),
    );
    view.result.current.viewport.current = viewport([rows[anchor].id]);
    native.readChannelWindow.mockClear();
    for (const available of [120, 176, 176, 201, 202]) {
      stored = rows.slice(0, available);
      await act(async () => native.notify(channelId));
      const mounted = rows.slice(0, Math.min(available, 200)).reverse();
      expect(view.result.current.page?.posts.map(({ id }) => id)).toEqual(
        mounted.map(({ id }) => id),
      );
      expect(view.result.current.page?.newer.kind).toBe(
        available > mounted.length ? "more" : "end",
      );
    }
    expect(native.readChannelWindow).toHaveBeenCalledTimes(5);
    expect(native.refreshChannelHistory).not.toHaveBeenCalled();
  },
);

test("an edge of an older slice retains the next visible surviving post; losing every row requires explicit navigation", async () => {
  const native = account();
  const before = page(root, old),
    kept = page(old);
  native.readChannelWindow.mockResolvedValue(before);
  const view = open(native, { online: false });
  await waitFor(() => expect(view.result.current.page).toBe(before));
  view.result.current.viewport.current = viewport([root.id, old.id], true);
  native.readChannelWindow.mockResolvedValueOnce(null).mockResolvedValue(kept);
  await act(async () => native.notify(channelId));
  expect(view.result.current.page).toBe(kept);
  view.rerender({ online: true });
  expect(view.result.current.page).toBe(kept);
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
  view.rerender({ online: false });
  expect(
    native.readChannelWindow.mock.calls
      .filter(([q]) => q.kind === "around")
      .slice(-2)
      .map(([q]) => q.kind === "around" && q.postId),
  ).toEqual([root.id, old.id]);
  view.result.current.viewport.current = viewport([old.id]);
  native.readChannelWindow.mockResolvedValue(null);
  await act(async () => native.notify(channelId));
  expect(view.result.current.status).toBe("positionLost");
  expect(view.result.current.page).toBeNull();
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
  const latest = end(newer);
  native.readChannelWindow.mockResolvedValue(latest);
  await act(async () => view.result.current.showLatest());
  expect(view.result.current.page).toBe(latest);
  expect(native.readChannelWindow.mock.calls.at(-1)?.[0].kind).toBe("latest");
});

test("a scroll while SQLite is reading picks the new visible anchor and ignores an old session error after navigation", async () => {
  const native = account();
  const original = end(root, old),
    next = page(old);
  native.readChannelWindow.mockResolvedValue(original);
  const view = open(native);
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  const slow = deferred<LocalChannelWindow>();
  view.result.current.viewport.current = viewport([root.id]);
  native.readChannelWindow
    .mockImplementationOnce(() => slow.promise)
    .mockResolvedValue(next);
  act(() => native.notify(channelId));
  view.result.current.viewport.current = viewport([old.id]);
  await act(async () => slow.resolve(original));
  expect(view.result.current.page).toBe(next);
  expect(
    native.readChannelWindow.mock.calls
      .filter(([q]) => q.kind === "around")
      .at(-1)?.[0],
  ).toMatchObject({
    kind: "around",
    postId: old.id,
  });
  const late = deferred<LocalChannelWindow>();
  native.readChannelWindow.mockImplementationOnce(() => late.promise);
  act(() => native.notify(channelId));
  view.rerender({ channelId: newer.channelId.replaceAll("c", "z") });
  await act(async () => late.reject("session_unavailable"));
  expect(view.ended).not.toHaveBeenCalled();
  const calls = native.readChannelWindow.mock.calls.length;
  view.unmount();
  native.notify(channelId);
  expect(native.readChannelWindow).toHaveBeenCalledTimes(calls);
});

test("retrying an unavailable local store keeps the same reading position and uses only SQLite", async () => {
  const native = account();
  const original = end(root);
  native.readChannelWindow.mockResolvedValue(original);
  const view = open(native, { online: false });
  await waitFor(() => expect(view.result.current.page).toBe(original));
  view.result.current.viewport.current = viewport([root.id]);
  native.readChannelWindow.mockRejectedValueOnce("history_storage_unavailable");
  await act(async () => native.notify(channelId));
  expect(view.result.current.notice).toBe("storage");
  expect(view.result.current.page).toBe(original);
  await act(async () => view.result.current.retry());
  expect(view.result.current.notice).toBeNull();
  expect(native.readChannelWindow.mock.calls.at(-1)?.[0]).toMatchObject({
    kind: "around",
    postId: root.id,
  });
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
});

function retained(
  previous: LocalChannelWindow,
  anchors = previous.posts.slice(0, 1),
): TimelineRequest {
  return {
    kind: "return",
    requestId: 1,
    rid: 1,
    teamId,
    collapsedThreads: true,
    window: {
      page: previous,
      place: {
        atBottom: !anchors.length,
        top: 132,
        anchors: anchors.map(({ id }) => ({ id, offset: 12, published: true })),
      },
    },
  };
}

test.each([
  "local",
  "remote",
  "denied",
  "scrolled",
  "scrolled within outgoing",
  "covered",
  "local denial",
  "network",
  "network after scroll",
  "network with cutoff",
  "cutoff before network",
  "reaction",
] as const)(
  "a warm channel end races the background commit against a %s result",
  async (winner) => {
    const native = account();
    const response =
      deferred<Awaited<ReturnType<TimelineAccount["refreshChannelHistory"]>>>();
    const saved = deferred<LocalChannelWindow>();
    const latest = (...posts: LocalPost[]) => ({
      ...page(...posts),
      newer: { kind: "end" as const },
      firstInaccessiblePostTime: 0,
    });
    const previous = latest(root);
    const updated = latest(newer, root);
    const fresh = latest(
      { ...newer, message: "server edit", updateAt: 200 },
      root,
    );
    native.refreshChannelHistory.mockReturnValueOnce(response.promise);
    native.readChannelWindow
      .mockReturnValueOnce(saved.promise)
      .mockResolvedValue(fresh);
    const view = open(native, { request: retained(previous, []) });
    expect(view.result.current.page).toBe(previous);
    expect(native.refreshChannelHistory).toHaveBeenCalledOnce();
    expect(native.readChannelWindow).toHaveBeenCalledOnce();
    const pane = viewport([root.id], true);
    view.result.current.viewport.current = pane;
    if (winner.startsWith("scrolled") || winner === "covered") {
      pane.scrollTop = 80;
      if (winner === "scrolled within outgoing") {
        pane.scrollTop = 294;
        const row = pane.querySelector("article");
        if (!row) throw Error("Missing outgoing row");
        row.dataset.outgoing = "sending";
        row.getBoundingClientRect = () => new DOMRect(0, -300, 100, 406);
      }
      if (winner === "covered") {
        view.result.current.viewport.current =
          document.createElement("section");
      }
      await act(async () => saved.resolve(updated));
      expect(view.result.current.page).toBe(previous);
      return;
    }
    if (
      winner === "network with cutoff" ||
      winner === "cutoff before network"
    ) {
      if (winner === "network with cutoff")
        await act(async () => response.reject(denied(503)));
      await act(async () =>
        saved.resolve({ ...latest(), firstInaccessiblePostTime: 110 }),
      );
      if (winner === "cutoff before network")
        await act(async () => response.reject(denied(503)));
      expect(view.result.current).toMatchObject({
        status: "inaccessible",
        firstInaccessiblePostTime: 110,
        canRetry: false,
        page: null,
      });
      return;
    }
    if (winner === "network" || winner === "network after scroll") {
      await act(async () => response.reject(denied(503)));
      if (winner === "network after scroll") pane.scrollTop = 80;
      await act(async () => saved.resolve(updated));
      expect(view.result.current.page).toEqual(
        winner === "network" ? updated : previous,
      );
      expect(view.result.current.notice).toBe("network");
      expect(native.refreshChannelHistory).toHaveBeenCalledOnce();
      if (winner === "network") {
        pane.scrollTop = 294;
        await act(async () => native.notify(channelId));
        expect(native.readChannelWindow.mock.calls.at(-1)?.[0].kind).toBe(
          "latest",
        );
        expect(view.result.current.page?.posts[0].message).toBe("server edit");
      }
      return;
    }
    if (winner === "reaction") {
      const current = new AbortController().signal;
      act(() =>
        native.notifyReaction(current, {
          channelId,
          postId: newer.id,
          observation: "12",
          reactions: [],
        }),
      );
      await act(async () => saved.resolve(updated));
      expect(view.result.current.page?.posts[0].reactionObservation).toBe("12");
      await act(async () => response.resolve({ kind: "applied" }));
      expect(view.result.current.page?.posts[0]).toMatchObject({
        message: "server edit",
        reactionObservation: "12",
      });
      return;
    }
    if (winner === "local denial") {
      await act(async () => saved.reject(denied(403)));
      expect(view.result.current.page).toBeNull();
      await act(async () => response.resolve({ kind: "applied" }));
      expect(view.result.current.page).toBeNull();
      return;
    }
    if (winner === "local") {
      await act(async () => saved.resolve(updated));
      expect(view.result.current.page).toEqual(updated);
    }
    await act(async () => {
      if (winner === "denied") response.reject(denied(403));
      else response.resolve({ kind: "applied" });
    });
    const expected = winner === "denied" ? null : fresh;
    expect(view.result.current.page).toEqual(expected);
    expect(native.readChannelWindow.mock.calls[0][1]?.signal?.aborted).toBe(
      true,
    );
    await act(async () => saved.resolve(updated));
    expect(view.result.current.page).toEqual(expected);
  },
);

function trackResize() {
  let resized!: () => void;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  return () => resized();
}

test.each([
  [true, "far"],
  [false, "far"],
  [true, "near"],
  [true, "cutoff"],
] as const)(
  "a covered return checks anchors and keeps entering reactions after reveal (active: %s, %s)",
  async (visible, scenario) => {
    const cleared = scenario === "cutoff";
    const native = account();
    const response =
      deferred<Awaited<ReturnType<TimelineAccount["refreshChannelHistory"]>>>();
    const saved = deferred<LocalChannelWindow>();
    const entering = deferred<LocalChannelWindow>();
    const previous = { ...end(root), firstInaccessiblePostTime: 0 };
    native.refreshChannelHistory.mockReturnValueOnce(response.promise);
    native.readChannelWindow
      .mockReturnValueOnce(saved.promise)
      .mockReturnValueOnce(entering.promise);
    const resized = trackResize();
    try {
      const view = open(native, { request: retained(previous, []), visible });
      const pane = viewport([root.id], true);
      view.result.current.viewport.current = pane;
      pane.scrollTop = scenario === "near" ? 294 : 80;
      let height = 0;
      Object.defineProperty(pane, "clientHeight", { get: () => height });
      await act(async () => response.resolve({ kind: "applied" }));
      expect(native.readChannelWindow).toHaveBeenCalledOnce();
      expect(view.result.current.page).toBe(previous);
      if (cleared) {
        act(() =>
          view.result.current.restrictHistory({
            kind: "cutoff",
            time: root.createAt,
          }),
        );
        expect(view.result.current.page).toBeNull();
      }
      await act(async () => {
        height = 100;
        resized();
      });
      expect(native.readChannelWindow.mock.calls[1][0]).toMatchObject(
        cleared
          ? { kind: "latest" }
          : {
              kind: "around",
              postId: root.id,
            },
      );
      act(() =>
        native.notifyReaction(new AbortController().signal, {
          channelId,
          postId: newer.id,
          observation: "12",
          reactions: [],
        }),
      );
      await act(async () =>
        entering.resolve({
          ...end(
            {
              ...newer,
              createAt: 200,
              updateAt: 200,
              reactions: [],
              reactionObservation: "10",
            },
            root,
          ),
          firstInaccessiblePostTime: 0,
        }),
      );
      expect(view.result.current.page?.posts[0].reactionObservation).toBe("12");
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

test.each(["success", "storage"])(
  "a covered return retains its bookmark across a visible saved event and recount (%s)",
  async (outcome) => {
    const native = account();
    const response =
      deferred<Awaited<ReturnType<TimelineAccount["refreshChannelHistory"]>>>();
    const recount =
      deferred<Awaited<ReturnType<TimelineAccount["refreshChannelHistory"]>>>();
    const previous = { ...end(root, old), firstInaccessiblePostTime: 0 };
    const saved = {
      ...end(root, { ...newer, type: "system_displayname_change" }),
      firstInaccessiblePostTime: 0,
    };
    native.refreshChannelHistory
      .mockReturnValueOnce(response.promise)
      .mockReturnValueOnce(recount.promise);
    native.readChannelWindow
      .mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValue(saved);
    const view = open(native, { request: retained(previous, []) });
    const pane = viewport([root.id], true);
    pane.scrollTop = 294;
    view.result.current.viewport.current = pane;
    await act(async () => response.resolve({ kind: "applied" }));
    expect(view.result.current.status).toBe("ready");
    expect(view.result.current.page?.posts).toEqual(saved.posts);
    const resized = trackResize();
    const projection = deferred<LocalChannelWindow>();
    try {
      if (outcome === "storage") {
        native.readChannelWindow.mockReturnValueOnce(projection.promise);
        act(() => native.notify(channelId));
        expect(native.readChannelWindow.mock.calls.at(-1)?.[0]).toMatchObject({
          kind: "around",
          postId: root.id,
        });
      }
      let height = 0;
      Object.defineProperty(pane, "clientHeight", { get: () => height });
      if (outcome === "storage") {
        await act(async () => recount.reject("history_storage_unavailable"));
        expect(view.result.current.notice).toBe("storage");
        await act(async () => projection.resolve(saved));
      } else {
        native.refreshChannelHistory.mock.calls[1][2]?.(newer.id);
        await act(async () => recount.resolve({ kind: "applied" }));
      }
      const reads = native.readChannelWindow.mock.calls.length;
      await act(async () => {
        height = 100;
        resized();
      });
      expect(native.readChannelWindow.mock.calls[reads]?.[0]).toMatchObject({
        kind: "around",
        postId: root.id,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

test.each([true, false])(
  "a warm recount cannot replace a different reading anchor (covered: %s)",
  async (covered) => {
    const native = account();
    const response =
      deferred<Awaited<ReturnType<TimelineAccount["refreshChannelHistory"]>>>();
    const recount =
      deferred<Awaited<ReturnType<TimelineAccount["refreshChannelHistory"]>>>();
    const saved = deferred<LocalChannelWindow>();
    const previous = { ...end(root, old), firstInaccessiblePostTime: 0 };
    native.refreshChannelHistory
      .mockReturnValueOnce(response.promise)
      .mockReturnValueOnce(recount.promise);
    native.readChannelWindow
      .mockReturnValueOnce(new Promise(() => {}))
      .mockReturnValueOnce(saved.promise)
      .mockResolvedValue(previous);
    const view = open(native, { request: retained(previous, []) });
    view.result.current.viewport.current = viewport([root.id]);
    await act(async () => response.resolve({ kind: "applied" }));
    expect(native.readChannelWindow.mock.calls[1][0]).toMatchObject({
      kind: "around",
      postId: root.id,
    });
    view.result.current.viewport.current = covered
      ? document.createElement("section")
      : viewport([old.id]);
    await act(async () =>
      saved.resolve({
        ...end(root, { ...newer, type: "system_displayname_change" }),
        firstInaccessiblePostTime: 0,
      }),
    );
    expect(view.result.current.page).toBe(previous);
    view.result.current.viewport.current = viewport([old.id]);
    native.refreshChannelHistory.mock.calls[1][2]?.(newer.id);
    await act(async () => recount.resolve({ kind: "applied" }));
    expect(native.readChannelWindow.mock.calls.at(-1)?.[0]).toMatchObject({
      kind: "around",
      postId: old.id,
    });
    expect(view.result.current.page?.posts).toContain(old);
  },
);

test.each([false, true])(
  "a warm cutoff allows newer saved posts unless access changes during the read (%s)",
  async (changed) => {
    const native = account();
    const previous = { ...end(root), firstInaccessiblePostTime: 50 };
    const permitted = { ...newer, createAt: 200, updateAt: 200 };
    const restricted = { ...old, createAt: 50, updateAt: 50 };
    const saved = deferred<LocalChannelWindow>();
    native.refreshChannelHistory.mockReturnValueOnce(new Promise(() => {}));
    native.readChannelWindow.mockReturnValueOnce(saved.promise);
    const view = open(native, { request: retained(previous, []) });
    view.result.current.viewport.current = viewport([root.id], true);
    if (changed)
      act(() =>
        view.result.current.restrictHistory({ kind: "cutoff", time: 75 }),
      );
    await act(async () =>
      saved.resolve({
        ...end(permitted, root, restricted),
        firstInaccessiblePostTime: 0,
      }),
    );
    expect(view.result.current.page?.posts).toEqual(
      changed ? [root] : [permitted, root],
    );
    expect(view.result.current.firstInaccessiblePostTime).toBe(
      changed ? 75 : 50,
    );
    expect(native.refreshChannelHistory).toHaveBeenCalledOnce();
  },
);

test("returns the same local rows before either refresh finishes and updates around the saved post", async () => {
  const native = account();
  const response =
    deferred<Awaited<ReturnType<TimelineAccount["refreshChannelHistory"]>>>();
  const saved = deferred<LocalChannelWindow>();
  const previous = page(root, old);
  native.refreshChannelHistory.mockReturnValueOnce(response.promise);
  native.readChannelWindow.mockReturnValueOnce(saved.promise);
  const view = open(native, { request: retained(previous) });
  expect(view.result.current.page).toBe(previous);
  expect(native.readChannelWindow).not.toHaveBeenCalled();
  await act(async () => response.resolve({ kind: "applied" }));
  expect(native.readChannelWindow.mock.calls).toEqual([
    [
      {
        kind: "around",
        channelId,
        collapsedThreads: true,
        postId: root.id,
        newer: 30,
        older: 30,
      },
      { signal: expect.any(AbortSignal) },
    ],
  ]);
  expect(view.result.current.page).toBe(previous);
  const edited = { ...root, message: "new text", updateAt: 200 };
  await act(async () => saved.resolve(page(newer, edited)));
  expect(view.result.current).toMatchObject({
    status: "ready",
    page: page(newer, edited),
  });
});

test.each([0, 5])(
  "offline resume uses the current local window and refreshes the same place on reconnect (cutoff %i)",
  async (firstInaccessiblePostTime) => {
    const native = account();
    const current = {
      ...page(root),
      newer: { kind: "end" } as const,
      firstInaccessiblePostTime,
    };
    native.readChannelWindow.mockResolvedValue(current);
    const request = retained(current, []);
    const view = open(native, { request, online: false });
    expect(view.result.current.page).toBe(current);
    await waitFor(() => expect(view.result.current.status).toBe("offline"));
    expect(native.refreshChannelHistory).not.toHaveBeenCalled();
    view.rerender({ request, online: true });
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    expect(native.refreshChannelHistory).toHaveBeenCalledOnce();
    expect(
      native.readChannelWindow.mock.calls.map(([query]) => query.kind),
    ).toEqual(["latest", "latest"]);
  },
);

test("a refused return cannot expose cached rows after a late response or a scope change", async () => {
  const native = account();
  const history =
    deferred<Awaited<ReturnType<TimelineAccount["refreshChannelHistory"]>>>();
  native.refreshChannelHistory.mockReturnValueOnce(history.promise);
  const previous = page(root);
  const request = retained(previous);
  const view = open(native, { request });
  expect(view.result.current.page).toBe(previous);
  view.rerender({ request, account: account(2) });
  expect(view.result.current).toMatchObject({
    status: "unavailable",
    page: null,
  });
  await act(async () => history.resolve({ kind: "applied" }));
  expect(native.readChannelWindow).not.toHaveBeenCalled();
  expect(view.result.current.page).toBeNull();

  view.rerender({ request, collapsed: false });
  expect(view.result.current).toMatchObject({
    status: "unavailable",
    page: null,
  });
  native.refreshChannelHistory.mockRejectedValueOnce(denied(403));
  view.rerender({ request });
  await waitFor(() => expect(view.result.current.status).toBe("forbidden"));
  expect(view.result.current.page).toBeNull();
  expect(native.readChannelWindow).not.toHaveBeenCalled();
});

test("removes newly inaccessible posts before the delayed storage result and keeps them out of it", async () => {
  const native = account();
  const local = deferred<LocalChannelWindow>();
  const previous = page({ ...newer, createAt: 200 }, root);
  native.refreshChannelHistory.mockResolvedValueOnce({
    kind: "applied",
    firstInaccessiblePostTime: root.createAt,
  });
  native.readChannelWindow.mockReturnValueOnce(local.promise);
  const view = open(native, { request: retained(previous) });
  expect(view.result.current.page).toBe(previous);
  await waitFor(() =>
    expect(view.result.current.page?.posts).toEqual([previous.posts[0]]),
  );
  await act(async () => local.resolve(previous));
  expect(view.result.current).toMatchObject({
    status: "ready",
    firstInaccessiblePostTime: root.createAt,
    page: { posts: [previous.posts[0]] },
  });
});

test("an already refused channel cannot reappear from SQLite before a signed read", async () => {
  const native = account();
  const proof =
    deferred<Awaited<ReturnType<TimelineAccount["refreshChannelHistory"]>>>();
  native.refreshChannelHistory.mockReturnValueOnce(proof.promise);
  native.readChannelWindow.mockResolvedValue(page(root));
  const access = { revoked: true, cutoff: 0 };
  const view = open(native, { online: false, access });
  expect(view.result.current).toMatchObject({
    page: null,
    status: "offline",
    notice: "forbidden",
  });
  act(() => native.notify(channelId));
  expect(native.readChannelWindow).not.toHaveBeenCalled();
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
  view.rerender({ online: true, access });
  expect(view.result.current.page).toBeNull();
  expect(native.readChannelWindow).not.toHaveBeenCalled();
  await act(async () => proof.resolve({ kind: "applied" }));
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  expect(view.result.current.page?.posts).toEqual([root]);
  expect(view.result.current.notice).toBeNull();
});

test("an addressed arrival in the same channel takes priority over its parked reader", async () => {
  const native = account();
  const warmRead =
    deferred<Awaited<ReturnType<TimelineAccount["refreshChannelHistory"]>>>();
  native.refreshChannelHistory.mockReturnValueOnce(warmRead.promise);
  native.readChannelWindow.mockResolvedValue(page(newer));
  const view = open(native, { request: retained(page(root)) });
  expect(view.result.current.page?.posts).toEqual([root]);
  view.rerender({ request: focus(newer, 2) });
  await waitFor(() =>
    expect(view.result.current.focus).toMatchObject({
      anchorId: newer.id,
      requestId: 2,
    }),
  );
  await act(async () => warmRead.resolve({ kind: "applied" }));
  expect(view.result.current.page?.posts).toEqual([newer]);
  expect(native.readChannelWindow.mock.calls.map(([query]) => query)).toEqual([
    {
      kind: "around",
      channelId,
      collapsedThreads: true,
      postId: newer.id,
      newer: 30,
      older: 30,
    },
  ]);
});

test("a superseded refresh cannot restore a previously refused channel from SQLite", async () => {
  const native = account();
  native.refreshChannelHistory.mockResolvedValueOnce({ kind: "superseded" });
  native.readChannelWindow.mockResolvedValue(page(root));
  const view = open(native, { access: { revoked: true, cutoff: 0 } });
  await act(async () => {});
  expect(native.refreshChannelHistory).toHaveBeenCalledOnce();
  expect(native.readChannelWindow).not.toHaveBeenCalled();
  expect(view.result.current).toMatchObject({
    status: "superseded",
    notice: "forbidden",
    page: null,
    canRetry: true,
  });
  native.refreshChannelHistory.mockResolvedValueOnce({ kind: "applied" });
  await act(async () => view.result.current.retry());
  expect(native.readChannelWindow).toHaveBeenCalledOnce();
  expect(view.result.current).toMatchObject({
    status: "ready",
    page: page(root),
  });
});

test.each([1, 2])(
  "switching accounts with the same channel ID replaces the viewport and aborts an unread jump (rid %i)",
  async (rid) => {
    const first = account();
    const next = account(rid);
    first.readChannelWindow.mockResolvedValue(page(old));
    next.readChannelWindow.mockResolvedValue(page(root));
    const view = open(first);
    await waitFor(() => expect(view.result.current.page?.posts).toEqual([old]));
    const viewport = view.result.current.viewport;
    const localWindow = deferred<LocalChannelWindow | null>();
    first.readChannelWindow.mockReturnValueOnce(localWindow.promise);
    const jump = view.result.current.loadUnread([newer.id]);

    view.rerender({ account: next });
    await waitFor(() =>
      expect(view.result.current.page?.posts).toEqual([root]),
    );
    expect(view.result.current.viewport).not.toBe(viewport);
    await act(async () => {
      localWindow.resolve(page(newer));
      await expect(jump).resolves.toBe(false);
    });
    expect(view.result.current.page?.posts).toEqual([root]);
    expect(next.readChannelWindow).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: "aroundFirst" }),
    );
  },
);

test.each(["unread", "surviving", "latest"] as const)(
  "a %s jump rechecks access after the quote read before leaving the focused page",
  async (kind) => {
    const native = account();
    const current = page(root);
    native.readChannelWindow.mockResolvedValue(current);
    const channel = open(native, { request: focus(), online: false });
    await waitFor(() => expect(channel.result.current.page).toBe(current));
    const candidate = {
      ...newer,
      cards: [
        {
          fields: [],
          linkPreview: {
            kind: "permalink" as const,
            postId: root.id,
            channelId,
            channelName: "General",
            team: teamId,
            channelType: "O",
          },
        },
      ],
    };
    const destination =
      kind === "latest" ? end(candidate) : page(candidate, old);
    native.readChannelWindow.mockResolvedValueOnce(destination);
    const held = deferred<void>();
    native.prepareOpeningPosts.mockImplementation(async (rows: LocalPost[]) => {
      await held.promise;
      return rows;
    });
    const jump =
      kind === "latest"
        ? channel.result.current.loadLatest(new AbortController().signal)
        : channel.result.current.loadUnread(
            kind === "surviving" ? [candidate.id, old.id] : [candidate.id],
          );
    await waitFor(() =>
      expect(native.prepareOpeningPosts).toHaveBeenCalledOnce(),
    );
    act(() =>
      channel.result.current.restrictHistory({
        kind: "unavailable",
        postId: candidate.id,
      }),
    );
    await act(async () => {
      held.resolve();
      await expect(jump).resolves.toBe(
        kind === "latest" ? null : kind === "surviving",
      );
    });
    if (kind === "surviving") {
      expect(channel.result.current.page?.posts).toEqual([old]);
      expect(channel.result.current.focus).toBeNull();
    } else {
      expect(channel.result.current.page).toBe(current);
      expect(channel.result.current.focus?.anchorId).toBe(root.id);
    }
  },
);

test("opening an unread destination reads one local window and leaves the current page on a miss", async () => {
  const native = account();
  const current = page(old);
  native.readChannelWindow.mockResolvedValue(current);
  const view = open(native);
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  native.readChannelWindow.mockClear();
  native.refreshChannelHistory.mockClear();
  await expect(view.result.current.loadUnread([])).resolves.toBe(false);
  expect(native.readChannelWindow).not.toHaveBeenCalled();
  native.readChannelWindow.mockResolvedValueOnce(null);
  await act(async () => {
    await expect(view.result.current.loadUnread([newer.id])).resolves.toBe(
      false,
    );
  });
  expect(view.result.current.page).toBe(current);
  expect(native.readChannelWindow).toHaveBeenCalledExactlyOnceWith(
    {
      kind: "aroundFirst",
      channelId,
      collapsedThreads: true,
      candidates: [newer.id],
      newer: 30,
      older: 30,
    },
    { signal: expect.any(AbortSignal) },
  );
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
});

test("the mounted timeline shows a restored signed body without reopening the channel", async () => {
  const native = account();
  const original = end(root, old);
  native.readChannelWindow.mockResolvedValue(original);
  const view = open(native);
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  view.result.current.viewport.current = viewport([old.id], true);
  native.readChannelWindow.mockResolvedValue(end(old));
  await act(async () =>
    view.result.current.restrictHistory({
      kind: "unavailable",
      postId: root.id,
    }),
  );
  expect(view.result.current.page?.posts).toEqual([old]);
  const restored = {
    ...root,
    message: "Server restored this version",
    updateAt: 200,
  };
  native.readChannelWindow.mockResolvedValue(end(restored, old));
  await act(async () =>
    native.notify(channelId, undefined, [{ kind: "save", ...restored }]),
  );
  expect(view.result.current.page?.posts).toEqual([restored, old]);
});

test("opens at the first stored foreign post and freezes the old visit across membership refreshes", async () => {
  const native = account();
  const me = "m".repeat(26);
  const local = page(
    { ...newer, createAt: 130 },
    { ...root, createAt: 110 },
    { ...reply, userId: me, createAt: 105 },
    { ...old, createAt: 100 },
  );
  native.readChannelWindow.mockResolvedValue(local);
  const initial = { userId: me, lastViewedAt: 100 };
  const view = open(native, { visit: initial, online: false });
  await waitFor(() => expect(view.result.current.status).toBe("offline"));
  expect(view.result.current.initialUnreadId).toBe(root.id);
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
  view.rerender({ visit: { userId: me, lastViewedAt: 140 }, online: true });
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  expect(native.refreshChannelHistory.mock.calls[0][0].kind).toBe("unread");
  expect(
    native.readChannelWindow.mock.calls.every(
      ([request]) => request.kind === "unread" && request.lastViewedAt === 100,
    ),
  ).toBe(true);
  expect(view.result.current.initialUnreadId).toBe(root.id);
});

test.each([false, true])(
  "a saved channel stays visible until fresh posts commit (new peer: %s)",
  async (newPeer) => {
    const native = account();
    const saved = end({ ...old, createAt: 100 });
    const first = { ...newer, createAt: 101 };
    const signed = deferred<{ kind: "applied" }>();
    let committed = false;
    native.refreshChannelHistory.mockImplementation(async () => {
      const result = await signed.promise;
      committed = true;
      return result;
    });
    native.readChannelWindow.mockImplementation(async (query) => {
      if (query.kind === "latest") return saved;
      if (query.kind === "unread")
        return committed && newPeer ? end(first, ...saved.posts) : null;
      throw Error("Unexpected read");
    });
    const view = open(native, {
      visit: { userId: "me", lastViewedAt: 100 },
      online: true,
    });
    await waitFor(() =>
      expect(native.refreshChannelHistory).toHaveBeenCalledOnce(),
    );
    expect(view.result.current.page?.posts).toEqual(saved.posts);
    expect(view.result.current.initialUnreadId).toBeNull();
    await act(async () => signed.resolve({ kind: "applied" }));
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    expect(view.result.current.page?.posts).toEqual(
      newPeer ? [first, ...saved.posts] : saved.posts,
    );
    expect(view.result.current.initialUnreadId).toBe(newPeer ? first.id : null);
  },
);

function visitedWindows(
  combined: LocalChannelWindow,
  windows: { latest?: LocalChannelWindow; unread?: LocalChannelWindow | null },
): TimelineAccount["readChannelWindow"] {
  const { posts, gapsBefore } = combined;
  return async (query) => {
    if (query.kind === "latest" && windows.latest) return windows.latest;
    if (query.kind === "unread" && windows.unread !== undefined)
      return windows.unread;
    if (query.kind === "aroundFirst") {
      const matching = posts.filter((p) => query.candidates.includes(p.id));
      const match = query.newestFirst ? matching[0] : matching.at(-1);
      return match ? end(match) : null;
    }
    if (query.kind === "around" && query.visitedPosts) {
      const index = posts.findIndex((p) => p.id === query.postId);
      if (index < 0) return null;
      const slice = posts.slice(
        Math.max(0, index - query.newer),
        index + query.older + 1,
      );
      return {
        ...end(...slice),
        gapsBefore: gapsBefore?.filter((id) => slice.some((p) => p.id === id)),
      };
    }
    throw Error("Unexpected channel window query");
  };
}

test("the opening refresh retains the cached block shown before the request returns", async () => {
  const native = account();
  const cached = end({ ...root, createAt: 20 }, { ...old, createAt: 10 });
  const recent = end(
    { ...newer, createAt: 40 },
    { ...post("x"), createAt: 30 },
  );
  const combined = {
    ...end(...recent.posts, ...cached.posts),
    gapsBefore: [recent.posts[1].id],
  };
  const loading = deferred<{ kind: "applied" }>();
  native.refreshChannelHistory.mockReturnValue(loading.promise);
  native.readChannelWindow.mockResolvedValue(cached);
  const view = open(native);
  await waitFor(() => expect(view.result.current.status).toBe("refreshing"));
  expect(view.result.current.page?.posts).toEqual(cached.posts);
  native.readChannelWindow.mockImplementation(
    visitedWindows(combined, { latest: recent }),
  );
  await act(async () => loading.resolve({ kind: "applied" }));
  expect(view.result.current.status).toBe("ready");
  expect(view.result.current.page).toEqual(combined);
});

test("deleting the unread anchor during opening keeps the surviving older block", async () => {
  const native = account();
  const older = { ...old, createAt: 10 };
  const unread = { ...root, createAt: 40 };
  const cached = { ...end(unread, older), gapsBefore: [unread.id] };
  const loading = deferred<{ kind: "applied" }>();
  native.refreshChannelHistory.mockReturnValue(loading.promise);
  native.readChannelWindow.mockResolvedValue(cached);
  const view = open(native, { visit: { userId: "me", lastViewedAt: 20 } });
  await waitFor(() => expect(view.result.current.status).toBe("refreshing"));
  expect(view.result.current.page?.posts).toEqual([unread, older]);
  expect(view.result.current.initialUnreadId).toBe(unread.id);
  native.readChannelWindow.mockImplementation(
    visitedWindows(end(older), { unread: null, latest: end() }),
  );
  await act(async () => loading.resolve({ kind: "applied" }));
  expect(view.result.current.status).toBe("ready");
  expect(view.result.current.page?.posts).toEqual([older]);
  expect(view.result.current.initialUnreadId).toBeNull();
});

test("an anchored unread notification retains the visited row outside the refreshed quota", async () => {
  const native = account();
  const values = (first: number, last: number) =>
    Array.from({ length: first - last + 1 }, (_, i) => ({
      ...root,
      id: (first - i).toString(36).padStart(26, "0"),
      createAt: first - i,
    }));
  const upper = values(110, 101);
  const old = values(80, 51);
  const arrived = values(81, 81);
  const combined = {
    ...end(...upper, ...arrived, ...old),
    gapsBefore: [upper[9].id],
  };
  const initial = { ...end(...upper, ...old), gapsBefore: combined.gapsBefore };
  native.readChannelWindow.mockResolvedValue(initial);
  const view = open(native, {
    visit: { userId: "me", lastViewedAt: 100 },
    online: false,
  });
  await waitFor(() => expect(view.result.current.status).toBe("offline"));
  view.result.current.viewport.current = viewport([upper[9].id]);
  native.readChannelWindow.mockImplementation(
    visitedWindows(combined, {
      unread: {
        ...combined,
        posts: combined.posts.slice(0, -1),
        older: { kind: "more", postId: old[29].id },
      },
    }),
  );
  await act(async () => native.notify(channelId));
  expect(view.result.current.page).toEqual(combined);
  expect(view.result.current.initialUnreadId).toBe(upper[9].id);
});

test("the live end keeps a full initial unread window when a newer block arrives", async () => {
  const native = account();
  const posts = Array.from({ length: 91 }, (_, i) => ({
    ...root,
    id: i.toString(36).padStart(26, "0"),
    createAt: 200 - i,
  }));
  const initial = posts.slice(60);
  const oldGap = initial[14].id;
  const newGap = posts[59].id;
  const entry = { ...end(...initial), gapsBefore: [oldGap] };
  native.readChannelWindow.mockResolvedValue(entry);
  const view = open(native, {
    visit: { userId: "me", lastViewedAt: 100 },
    online: false,
  });
  await waitFor(() => expect(view.result.current.status).toBe("offline"));
  expect(view.result.current.initialUnreadId).toBe(initial.at(-1)?.id);
  view.result.current.viewport.current = viewport([initial[0].id], true);
  native.readChannelWindow.mockImplementation(
    visitedWindows(
      { ...end(...posts), gapsBefore: [newGap, oldGap] },
      {
        latest: end(...posts.slice(0, 60)),
        unread: { ...entry, newer: { kind: "more", postId: newGap } },
      },
    ),
  );
  await act(async () => native.notify(channelId));
  expect(view.result.current.page?.posts).toHaveLength(91);
  expect(view.result.current.page?.posts).toEqual(posts);
  expect(view.result.current.page?.gapsBefore).toEqual([newGap, oldGap]);
  expect(view.result.current.page?.newer.kind).toBe("end");
  expect(view.result.current.initialUnreadId).toBe(initial.at(-1)?.id);
});

test("two live-end updates preserve both blocks after paging away from the unread entry", async () => {
  const native = account();
  const gap = {
    ...page(newer, root),
    gapsBefore: [newer.id],
    newer: { kind: "end" as const },
  };
  const full = {
    ...gap,
    posts: [newer, root, old],
    older: { kind: "end" as const },
  };
  native.readChannelWindow.mockImplementation(async (q) => {
    if (q.kind === "aroundFirst") {
      const rows = full.posts.filter((p) => q.candidates.includes(p.id));
      const match = q.newestFirst ? rows[0] : rows.at(-1);
      return match ? page(match) : null;
    }
    if (q.kind === "unread") return gap;
    if (q.kind === "latest") return { ...full, posts: [newer] };
    if (q.kind === "around" && q.visitedPosts) {
      const index = full.posts.findIndex((p) => p.id === q.postId);
      return {
        ...full,
        posts: full.posts.slice(
          Math.max(0, index - q.newer),
          index + q.older + 1,
        ),
      };
    }
    return { ...full, posts: [root, old], newer: { kind: "unknown" } };
  });
  const view = open(native, {
    visit: { userId: "m".repeat(26), lastViewedAt: 50 },
    online: false,
  });
  await waitFor(() => expect(view.result.current.status).toBe("offline"));
  view.result.current.viewport.current = viewport([root.id]);
  await act(async () => view.result.current.loadEdge("older", old.id));
  expect(view.result.current.page?.posts).toEqual(full.posts);
  view.result.current.viewport.current = viewport([newer.id], true);
  for (let i = 0; i < 2; i++) {
    await act(async () => native.notify(channelId));
    expect(view.result.current.page?.posts).toEqual(full.posts);
    expect(view.result.current.page?.gapsBefore).toEqual([newer.id]);
  }
});

test("two live-end updates preserve an unread entry expanded by a disjoint newest page", async () => {
  const native = account();
  const prior = { ...page(root, old), newer: { kind: "end" as const } };
  const current = { ...page(newer), newer: { kind: "end" as const } };
  const both = {
    ...page(newer, root, old),
    newer: { kind: "end" as const },
    gapsBefore: [newer.id],
  };
  native.readChannelWindow.mockImplementation(async (q) => {
    if (q.kind === "unread") return prior;
    if (q.kind === "latest") return current;
    return both;
  });
  const view = open(native, {
    visit: { userId: "m".repeat(26), lastViewedAt: 50 },
    online: false,
  });
  await waitFor(() => expect(view.result.current.status).toBe("offline"));
  expect(view.result.current.page?.posts).toEqual(prior.posts);
  view.result.current.viewport.current = viewport([root.id], true);
  for (let i = 0; i < 2; i++) {
    await act(async () => native.notify(channelId));
    expect(view.result.current.page?.posts).toEqual(both.posts);
  }
});

test("an unavailable row moves the visit gap to the next visible row in its block", async () => {
  const local = { ...page(newer, root, old), gapsBefore: [root.id] };
  const native = account();
  native.readChannelWindow.mockResolvedValue(local);
  const view = open(native, {
    online: false,
    visit: { userId: "me", lastViewedAt: 0 },
  });
  await waitFor(() => expect(view.result.current.page?.posts).toHaveLength(3));
  act(() =>
    view.result.current.restrictHistory({
      kind: "unavailable",
      postId: root.id,
    }),
  );
  expect(view.result.current.page?.gapsBefore).toEqual([newer.id]);
  act(() =>
    view.result.current.restrictHistory({
      kind: "unavailable",
      postId: old.id,
    }),
  );
  expect(view.result.current.page?.gapsBefore).toEqual([]);
});

function catchUpHistory(length: number) {
  const native = account();
  const posts = Array.from({ length }, (_, index) => ({
    ...root,
    id: index.toString(36).padStart(26, "0"),
    message: `Post ${index}`,
  }));
  let saved = 2;
  const window = (first: number, last: number): LocalChannelWindow => ({
    ...page(...posts.slice(first, last + 1).reverse()),
    older:
      first === 0
        ? { kind: "end" }
        : { kind: "more", postId: posts[first - 1].id },
    newer:
      last + 1 === length
        ? { kind: "end" }
        : { kind: "more", postId: posts[last + 1].id },
  });
  const held = deferred<void>();
  let hold = false;
  let refuses = false;
  native.readChannelWindow.mockImplementation(async (query) => {
    if (query.kind === "unread") return window(0, 1);
    if (query.kind === "latest")
      return saved === length || query.includeHistorical
        ? window(Math.max(0, saved - query.limit), saved - 1)
        : null;
    if (query.kind === "aroundFirst") {
      const matching = posts
        .slice(0, saved)
        .filter(({ id }) => query.candidates.includes(id));
      const candidate = query.newestFirst ? matching.at(-1) : matching[0];
      const index = candidate && posts.indexOf(candidate);
      return typeof index === "number" ? window(index, index) : null;
    }
    if (query.kind !== "around") return null;
    const index = posts.findIndex(({ id }) => id === query.postId);
    if (index >= saved || index < 0) return null;
    return window(
      Math.max(0, index - query.older),
      Math.min(saved - 1, index + query.newer),
    );
  });
  native.refreshChannelHistory.mockImplementation(async (query, signal) => {
    if (query.kind === "after") {
      if (hold) await held.promise;
      signal?.throwIfAborted();
      if (!refuses) saved = Math.min(saved + 60, length);
      native.notify(channelId, signal);
    }
    return { kind: "applied" };
  });
  return {
    native,
    posts,
    held,
    hold: () => {
      hold = true;
    },
    refuse: (value: boolean) => {
      refuses = value;
    },
    save: (count: number) => {
      saved = count;
    },
    visit: { userId: "me", lastViewedAt: 50 },
    requests: () =>
      native.refreshChannelHistory.mock.calls
        .map(([query]) => query)
        .flatMap((query) => (query.kind === "after" ? [query.postId] : [])),
  };
}

test("prefetches consecutive bounded pages, including equal timestamps, without growing the reading window", async () => {
  const fixture = catchUpHistory(127);
  const { native, posts, visit, requests } = fixture;
  const view = open(native, { visit, visible: true });
  await waitFor(() =>
    expect(requests()).toEqual([posts[1].id, posts[61].id, posts[121].id]),
  );
  expect(view.result.current.page?.posts).toEqual(posts.slice(0, 2).reverse());
  expect(view.result.current.initialUnreadId).toBe(posts[0].id);

  for (const index of [2, 62, 122])
    await act(async () =>
      view.result.current.loadEdge("newer", posts[index].id),
    );
  // Each page remains part of the continuous reading visit when it is revealed.
  expect(view.result.current.page?.posts).toEqual([...posts].reverse());
  expect(requests()).toEqual([posts[1].id, posts[61].id, posts[121].id]);
});

test("joins an in-flight prefetch when scrolling reaches the same edge", async () => {
  const fixture = catchUpHistory(5);
  fixture.hold();
  const { native, posts, visit, requests, held } = fixture;
  const view = open(native, { visit, visible: true });
  await waitFor(() => expect(requests()).toEqual([posts[1].id]));
  const signal = native.refreshChannelHistory.mock.calls.at(-1)?.[1];
  let paging: Promise<void> | undefined;
  act(() => {
    paging = view.result.current.loadEdge("newer", posts[2].id);
  });
  expect(view.result.current.edges.newer?.status).toBe("loading");
  expect(signal?.aborted).toBe(false);
  await act(async () => {
    held.resolve();
    await paging;
  });
  expect(view.result.current.page?.posts).toEqual([...posts].reverse());
  expect(requests()).toEqual([posts[1].id]);
});

test("stops a background cursor that made no progress until foreground paging requests it", async () => {
  const fixture = catchUpHistory(5);
  fixture.refuse(true);
  const { native, posts, visit, requests } = fixture;
  const view = open(native, { visit, visible: true });
  await waitFor(() =>
    expect(
      native.readChannelWindow.mock.calls.some(
        ([query]) => query.kind === "around" && query.postId === posts[1].id,
      ),
    ).toBe(true),
  );
  await act(async () => {});
  expect(requests()).toEqual([posts[1].id]);
  expect(view.result.current.edges.newer).toBeUndefined();
  fixture.refuse(false);
  await act(async () => view.result.current.loadEdge("newer", posts[2].id));
  expect(view.result.current.page?.posts).toEqual([...posts].reverse());
  expect(requests()).toEqual([posts[1].id, posts[1].id]);
});

test.each(["hide", "leave"] as const)(
  "cancels the visible channel's prefetch on %s",
  async (exit) => {
    const fixture = catchUpHistory(70);
    fixture.hold();
    const { native, posts, visit, requests, held } = fixture;
    const view = open(native, { visit, visible: true });
    await waitFor(() => expect(requests()).toEqual([posts[1].id]));
    const signal = native.refreshChannelHistory.mock.calls.at(-1)?.[1];
    if (exit === "hide") view.rerender({ visit, visible: false });
    else view.unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      held.resolve();
    });
    expect(requests()).toEqual([posts[1].id]);
  },
);

test("jumps to the prefetched channel end using only the cache", async () => {
  const { native, posts, visit, requests } = catchUpHistory(127);
  const channel = open(native, { visit, visible: true });
  await waitFor(() => expect(requests()).toHaveLength(3));
  await act(async () => {});
  expect(channel.result.current.page?.posts).toHaveLength(2);
  await act(async () => {
    expect(
      await channel.result.current.loadLatest(new AbortController().signal),
    ).toBe(posts.at(-1)?.id);
  });
  expect(channel.result.current.page?.posts).toEqual(
    posts.slice(-60).reverse(),
  );
  expect(channel.result.current.page?.gapsBefore).toBeUndefined();
  expect(
    native.refreshChannelHistory.mock.calls.map(([query]) => query.kind),
  ).toEqual(["unread", "after", "after", "after"]);
});

test("jumps to the newest saved row offline without claiming the server end", async () => {
  const { native, posts, visit, save } = catchUpHistory(9_000);
  const saved = 8_703;
  save(saved);
  const channel = open(native, { visit, online: false, visible: true });
  await waitFor(() => expect(channel.result.current.savedNewer).toBe(true));
  expect(channel.result.current.savedNewerEdge).toBe(true);
  await act(async () => {
    expect(
      await channel.result.current.loadLatest(new AbortController().signal),
    ).toBe(posts[saved - 1].id);
  });
  expect(channel.result.current.page?.posts).toEqual(
    posts.slice(saved - 60, saved).reverse(),
  );
  expect(channel.result.current.page?.newer).toEqual({
    kind: "more",
    postId: posts[saved].id,
  });
  await waitFor(() => expect(channel.result.current.savedNewer).toBe(false));
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
});

test("the saved jump can reach a newer historical SQLite block while offline without a recent block", async () => {
  const native = account();
  const previous = page(root, old);
  const latest = page(newer);
  const combined = {
    ...latest,
    posts: [newer, root, old],
    gapsBefore: [newer.id],
  };
  const readVisit = visitedWindows(combined, { unread: previous, latest });
  native.readChannelWindow.mockImplementation(async (query) => {
    if (query.kind === "latest" && !query.includeHistorical) return null;
    if (
      query.kind === "around" &&
      !query.visitedPosts &&
      query.postId === root.id
    )
      return { ...previous, posts: [root] };
    if (query.kind === "around" && query.visitedPosts) return combined;
    return readVisit(query);
  });
  const channel = open(native, {
    visit: { userId: "me", lastViewedAt: 50 },
    online: false,
    visible: true,
  });
  await waitFor(() => expect(channel.result.current.savedNewer).toBe(true));
  expect(channel.result.current.savedNewerEdge).toBe(false);
  await act(async () => {
    expect(
      await channel.result.current.loadLatest(new AbortController().signal),
    ).toBe(newer.id);
  });
  expect(channel.result.current.page).toEqual(latest);
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
});

test("losing a paging cursor after a latest jump preserves the linked thread", async () => {
  const native = account();
  const refresh = deferred<void>();
  let removed = false;
  native.readChannelWindow.mockImplementation(async (q) => {
    if (q.kind === "latest") return removed ? end(newer) : end(newer, old);
    if (q.kind === "around" && q.postId === old.id)
      return removed ? null : end(newer, old);
    return page(root);
  });
  const view = open(native, { request: focus(reply) });
  await waitFor(() =>
    expect(view.result.current.focus?.focusedReply).toBe(reply),
  );
  await act(async () => {
    await view.result.current.loadLatest(new AbortController().signal);
  });
  native.refreshChannelHistory.mockImplementationOnce(async () => {
    await refresh.promise;
    return { kind: "applied" };
  });
  let loading: Promise<void> | undefined;
  act(() => {
    loading = view.result.current.loadEdge("older", old.id);
  });
  await waitFor(() =>
    expect(native.refreshChannelHistory.mock.calls.at(-1)?.[0].kind).toBe(
      "before",
    ),
  );
  removed = true;
  await act(async () => {
    native.notify(channelId, undefined, [
      { kind: "remove", channelId, id: old.id },
    ]);
    refresh.resolve();
    await loading;
  });
  expect(view.result.current.status).toBe("positionLost");
  expect(view.result.current.focus?.focusedReply).toBe(reply);
  await act(async () => view.result.current.showLatest());
  expect(view.result.current.page?.posts).toEqual([newer]);
  expect(view.result.current.focus?.focusedReply).toBe(reply);
});

test.each(["storage", "network"] as const)(
  "losing a channel anchor and retrying after %s preserves the independent linked thread",
  async (failure) => {
    const native = account();
    let removed = false;
    native.readChannelWindow.mockImplementation(async (q) => {
      if (q.kind === "latest") return removed ? end(newer) : end(newer, old);
      if (q.kind === "around" && q.postId === old.id && removed) return null;
      return page(root);
    });
    const view = open(native, { request: focus(reply) });
    await waitFor(() =>
      expect(view.result.current.focus?.focusedReply).toBe(reply),
    );
    await act(async () => {
      await view.result.current.loadLatest(new AbortController().signal);
    });
    view.result.current.viewport.current = viewport([old.id]);
    removed = true;
    await act(async () =>
      native.notify(channelId, undefined, [
        { kind: "remove", channelId, id: old.id },
      ]),
    );
    await waitFor(() =>
      expect(view.result.current.status).toBe("positionLost"),
    );
    expect(view.result.current.focus?.focusedReply).toBe(reply);
    if (failure === "storage")
      native.readChannelWindow.mockRejectedValueOnce(
        "history_storage_unavailable",
      );
    else {
      native.readChannelWindow.mockResolvedValueOnce(null);
      native.refreshChannelHistory.mockRejectedValueOnce(denied(503));
    }
    await act(async () => view.result.current.showLatest());
    expect(view.result.current.status).toBe(failure);
    expect(view.result.current.focus?.focusedReply).toBe(reply);
    await act(async () => view.result.current.retry());
    expect(view.result.current.page?.posts).toEqual([newer]);
    expect(view.result.current.focus?.focusedReply).toBe(reply);
  },
);

test.each(["cutoff", "body", "unavailable"] as const)(
  "a %s restriction retires a linked thread after jumping away from its root",
  async (kind) => {
    const native = account();
    const linked = { ...reply, createAt: 150 };
    const last = { ...newer, createAt: 200 };
    native.readChannelWindow.mockImplementation(async (q) =>
      q.kind === "latest" ? end(last) : page(root),
    );
    const view = open(native, { request: focus(linked) });
    await waitFor(() =>
      expect(view.result.current.focus?.focusedReply).toBe(linked),
    );
    await act(async () => {
      await view.result.current.loadLatest(new AbortController().signal);
    });
    expect(view.result.current.page?.posts).toEqual([last]);
    expect(view.result.current.focus?.focusedReply).toBe(linked);
    act(() =>
      view.result.current.restrictHistory(
        kind === "cutoff"
          ? { kind, time: root.createAt }
          : { kind, postId: root.id },
      ),
    );
    expect(view.result.current.focus).toBeNull();
    expect(view.result.current.page?.posts).toEqual([last]);
  },
);

test("cancelling a latest jump applies a committed edit without landing at the end", async () => {
  const native = account();
  const original = page(root, old);
  let visible = original;
  const latestRead = deferred<void>();
  const releaseLatest = deferred<void>();
  native.readChannelWindow.mockImplementation(async ({ kind }) => {
    if (kind === "latest") {
      latestRead.resolve();
      await releaseLatest.promise;
      return end(newer);
    }
    return visible;
  });
  const channel = open(native, { visit: { userId: "me", lastViewedAt: 50 } });
  await waitFor(() => expect(channel.result.current.status).toBe("ready"));
  channel.result.current.viewport.current = viewport([root.id]);
  const edited = { ...root, message: "Edited during the jump", updateAt: 101 };
  native.refreshChannelHistory.mockImplementationOnce(
    async ({ kind }, signal) => {
      expect(kind).toBe("latest");
      visible = { ...original, posts: [edited, old] };
      native.notify(channelId, signal, [{ ...edited, kind: "save" }]);
      return { kind: "applied" };
    },
  );
  const request = new AbortController();
  const jump = channel.result.current.loadLatest(request.signal);
  await latestRead.promise;
  request.abort();
  await act(async () => {
    releaseLatest.resolve();
    expect(await jump).toBeNull();
  });
  await waitFor(() => expect(channel.result.current.page).toEqual(visible));
  expect(channel.result.current.latest).toBe(false);
});

test.each(["arrives", "cancelled", "refused"] as const)(
  "a signed latest page %s while the old window remains readable",
  async (outcome) => {
    const native = account();
    const previous = page(root, old);
    const latest = end(newer);
    const combined = {
      ...latest,
      posts: [newer, root, old],
      gapsBefore: [newer.id],
    };
    const accepted = deferred<{ kind: "applied" }>();
    native.readChannelWindow.mockImplementation(
      visitedWindows(combined, { unread: previous, latest }),
    );
    const channel = open(native, { visit: { userId: "me", lastViewedAt: 50 } });
    await waitFor(() => expect(channel.result.current.status).toBe("ready"));
    native.refreshChannelHistory.mockReturnValueOnce(accepted.promise);
    const action = new AbortController();
    const jumped = channel.result.current.loadLatest(action.signal);
    expect(channel.result.current.page).toEqual(previous);
    expect(native.refreshChannelHistory).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "latest" }),
      expect.any(AbortSignal),
    );
    if (outcome === "cancelled") action.abort();
    await act(async () => {
      if (outcome === "refused") accepted.reject(denied(503));
      else accepted.resolve({ kind: "applied" });
      expect(await jumped).toBe(outcome === "arrives" ? newer.id : null);
    });
    expect(channel.result.current.page).toEqual(
      outcome === "arrives" ? latest : previous,
    );
  },
);

test("restarts prefetch on reconnect after paging when the aborted request has already settled", async () => {
  const { native, posts, visit, requests, held, hold, save } =
    catchUpHistory(127);
  save(62);
  hold();
  const view = open(native, { visit, visible: false });
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  await act(async () => view.result.current.loadEdge("newer", posts[2].id));
  const reading = view.result.current.page;
  view.rerender({ visit, visible: true });
  await waitFor(() => expect(requests()).toEqual([posts[61].id]));
  const signal = native.refreshChannelHistory.mock.lastCall?.[1];
  view.rerender({ visit, visible: true, online: false });
  expect(signal?.aborted).toBe(true);
  await act(async () => held.resolve());
  expect(view.result.current.status).toBe("ready");
  expect(view.result.current.page).toBe(reading);
  view.rerender({ visit, visible: true, online: true });
  await waitFor(() =>
    expect(requests()).toEqual([posts[61].id, posts[61].id, posts[121].id]),
  );
  expect(view.result.current.page).toBe(reading);
});

test.each([false, true])(
  "paging verifies an entered event only when its shared request omits the count (%s)",
  async (confirmed) => {
    const { native, posts, visit, requests, held, hold, save } =
      catchUpHistory(5);
    hold();
    const event = posts[2];
    event.type = "system_add_to_channel";
    native.readPostAnchor.mockResolvedValue({
      post: event,
      postId: event.id,
      channelId,
      rootId: null,
    });
    const view = open(native, { visit, visible: true });
    await waitFor(() => expect(requests()).toEqual([posts[1].id]));
    const signedCount = native.refreshChannelHistory.mock.lastCall?.[2];
    save(3);
    let edge: Promise<void> | undefined;
    act(() => {
      edge = view.result.current.loadEdge("newer", event.id);
    });
    await waitFor(() =>
      expect(view.result.current.page?.posts[0]?.id).toBe(event.id),
    );
    await act(async () => {
      if (confirmed) signedCount?.(event.id);
      held.resolve();
      await edge;
    });
    expect(native.readPostAnchor).toHaveBeenCalledTimes(confirmed ? 0 : 1);
    expect(requests()).toEqual([posts[1].id]);
  },
);

test("starts a fresh foreground page if hiding cancelled the shared prefetch", async () => {
  const { native, posts, visit, requests, held, hold, save } =
    catchUpHistory(5);
  hold();
  const view = open(native, { visit, visible: true });
  await waitFor(() => expect(requests()).toEqual([posts[1].id]));
  const signal = native.refreshChannelHistory.mock.lastCall?.[1];
  view.rerender({ visit, visible: false });
  expect(signal?.aborted).toBe(true);
  view.rerender({ visit, visible: true });
  native.refreshChannelHistory.mockImplementationOnce(async () => {
    save(posts.length);
    return { kind: "applied" };
  });
  let edge: Promise<void> | undefined;
  act(() => {
    edge = view.result.current.loadEdge("newer", posts[2].id);
  });
  await waitFor(() => expect(requests()).toEqual([posts[1].id, posts[1].id]));
  await act(async () => {
    held.resolve();
    await edge;
  });
  expect(view.result.current.edges.newer).toBeUndefined();
  expect(view.result.current.page?.posts).toEqual([...posts].reverse());
});

test("finishes an edge page shared with the foreground when a thread hides the channel", async () => {
  const { native, posts, visit, requests, held, hold, save } =
    catchUpHistory(5);
  hold();
  const view = open(native, { visit, visible: true });
  await waitFor(() => expect(requests()).toEqual([posts[1].id]));
  const signal = native.refreshChannelHistory.mock.lastCall?.[1];
  let edge: Promise<void> | undefined;
  act(() => {
    edge = view.result.current.loadEdge("newer", posts[2].id);
  });
  await waitFor(() =>
    expect(view.result.current.edges.newer?.status).toBe("loading"),
  );
  view.rerender({ visit, visible: false });
  expect(signal?.aborted).toBe(false);
  view.rerender({ visit, visible: true });
  await act(async () => {
    save(posts.length);
    held.resolve();
    await edge;
  });
  expect(requests()).toEqual([posts[1].id]);
  expect(view.result.current.edges.newer).toBeUndefined();
  expect(view.result.current.page?.posts).toEqual([...posts].reverse());
});

test("reconnecting during a saved jump lands offline's target and resumes prefetch", async () => {
  const { native, posts, save, visit, requests } = catchUpHistory(127);
  save(72);
  const channel = open(native, { visit, online: false, visible: true });
  await waitFor(() => expect(channel.result.current.savedNewer).toBe(true));
  const read = native.readChannelWindow.getMockImplementation();
  const savedQuery = deferred<void>();
  native.readChannelWindow.mockImplementationOnce(async (query) => {
    expect(query.kind).toBe("latest");
    await savedQuery.promise;
    return read?.(query) ?? null;
  });
  const result = channel.result.current.loadLatest(
    new AbortController().signal,
  );
  channel.rerender({ visit, online: true, visible: true });
  await act(async () => {
    savedQuery.resolve();
    expect(await result).toBe(posts[71].id);
  });
  expect(channel.result.current.status).toBe("ready");
  expect(channel.result.current.page?.posts[0]?.id).toBe(posts[71].id);
  await waitFor(() => expect(requests()).toEqual([posts[71].id]));
});

test("a failed shared request pauses prefetch until another edge read", async () => {
  const { native, posts, visit, hold, held, requests, save } =
    catchUpHistory(5);
  hold();
  const channel = open(native, { visit, visible: true });
  await waitFor(() => expect(requests()).toEqual([posts[1].id]));
  let edge: Promise<void> | undefined;
  act(() => {
    edge = channel.result.current.loadEdge("newer", posts[2].id);
  });
  await act(async () => {
    held.reject(denied(503));
    await edge;
  });
  expect(channel.result.current.edges.newer).toMatchObject({
    status: "error",
    reason: "server",
  });
  expect(requests()).toEqual([posts[1].id]);
  native.refreshChannelHistory.mockImplementationOnce(async () => {
    save(posts.length);
    return { kind: "applied" };
  });
  await act(async () => channel.result.current.loadEdge("newer", posts[2].id));
  expect(requests()).toEqual([posts[1].id, posts[1].id]);
  expect(channel.result.current.page?.posts).toEqual([...posts].reverse());
});

test("an access refusal still withholds history after a shared page read finishes from SQLite", async () => {
  const { native, posts, visit, hold, held, requests, save } =
    catchUpHistory(5);
  hold();
  const channel = open(native, { visit, visible: true });
  await waitFor(() => expect(requests()).toEqual([posts[1].id]));
  save(3);
  await act(async () => channel.result.current.loadEdge("newer", posts[2].id));
  expect(channel.result.current.page?.posts[0]?.id).toBe(posts[2].id);
  await act(async () => held.reject(denied(403)));
  expect(channel.result.current).toMatchObject({
    page: null,
    status: "forbidden",
    canRetry: false,
  });
  expect(requests()).toEqual([posts[1].id]);
});

test("a prefetch publication updates the body of a row already revealed from SQLite", async () => {
  const { native, posts, visit, hold, held, requests, save } =
    catchUpHistory(5);
  hold();
  const channel = open(native, { visit, visible: true });
  await waitFor(() => expect(requests()).toEqual([posts[1].id]));
  const source = native.refreshChannelHistory.mock.lastCall?.[1];
  save(3);
  await act(async () => channel.result.current.loadEdge("newer", posts[2].id));
  expect(channel.result.current.page?.posts[0]?.message).toBe("Post 2");
  channel.result.current.viewport.current = viewport([posts[2].id]);
  posts[2] = {
    ...posts[2],
    message: "Edited",
    updateAt: posts[2].updateAt + 1,
  };
  await act(async () =>
    native.notify(channelId, source, [{ ...posts[2], kind: "save" }]),
  );
  expect(channel.result.current.page?.posts[0]?.message).toBe("Edited");
  await act(async () => held.resolve());
});

test.each(["older", "newer"] as const)(
  "preparing %s shares one SQLite read with the foreground without requesting a server page",
  async (direction) => {
    const native = account();
    const initial = page(root);
    const next = direction === "older" ? page(root, old) : page(newer, root);
    const id = direction === "older" ? old.id : newer.id;
    const held = deferred<LocalChannelWindow>();
    native.readChannelWindow.mockResolvedValue(initial);
    const view = open(native, { visible: true });
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    native.readChannelWindow.mockClear().mockReturnValueOnce(held.promise);
    native.refreshChannelHistory.mockClear();
    const reader = view.result.current;
    const first = reader.prepareEdge(direction, id);
    const second = reader.prepareEdge(direction, id);
    expect(native.readChannelWindow).toHaveBeenCalledTimes(1);
    expect(view.result.current.edges).toEqual({});
    expect(view.result.current.page).toBe(initial);
    await act(async () => {
      const loading = reader.loadEdge(direction, id);
      held.resolve(next);
      await loading;
    });
    expect(await first).toBeUndefined();
    expect(await second).toBeUndefined();
    expect(view.result.current.page).toBe(next);
    expect(native.readChannelWindow).toHaveBeenCalledTimes(1);
    expect(native.refreshChannelHistory).not.toHaveBeenCalled();
  },
);

test("reversing, leaving the channel or losing access cancels unpublished SQLite pages", async () => {
  const native = account();
  const initial = page(root);
  const held = deferred<LocalChannelWindow>();
  native.readChannelWindow
    .mockResolvedValueOnce(initial)
    .mockReturnValue(held.promise);
  const props = { request: focus(), online: false, visible: true };
  const view = open(native, props);
  await waitFor(() => expect(view.result.current.page).toBe(initial));
  const { prepareEdge } = view.result.current;
  const signal = () => native.readChannelWindow.mock.calls.at(-1)?.[1]?.signal;
  const first = prepareEdge("older", old.id);
  const a = signal();
  const second = prepareEdge("newer", newer.id);
  const b = signal();
  expect(a?.aborted).toBe(true);
  expect(b?.aborted).toBe(false);
  view.rerender({ ...props, visible: false });
  expect(b?.aborted).toBe(true);
  view.rerender(props);
  const third = prepareEdge("older", old.id);
  const c = signal();
  act(() => view.result.current.denyAccess());
  expect(c?.aborted).toBe(true);
  held.resolve(page(root, old));
  expect(await Promise.all([first, second, third])).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
  expect(view.result.current.page).toBeNull();
});

test("a prepared miss joins the background after request only when paging reaches the server threshold", async () => {
  const fixture = catchUpHistory(5);
  fixture.hold();
  const { native, posts, visit, requests, held } = fixture;
  const view = open(native, { visit, visible: true });
  await waitFor(() => expect(requests()).toEqual([posts[1].id]));
  const reader = view.result.current;
  expect(await reader.prepareEdge("newer", posts[2].id)).toBeUndefined();
  expect(reader.edges).toEqual({});
  const count = native.readChannelWindow.mock.calls.length;
  await act(async () => {
    const paging = reader.loadEdge("newer", posts[2].id);
    expect(native.readChannelWindow).toHaveBeenCalledTimes(count);
    held.resolve();
    await paging;
  });
  expect(requests()).toEqual([posts[1].id]);
  expect(view.result.current.page?.posts).toEqual([...posts].reverse());
});

test("an invalidated saved neighbor cannot start remote paging from the local range", async () => {
  const native = account();
  const initial = page(root);
  native.readChannelWindow.mockResolvedValue(initial);
  const view = open(native, { visible: true });
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  native.readChannelWindow.mockClear().mockResolvedValueOnce(page(root, old));
  native.refreshChannelHistory.mockClear();
  const reader = view.result.current;
  const apply = await reader.prepareEdge("older", old.id);
  if (!apply) throw Error("Missing prepared neighbor");
  act(() =>
    native.notify(channelId, undefined, [
      { kind: "remove", id: old.id, channelId },
    ]),
  );
  expect(view.result.current.page).toBe(initial);
  await act(async () => apply());
  expect(native.readChannelWindow).toHaveBeenCalledTimes(1);
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
  expect(view.result.current.edges).toEqual({});
});

test("applying a prepared channel page claims only its own SQLite read", async () => {
  const native = account();
  const initial = page(root);
  const expanded = page(root, old);
  native.readChannelWindow.mockResolvedValue(initial);
  const view = open(native, { visible: true });
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  native.readChannelWindow.mockClear().mockResolvedValueOnce(expanded);
  native.refreshChannelHistory.mockClear();
  const apply = await view.result.current.prepareEdge("older", old.id);
  if (!apply) throw Error("Missing prepared neighbor");
  await act(async () => apply());
  await act(async () => apply());
  expect(view.result.current.page).toBe(expanded);
  expect(native.readChannelWindow).toHaveBeenCalledTimes(1);
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
});

test.each([
  { action: "continue", show: true, system: true },
  { action: "lose anchor", show: false, system: true },
  { action: "reverse", show: false, system: true },
  { action: "reverse", show: false, system: false },
  { action: "manual", show: true, system: true },
])(
  "a prepared page respects the current range after reading extents ($action, system: $system)",
  async ({ action, show, system }) => {
    const native = account();
    const initial = page(root, old);
    const saved = end(
      system ? { ...newer, type: "system_add_to_channel" } : newer,
      root,
    );
    native.readChannelWindow.mockResolvedValue(initial);
    const view = open(native, { visible: true });
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    const reader = view.result.current;
    const pane = viewport([root.id], false, 1000);
    pane.scrollTop = 600;
    reader.viewport.current = pane;
    native.refreshChannelHistory
      .mockClear()
      .mockImplementation(async (_request, _signal, confirm) => {
        confirm?.(newer.id);
        return { kind: "applied" };
      });
    const extent = deferred<LocalChannelWindow | null>();
    native.readChannelWindow
      .mockResolvedValueOnce(saved)
      .mockReturnValueOnce(extent.promise);
    const apply = await reader.prepareEdge("newer", newer.id);
    if (!apply) throw Error("Missing prepared event");
    let loading: Promise<void> | undefined;
    act(() => {
      loading =
        action === "manual" ? reader.loadEdge("newer", newer.id) : apply();
    });
    await waitFor(() =>
      expect(native.readChannelWindow.mock.calls.at(-1)?.[0].kind).toBe(
        "aroundFirst",
      ),
    );
    if (action === "lose anchor")
      reader.viewport.current = viewport([old.id], true);
    if (action === "reverse" || action === "manual") pane.scrollTop = 200;
    if (show) native.readChannelWindow.mockResolvedValue(saved);
    const reads = native.readChannelWindow.mock.calls.length;
    await act(async () => {
      extent.resolve(null);
      await loading;
    });
    expect(native.refreshChannelHistory).toHaveBeenCalledTimes(
      show && system ? 1 : 0,
    );
    if (action === "reverse")
      expect(native.readChannelWindow).toHaveBeenCalledTimes(reads);
    expect(view.result.current.edges).toEqual({});
    expect(view.result.current.page?.posts).toEqual(
      show ? saved.posts : initial.posts,
    );
  },
);

test.each(["", "system_add_to_channel"])(
  "a reaction committed after claiming a saved page reaches an entering row (type: %s)",
  async (type) => {
    const native = account();
    native.readChannelWindow.mockResolvedValue(page(root));
    const view = open(native, { visible: true });
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    native.readChannelWindow.mockResolvedValue(
      page(root, { ...old, type, reactionObservation: "10", reactions: [] }),
    );
    native.refreshChannelHistory.mockImplementation(
      async (_request, _signal, confirm) => {
        confirm?.(old.id);
        return { kind: "applied" };
      },
    );
    const apply = await view.result.current.prepareEdge("older", old.id);
    if (!apply) throw Error("Missing prepared neighbor");
    const reaction = {
      channelId,
      postId: old.id,
      userId: root.userId,
      emojiName: "eyes",
      createAt: 1,
      updateAt: 1,
      deleteAt: 0,
      remoteId: null,
    };
    const signal = new AbortController().signal;
    await act(async () => {
      const loading = apply();
      native.notifyReaction(signal, {
        channelId,
        postId: old.id,
        observation: "12",
        reactions: [reaction],
      });
      native.notifyReaction(signal, {
        channelId,
        postId: old.id,
        observation: "11",
        reactions: [],
      });
      await loading;
    });
    expect(view.result.current.page?.posts[1]).toMatchObject({
      id: old.id,
      reactionObservation: "12",
      reactions: [reaction],
    });
  },
);

test.each(["remove", "edit", "reconcile"] as const)(
  "a claimed channel snapshot cannot reveal a stale neighbor before reprojection (%s)",
  async (change) => {
    const native = account();
    const initial = page(root);
    native.readChannelWindow.mockResolvedValue(initial);
    const view = open(native, { visible: true });
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    const reader = view.result.current;
    const pane = viewport([root.id], false, 1000);
    pane.scrollTop = 300;
    reader.viewport.current = pane;
    const stale = {
      ...old,
      type: change === "remove" ? "system_add_to_channel" : "",
    };
    const updated = { ...old, message: "After edit", updateAt: 200 };
    const current = page(root, change === "edit" ? updated : post("s"));
    const projection = deferred<LocalChannelWindow>();
    native.refreshChannelHistory.mockClear();
    native.readChannelWindow
      .mockResolvedValueOnce(page(root, stale))
      .mockReturnValueOnce(projection.promise);
    const apply = await reader.prepareEdge("older", old.id);
    if (!apply) throw Error("Missing prepared neighbor");
    let reading: Promise<void> | undefined;
    await act(async () => {
      reading = apply();
      if (change === "remove")
        native.notify(channelId, undefined, [
          { kind: "remove", id: old.id, channelId },
        ]);
      else if (change === "edit")
        native.notify(channelId, undefined, [{ kind: "save", ...updated }]);
      else native.notify(channelId);
    });
    expect(view.result.current.page).toBe(initial);

    expect(native.refreshChannelHistory).not.toHaveBeenCalled();
    expect(native.readChannelWindow.mock.lastCall?.[0]).toMatchObject({
      kind: "around",
      postId: root.id,
    });
    native.readChannelWindow.mockResolvedValue(current);
    await act(async () => {
      projection.resolve(current);
      await reading;
    });
    expect(view.result.current.edges).toEqual({});
    expect(view.result.current.page?.posts).toEqual(current.posts);
  },
);

test.each([
  { prepare: true, duringRead: true, saved: true },
  { prepare: true, duringRead: true, saved: false },
  { prepare: false, duringRead: true, saved: false },
  { prepare: true, duringRead: false, saved: false },
  { prepare: false, duringRead: false, saved: false },
])(
  "a page advances past a live edit (prepare: $prepare, during read: $duringRead, saved: $saved)",
  async ({ prepare, duringRead, saved }) => {
    const native = account();
    const rows = Array.from({ length: 60 }, (_, i) => ({
      ...root,
      id: String(i).padStart(26, "0"),
      createAt: 100 - i,
    }));
    const anchor = rows[0];
    const boundary = rows[59];
    const initial = page(...rows);
    native.readChannelWindow.mockResolvedValue(initial);
    const view = open(native, { visible: true });
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    const reader = view.result.current;
    const pane = viewport([anchor.id], false, 1000);
    pane.scrollTop = 180;
    reader.viewport.current = pane;
    const signed = deferred<{ kind: "applied" }>();
    native.refreshChannelHistory
      .mockClear()
      .mockReturnValueOnce(signed.promise);
    const edited = { ...anchor, message: "After edit", updateAt: 200 };
    const combined = [edited, ...rows.slice(1), old];
    const held = deferred<LocalChannelWindow>();
    const started = deferred<void>();
    let hold = duringRead && !saved;
    native.readChannelWindow
      .mockResolvedValueOnce(saved ? page(...rows, old) : initial)
      .mockImplementation(async (query) => {
        if (query.kind !== "around") throw Error("Unexpected read");
        if (hold) {
          hold = false;
          started.resolve();
          return held.promise;
        }
        const size =
          query.postId === boundary.id ? combined.length : query.older + 1;
        return size >= combined.length
          ? { ...page(...combined), older: { kind: "end" } }
          : page(...combined.slice(0, size));
      });
    if (prepare) await reader.prepareEdge("older", old.id);
    let loading: Promise<void>;
    act(() => {
      loading = reader.loadEdge("older", old.id);
    });
    if (!saved)
      await waitFor(() =>
        expect(native.refreshChannelHistory).toHaveBeenCalledOnce(),
      );
    await act(async () => {
      signed.resolve({ kind: "applied" });
      if (duringRead && !saved) await started.promise;
      native.notify(channelId, undefined, [{ ...edited, kind: "save" }]);
      held.resolve({ ...page(...rows, old), older: { kind: "end" } });
      await loading;
    });
    expect(view.result.current.page?.posts[0]).toEqual(edited);
    expect(view.result.current.page?.older.kind).toBe("end");
    expect(view.result.current.page?.posts.at(-1)).toEqual(old);
    expect(native.refreshChannelHistory).toHaveBeenCalledTimes(saved ? 0 : 1);
  },
);

test("a forward catch-up edit invalidates an entering row even after handoff", async () => {
  const { native, posts, visit, hold, held, requests, save } =
    catchUpHistory(5);
  hold();
  const view = open(native, { visit, visible: true });
  await waitFor(() => expect(requests()).toEqual([posts[1].id]));
  const source = native.refreshChannelHistory.mock.lastCall?.[1];
  expect(source).toBeDefined();
  const reader = view.result.current;
  reader.viewport.current = viewport([posts[1].id], true);
  save(3);
  const apply = await reader.prepareEdge("newer", posts[2].id);
  if (!apply) throw Error("Missing prepared neighbor");
  const stale = posts[2];
  const next = {
    ...stale,
    message: "From catch-up",
    updateAt: stale.updateAt + 1,
  };
  const projection = deferred<LocalChannelWindow>();
  native.readChannelWindow.mockReturnValueOnce(projection.promise);
  let loading: Promise<void> | undefined;
  await act(async () => {
    loading = apply();
    posts[2] = next;
    native.notify(channelId, source, [{ ...next, kind: "save" }]);
  });
  expect(view.result.current.page?.posts).toEqual(posts.slice(0, 2).reverse());
  await act(async () => {
    projection.resolve(page(next, posts[1], posts[0]));
    await loading;
  });
  expect(view.result.current.page?.posts[0]).toEqual(next);
  expect(requests()).toEqual([posts[1].id]);
  await act(async () => held.resolve());
});

test("automatic paging rechecks distance after taking a pending preparation", async () => {
  const native = account();
  const initial = page(root);
  native.readChannelWindow.mockResolvedValue(initial);
  const view = open(native, { visible: true });
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  const reader = view.result.current;
  const pane = viewport([root.id], false, 1000);
  reader.viewport.current = pane;
  pane.scrollTop = 300;
  const held = deferred<LocalChannelWindow>();
  native.readChannelWindow.mockReturnValueOnce(held.promise);
  native.refreshChannelHistory.mockClear();
  const preparing = reader.prepareEdge("older", old.id);
  pane.scrollTop = 180;
  await act(async () => {
    const loading = reader.loadEdge("older", old.id, "scroll");
    pane.scrollTop = 700;
    held.resolve(page(root, old));
    await loading;
  });
  expect(await preparing).toBeUndefined();
  expect(view.result.current.page).toBe(initial);
  expect(view.result.current.edges).toEqual({});
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
});

test.each([
  { direction: "older", edit: false },
  { direction: "older", edit: true },
  { direction: "newer", edit: false },
  { direction: "newer", edit: true },
] as const)(
  "losing the $direction paging boundary retains the visible post and committed extent (edit: $edit)",
  async ({ direction, edit }) => {
    const native = account();
    const rows = Array.from({ length: 60 }, (_, i) => ({
      ...root,
      id: String(i).padStart(26, "0"),
      createAt: 100 - i,
    }));
    const older = direction === "older";
    const initial = page(...rows);
    const boundary = older ? rows[59] : rows[0];
    const anchor = older ? rows[0] : rows[59];
    const neighbor = older ? old : newer;
    native.readChannelWindow.mockResolvedValue(initial);
    const view = open(native, { visible: true });
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    const reader = view.result.current;
    const pane = viewport([anchor.id], false, 1000);
    pane.scrollTop = older ? 180 : 720;
    reader.viewport.current = pane;
    const held = deferred<LocalChannelWindow>();
    const started = deferred<void>();
    const remaining = rows.filter((row) => row.id !== boundary.id);
    const extra = [post("x"), post("y")];
    const expected = older
      ? [...remaining, old, ...extra]
      : [...extra, newer, ...remaining];
    let editing = edit;
    native.refreshChannelHistory.mockClear();
    native.readChannelWindow
      .mockResolvedValueOnce(initial)
      .mockImplementationOnce(async () => {
        started.resolve();
        return held.promise;
      })
      .mockImplementation(async (query) => {
        if (query.kind !== "around" || query.postId !== anchor.id) return null;
        const size = 1 + (older ? query.older : query.newer);
        const result = page(
          ...(older ? expected.slice(0, size) : expected.slice(-size)),
        );
        if (editing) {
          editing = false;
          const edited = {
            ...anchor,
            message: "Edit during reanchoring",
            updateAt: 200,
          };
          expected[expected.indexOf(anchor)] = edited;
          native.notify(channelId, undefined, [{ ...edited, kind: "save" }]);
        }
        return result;
      });
    await act(async () => {
      const loading = reader.loadEdge(direction, neighbor.id);
      await started.promise;
      native.notify(channelId, undefined, [
        { kind: "remove", id: boundary.id, channelId },
      ]);
      held.resolve(
        page(
          ...(older ? [...rows, old, ...extra] : [...extra, newer, ...rows]),
        ),
      );
      await loading;
    });
    expect(view.result.current.status).toBe("ready");
    expect(view.result.current.page?.posts).toEqual(expected);
    expect(view.result.current.edges).toEqual({});
    expect(native.refreshChannelHistory).toHaveBeenCalledOnce();
  },
);

test.each([
  { distance: 180, manual: false, requests: 1 },
  { distance: 300, manual: false, requests: 1 },
  { distance: 301, manual: false, requests: 0 },
  { distance: 700, manual: false, requests: 0 },
  { distance: 700, manual: true, requests: 1 },
])(
  "a local miss checks the server range at dispatch ($distance px, manual: $manual)",
  async ({ distance, manual, requests }) => {
    const native = account();
    const initial = page(root);
    native.readChannelWindow.mockResolvedValue(initial);
    const view = open(native, { visible: true });
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    const reader = view.result.current;
    const pane = viewport([root.id], false, 1000);
    reader.viewport.current = pane;
    pane.scrollTop = 300;
    const held = deferred<LocalChannelWindow>();
    const expanded = page(root, old);
    native.readChannelWindow
      .mockClear()
      .mockReturnValueOnce(held.promise)
      .mockResolvedValue(expanded);
    native.refreshChannelHistory.mockClear();
    const preparing = reader.prepareEdge("older", old.id);
    pane.scrollTop = 180;
    await act(async () => {
      const loading = reader.loadEdge(
        "older",
        old.id,
        manual ? undefined : "scroll",
      );
      pane.scrollTop = distance;
      held.resolve(initial);
      await loading;
    });
    expect(await preparing).toBeUndefined();
    expect(native.refreshChannelHistory).toHaveBeenCalledTimes(requests);
    expect(native.readChannelWindow).toHaveBeenCalledTimes(1 + requests);
    expect(view.result.current.page).toBe(requests ? expanded : initial);
    expect(view.result.current.edges).toEqual({});
  },
);

test.each([180, 700])(
  "a signed response that retains visible anchors may publish at %i px",
  async (distance) => {
    const native = account();
    const initial = page(root);
    native.readChannelWindow.mockResolvedValue(initial);
    const view = open(native, { visible: true });
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    const reader = view.result.current;
    const pane = viewport([root.id], false, 1000);
    reader.viewport.current = pane;
    pane.scrollTop = 180;
    const signed = deferred<{ kind: "applied" }>();
    native.refreshChannelHistory
      .mockClear()
      .mockReturnValueOnce(signed.promise);
    const expanded = { ...page(root, old), older: { kind: "end" as const } };
    native.readChannelWindow
      .mockResolvedValueOnce(initial)
      .mockResolvedValue(expanded);
    let loading: Promise<void>;
    act(() => {
      loading = reader.loadEdge("older", old.id, "scroll");
    });
    await waitFor(() =>
      expect(native.refreshChannelHistory).toHaveBeenCalledOnce(),
    );
    await act(async () => {
      pane.scrollTop = distance;
      signed.resolve({ kind: "applied" });
      await loading;
    });
    expect(view.result.current.page).toBe(expanded);
    expect(view.result.current.edges).toEqual({});
  },
);

test("recovery protects visible rows and the requested newer extent in a full channel", async () => {
  const native = account();
  const rows = Array.from({ length: 200 }, (_, i) => ({
    ...root,
    id: String(i).padStart(26, "0"),
    createAt: 1000 - i,
  }));
  const [boundary, anchor, second] = rows;
  const initial = page(...rows);
  const added = [post("x"), post("y"), newer];
  const committed = [...added, ...rows.slice(1)];
  native.readChannelWindow.mockResolvedValue(initial);
  const view = open(native, { visible: true });
  await waitFor(() => expect(view.result.current.status).toBe("ready"));
  const reader = view.result.current;
  const pane = viewport([second.id, anchor.id], false, 1000);
  pane.scrollTop = 720;
  reader.viewport.current = pane;
  const held = deferred<LocalChannelWindow>();
  const started = deferred<void>();
  native.refreshChannelHistory.mockClear();
  native.readChannelWindow
    .mockResolvedValueOnce(initial)
    .mockImplementationOnce(async () => {
      started.resolve();
      return held.promise;
    })
    .mockImplementation(async (query) => {
      if (query.kind !== "around") return null;
      const index = committed.findIndex((row) => row.id === query.postId);
      if (index < 0) return null;
      const first = Math.max(0, index - query.newer);
      const slice = committed.slice(first, index + query.older + 1);
      return first ? page(...slice) : end(...slice);
    });
  await act(async () => {
    const loading = reader.loadEdge("newer", newer.id, "scroll");
    await started.promise;
    native.notify(channelId, undefined, [
      { kind: "remove", id: boundary.id, channelId },
    ]);
    held.resolve(end(...added, ...rows));
    await loading;
  });
  expect(view.result.current.page?.newer.kind).toBe("end");
  expect(view.result.current.page?.posts.slice(0, 5)).toEqual([
    ...added,
    anchor,
    second,
  ]);
  expect(view.result.current.edges).toEqual({});
  expect(native.refreshChannelHistory).toHaveBeenCalledOnce();
});
