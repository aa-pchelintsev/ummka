import { expect, test, vi } from "vitest";
import { PostObservationSuperseded } from "../mattermost/message-anchors.ts";
import { reply, root } from "./navigation-app.test-utils.tsx";
import {
  readSavedThread,
  savedThreadSeed,
  threadHistoryAccount,
} from "./read-saved-thread.ts";
import { openThreadReplyWindow } from "./thread-reply-window.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

test("a new visit rechecks a saved refusal and only displays a newly readable SQLite window", async () => {
  const account = {
    prepareOpeningPosts: vi.fn(),
    readThreadWindow: vi.fn<WorkspaceConnection["readThreadWindow"]>(),
    readThreadPage: vi.fn<WorkspaceConnection["readThreadPage"]>(),
    readPostAnchor: vi.fn<WorkspaceConnection["readPostAnchor"]>(),
    readPostDestination: vi.fn<WorkspaceConnection["readPostDestination"]>(),
  };
  account.readPostAnchor.mockResolvedValue({
    post: root,
    postId: root.id,
    channelId: root.channelId,
    rootId: null,
  });
  const ready = {
    kind: "ready",
    root,
    replies: [],
    up: { kind: "end" },
    down: { kind: "end" },
  } as const;
  account.readThreadWindow
    .mockResolvedValueOnce({ kind: "unavailable", reason: "root" })
    .mockResolvedValueOnce({ ...ready, replies: [] });
  const address = {
    teamId: "t".repeat(26),
    channelId: root.channelId,
    rootId: root.id,
    collapsedThreads: false,
  };
  const signal = new AbortController().signal;
  const read = () =>
    readSavedThread(account, address, undefined, undefined, undefined, signal);
  await expect(read()).resolves.toMatchObject({ snapshot: ready });
  expect(account.readThreadPage).toHaveBeenCalledOnce();
  account.readThreadWindow.mockResolvedValue({
    kind: "unavailable",
    reason: "root",
  });
  await expect(read()).resolves.toMatchObject({
    snapshot: { kind: "unavailable", reason: "root" },
  });
});

test("a fresh visit to a deleted root exposes no draft or saved bodies", async () => {
  const refusal = { kind: "unavailable", reason: "deleted" } as const;
  const account = {
    prepareOpeningPosts: vi.fn(),
    readThreadWindow: vi.fn().mockResolvedValue(refusal),
    readThreadPage: vi.fn(),
    readPostAnchor: vi.fn(),
    readPostDestination: vi.fn(),
  };
  expect(
    await readSavedThread(
      account,
      {
        teamId: "t".repeat(26),
        channelId: root.channelId,
        rootId: root.id,
        collapsedThreads: true,
      },
      undefined,
      undefined,
      undefined,
      new AbortController().signal,
    ),
  ).toEqual({ snapshot: refusal });
  expect(account.readPostAnchor).not.toHaveBeenCalled();
  expect(account.readThreadPage).not.toHaveBeenCalled();
});

test("an empty forward refresh reads the signed tail even when its old reply cursor disappeared", async () => {
  const account = {
    lifetime: new AbortController().signal,
    completeThreadHistory: vi.fn(async () => {}),
    readSavedProfiles: vi.fn(),
    readThreadPage: vi
      .fn()
      .mockResolvedValue({ kind: "page", root, replies: [], next: null }),
    prepareOpeningPosts: vi.fn(),
    readThreadWindow: vi.fn<WorkspaceConnection["readThreadWindow"]>(
      async ({ position }) =>
        position.kind === "latest"
          ? {
              kind: "ready",
              root,
              replies: [],
              up: { kind: "end" },
              down: { kind: "end" },
            }
          : { kind: "unavailable", reason: "reply" },
    ),
  };
  const page = await threadHistoryAccount(
    account,
    "t".repeat(26),
  ).readThreadPage({
    rootId: root.id,
    channelId: root.channelId,
    collapsedThreads: true,
    direction: "down",
    cursor: { id: reply.id, createAt: reply.createAt },
  });
  expect(account.completeThreadHistory).toHaveBeenCalledWith(
    expect.objectContaining({ rootId: root.id }),
    false,
  );
  expect(page).toMatchObject({ kind: "page", stored: { root, replies: [] } });
});

test("deleting a saved reading anchor still prepares surviving quotes", async () => {
  const removed = new Set<string>();
  const address = { ...scope, teamId: "t".repeat(26) };
  const cards = [
    {
      fields: [],
      linkPreview: {
        kind: "permalink" as const,
        team: "",
        channelName: "",
        channelType: "D",
        channelId: root.channelId,
        postId: "x".repeat(26),
      },
    },
  ];
  const projected = [...cards];
  const account = {
    readThreadWindow: vi.fn<WorkspaceConnection["readThreadWindow"]>(
      async () => {
        removed.add(reply.id);
        return {
          kind: "ready",
          root: { ...root, cards },
          replies: [{ ...reply, cards }],
          up: { kind: "end" },
          down: { kind: "end" },
        };
      },
    ),
    prepareOpeningPosts: vi.fn<WorkspaceConnection["prepareOpeningPosts"]>(
      async (rows) => rows.map((row) => ({ ...row, cards: projected })),
    ),
    readThreadPage: vi.fn(),
    readPostAnchor: vi.fn(),
    readPostDestination: vi.fn(),
  };
  const signal = new AbortController().signal;
  const { snapshot } = await readSavedThread(
    account,
    address,
    { id: reply.id, top: 123, offset: 8, atEnd: false },
    undefined,
    undefined,
    signal,
    "open",
    true,
    removed,
  );
  expect(account.prepareOpeningPosts).toHaveBeenCalledExactlyOnceWith(
    [{ ...root, cards }],
    signal,
    expect.any(Function),
  );
  if (snapshot.kind !== "ready") throw Error("missing retained window");
  expect(snapshot.root.cards).toBe(projected);
  expect(snapshot.replies).toEqual([]);
});

test("uses a saved neighbor before trying to revalidate a deleted reading anchor", async () => {
  const account = {
    prepareOpeningPosts: vi.fn(),
    readThreadWindow: vi
      .fn<WorkspaceConnection["readThreadWindow"]>()
      .mockResolvedValueOnce({ kind: "unavailable", reason: "reply" })
      .mockResolvedValueOnce({
        kind: "ready",
        root,
        replies: [reply],
        up: { kind: "end" },
        down: { kind: "end" },
      }),
    readThreadPage: vi.fn(),
    readPostAnchor: vi.fn(() => new Promise<never>(() => {})),
    readPostDestination: vi.fn(),
  };
  const id = "x".repeat(26);
  const address = {
    teamId: "t".repeat(26),
    channelId: root.channelId,
    rootId: root.id,
    collapsedThreads: true,
  };
  const result = await readSavedThread(
    account,
    address,
    { id, nextId: reply.id, top: 123, offset: 8, atEnd: false },
    undefined,
    undefined,
    new AbortController().signal,
  );
  expect(result).toMatchObject({
    snapshot: { kind: "ready", replies: [reply] },
    place: { id: reply.id, top: 123, offset: 8 },
  });
  expect(account.readPostAnchor).not.toHaveBeenCalled();
});

