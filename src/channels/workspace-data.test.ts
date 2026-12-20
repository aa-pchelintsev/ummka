import { cleanup, renderHook } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import { FetchError, ResponseError } from "../../vendor/mattermost/index.js";
import type {
  ChannelWindowQuery,
  LocalChannelWindow,
} from "../mattermost/local-history.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { workspacePreferences } from "../mattermost/workspace-preferences.ts";
import { channelAfterClose, openingChannel } from "./channel-destination.ts";
import { readCommittedTimeline } from "./timeline-reprojection.ts";
import * as scrollRange from "./timeline-scroll-range.ts";
import { readingPosition } from "./timeline-viewport.ts";
import { useWorkspaceProfileQuery } from "./use-workspace-profile-query.ts";
import {
  observeWorkspaceRead,
  readTimelineEdge,
  type WorkspaceRead,
  workspaceFailure,
  workspaceProfileQuery,
} from "./workspace-data.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

const id = (n: number) => String(n).padStart(26, "0");
const user = id(1);
function room(
  n: number,
  kind: "O" | "P" | "D" | "G",
  changes: Partial<TeamSidebar["data"]["channels"][number]> = {},
) {
  return {
    id: id(n),
    kind,
    name: "room-" + n,
    displayName: "Room " + n,
    header: "",
    purpose: "",
    createAt: 1,
    deleteAt: 0,
    muted: false,
    totalMsgCount: 5,
    totalMsgCountRoot: 2,
    lastPostAt: 201,
    lastRootPostAt: 200,
    lastViewedAt: 30,
    msgCount: 5,
    msgCountRoot: 2,
    mentionCount: 0,
    mentionCountRoot: 0,
    urgentMentionCount: 0,
    ...changes,
  };
}
function snapshot(
  channels: TeamSidebar["data"]["channels"],
  selectedChannel: string | null = null,
): TeamSidebar {
  return { data: { channels, categories: [] }, selectedChannel };
}
function page(
  numbers: number[],
  older: number | null = null,
): LocalChannelWindow {
  return {
    posts: numbers.map((n) => ({
      id: id(n),
      channelId: id(20),
      userId: user,
      createAt: 100,
      updateAt: 200,
      editAt: 0,
      type: "",
      rootId: null,
      message: "message " + n,
      messageSource: null,
      hashtags: "",
      isPinned: false,
    })),
    newer: { kind: "end" },
    older:
      older === null ? { kind: "end" } : { kind: "more", postId: id(older) },
    firstInaccessiblePostTime: 0,
  };
}

async function readStoredWindow(rows: number[], q: ChannelWindowQuery) {
  let a = 0,
    b = 0;
  if (q.kind === "latest") b = q.limit;
  else if (q.kind === "around" || q.kind === "aroundFirst") {
    const row =
      q.kind === "around"
        ? Number(q.postId)
        : (q.newestFirst ? rows : [...rows].reverse()).find((n) =>
            q.candidates.includes(id(n)),
          );
    if (row === undefined) return null;
    const at = rows.indexOf(row);
    a = Math.max(0, at - q.newer);
    b = at + 1 + q.older;
  } else throw Error("Unexpected query");
  const result = page(rows.slice(a, b), rows[b] ?? null);
  if (a) result.newer = { kind: "more", postId: id(rows[a - 1]) };
  return result;
}

test("restores the selected joined conversation before Town Square and ordered channels", () => {
  const archived = room(1, "O", { deleteAt: 3 }),
    direct = room(2, "D"),
    general = room(3, "O", { name: "town-square" }),
    privateRoom = room(4, "P", { displayName: "Room 2" }),
    publicRoom = room(5, "O", { displayName: "Room 10" });
  expect(openingChannel(snapshot([general, archived], archived.id), "ru")).toBe(
    archived,
  );
  expect(openingChannel(snapshot([privateRoom, general, direct]), "en")).toBe(
    general,
  );
  expect(
    openingChannel(snapshot([archived, publicRoom, direct, privateRoom]), "en"),
  ).toBe(privateRoom);
  expect(openingChannel(snapshot([archived, direct]), "en")).toBeNull();
});