test.each([
  "server",
  "SQLite",
  "cursor check",
  "profiles",
  "prepared return",
  "restored end",
  "live end",
])(
  "restores the current reading place after a delayed %s projection",
  async (stage) => {
    const atEnd = stage === "restored end" || stage === "live end";
    const rows = Array.from({ length: 180 }, (_, i) => ({
      ...reply,
      id: String(i + 1).padStart(26, "p"),
      createAt: i + 1,
    }));
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const account = {
      lifetime: new AbortController().signal,
      completeThreadHistory: vi.fn(async () => {}),
      readSavedProfiles: vi.fn(async () => {
        if (stage === "profiles") await held;
        return { profiles: {}, usernames: {} };
      }),
      readThreadPage: vi.fn(async () => {
        if (stage === "server") await held;
        return {
          kind: "page" as const,
          root: { ...root, rootId: "", messageSource: undefined },
          replies: (atEnd ? rows.slice(0, 60) : rows.slice(120)).map((r) => ({
            ...r,
            rootId: root.id,
            messageSource: undefined,
          })),
          next: null,
        };
      }),
      prepareOpeningPosts: vi.fn(),
      readThreadWindow: vi.fn<WorkspaceConnection["readThreadWindow"]>(
        async ({ position, limit }) => {
          if (
            stage === "SQLite" ||
            atEnd ||
            (stage === "cursor check" && limit === 1)
          )
            await held;
          return {
            kind: "ready",
            root,
            replies:
              (atEnd && position.kind !== "latest") ||
              (!atEnd &&
                position.kind === "around" &&
                position.postId === rows[11].id)
                ? rows.slice(0, 120)
                : rows.slice(60),
            up: { kind: "end" },
            down:
              position.kind === "latest"
                ? { kind: "end" }
                : { kind: "local", cursor: rows[119] },
          };
        },
      ),
    };
    let visible = rows[89].id;
    const adapter = threadHistoryAccount(account, "t".repeat(26));
    const place = () => ({
      id: visible,
      top: 32,
      atEnd,
    });
    if (stage === "prepared return") {
      const reader = openThreadReplyWindow(adapter, {
        rootId: root.id,
        channelId: root.channelId,
        collapsedThreads: true,
      });
      account.readThreadWindow.mockResolvedValueOnce({
        kind: "ready",
        root,
        replies: rows.slice(0, 120),
        up: { kind: "end" },
        down: { kind: "end" },
      });
      await reader.open();
      expect(reader.getSnapshot().replies).toHaveLength(120);
      visible = rows[11].id;
      const detach = reader.observeReadingPlace?.(place);
      await reader.refreshEvents(true, [], [], account.lifetime, visible);
      expect(reader.getSnapshot().replies.map((row) => row.id)).toContain(
        visible,
      );
      expect(account.readThreadPage).toHaveBeenCalledTimes(2);
      detach?.();
      reader.close();
      return;
    }
    if (stage === "profiles") {
      const reader = openThreadReplyWindow(
        adapter,
        { rootId: root.id, channelId: root.channelId, collapsedThreads: true },
        undefined,
        root,
        {
          root,
          replies: rows.slice(0, 120),
          up: { status: "end" },
          down: { status: "ready", cursor: rows[119] },
          cardRevisions: new Map(),
        },
      );
      reader.observeReadingPlace?.(place);
      const opening = reader.open();
      await vi.waitFor(() =>
        expect(account.readSavedProfiles).toHaveBeenCalled(),
      );
      visible = rows[11].id;
      release();
      await opening;
      expect(reader.getSnapshot().replies.map((row) => row.id)).toEqual(
        rows.slice(0, 120).map((row) => row.id),
      );
      expect(account.readThreadPage).toHaveBeenCalledOnce();
      reader.close();
      return;
    }
    adapter.observeReadingPlace(place);
    const read = adapter.readThreadPage(
      {
        rootId: root.id,
        channelId: root.channelId,
        collapsedThreads: true,
        direction: "down",
        cursor: rows[119],
      },
      undefined,
      stage === "restored end" ? "openingUnread" : true,
    );
    if (stage === "server")
      expect(account.readThreadWindow).not.toHaveBeenCalled();
    else
      await vi.waitFor(() =>
        expect(account.readThreadWindow).toHaveBeenCalledTimes(
          stage === "cursor check" ? 2 : 1,
        ),
      );
    visible = rows[11].id;
    release();
    const result = await read;
    expect(result).toMatchObject({
      kind: "page",
      stored: {
        replies: atEnd ? rows.slice(60) : rows.slice(0, 120),
        down: { status: atEnd ? "end" : "ready" },
      },
    });
  },
);

test.each([
  28,
  90,
  120,
  141,
  261,
  "latest",
  "new tail",
  "missing",
  "refused",
  "stalled",
  "restricted",
] as const)(
  "a signed projection keeps the visible range within its confirmed continuation (%s)",
  async (scenario) => {
    const count =
      typeof scenario === "number"
        ? scenario
        : scenario === "latest"
          ? 141
          : 28;
    const rows = numberedReplies(500);
    const start = scenario === "new tail" ? 30 : Math.min(434, 500 - count);
    const visible = rows.slice(start, start + count);

    const account = {
      lifetime: new AbortController().signal,
      completeThreadHistory: vi.fn(async () => {}),
      readSavedProfiles: vi.fn(async () => ({ profiles: {}, usernames: {} })),
      prepareOpeningPosts: vi.fn(),
      readThreadPage: vi.fn<WorkspaceConnection["readThreadPage"]>(
        async () => ({
          kind: "page",
          root: { ...root, rootId: "", messageSource: undefined },
          replies: rows
            .slice(351, 411)
            .reverse()
            .map((r) => ({
              ...r,
              rootId: root.id,
              messageSource: undefined,
            })),
          next: rows[351],
        }),
      ),
      readThreadWindow: vi.fn<WorkspaceConnection["readThreadWindow"]>(
        async ({ position, limit }) => {
          if (position.kind === "after") {
            if (scenario === "refused")
              return { kind: "unavailable", reason: "reply" };
            if (scenario === "missing") return { kind: "missing" };
            if (scenario === "stalled")
              return {
                kind: "ready",
                root,
                replies: [],
                up: { kind: "end" },
                down: { kind: "local", cursor: position.cursor },
              };
          }
          if (position.kind === "aroundCursor" && limit > 1)
            return {
              kind: "ready",
              root,
              replies: rows.slice(380, scenario === "refused" ? 439 : 500),
              up: { kind: "local", cursor: rows[380] },
              down: { kind: scenario === "refused" ? "restricted" : "end" },
            };
          const center =
            position.kind === "around"
              ? rows.findIndex((r) => r.id === position.postId)
              : 380;
          const from =
            position.kind === "latest"
              ? rows.length - limit
              : position.kind === "before"
                ? rows.findIndex((r) => r.id === position.cursor.id) - limit
                : position.kind === "after"
                  ? rows.findIndex((r) => r.id === position.cursor.id) + 1
                  : Math.max(
                      0,
                      Math.min(500 - limit, center - Math.floor(limit / 2)),
                    );
          const replies = rows.slice(from, from + limit);
          return {
            kind: "ready",
            root,
            replies,
            up: { kind: from === 0 ? "end" : "local", cursor: replies[0] },
            down:
              from + limit >= 500
                ? { kind: "end" }
                : { kind: "local", cursor: replies[limit - 1] },
          };
        },
      ),
    };
    const adapter = threadHistoryAccount(account, "t".repeat(26));
    const place = () => ({
      id: rows[start].id,
      top: 1642,
      atEnd: scenario === "latest" || scenario === "new tail",
      visibleCount: visible.length,
      visibleThrough: visible[count - 1],
    });
    if (
      scenario === "refused" ||
      scenario === "missing" ||
      scenario === "stalled"
    ) {
      const reader = openThreadReplyWindow(adapter, scope, undefined, root, {
        root,
        replies: rows.slice(411),
        up: { status: "ready", cursor: rows[411] },
        down: { status: "end" },
        cardRevisions: new Map(),
      });
      reader.observeReadingPlace?.(place);
      await reader.more("up");
      expect(account.readThreadPage).toHaveBeenCalledOnce();
      const view = reader.getSnapshot();
      expect(view.up.status).toBe("ready");
      expect(view.down.status).toBe(
        scenario === "refused" ? "restricted" : "end",
      );
      expect(view.replies.at(-1)?.id).toBe(
        rows[scenario === "refused" ? 438 : 499].id,
      );
      expect(
        account.readThreadWindow.mock.calls.filter(
          ([q]) => q.position.kind === "after",
        ),
      ).toHaveLength(1);
      reader.close();
      return;
    }
    const page = await adapter.readThreadPage(
      { ...scope, direction: "up", cursor: rows[411] },
      undefined,
      true,
    );
    if (page.kind !== "page") throw Error("Missing signed page");
    expect(page.stored?.replies.at(-1)?.id).toBe(rows[439].id);
    // The reader moved while the page was preparing authors.
    adapter.observeReadingPlace(place);
    if (scenario === "restricted") {
      account.readThreadWindow.mockResolvedValueOnce({
        kind: "ready",
        root,
        replies: rows.slice(440, 445),
        up: { kind: "local", cursor: rows[440] },
        down: { kind: "restricted" },
      });
    }
    const current = await page.recheckPlace?.();
    if (current?.kind !== "page")
      throw Error("The projected page clipped the viewport");
    if (scenario === "new tail") {
      expect(current.stored?.replies).toEqual(rows.slice(-120));
    } else if (scenario === "restricted") {
      expect(current.stored?.down.status).toBe("restricted");
      expect(current.stored?.replies.at(-1)?.id).toBe(rows[444].id);
    } else {
      expect(current.stored?.replies).toEqual(expect.arrayContaining(visible));
    }
    expect(current.recheckPlace?.()).toBeUndefined();
    expect(account.readThreadPage).toHaveBeenCalledOnce();
  },
);

test("both local edges keep the address, tuple and current paging signal", async () => {
  const readThreadWindow = vi
    .fn<WorkspaceConnection["readThreadWindow"]>()
    .mockResolvedValue({ kind: "missing" });
  const address = {
    teamId: "t".repeat(26),
    channelId: root.channelId,
    rootId: root.id,
    collapsedThreads: true,
  };
  const cursor = { id: reply.id, createAt: reply.createAt };
  const seed = savedThreadSeed({ readThreadWindow }, address, {
    kind: "ready",
    root,
    replies: [reply],
    up: { kind: "local", cursor },
    down: { kind: "local", cursor },
  });
  for (const direction of ["up", "down"] as const) {
    const signal = new AbortController().signal;
    await seed[direction].local?.(direction, cursor, signal);
    expect(readThreadWindow).toHaveBeenLastCalledWith(
      {
        ...address,
        position: { kind: direction === "up" ? "before" : "after", cursor },
        limit: 120,
      },
      { signal },
    );
  }
});

test("restores the pixel position within a root and selects its adjacent reply window", async () => {
  const snapshot = {
    kind: "ready",
    root,
    replies: [reply],
    up: { kind: "end" },
    down: { kind: "end" },
  } as const;
  const account = {
    prepareOpeningPosts: vi.fn(),
    readThreadWindow: vi.fn().mockResolvedValue(snapshot),
    readThreadPage: vi.fn(),
    readPostAnchor: vi.fn(),
    readPostDestination: vi.fn(),
  };
  const place = { top: 43, atEnd: false, nextId: reply.id };
  const address = {
    teamId: "t".repeat(26),
    channelId: root.channelId,
    rootId: root.id,
    collapsedThreads: true,
  };
  const result = await readSavedThread(
    account,
    address,
    place,
    undefined,
    undefined,
    new AbortController().signal,
  );
  expect(result).toEqual({ snapshot, place });
  expect(account.readThreadWindow).toHaveBeenCalledWith(
    {
      ...address,
      limit: 120,
      position: { kind: "around", postId: reply.id },
    },
    { signal: expect.any(AbortSignal) },
  );
  expect(
    await readSavedThread(
      account,
      address,
      { top: 43, atEnd: false },
      undefined,
      undefined,
      new AbortController().signal,
    ),
  ).toEqual({ snapshot, place: { top: 43, atEnd: false } });
});

function numberedReplies(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    ...reply,
    id: String(i + 1).padStart(26, "p"),
    createAt: root.createAt + i + 1,
    updateAt: root.createAt + i + 1,
  }));
}
const scope = {
  channelId: root.channelId,
  rootId: root.id,
  collapsedThreads: true,
};