test("closing a channel returns to the last eligible visit without changing the order", () => {
  const town = room(10, "O", { name: "town-square" });
  const group = room(11, "G");
  const direct = room(12, "D", { name: `${id(2)}__${user}` });
  const inactive = room(13, "D", { name: `${user}__${id(3)}` });
  const archived = room(14, "P", { deleteAt: 1 });
  const closed = room(15, "O");
  const visits = [
    town.id,
    group.id,
    direct.id,
    inactive.id,
    archived.id,
    id(99),
    closed.id,
  ];
  const options = {
    channels: [group, closed, inactive, archived, direct, town],
    closedId: closed.id,
    recent: new Set(visits),
    userId: user,
    profiles: new Map([[id(3), { deleteAt: 2 }]]),
    canJoin: "allowed" as const,
    locale: "en",
  };
  expect(channelAfterClose(options)).toBe(direct.id);
  expect([...options.recent]).toEqual(visits);
  options.profiles.set(id(2), { deleteAt: 1 });
  expect(channelAfterClose(options)).toBe(group.id);
});

test.each(["allowed", "unknown", "denied"] as const)(
  "without recent visits only a denied public join permits a fallback beyond Town Square (%s)",
  (canJoin) => {
    const town = room(10, "O", { name: "town-square" });
    const first = room(2, "P");
    const options = {
      closedId: id(5),
      recent: new Set<string>(),
      userId: user,
      profiles: new Map(),
      canJoin,
      locale: "en",
    };
    const others = [
      room(5, "O", { name: "town-square" }),
      room(1, "D"),
      room(11, "O"),
      first,
    ];
    expect(channelAfterClose({ ...options, channels: [...others, town] })).toBe(
      town.id,
    );
    expect(channelAfterClose({ ...options, channels: others })).toBe(
      canJoin === "denied" ? first.id : undefined,
    );
    expect(channelAfterClose({ ...options, channels: [] })).toBeUndefined();
  },
);

test("looks up the account, visible direct partners, group names and visible authors once", () => {
  const peer = id(5),
    other = id(6),
    disabled = id(7);
  const data = snapshot(
    [
      room(30, "D", { name: `${user}__${peer}` }),
      room(31, "D", { name: `${user}__${other}`, mentionCountRoot: 1 }),
      room(32, "D", {
        name: `${user}__${disabled}`,
        muted: true,
        totalMsgCountRoot: 15,
      }),
      room(33, "G", { displayName: "alex, ada, alex" }),
      room(34, "G", { displayName: "private, outside" }),
      room(35, "O"),
    ],
    id(33),
  );
  const policy = workspacePreferences(
    user,
    [
      {
        userId: user,
        category: "direct_channel_show",
        name: peer,
        value: "true",
      },
    ],
    { CollapsedThreads: "always_on" },
    {},
  );
  const timeline = page([8, 7]);
  timeline.posts[0].userId = id(9);
  expect(workspaceProfileQuery(user, data, policy, timeline)).toEqual({
    ids: [user, id(9), peer, other],
    usernames: ["alex", "ada"],
  });
  expect(
    workspaceProfileQuery(
      user,
      snapshot(Array.from({ length: 5000 }, (_, n) => room(n, "O"))),
      policy,
      null,
    ),
  ).toEqual({ ids: [user], usernames: [] });
});

function profileSources(): Parameters<typeof useWorkspaceProfileQuery>[0] {
  return {
    userId: user,
    sidebar: snapshot([]),
    policy: workspacePreferences(
      user,
      [],
      { CollapsedThreads: "always_on" },
      {},
    ),
    page: null,
    resultChannels: new Set(),
    missingRooms: new Set(),
    extraRooms: new Map(),
  };
}