test.each(["detached", "connected", "joined during preparation"] as const)(
  "a signed event prepares the new root and only connected replies (%s)",
  async (mode) => {
    const gap = mode === "detached";
    const joined = mode === "joined during preparation";
    const [prior, first, next] = numberedReplies(3);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const cards = [
      {
        fields: [],
        linkPreview: {
          team: "",
          channelName: "",
          kind: "permalink" as const,
          channelId: scope.channelId,
          postId: "x".repeat(26),
          channelType: "D" as const,
        },
      },
    ];
    const parent = {
      ...root,
      cards,
      cardRevision: { updateAt: root.updateAt, dispatch: 2 },
    };
    const linked = {
      ...next,
      cards,
      cardRevision: { updateAt: next.updateAt, dispatch: 2 },
    };
    const selected = joined
      ? [prior, first, linked]
      : gap
        ? [linked]
        : [first, linked];
    const projectedCards = [...cards];
    const prepareOpeningPosts = vi.fn<
      WorkspaceConnection["prepareOpeningPosts"]
    >(async (rows) =>
      rows.map((row) => (row.cards ? { ...row, cards: projectedCards } : row)),
    );
    if (joined)
      prepareOpeningPosts.mockImplementationOnce(async (rows) => {
        await pending;
        return rows.map((row) => ({ ...row, cards: projectedCards }));
      });
    const account = threadHistoryAccount(
      {
        lifetime: new AbortController().signal,
        readSavedProfiles: vi.fn(async () => ({ profiles: {}, usernames: {} })),
        completeThreadHistory: vi.fn(async () => {}),
        prepareOpeningPosts,
        readThreadPage: vi
          .fn()
          .mockResolvedValueOnce({
            kind: "page",
            root,
            replies: [first],
            next: null,
          })
          .mockResolvedValueOnce({
            kind: "page",
            root: parent,
            replies: joined ? [linked, prior] : [...selected].reverse(),
            next: joined ? prior : gap ? next : null,
          }),
        readThreadWindow: vi
          .fn()
          .mockResolvedValueOnce({
            kind: "ready",
            root,
            replies: [first],
            up: joined
              ? {
                  kind: "local",
                  cursor: { id: first.id, createAt: first.createAt },
                }
              : { kind: "end" },
            down: { kind: "end" },
          })
          .mockResolvedValueOnce({
            kind: "ready",
            root: parent,
            replies: selected,
            up: { kind: "end" },
            down: { kind: "end" },
          })
          .mockResolvedValueOnce({
            kind: "ready",
            root,
            replies: [prior],
            up: { kind: "end" },
            down: { kind: "end" },
          }),
      },
      "t".repeat(26),
    );
    const reader = openThreadReplyWindow(account, scope);
    try {
      await reader.open();
      const refresh = reader.refreshEvents(
        false,
        [
          {
            kind: "created",
            audience: { mentioned: false, following: false },
            notification: { image: false, otherFile: false },
            channelId: scope.channelId,
            postId: next.id,
            rootId: root.id,
          },
        ],
        [],
        new AbortController().signal,
      );
      if (joined) {
        await vi.waitFor(() =>
          expect(prepareOpeningPosts).toHaveBeenCalledOnce(),
        );
        await reader.more("up");
        expect(reader.getSnapshot().replies[0].id).toBe(prior.id);
        release();
      }
      await refresh;
      expect(reader.getSnapshot().replies.map((row) => row.id)).toEqual(
        joined
          ? [prior.id, first.id, next.id]
          : gap
            ? [first.id]
            : [first.id, next.id],
      );
      expect(reader.getSnapshot().down.status).toBe(gap ? "ready" : "end");
      expect(reader.getSnapshot().root?.cards).toBe(projectedCards);
      if (!gap)
        expect(reader.getSnapshot().replies.at(-1)?.cards).toBe(projectedCards);
      expect(
        prepareOpeningPosts.mock.calls.map(([rows]) =>
          rows.map((row) => row.id),
        ),
      ).toEqual(
        joined
          ? [[root.id], [prior.id, first.id, next.id]]
          : [gap ? [root.id] : [root.id, first.id, next.id]],
      );
    } finally {
      reader.close();
    }
  },
);

test.each(["sort cursor", "terminal reply"] as const)(
  "a saved tail check projects the remaining replies when the %s disappears",
  async (missing) => {
    const [first, previous, last, incoming] = numberedReplies(4);
    const signed = missing === "sort cursor" ? [last, incoming] : [last];
    const visible =
      missing === "sort cursor" ? [first, last, incoming] : [first, previous];
    const account = {
      lifetime: new AbortController().signal,
      completeThreadHistory: vi.fn(async () => {}),
      readSavedProfiles: vi.fn(async () => ({ profiles: {}, usernames: {} })),
      readThreadPage: vi.fn<WorkspaceConnection["readThreadPage"]>(
        async () => ({
          kind: "page",
          root: { ...root, rootId: "", messageSource: undefined },
          replies: signed.map((row) => ({
            ...row,
            rootId: root.id,
            messageSource: undefined,
          })),
          next: null,
        }),
      ),
      prepareOpeningPosts: vi.fn(),
      readThreadWindow: vi.fn<WorkspaceConnection["readThreadWindow"]>(
        async ({ position }) => {
          if (position.kind === "around") {
            if (missing === "sort cursor" && position.postId === previous.id)
              return { kind: "unavailable", reason: "reply" };
            if (missing === "terminal reply" && position.postId === last.id)
              return { kind: "missing" };
          }
          return {
            kind: "ready",
            root,
            replies: visible,
            up: { kind: "end" },
            down: { kind: "end" },
          };
        },
      ),
    };
    const reader = openThreadReplyWindow(
      threadHistoryAccount(account, "t".repeat(26)),
      scope,
      undefined,
      root,
      {
        root,
        replies: [first, previous, last],
        up: { status: "end" },
        down: { status: "end" },
        cardRevisions: new Map(),
      },
    );
    await reader.open();
    expect(account.readThreadPage.mock.calls[0][0]).toEqual({
      ...scope,
      direction: "down",
      cursor: { id: previous.id, createAt: previous.createAt },
    });
    expect(reader.getSnapshot().replies.map((row) => row.id)).toEqual(
      visible.map((row) => row.id),
    );
    expect(reader.getSnapshot().down.status).toBe("end");
    expect(reader.readReceiptWindow()).toMatchObject({
      atEnd: missing === "sort cursor",
      through: missing === "sort cursor" ? incoming.createAt : 0,
    });
    reader.close();
  },
);

test.each([false, true])(
  "rechecking access on a bounded saved-tail page keeps its continuation (continuation removed %s)",
  async (removed) => {
    const rows = numberedReplies(64);
    const scopeRows = rows.slice(2, 62);
    const continuation = scopeRows[scopeRows.length - 1];
    let accessChanged = false;
    let fresh = false;
    const readThreadPage = vi.fn<WorkspaceConnection["readThreadPage"]>(
      async () => {
        fresh = accessChanged;
        const replies =
          fresh && removed
            ? scopeRows.slice(0, -1).concat(rows[62])
            : scopeRows;
        const end = replies[replies.length - 1];
        return {
          kind: "page",
          root: { ...root, rootId: "", messageSource: undefined },
          replies: replies.map((row) => ({
            ...row,
            rootId: root.id,
            messageSource: undefined,
          })),
          next: { id: end.id, createAt: end.createAt },
        };
      },
    );
    const reader = openThreadReplyWindow(
      threadHistoryAccount(
        {
          lifetime: new AbortController().signal,
          completeThreadHistory: vi.fn(async () => {}),
          readSavedProfiles: vi.fn(async () => {
            if (!accessChanged) {
              accessChanged = true;
              reader.restrictHistory({
                kind: "unavailable",
                postId: removed ? continuation.id : "z".repeat(26),
              });
            }
            return { profiles: {}, usernames: {} };
          }),
          readThreadPage,
          prepareOpeningPosts: vi.fn(),
          readThreadWindow: vi.fn<WorkspaceConnection["readThreadWindow"]>(
            async ({ position }) => {
              if (position.kind !== "around") return { kind: "missing" };
              if (
                accessChanged &&
                removed &&
                position.postId === continuation.id
              )
                return { kind: "unavailable", reason: "reply" };
              const visible =
                fresh && removed
                  ? rows.slice(0, 61).concat(rows[62])
                  : rows.slice(0, 62);
              const end = visible[visible.length - 1];
              return {
                kind: "ready",
                root,
                replies: visible,
                up: { kind: "end" },
                down: {
                  kind: "remote",
                  cursor: { id: end.id, createAt: end.createAt },
                },
              };
            },
          ),
        },
        "t".repeat(26),
      ),
      scope,
      undefined,
      root,
      {
        root,
        replies: rows.slice(0, 3),
        up: { status: "end" },
        down: { status: "end" },
        cardRevisions: new Map(),
      },
    );
    await reader.open();
    expect(reader.getSnapshot().down.status).toBe("ready");
    expect(reader.getSnapshot().replies.at(-1)?.id).toBe(
      removed ? rows[62].id : continuation.id,
    );
    expect(reader.readReceiptWindow().atEnd).toBe(false);
    expect(readThreadPage).toHaveBeenCalledTimes(removed ? 2 : 1);
    reader.close();
  },
);

test("a superseded tail check obtains a fresh page before confirming the remaining window", async () => {
  const [first, previous, last] = numberedReplies(3);
  const readThreadPage = vi
    .fn<WorkspaceConnection["readThreadPage"]>()
    .mockRejectedValueOnce(new PostObservationSuperseded())
    .mockResolvedValueOnce({
      kind: "page",
      root: { ...root, rootId: "", messageSource: undefined },
      replies: [],
      next: null,
    });
  const reader = openThreadReplyWindow(
    threadHistoryAccount(
      {
        lifetime: new AbortController().signal,
        completeThreadHistory: vi.fn(async () => {}),
        readSavedProfiles: vi.fn(async () => ({ profiles: {}, usernames: {} })),
        readThreadPage,
        prepareOpeningPosts: vi.fn(),
        readThreadWindow: vi
          .fn<WorkspaceConnection["readThreadWindow"]>()
          .mockResolvedValue({
            kind: "ready",
            root,
            replies: [first, previous],
            up: { kind: "end" },
            down: { kind: "end" },
          }),
      },
      "t".repeat(26),
    ),
    scope,
    undefined,
    root,
    {
      root,
      replies: [first, previous, last],
      up: { status: "end" },
      down: { status: "end" },
      cardRevisions: new Map(),
    },
  );
  await reader.open();
  expect(readThreadPage).toHaveBeenCalledTimes(2);
  expect(readThreadPage.mock.calls[1]).toEqual(readThreadPage.mock.calls[0]);
  expect(reader.getSnapshot()).toMatchObject({
    replies: [first, previous],
    down: { status: "end" },
  });
  expect(reader.readReceiptWindow()).toMatchObject({
    atEnd: false,
    through: 0,
    rows: [],
  });
  reader.close();
});

test("reconciliation removes only genuine omissions when the reader scrolls outside the signed page", async () => {
  const rows = numberedReplies(180);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const absent = rows[150].id;
  const account = {
    lifetime: new AbortController().signal,
    completeThreadHistory: vi.fn(async () => {}),
    readSavedProfiles: vi.fn(async () => ({ profiles: {}, usernames: {} })),
    readThreadPage: vi.fn<WorkspaceConnection["readThreadPage"]>(async () => {
      await held;
      return {
        kind: "page",
        root: { ...root, rootId: "", messageSource: undefined },
        replies: rows
          .slice(120)
          .filter((r) => r.id !== absent)
          .map((r) => ({ ...r, rootId: root.id, messageSource: undefined })),
        next: null,
      };
    }),
    prepareOpeningPosts: vi.fn(),
    readThreadWindow: vi.fn<WorkspaceConnection["readThreadWindow"]>(
      async ({ position }) => ({
        kind: "ready",
        root,
        replies:
          position.kind === "around" && position.postId === rows[60].id
            ? rows.slice(0, 120)
            : rows.slice(120).filter((r) => r.id !== absent),
        up: { kind: "end" },
        down: { kind: "end" },
      }),
    ),
  };
  const reader = openThreadReplyWindow(
    threadHistoryAccount(account, "t".repeat(26)),
    scope,
    undefined,
    root,
    {
      root,
      replies: rows.slice(60),
      up: { status: "ready", cursor: rows[60] },
      down: { status: "end" },
      cardRevisions: new Map(),
    },
  );
  let visible = rows[120].id;
  reader.observeReadingPlace?.(() => ({ id: visible, top: 30, atEnd: false }));
  const observed = vi.fn();
  const reading = reader.refreshEvents(
    true,
    [],
    [],
    account.lifetime,
    visible,
    observed,
  );
  await vi.waitFor(() => expect(account.readThreadPage).toHaveBeenCalledOnce());
  visible = rows[60].id;
  release();
  await reading;
  expect(observed.mock.calls[0]?.[3]).toEqual([absent]);
  expect(reader.getSnapshot().replies.map((r) => r.id)).toEqual(
    rows.slice(0, 120).map((r) => r.id),
  );
  reader.close();
});