test("outside channel responses update profiles without reading the sidebar again", () => {
  onTestFinished(cleanup);
  const local = room(30, "G", { displayName: "alex, ada" });
  const kind = vi.spyOn(local, "kind", "get").mockReturnValue("G");
  const direct = room(31, "D", { name: `${user}__${id(5)}` });
  const group = room(32, "G", { displayName: "ada, , jo" });
  const input = {
    ...profileSources(),
    sidebar: snapshot([local], local.id),
    missingRooms: new Set([direct.id, group.id]),
    searchItems: [{ userId: id(6) }, { userId: "missing" }],
  };
  const hook = renderHook(useWorkspaceProfileQuery, { initialProps: input });
  expect(hook.result.current).toEqual({
    ids: [user, id(6)],
    usernames: ["alex", "ada"],
  });
  expect(kind).toHaveBeenCalled();
  kind.mockClear();
  const extraRooms = new Map([
    [group.id, group],
    [direct.id, direct],
  ]);
  hook.rerender({ ...input, extraRooms });
  expect(hook.result.current).toEqual({
    ids: [user, id(5), id(6)],
    usernames: ["alex", "ada", "jo"],
  });
  hook.rerender({ ...input, extraRooms, missingRooms: new Set() });
  expect(hook.result.current).toEqual({
    ids: [user, id(6)],
    usernames: ["alex", "ada"],
  });
  expect(kind).not.toHaveBeenCalled();
  hook.rerender({ ...input, sidebar: snapshot([local]) });
  expect(hook.result.current.usernames).toEqual([]);
});

test("a draft can reveal a hidden conversation without overriding a newer sidebar entry", () => {
  onTestFinished(cleanup);
  const group = room(30, "G", { displayName: "alex, ada", deleteAt: 10 });
  const direct = room(31, "D", { name: `${user}__${id(5)}` });
  const input = { ...profileSources(), sidebar: snapshot([group]) };
  const hook = renderHook(useWorkspaceProfileQuery, { initialProps: input });
  expect(hook.result.current.usernames).toEqual([]);
  hook.rerender({ ...input, drafts: [{ channelId: group.id }] });
  expect(hook.result.current.usernames).toEqual(["alex", "ada"]);
  hook.rerender({
    ...input,
    personalChannel: direct,
    draftChannelId: direct.id,
  });
  expect(hook.result.current).toEqual({ ids: [user, id(5)], usernames: [] });
  hook.rerender({
    ...input,
    personalChannel: { ...group, displayName: "stale" },
    draftChannelId: group.id,
  });
  expect(hook.result.current).toEqual({
    ids: [user],
    usernames: ["alex", "ada"],
  });
  hook.rerender(input);
  expect(hook.result.current).toEqual({ ids: [user], usernames: [] });
});

test("visible authors retain lookup order across threads, collections, reactions and search", () => {
  onTestFinished(cleanup);
  const timeline = page([10]);
  timeline.posts[0].userId = id(2);
  timeline.posts[0].threadSummary = {
    replyCount: 4,
    lastReplyAt: 100,
    participantIds: [3, 4, 5, 99].map(id),
  };
  const input = {
    ...profileSources(),
    page: timeline,
    inboxRows: [
      { post: null, participantIds: [id(99)] },
      { post: { userId: id(6) }, participantIds: [7, 8, 2, 99].map(id) },
    ],
    searchItems: [{ userId: id(15) }, { userId: id(6) }],
  };
  const hook = renderHook(useWorkspaceProfileQuery, { initialProps: input });
  hook.rerender({
    ...input,
    collectionItems: [{ userId: id(9) }, { userId: "invalid" }],
  });
  expect(hook.result.current.ids).toEqual(
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 15].map(id),
  );
  hook.rerender({
    ...input,
    reactionItems: [{ userId: id(10), reactions: [{ userId: id(11) }] }],
  });
  expect(hook.result.current.ids).toEqual(
    [1, 2, 3, 4, 5, 6, 7, 8, 11, 10, 15].map(id),
  );
});

test("publishes local content before the network and rereads an externally superseded write", async () => {
  const wait = deferred<void>(),
    pending = deferred<void>();
  const read = vi
    .fn<() => Promise<string | null>>()
    .mockResolvedValueOnce("cached")
    .mockResolvedValueOnce("other process");
  const states: WorkspaceRead<string>[] = [];
  const result = observeWorkspaceRead({
    signal: new AbortController().signal,
    online: true,
    read,
    refresh: async () => {
      pending.resolve();
      await wait.promise;
      return false;
    },
    publish: (v) => states.push(v),
  });
  await pending.promise;
  expect(states).toEqual([{ value: "cached", status: "refreshing" }]);
  wait.resolve();
  await result;
  expect(states.at(-1)).toEqual({ value: "other process", status: "ready" });
  const offline = vi.fn();
  await observeWorkspaceRead<string>({
    signal: new AbortController().signal,
    online: false,
    read: async () => null,
    refresh: offline,
    publish: (v) => states.push(v),
  });
  expect(offline).not.toHaveBeenCalled();
  expect(states.at(-1)).toEqual({ value: null, status: "offline" });
});