test.each(["up", "down"] as const)(
  "concurrent SQLite continuations keep the window published by the %s edge",
  async (first) => {
    const other = first === "up" ? "down" : "up";
    const rows = numberedReplies(240);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let waiting = true;
    const read = vi.fn(
      async (
        direction: "up" | "down",
        cursor: { id: string; createAt: number },
      ) => {
        if (waiting && direction === other) await held;
        const i = rows.findIndex((r) => r.id === cursor.id);
        const start = direction === "up" ? i - 60 : i + 1;
        const part = rows.slice(start, start + 60);
        return {
          kind: "ready" as const,
          root,
          replies: part,
          up:
            start === 0
              ? { kind: "end" as const }
              : { kind: "local" as const, cursor: part[0] },
          down:
            start + 60 === 240
              ? { kind: "end" as const }
              : { kind: "local" as const, cursor: part[59] },
        };
      },
    );
    const reader = openThreadReplyWindow(
      {
        lifetime: new AbortController().signal,
        prepareOpeningPosts: vi.fn(),
        readSavedProfiles: vi.fn(async () => ({ profiles: {}, usernames: {} })),
        readThreadPage: vi.fn(() => {
          throw Error("unexpected network read");
        }),
      },
      scope,
      undefined,
      root,
      {
        root,
        replies: rows.slice(60, 180),
        up: { status: "ready", cursor: rows[60], local: read },
        down: { status: "ready", cursor: rows[179], local: read },
        cardRevisions: new Map(),
      },
    );
    const pending = reader.more(other);
    await reader.more(first);
    const expected = first === "up" ? rows.slice(0, 120) : rows.slice(120);
    expect(reader.getSnapshot().replies).toEqual(expected);
    waiting = false;
    release();
    await pending;
    expect(reader.getSnapshot().replies).toEqual(expected);
    expect(reader.hasLocalEdge(other)).toBe(true);
    await reader.more(other);
    expect(reader.getSnapshot().replies).toEqual(rows.slice(60, 180));
    reader.close();
  },
);

test("a completed signed refresh keeps the older SQLite edge across a timestamp tie", async () => {
  const [older, next] = numberedReplies(2);
  const current = { ...next, createAt: older.createAt };
  const cursor = { id: current.id, createAt: current.createAt };
  const readThreadPage = vi
    .fn<WorkspaceConnection["readThreadPage"]>()
    .mockResolvedValueOnce({
      kind: "page",
      root: { ...root, rootId: "", messageSource: undefined },
      replies: [{ ...current, rootId: root.id, messageSource: undefined }],
      next: cursor,
    });
  const readThreadWindow = vi
    .fn<WorkspaceConnection["readThreadWindow"]>()
    .mockResolvedValueOnce({
      kind: "ready",
      root,
      replies: [current],
      up: { kind: "local", cursor },
      down: { kind: "end" },
    })
    .mockResolvedValueOnce({
      kind: "ready",
      root,
      replies: [older],
      up: { kind: "end" },
      down: {
        kind: "local",
        cursor: { id: older.id, createAt: older.createAt },
      },
    });
  const account = threadHistoryAccount(
    {
      lifetime: new AbortController().signal,
      readThreadPage,
      readThreadWindow,
      completeThreadHistory: vi.fn(async () => {}),
      prepareOpeningPosts: vi.fn(),
      readSavedProfiles: vi.fn(async () => ({ profiles: {}, usernames: {} })),
    },
    "t".repeat(26),
  );
  const reader = openThreadReplyWindow(account, scope);
  try {
    await reader.open();
    expect(reader.getSnapshot().replies.map((row) => row.id)).toEqual([
      current.id,
    ]);
    await reader.more("up");
    expect(readThreadPage).toHaveBeenCalledOnce();
    expect(readThreadWindow).toHaveBeenLastCalledWith(
      {
        ...scope,
        teamId: "t".repeat(26),
        position: { kind: "before", cursor },
        limit: 120,
      },
      { signal: expect.any(AbortSignal) },
    );
    expect(reader.getSnapshot().replies.map((row) => row.id)).toEqual([
      older.id,
      current.id,
    ]);
    expect(reader.getSnapshot().up.status).toBe("end");
  } finally {
    reader.close();
  }
});

test.each([false, true])(
  "signed overlap keeps the saved continuation outside the viewport (midpoint removed: %s)",
  async (removed) => {
    const rows = numberedReplies(181);
    const midpoint = rows[150].id;
    const stored = rows.filter((r) => !removed || r.id !== midpoint);
    const account = {
      lifetime: new AbortController().signal,
      completeThreadHistory: vi.fn(async () => {}),
      readSavedProfiles: vi.fn(async () => ({ profiles: {}, usernames: {} })),
      readThreadPage: vi.fn<WorkspaceConnection["readThreadPage"]>(
        async () => ({
          kind: "page",
          root: { ...root, rootId: "", messageSource: undefined },
          replies: rows
            .slice(121)
            .reverse()
            .map((r) => ({ ...r, rootId: root.id, messageSource: undefined })),
          next: rows[121],
        }),
      ),
      prepareOpeningPosts: vi.fn(),
      readThreadWindow: vi.fn<WorkspaceConnection["readThreadWindow"]>(
        async ({ position }) => {
          if (
            removed &&
            position.kind === "around" &&
            position.postId === midpoint
          )
            return { kind: "unavailable", reason: "reply" };
          if (position.kind === "after") {
            const start =
              stored.findIndex((r) => r.id === position.cursor.id) + 1;
            const replies = stored.slice(start, start + 60);
            return {
              kind: "ready",
              root,
              replies,
              up: { kind: "local", cursor: replies[0] },
              down:
                start + 60 >= stored.length
                  ? { kind: "end" }
                  : { kind: "local", cursor: replies[replies.length - 1] },
            };
          }
          const start =
            position.kind === "around" && position.postId === rows[60].id
              ? 0
              : 61;
          const replies = stored.slice(start, start + 120);
          return {
            kind: "ready",
            root,
            replies,
            up: start ? { kind: "local", cursor: replies[0] } : { kind: "end" },
            down: start
              ? { kind: "end" }
              : { kind: "local", cursor: replies[119] },
          };
        },
      ),
    };
    const reader = openThreadReplyWindow(
      threadHistoryAccount(account, "t".repeat(26)),
      scope,
      undefined,
      root,
      {
        root,
        replies: rows.slice(60, 180),
        up: { status: "ready", cursor: rows[60] },
        down: { status: "end" },
        cardRevisions: new Map(),
      },
    );
    reader.observeReadingPlace?.(() => ({
      id: rows[60].id,
      top: 15,
      atEnd: false,
    }));
    await reader.refreshEvents(
      false,
      [
        {
          kind: "created",
          rootId: root.id,
          channelId: root.channelId,
          postId: rows[180].id,
          audience: { mentioned: false, following: true },
          notification: {},
        },
      ],
      [],
      account.lifetime,
    );
    expect(reader.getSnapshot().replies).toEqual(rows.slice(0, 120));
    expect(reader.hasLocalEdge("down")).toBe(true);
    if (removed)
      expect(account.readThreadWindow).toHaveBeenCalledWith(
        expect.objectContaining({
          position: { kind: "around", postId: midpoint },
        }),
        { signal: expect.any(AbortSignal) },
      );
    await reader.more("down");
    if (reader.hasLocalEdge("down")) await reader.more("down");
    expect(reader.getSnapshot().replies.at(-1)).toEqual(rows[180]);
    expect(account.readThreadPage).toHaveBeenCalledOnce();
    reader.close();
  },
);

test("revoking a local cursor while author profiles load keeps only its accessible side", async () => {
  const rows = numberedReplies(12);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const readSavedProfiles = vi.fn(async () => {
    await held;
    return { profiles: {}, usernames: {} };
  });
  const local = vi.fn(async () => ({
    kind: "ready" as const,
    root,
    replies: rows.slice(6),
    up: { kind: "local" as const, cursor: rows[6] },
    down: { kind: "end" as const },
  }));
  const reader = openThreadReplyWindow(
    {
      lifetime: new AbortController().signal,
      readThreadPage: vi.fn(),
      prepareOpeningPosts: vi.fn(),
      readSavedProfiles,
    },
    scope,
    undefined,
    root,
    {
      root,
      replies: rows.slice(0, 6),
      up: { status: "end" },
      down: { status: "ready", cursor: rows[5], local },
      cardRevisions: new Map(),
    },
  );
  const pending = reader.more("down");
  await vi.waitFor(() => expect(readSavedProfiles).toHaveBeenCalledOnce());
  reader.restrictHistory({ kind: "unavailable", postId: rows[5].id });
  expect(reader.getSnapshot().down.status).toBe("restricted");
  release();
  await pending;
  expect(reader.getSnapshot()).toMatchObject({
    root,
    replies: rows.slice(0, 5),
    down: { status: "restricted" },
  });
  expect(reader.hasLocalEdge("down")).toBe(false);
  reader.close();
});

test.each(["up", "down"] as const)(
  "a signed %s page checks the deleted cursor's sort position before showing its neighbors",
  async (direction) => {
    const [before, anchor, after] = numberedReplies(3);
    const next = direction === "up" ? before : after;
    const at = { id: anchor.id, createAt: anchor.createAt };
    const readThreadWindow = vi.fn<WorkspaceConnection["readThreadWindow"]>(
      async ({ position }) => {
        if (position.kind === "around" && position.postId === anchor.id)
          return { kind: "unavailable", reason: "reply" };
        return {
          kind: "ready",
          root,
          replies: [next],
          up: { kind: "end" },
          down: { kind: "end" },
        };
      },
    );
    const reader = threadHistoryAccount(
      {
        lifetime: new AbortController().signal,
        completeThreadHistory: vi.fn(async () => {}),
        readSavedProfiles: vi.fn(async () => ({ profiles: {}, usernames: {} })),
        prepareOpeningPosts: vi.fn(),
        readThreadWindow,
        readThreadPage: vi.fn<WorkspaceConnection["readThreadPage"]>(
          async () => ({
            kind: "page",
            root: { ...root, rootId: "", messageSource: undefined },
            replies: [{ ...next, rootId: root.id, messageSource: undefined }],
            next: null,
          }),
        ),
      },
      "t".repeat(26),
    );
    const result = await reader.readThreadPage({
      ...scope,
      direction,
      cursor: at,
    });
    expect(result).toMatchObject({
      kind: "page",
      replies: [{ id: next.id }],
      continuation: at,
    });
    expect(readThreadWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        position: { kind: "aroundCursor", cursor: at },
        limit: 1,
      }),
      { signal: undefined },
    );
  },
);

test.each(["SQLite", "during author load", "interior reply"] as const)(
  "a signed forward page keeps its permitted side when its cursor is refused by %s",
  async (stage) => {
    const rows = numberedReplies(12);
    let refused = false;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const account = {
      lifetime: new AbortController().signal,
      completeThreadHistory: vi.fn(async () => {}),
      readSavedProfiles: vi.fn(async () => {
        if (stage !== "SQLite") await held;
        return { profiles: {}, usernames: {} };
      }),
      readThreadPage: vi.fn<WorkspaceConnection["readThreadPage"]>(
        async () => ({
          kind: "page",
          root: { ...root, rootId: "", messageSource: undefined },
          replies: rows
            .slice(6)
            .map((r) => ({ ...r, rootId: root.id, messageSource: undefined })),
          next: null,
        }),
      ),
      prepareOpeningPosts: vi.fn(),
      readThreadWindow: vi.fn<WorkspaceConnection["readThreadWindow"]>(
        async ({ position }) => {
          if (
            stage === "SQLite" &&
            position.kind === "aroundCursor" &&
            position.cursor.id === rows[5].id
          )
            return { kind: "unavailable", reason: "reply" };
          return {
            kind: "ready",
            root,
            replies:
              stage === "interior reply"
                ? refused
                  ? rows.slice(0, 8)
                  : rows
                : rows.slice(6),
            up: { kind: "remote", cursor: rows[6] },
            down: refused ? { kind: "restricted" } : { kind: "end" },
          };
        },
      ),
    };
    const reader = openThreadReplyWindow(
      threadHistoryAccount(account, "t".repeat(26)),
      scope,
      undefined,
      root,
      {
        root,
        replies: rows.slice(0, 6),
        up: { status: "end" },
        down: { status: "ready", cursor: rows[5] },
        cardRevisions: new Map(),
      },
    );
    const pending = reader.more("down");
    if (stage !== "SQLite") {
      await vi.waitFor(() =>
        expect(account.readSavedProfiles).toHaveBeenCalledOnce(),
      );
      refused = true;
      reader.restrictHistory({
        kind: "unavailable",
        postId: rows[stage === "interior reply" ? 8 : 5].id,
      });
    }
    release();
    await pending;
    expect(reader.getSnapshot()).toMatchObject({
      root,
      replies: rows.slice(0, stage === "interior reply" ? 8 : 5),
      down: { status: "restricted" },
    });
    reader.close();
  },
);