test("prevents a late A after switching to B and distinguishes storage, network and access denial", async () => {
  const a = new AbortController();
  const pending = deferred<string>();
  const rendered = vi.fn();
  const task = observeWorkspaceRead({
    signal: a.signal,
    online: true,
    read: () => pending.promise,
    refresh: vi.fn(),
    publish: rendered,
  });
  a.abort();
  pending.resolve("A");
  await observeWorkspaceRead({
    signal: new AbortController().signal,
    online: false,
    read: async () => "B",
    refresh: vi.fn(),
    publish: rendered,
  });
  await task;
  expect(rendered.mock.calls).toEqual([[{ value: "B", status: "offline" }]]);
  for (const [error, status, value] of [
    [new TypeError("offline"), "network", "old"],
    ["history_storage_unavailable", "storage", "old"],
    ["invalid_history_request", "storage", "old"],
    [new ResponseError(new Response("", { status: 403 })), "forbidden", null],
    [
      new ResponseError(new Response("", { status: 401 })),
      "unauthorized",
      null,
    ],
    ["session_unavailable", "session", null],
  ] as const) {
    await observeWorkspaceRead({
      signal: new AbortController().signal,
      online: true,
      read: async () => "old",
      refresh: async () => {
        throw error;
      },
      publish: rendered,
    });
    expect(rendered).toHaveBeenLastCalledWith({ value, status });
  }
  expect(
    workspaceFailure(
      new FetchError(
        new TypeError("failed", { cause: "session_unavailable" }),
        "request failed",
      ),
      "network",
    ),
  ).toBe("session");
});

test("uses the visible boundary, preserves equal timestamps and advances through cached history offline", async () => {
  const current = page([12, 11], 10),
    expanded = page([12, 11, 10, 9], 8);
  const native = {
    subscribeToChannelHistory: vi.fn(() => () => {}),
    readPostAnchor: vi.fn(),
    readChannelWindow: vi.fn().mockResolvedValue(expanded),
    refreshChannelHistory: vi.fn(),
  };
  const query = () =>
    readTimelineEdge(
      native,
      id(20),
      true,
      current,
      "older",
      id(10),
      false,
      new AbortController().signal,
    );
  expect(await query()).toEqual({ status: "ready", page: expanded });
  expect(native.readChannelWindow).toHaveBeenCalledWith(
    {
      channelId: id(20),
      collapsedThreads: true,
      kind: "around",
      postId: id(11),
      newer: 20,
      older: 60,
    },
    { signal: expect.any(AbortSignal) },
  );
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
  native.readChannelWindow.mockResolvedValue(current);
  expect(await query()).toEqual({ status: "offline" });
  const invalid = await readTimelineEdge(
    native,
    id(20),
    true,
    current,
    "older",
    id(99),
    true,
    new AbortController().signal,
  );
  expect(invalid).toEqual({ status: "unavailable" });
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
});

function candidateExtent(
  rows: number[],
  query: Extract<ChannelWindowQuery, { kind: "aroundFirst" }>,
) {
  const match = (n: number) => query.candidates.includes(id(n));
  const row = query.newestFirst
    ? rows.find(match)
    : [...rows].reverse().find(match);
  return row === undefined ? null : page([row]);
}

test("five older pages stay together through cached paging and a live refresh at the end", async () => {
  const ids = Array.from({ length: 380 }, (_, i) => 380 - i);
  const scope = { channelId: id(20), collapsedThreads: true };
  const signal = new AbortController().signal;
  const native = {
    subscribeToChannelHistory: vi.fn(() => () => {}),
    readPostAnchor: vi.fn(),
    refreshChannelHistory: vi.fn(),
    readChannelWindow: vi.fn(async (query: ChannelWindowQuery) => {
      let start = 0,
        stop = 0;
      if (query.kind === "aroundFirst") return candidateExtent(ids, query);
      if (query.kind === "latest") stop = query.limit;
      else if (query.kind === "around") {
        const anchor = ids.indexOf(Number(query.postId));
        if (anchor < 0) return null;
        start = Math.max(0, anchor - query.newer);
        stop = Math.min(ids.length, anchor + query.older + 1);
      } else throw Error("Unexpected local query");
      expect(stop - start).toBeLessThanOrEqual(200);
      const slice = page(ids.slice(start, stop), ids[stop] ?? null);
      if (start > 0) slice.newer = { kind: "more", postId: id(ids[start - 1]) };
      return slice;
    }),
  };
  const first = await native.readChannelWindow({
    ...scope,
    kind: "latest",
    limit: 60,
  });
  if (!first) throw Error("Missing first page");
  let shown = first;
  for (let turn = 0; turn < 5; turn++) {
    if (shown.older.kind !== "more") throw Error("Missing older edge");
    const result = await readTimelineEdge(
      native,
      scope.channelId,
      true,
      shown,
      "older",
      shown.older.postId,
      true,
      signal,
    );
    if (result.status !== "ready") throw Error("Missing cached page");
    expect(result.page.posts.slice(0, shown.posts.length)).toEqual(shown.posts);
    shown = result.page;
  }
  expect(shown.posts.length).toBeGreaterThan(300);
  const oldest = shown.posts.at(-1)?.id;
  ids.splice(ids.indexOf(300), 1);
  ids.splice(200, 0, 1000);
  const read = await readCommittedTimeline(
    native,
    scope,
    "latest",
    signal,
    shown,
  );
  expect(read.page?.posts.at(-1)?.id).toBe(oldest);
  expect(read.page?.posts[200]?.id).toBe(id(1000));
  expect(read.page?.posts.some((p) => p.id === id(300))).toBe(false);
  expect(read.page?.newer.kind).toBe("end");
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
});

test.each(["latest", "anchored"] as const)(
  "reprojects all 360 visited ties after both endpoints move inside the %s page",
  async (position) => {
    const visited = Array.from({ length: 360 }, (_, i) => 400 - i);
    const rows = [
      ...visited.slice(1, 150),
      visited[visited.length - 1],
      visited[0],
      ...visited.slice(150, -1),
      40,
    ];
    const scope = { channelId: id(20), collapsedThreads: true };
    const readChannelWindow = (q: ChannelWindowQuery) =>
      readStoredWindow(rows, q);
    const result = await readCommittedTimeline(
      { readChannelWindow },
      scope,
      position === "latest" ? "latest" : [id(visited[155])],
      new AbortController().signal,
      page(visited, 40),
    );
    expect(result.page?.posts.map((p) => Number(p.id))).toEqual(
      rows.slice(0, -1),
    );
    expect(result.page?.older).toEqual({ kind: "more", postId: id(40) });
  },
);

test("a live projection includes the arrival when a tall newest post fills a 200-post window", async () => {
  const values = Array.from({ length: 201 }, (_, i) => 201 - i);
  const prior = page(values.slice(1));
  const pane = document.createElement("section"),
    row = document.createElement("article");
  row.dataset.postId = id(200);
  pane.append(row);
  Object.defineProperties(pane, {
    scrollHeight: { value: 1300 },
    clientHeight: { value: 300 },
  });
  pane.scrollTop = 991;
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 390, 300);
  row.getBoundingClientRect = () => new DOMRect(0, -400, 390, 709);
  const clamp = vi
    .spyOn(scrollRange, "clampedTimelineOffset")
    .mockReturnValue(1000);
  try {
    expect(readingPosition(pane, true)).toEqual([id(200)]);
    const readChannelWindow = (q: ChannelWindowQuery) =>
      readStoredWindow(values, q);
    const result = await readCommittedTimeline(
      { readChannelWindow },
      { channelId: id(20), collapsedThreads: true },
      readingPosition(pane, true, "commit"),
      new AbortController().signal,
      prior,
    );
    expect(result.page?.posts[0].id).toBe(id(201));
    expect(result.page?.newer.kind).toBe("end");
  } finally {
    clamp.mockRestore();
  }
});