test.each(["down", "up"] as const)(
  "the %s local continuation stops at a newly refused interior reply",
  async (direction) => {
    const rows = numberedReplies(12);
    const down = direction === "down";
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const readSavedProfiles = vi.fn(async () => {
      await held;
      return { profiles: {}, usernames: {} };
    });
    const local = vi.fn(async () => ({
      kind: "ready" as const,
      root,
      replies: down ? rows.slice(6) : rows.slice(0, 6),
      up: { kind: "end" as const },
      down: { kind: "end" as const },
    }));
    const reader = openThreadReplyWindow(
      {
        lifetime: new AbortController().signal,
        readThreadPage: vi.fn(),
        prepareOpeningPosts: vi.fn(),
        readSavedProfiles,
      },
      scope,
      undefined,
      root,
      {
        root,
        replies: down ? rows.slice(0, 6) : rows.slice(6),
        up: down
          ? { status: "end" }
          : { status: "ready", local, cursor: rows[6] },
        down: down
          ? { status: "ready", local, cursor: rows[5] }
          : { status: "end" },
        cardRevisions: new Map(),
      },
    );
    const pending = reader.more(direction);
    await vi.waitFor(() => expect(readSavedProfiles).toHaveBeenCalledOnce());
    reader.restrictHistory({
      kind: "unavailable",
      postId: rows[down ? 8 : 3].id,
    });
    release();
    await pending;
    expect(reader.getSnapshot().replies).toEqual(
      down ? rows.slice(0, 8) : rows.slice(4),
    );
    expect(reader.getSnapshot()[direction].status).toBe("restricted");
    reader.close();
  },
);

test.each([
  [
    "unchanged unread",
    { unreadReplies: 2, lastReplyAt: 300, lastViewedAt: 100 },
    "around",
  ],
  [
    "read elsewhere",
    { unreadReplies: 0, lastReplyAt: 300, lastViewedAt: 300 },
    "around",
  ],
  [
    "new unread",
    { unreadReplies: 3, lastReplyAt: 400, lastViewedAt: 100 },
    "unread",
  ],
  [
    "mark moved back",
    { unreadReplies: 3, lastReplyAt: 300, lastViewedAt: 50 },
    "unread",
  ],
] as const)("reopens a parked thread with %s", async (_label, mark, kind) => {
  const account = {
    prepareOpeningPosts: vi.fn(),
    readThreadWindow: vi
      .fn()
      .mockResolvedValue({ kind: "ready", root, replies: [reply] }),
    readThreadPage: vi.fn(),
    readPostAnchor: vi.fn(),
    readPostDestination: vi.fn(),
  };
  const address = {
    teamId: "t".repeat(26),
    channelId: root.channelId,
    rootId: root.id,
    collapsedThreads: true,
  };
  const place = {
    id: reply.id,
    top: 123,
    atEnd: false,
    markAtLeave: { unreadReplies: 2, lastReplyAt: 300, lastViewedAt: 100 },
  };
  const signal = new AbortController().signal;
  const opened = await readSavedThread(
    account,
    address,
    place,
    undefined,
    mark,
    signal,
  );
  expect(account.readThreadWindow.mock.calls[0][0].position).toEqual(
    kind === "around"
      ? { kind, postId: reply.id }
      : { kind, lastViewedAt: mark.lastViewedAt },
  );
  expect(Boolean(opened.place)).toBe(kind === "around");
  await readSavedThread(account, address, place, reply, mark, signal);
  expect(account.readThreadWindow.mock.lastCall?.[0].position).toEqual({
    kind: "around",
    postId: reply.id,
  });
});

test.each(["ready", "missing", "unavailable"] as const)(
  "a deleted addressed reply uses its saved position when the interval is %s",
  async (kind) => {
    const target = { id: "x".repeat(26), createAt: 123 };
    const window = {
      kind: "ready",
      root,
      replies: [reply],
      up: { kind: "end" },
      down: { kind: "end" },
    } as const;
    const result =
      kind === "ready"
        ? window
        : kind === "missing"
          ? { kind }
          : { kind, reason: "channel" };
    const account = {
      prepareOpeningPosts: vi.fn(),
      readThreadWindow: vi
        .fn()
        .mockResolvedValueOnce(result)
        .mockResolvedValueOnce(window),
      readThreadPage: vi.fn(),
      readPostAnchor: vi.fn(),
      readPostDestination: vi.fn(),
    };
    const opened = await readSavedThread(
      account,
      { ...scope, teamId: "t".repeat(26) },
      undefined,
      target,
      undefined,
      new AbortController().signal,
      "open",
      true,
      new Set([target.id]),
    );
    expect(opened.snapshot).toEqual(kind === "missing" ? window : result);
    expect(
      account.readThreadWindow.mock.calls.map(([q]) => q.position),
    ).toEqual([
      { kind: "aroundCursor", cursor: target },
      ...(kind === "missing" ? [{ kind: "latest" }] : []),
    ]);
    expect(account.readPostAnchor).not.toHaveBeenCalled();
    expect(account.readPostDestination).not.toHaveBeenCalled();
    expect(account.readThreadPage).not.toHaveBeenCalled();
  },
);

test("a missing confirmed unread boundary opens with the root even when the parked replies are cached", async () => {
  const account = {
    prepareOpeningPosts: vi.fn(),
    readThreadWindow: vi.fn<WorkspaceConnection["readThreadWindow"]>(
      async ({ position }) =>
        position.kind === "unread"
          ? { kind: "missing" }
          : {
              kind: "ready",
              root,
              replies: [reply],
              up: { kind: "end" },
              down: { kind: "end" },
            },
    ),
    readThreadPage: vi.fn(),
    readPostAnchor: vi.fn(),
    readPostDestination: vi.fn(),
  };
  const place = {
    id: reply.id,
    top: 123,
    atEnd: false,
    markAtLeave: { unreadReplies: 0, lastViewedAt: 120 },
  };
  const result = await readSavedThread(
    account,
    { ...scope, teamId: "t".repeat(26) },
    place,
    undefined,
    { unreadReplies: 81, lastViewedAt: 39 },
    new AbortController().signal,
    "prepare",
  );
  expect(result).toEqual({ snapshot: { kind: "missing" } });
  expect(account.readThreadWindow.mock.calls.map(([q]) => q.position)).toEqual([
    { kind: "unread", lastViewedAt: 39 },
  ]);
});