test("paging from a disconnected visit keeps both blocks and moves the gap after a deletion", async () => {
  const scope = { channelId: id(20), collapsedThreads: true };
  const signal = new AbortController().signal;
  const rows = [15, 14, 13, 12, 8, 7, 6, 5];
  const native = {
    subscribeToChannelHistory: vi.fn(() => () => {}),
    readPostAnchor: vi.fn(),
    refreshChannelHistory: vi.fn(),
    readChannelWindow: vi.fn(async (q: ChannelWindowQuery) => {
      if (q.kind === "aroundFirst") return candidateExtent(rows, q);
      if (q.kind === "latest")
        return page(
          rows.filter((id) => id >= 12),
          null,
        );
      if (q.kind !== "around") throw Error("Unexpected query");
      const block = q.visitedPosts
        ? rows
        : rows.filter((n) => n >= 12 === Number(q.postId) >= 12);
      const at = block.indexOf(Number(q.postId));
      if (at < 0) return null;
      const start = Math.max(0, at - q.newer),
        stop = Math.min(block.length, at + q.older + 1);
      const slice = page(block.slice(start, stop), block[stop] ?? null);
      if (start > 0)
        slice.newer = { kind: "more", postId: id(block[start - 1]) };
      const gap = slice.posts.filter((p) => Number(p.id) >= 12).at(-1)?.id;
      if (gap && slice.posts.at(-1)?.id !== gap) slice.gapsBefore = [gap];
      return slice;
    }),
  };
  const initial = { ...page([15, 14, 13, 12, 8, 7], 6), gapsBefore: [id(12)] };
  const older = await readTimelineEdge(
    native,
    scope.channelId,
    true,
    initial,
    "older",
    id(6),
    false,
    signal,
  );
  if (older.status !== "ready") throw Error("Missing visited page");
  expect(older.page.posts.map((p) => Number(p.id))).toEqual(rows);
  expect(older.page.gapsBefore).toEqual([id(12)]);
  rows.splice(rows.indexOf(12), 1);
  const updated = await readCommittedTimeline(
    native,
    scope,
    "latest",
    signal,
    older.page,
  );
  expect(updated.page?.posts.map((p) => Number(p.id))).toEqual(rows);
  expect(updated.page?.gapsBefore).toEqual([id(13)]);
  expect(native.refreshChannelHistory).not.toHaveBeenCalled();
});
test("paging the outer block fetches its missing neighbor before showing unrelated cached history", async () => {
  const visited = { ...page([50, 49, 30, 29], 28), gapsBefore: [id(49)] };
  let fetched = false;
  const native = {
    subscribeToChannelHistory: vi.fn(() => () => {}),
    readPostAnchor: vi.fn(),
    refreshChannelHistory: vi.fn(async () => {
      fetched = true;
      return { kind: "applied" as const };
    }),
    readChannelWindow: vi.fn(async (query: ChannelWindowQuery) => {
      if (query.kind === "aroundFirst")
        return candidateExtent([50, 49, 30, 29, 28, 10, 9], query);
      if (query.kind === "latest") return page([50], 49);
      if (query.kind !== "around") throw Error("Unexpected query");
      if (query.visitedPosts && !fetched) {
        if (
          !query.visitedPosts.includes(id(10)) &&
          !query.visitedPosts.includes(id(9))
        )
          return visited;
        return {
          ...page([50, 49, 30, 29, 10, 9], null),
          gapsBefore: [id(49), id(29)],
        };
      }
      if (query.visitedPosts)
        return { ...page([50, 49, 30], 29), gapsBefore: [id(49)] };
      return fetched ? page([30, 29, 28], 27) : page([30, 29], 28);
    }),
  };
  const signal = new AbortController().signal;
  const refreshed = await readCommittedTimeline(
    native,
    { channelId: id(20), collapsedThreads: true },
    "latest",
    signal,
    visited,
  );
  if (!refreshed.page) throw Error("Missing live reprojection");
  expect(refreshed.page).toEqual(visited);
  expect(native.readChannelWindow).toHaveBeenCalledWith(
    expect.objectContaining({ visitedPosts: visited.posts.map((p) => p.id) }),
    { signal: expect.any(AbortSignal) },
  );
  const result = await readTimelineEdge(
    native,
    id(20),
    true,
    refreshed.page,
    "older",
    id(28),
    true,
    new AbortController().signal,
  );
  expect(native.refreshChannelHistory).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ kind: "before", postId: id(29) }),
    expect.any(AbortSignal),
  );
  if (result.status !== "ready") throw Error("Missing edge");
  expect(result.page.posts.map((p) => Number(p.id))).toEqual([
    50, 49, 30, 29, 28,
  ]);
  expect(result.page.older).toEqual({ kind: "more", postId: id(27) });
});
test("the live projection retains surviving blocks across recent-window replacement and deletion, and pages inside the gap", async () => {
  const prior = Array.from({ length: 120 }, (_, i) => 200 - i);
  const recent = Array.from({ length: 60 }, (_, i) => 300 - i);
  let blocks = [recent, prior, [10, 9]];
  const scope = { channelId: id(20), collapsedThreads: true };
  const signal = new AbortController().signal;
  const previous = page(prior, 80);
  const native = {
    subscribeToChannelHistory: vi.fn(() => () => {}),
    readPostAnchor: vi.fn(),
    refreshChannelHistory: vi.fn(async () => {
      blocks = [
        [...recent, ...Array.from({ length: 40 }, (_, i) => 240 - i), ...prior],
        [10, 9],
      ];
      return { kind: "applied" as const };
    }),
    readChannelWindow: vi.fn(async (q: ChannelWindowQuery) => {
      if (q.kind === "latest")
        return page(
          blocks[0].slice(0, q.limit),
          blocks[0][q.limit] ?? (blocks[0].length ? 240 : 48),
        );
      if (q.kind === "aroundFirst") return candidateExtent(blocks.flat(), q);
      if (q.kind !== "around") throw Error("Unexpected query");
      const anchor = Number(q.postId);
      const group = blocks.find((b) => b.includes(anchor));
      if (!group) return null;
      const included = blocks.filter(
        (b) => b === group || b.some((n) => q.visitedPosts?.includes(id(n))),
      );
      const rows = included.flat();
      const at = rows.indexOf(anchor),
        first = Math.max(0, at - q.newer),
        last = at + 1 + q.older;
      const slice = rows.slice(first, last);
      const outer = included.find((b) => b.includes(slice[slice.length - 1]));
      if (!outer) throw Error("Missing outer block");
      const end = outer.includes(81) ? 80 : outer.includes(241) ? 240 : null;
      const view = page(slice, rows[last] ?? end);
      if (first) view.newer = { kind: "more", postId: id(rows[first - 1]) };
      view.gapsBefore = included
        .slice(0, -1)
        .map((b) => b[b.length - 1])
        .filter((n) => slice.includes(n) && slice.at(-1) !== n)
        .map(id);
      return view;
    }),
  };
  const replaced = (
    await readCommittedTimeline(native, scope, "latest", signal, previous)
  ).page;
  if (!replaced) throw Error("Lost visited rows");
  expect(replaced.posts.map((p) => Number(p.id))).toEqual([
    ...recent,
    ...prior,
  ]);
  expect(replaced.gapsBefore).toEqual([id(241)]);
  expect(replaced.older).toEqual({ kind: "more", postId: id(80) });
  const loaded = await readTimelineEdge(
    native,
    scope.channelId,
    true,
    replaced,
    "older",
    id(241),
    true,
    signal,
  );
  expect(native.refreshChannelHistory).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ kind: "before", postId: id(241) }),
    signal,
  );
  if (loaded.status !== "ready") throw Error("Unfilled gap");
  expect(loaded.page.posts.map((p) => Number(p.id))).toEqual(blocks[0]);
  expect(loaded.page.gapsBefore ?? []).toEqual([]);
  blocks = [[], prior, [10, 9]];
  const remaining = (
    await readCommittedTimeline(native, scope, "latest", signal, replaced)
  ).page;
  expect(remaining?.posts.map((p) => Number(p.id))).toEqual(prior);
  expect(remaining?.older).toEqual({ kind: "more", postId: id(80) });
});

test("uses ordinary before paging at a gap and does not recheck an already mounted event", async () => {
  const prior = page([51, 50, 30]);
  prior.posts.forEach((post, i) => {
    post.createAt = 150 - i * 20;
  });
  prior.posts[2].type = "system_join_channel";
  prior.gapsBefore = [id(50)];
  const joined = page([51, 50, 40, 30]);
  joined.posts[0] = prior.posts[0];
  joined.posts[1] = prior.posts[1];
  joined.posts[2].createAt = 120;
  joined.posts[3] = prior.posts[2];
  const upper = { ...prior, posts: prior.posts.slice(0, 2), gapsBefore: [] };
  let stored: LocalChannelWindow = upper;
  const refresh = vi.fn(async (q: { kind: string; postId?: string }) => {
    if (q.kind === "before" && q.postId === id(50)) stored = joined;
    return { kind: "applied" as const };
  });
  const account = {
    readChannelWindow: vi.fn(async () => stored),
    refreshChannelHistory: refresh,
    readPostAnchor: vi.fn(),
    subscribeToChannelHistory: vi.fn(() => () => {}),
  };
  const signal = new AbortController().signal;
  const load = () =>
    readTimelineEdge(
      account,
      id(20),
      true,
      prior,
      "older",
      id(50),
      true,
      signal,
    );
  expect(await load()).toMatchObject({
    status: "ready",
    page: { posts: joined.posts },
  });
  expect(refresh).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ kind: "before", postId: id(50), perPage: 60 }),
    signal,
  );
  refresh.mockClear();
  expect(await load()).toMatchObject({
    status: "ready",
    page: { posts: joined.posts },
  });
  expect(refresh).not.toHaveBeenCalled();
  expect(account.readPostAnchor).not.toHaveBeenCalled();
});

test("rereads a network edge from the known post and respects retention, interruption and lack of progress", async () => {
  const current = page([12, 11], 10),
    expanded = page([12, 11, 10, 9]);
  const read = vi
    .fn()
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(expanded);
  const refresh = vi.fn().mockResolvedValue({ kind: "applied" });
  const native = {
    subscribeToChannelHistory: vi.fn(() => () => {}),
    readPostAnchor: vi.fn(),
    readChannelWindow: read,
    refreshChannelHistory: refresh,
  };
  const controller = new AbortController();
  const next = () =>
    readTimelineEdge(
      native,
      id(20),
      false,
      current,
      "older",
      id(10),
      true,
      controller.signal,
    );
  expect(await next()).toEqual({ status: "ready", page: expanded });
  expect(refresh).toHaveBeenCalledWith(
    {
      channelId: id(20),
      collapsedThreads: false,
      kind: "before",
      postId: id(11),
      perPage: 60,
    },
    controller.signal,
  );
  const cutoff = { ...page([12, 11]), firstInaccessiblePostTime: 500 };
  read
    .mockResolvedValue(current)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(cutoff);
  expect(await next()).toEqual({ status: "ready", page: cutoff });
  const reads = refresh.mock.calls.length;
  read.mockResolvedValueOnce(cutoff);
  expect(await next()).toEqual({ status: "ready", page: cutoff });
  expect(refresh).toHaveBeenCalledTimes(reads);
  expect(await next()).toEqual({ status: "unavailable" });
  refresh.mockImplementationOnce(async () => {
    controller.abort(Error("left channel"));
    return { kind: "applied" };
  });
  await expect(next()).rejects.toThrow("left channel");
  const up = {
    ...page([12, 11]),
    newer: { kind: "more" as const, postId: id(13) },
  };
  read.mockResolvedValueOnce(up).mockResolvedValueOnce(page([14, 13, 12, 11]));
  expect(
    (
      await readTimelineEdge(
        native,
        id(20),
        false,
        up,
        "newer",
        id(13),
        true,
        new AbortController().signal,
      )
    ).status,
  ).toBe("ready");
  expect(refresh.mock.lastCall?.[0]).toMatchObject({
    kind: "after",
    postId: id(12),
  });
});
