import {
  deferred,
  inboxRow,
  mount,
} from "./workspace-thread-mount.test-utils.tsx";

// Install the native mocks before importing Tauri.

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import * as buildPlatform from "../build-platform";
import { isAndroid } from "../build-platform.ts";
import type { PendingPost } from "../mattermost/account-delivery.ts";
import { accountEventConnections } from "../mattermost/account-event-connections.ts";
import type {
  LocalChannelWindow,
  LocalPost,
} from "../mattermost/local-history.ts";
import * as accountRest from "../mattermost/native-rest.ts";
import * as scrollRange from "./timeline-scroll-range.ts";
import { setTimelineScrollTop } from "./timeline-viewport.ts";
import type { OpenEventTarget } from "./use-account-post-observer.ts";
import {
  design,
  foreign,
  general,
  liveReply,
  liveRoot,
  localRoot,
  page,
  reply,
  root,
  secondRoot,
  team,
  userId,
} from "./workspace-thread.test-utils.ts";
import { liveWorkspace } from "./workspace-thread-actions.test-utils.tsx";

async function unreadWorkspace({
  focusedTail,
  gap = 0,
  burst = false,
}: {
  focusedTail?: "complete" | "omitted" | "removed";
  gap?: number;
  burst?: boolean | (() => boolean);
} = {}) {
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  const live = liveWorkspace();
  const { account } = live;
  const initial = localRoot();
  const own = {
    ...initial,
    id: "m".repeat(26),
    createAt: 300,
    updateAt: 300,
    message: "Own live message",
  };
  const peer = {
    ...initial,
    id: "n".repeat(26),
    userId: foreign,
    createAt: 300,
    updateAt: 300,
    message: "Peer live message",
  };
  const later = {
    ...peer,
    id: "j".repeat(26),
    createAt: 301,
    updateAt: 301,
    message: "Second peer live message",
  };
  const past = {
    ...initial,
    id: "p".repeat(26),
    createAt: 40,
    updateAt: 40,
    message: "Earlier cached message",
  };
  const page = {
    posts: [initial],
    older: { kind: "more" as const, postId: initial.id },
    newer: { kind: "end" as const },
    firstInaccessiblePostTime: 0,
  };
  const between = Array.from({ length: gap }, (_, index) => ({
    ...initial,
    id: index.toString(36).padStart(26, "g"),
    createAt: 200 - index,
    updateAt: 200 - index,
    message: `Intervening post ${index}`,
  }));
  const olderPage = {
    ...page,
    posts: [...between.slice(-20), initial, past],
    older: { kind: "end" as const },
    newer: { kind: "more" as const, postId: initial.id },
  };
  const tail = () => [
    ...((typeof burst === "function" ? burst() : burst) ? [later] : []),
    peer,
    own,
    ...between,
    initial,
  ];
  await waitFor(() =>
    expect(account.readChannelWindow).toHaveBeenCalledTimes(2),
  );
  let latest = page;
  let earlier = false;
  account.readChannelWindow.mockImplementation(async (query) => {
    if (query.kind === "around" && query.older === 60) {
      earlier = true;
      if (query.newer > 20) {
        const at = latest.posts.findIndex((post) => post.id === query.postId);
        if (at >= 0)
          return {
            ...olderPage,
            posts: [
              ...latest.posts.slice(Math.max(0, at - query.newer), at + 1),
              past,
            ],
            newer: latest.newer,
          };
      }
    }
    return query.kind === "around" && earlier ? olderPage : latest;
  });
  account.refreshChannelHistory.mockImplementation(
    async ({ kind, channelId }, signal) => {
      if (
        channelId === general &&
        (kind === "latest" || (focusedTail && kind === "focused"))
      ) {
        const focused = kind === "focused";
        const currentTail = tail();
        const published =
          focused && focusedTail !== "complete" ? [own, initial] : currentTail;
        latest = {
          ...page,
          posts:
            focused && focusedTail === "removed"
              ? currentTail.filter(({ id }) => id !== peer.id)
              : currentTail,
        };
        account.notifyChannelHistoryChanged(
          channelId,
          signal,
          [
            ...published.map((post) => ({ kind: "save" as const, ...post })),
            ...(focused && focusedTail === "removed"
              ? [{ kind: "remove" as const, id: peer.id, channelId }]
              : []),
          ],
          published.map(({ id }) => id),
        );
      }
      return { kind: "applied" };
    },
  );

  const row = (await screen.findByText(initial.message)).closest("article");
  const pane = row?.closest<HTMLElement>(".timeline-scroll");
  if (!row || !pane) throw Error("Missing channel timeline");
  Object.defineProperties(pane, {
    clientHeight: { value: 200 },
    scrollHeight: { configurable: true, value: 800 },
  });
  vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 390, 200),
  );
  vi.spyOn(row, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 130 - pane.scrollTop, 390, 40),
  );
  setTimelineScrollTop(pane, 42);
  fireEvent.scroll(pane);
  account.refreshChannelHistory.mockClear();
  const finishAndPageBack = async () => {
    pane.scrollTop = pane.scrollHeight - pane.clientHeight;
    fireEvent.scroll(pane);
    fireEvent.click(
      screen.getByRole("button", { name: "Show earlier messages" }),
    );
    await screen.findByText(past.message);
    pane.scrollTop = 42;
    fireEvent.scroll(pane);
    expect(account.readChannelWindow).toHaveBeenCalledWith(
      {
        kind: "around",
        channelId: general,
        collapsedThreads: true,
        postId: root.id,
        newer: expect.any(Number),
        older: 60,
      },
      { signal: expect.any(AbortSignal) },
    );
  };
  return { ...live, pane, own, peer, later, past, finishAndPageBack };
}

test.each(["rendered empty page", "no saved page"] as const)(
  "a late first peer is live only when the channel already has a baseline (%s)",
  async (baseline) => {
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    const eventSlot: { current: OpenEventTarget | null } = { current: null };
    const pending: PendingPost = {
      pendingId: "local-empty-channel",
      channelId: design,
      rootId: null,
      sequence: 1,
      createdAt: 200,
      previousLogin: false,
      attempt: 1,
      refusal: null,
      confirmedPostId: null,
      files: [],
      message: "A long outgoing message still being read. ".repeat(90).trim(),
    };
    const peer = {
      ...localRoot(),
      channelId: design,
      id: "h".repeat(26),
      userId: foreign,
      createAt: 300,
      updateAt: 300,
      message: "First peer in this channel",
    };
    const account = mount(true, true, { eventSlot, pending });
    await screen.findByText(root.message);
    const saved: LocalChannelWindow = {
      posts: [],
      older: { kind: "end" },
      newer: { kind: "end" },
      firstInaccessiblePostTime: 0,
    };
    let publishFirst = false;
    let confirmed = false;
    account.readChannelWindow.mockImplementation(async ({ channelId }) => {
      if (channelId !== design) return { ...saved, posts: [localRoot()] };
      if (confirmed) return { ...saved, posts: [peer] };
      return baseline === "rendered empty page" ? saved : null;
    });
    account.refreshChannelHistory.mockImplementation(async (query, signal) => {
      if (
        query.channelId === design &&
        query.kind === "latest" &&
        publishFirst &&
        !confirmed
      ) {
        confirmed = true;
        account.notifyChannelHistoryChanged(
          design,
          signal,
          [{ ...peer, kind: "save" }],
          [peer.id],
        );
      }
      return { kind: "applied" };
    });
    fireEvent.click(await screen.findByRole("button", { name: "Design" }));
    const outgoing = (await screen.findByText(pending.message)).closest(
      "article",
    );
    const pane = outgoing?.closest<HTMLElement>(".timeline-scroll");
    if (!pane || !outgoing) throw Error("Missing the outgoing reading row");
    await waitFor(() =>
      expect(
        account.readChannelWindow.mock.calls.filter(
          ([read]) => read.channelId === design,
        ),
      ).toHaveLength(2),
    );
    Object.defineProperties(pane, {
      clientHeight: { value: 200 },
      scrollHeight: { value: 800 },
    });
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 390, 200),
    );
    vi.spyOn(outgoing, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, -pane.scrollTop, 390, 720),
    );
    pane.scrollTop = 42;
    fireEvent.scroll(pane);
    const target = eventSlot.current;
    if (!target) throw Error("Missing the signed channel event receiver");
    publishFirst = true;
    await act(async () => target.apply({ kind: "reconcile" }, target.signal));
    const incoming = (await screen.findByText(peer.message)).closest("article");
    expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
    await act(async () =>
      target.apply(
        {
          kind: "posts",
          changes: [{ ...liveRoot, channelId: design, postId: peer.id }],
        },
        target.signal,
      ),
    );
    expect(pane.scrollTop).toBe(42);
    const divider = screen.queryByRole("separator", {
      name: "Unread messages",
    });
    if (baseline === "no saved page") {
      expect(divider).toBeNull();
      expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
    } else {
      expect(divider?.closest("[data-live-unread]")?.nextElementSibling).toBe(
        incoming,
      );
      fireEvent.click(screen.getByRole("button", { name: "New messages" }));
      expect(document.activeElement).toBe(incoming);
    }
  },
);

test.each(["channel", "thread"] as const)(
  "a hidden workspace restores its reading position and unread divider in the %s",
  async (surface) => {
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("visible");
    try {
      const {
        account,
        openThread,
        deliver,
        pane: channelPane,
        peer,
      } = await unreadWorkspace();
      const thread = surface === "thread" ? await openThread() : null;
      const room = thread ? within(thread) : screen;
      const pane = thread
        ? room.getByRole("region", { name: "Replies" })
        : channelPane;
      const draft = room.getByRole<HTMLTextAreaElement>("textbox", {
        name: thread ? "Reply in thread…" : "Message #General…",
      });
      fireEvent.change(draft, { target: { value: "Keep the reading draft" } });
      const earlier = await room.findByText(
        thread ? reply.message : root.message,
      );
      const row = earlier.closest("article");
      if (!row) throw Error("Missing the previously visible reading row");
      const threadIncoming = {
        ...reply,
        id: liveReply.postId,
        createAt: peer.createAt,
        updateAt: peer.updateAt,
        message: peer.message,
        userId: peer.userId,
      };
      const incoming = thread ? threadIncoming : peer;
      if (thread) {
        account.readThreadPage.mockResolvedValue({
          ...page,
          replies: [reply, threadIncoming],
        });
      }
      let scrollTop = 600;
      const scrollHeight = () =>
        pane.querySelector(`[data-post-id="${incoming.id}"]`) ? 1080 : 800;
      Object.defineProperties(pane, {
        ...(thread && { clientHeight: { value: 200 } }),
        scrollHeight: { configurable: true, get: scrollHeight },
        scrollTop: {
          get: () => scrollTop,
          set: (top) => {
            scrollTop = Math.min(top, scrollHeight() - pane.clientHeight);
          },
        },
      });
      vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 390, 200),
      );
      vi.spyOn(row, "getBoundingClientRect").mockImplementation(
        () => new DOMRect(0, 630 - pane.scrollTop, 390, 80),
      );
      fireEvent.scroll(pane);
      expect(pane.hasAttribute("data-reading-end")).toBe(true);
      const reads = account.markFollowedThreadRead.mock.calls.length;
      const separator = thread ? "Unread replies" : "Unread messages";
      expect(room.queryByRole("separator", { name: separator })).toBeNull();
      visibility.mockReturnValue("hidden");
      fireEvent(document, new Event("visibilitychange"));
      await deliver(thread ? liveReply : { ...liveRoot, postId: incoming.id });
      const next = await room.findByText(incoming.message);
      expect(pane.scrollTop).toBe(600);
      const divider = room.getByRole("separator", { name: separator });
      expect(divider.closest("[data-live-unread]")?.nextElementSibling).toBe(
        next.closest("article"),
      );
      expect(account.markFollowedThreadRead).toHaveBeenCalledTimes(reads);

      visibility.mockReturnValue("visible");
      fireEvent(document, new Event("visibilitychange"));
      expect(room.getByText(earlier.textContent ?? "").closest("article")).toBe(
        row,
      );
      const follows = thread && buildPlatform.targetPlatform === "darwin";
      expect(pane.scrollTop).toBe(follows ? 880 : 600);
      if (!follows) expect(row.getBoundingClientRect().top).toBe(30);
      expect(room.getByRole("separator", { name: separator })).toBe(divider);
      expect(draft.value).toBe("Keep the reading draft");
    } finally {
      visibility.mockRestore();
    }
  },
);

test.each([
  { name: "passive clamp", pixels: null },
  ...(isAndroid
    ? [
        { name: "Android at 60 physical pixels", pixels: 60 },
        { name: "Android at 61 physical pixels", pixels: 61 },
      ]
    : []),
])(
  "a signed reply preserves the reader's append decision after $name",
  async ({ pixels }) => {
    const { account, openThread, deliver } = liveWorkspace();
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    const thread = within(await openThread());
    const pane = thread.getByRole("region", { name: "Replies" });
    const row = (await thread.findByText(reply.message)).closest("article");
    if (!row) throw Error("Missing previously rendered reply");
    const peer = {
      ...reply,
      id: liveReply.postId,
      userId: foreign,
      createAt: 300,
      updateAt: 300,
      message: "Appended signed reply",
    };
    account.readThreadPage.mockResolvedValue({
      ...page,
      replies: [reply, peer],
    });
    const zoom = pixels === null ? 1 : 4;
    vi.stubGlobal("devicePixelRatio", 2.625);
    let extent = 800;
    const height = () =>
      extent + (pane.querySelector(`[data-post-id="${peer.id}"]`) ? 240 : 0);
    const start = pixels === null ? 160 : 600 - pixels / (2.625 * zoom);
    let offset = start;
    Object.defineProperties(pane, {
      currentCSSZoom: { value: zoom },
      clientHeight: { value: 200 },
      scrollHeight: { get: height },
      scrollTop: {
        get: () => offset,
        set: (value: number) => {
          offset = Math.min(value, height() - 200);
        },
      },
    });
    vi.spyOn(scrollRange, "clampedTimelineOffset").mockImplementation(
      (_el, requested) => Math.min(requested, height() - 200),
    );
    vi.spyOn(pane, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, 390, 200 * zoom),
    );
    vi.spyOn(row, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, (start + 20 - offset) * zoom, 390, 80 * zoom),
    );
    fireEvent.scroll(pane);
    if (pixels === null) {
      extent = 320;
      pane.scrollTop = start;
      fireEvent.scroll(pane);
      expect(offset).toBe(120);
      extent = 800;
    }
    await deliver(liveReply);
    await thread.findByText(peer.message);
    expect(offset).toBeCloseTo(pixels === 60 ? 840 : start, 4);
  },
);

test.each([
  { id: "z".repeat(26), at: 200, top: 840 },
  { id: "a".repeat(26), at: 200, top: 591 },
  { id: "a".repeat(26), at: 201, top: 840 },
])(
  "reconciliation replaces a missing reply tail and respects thread order ($id, $at)",
  async ({ id, at, top }) => {
    const { account, openThread, target } = liveWorkspace();
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    const thread = within(await openThread());
    const pane = thread.getByRole("region", { name: "Replies" });
    const previous = (await thread.findByText(reply.message)).closest(
      "article",
    );
    if (!previous) throw Error("Missing previously rendered reply");
    const peer = {
      ...reply,
      id,
      userId: foreign,
      message: "Replacement reply",
      createAt: at,
      updateAt: at,
    };
    account.readThreadPage.mockResolvedValue({ ...page, replies: [peer] });
    const height = () =>
      pane.querySelector(`[data-post-id="${id}"]`) ? 1040 : 800;
    let offset = 591;
    Object.defineProperties(pane, {
      clientHeight: { value: 200 },
      scrollHeight: { get: height },
      scrollTop: {
        get: () => offset,
        set: (value: number) => {
          offset = Math.min(value, height() - 200);
        },
      },
    });
    vi.spyOn(scrollRange, "clampedTimelineOffset").mockImplementation(
      (_el, requested) => Math.min(requested, height() - 200),
    );
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 390, 200),
    );
    vi.spyOn(previous, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 595 - offset, 390, 80),
    );
    fireEvent.scroll(pane);
    const owner = target();
    await act(async () => owner.apply({ kind: "reconcile" }, owner.signal));
    await thread.findByText(peer.message);
    expect(thread.queryByText(reply.message)).toBeNull();
    expect(offset).toBe(top);
  },
);

test.each([0, 10, 40])(
  "a reopened inbox thread resumes from %i px above its mounted end",
  checkResumedThread,
);

async function checkResumedThread(distance: number) {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const visibility = vi.spyOn(document, "visibilityState", "get");
  visibility.mockReturnValue("visible");
  const { account, deliver } = liveWorkspace();
  const first = inboxRow(account);
  const other = {
    ...first,
    id: "y".repeat(26),
    message: "Another inbox row",
  };
  const fixture = (
    await account.readFollowedThreads({ teamId: team.id, unread: false })
  ).items[0];
  account.readFollowedThreads.mockResolvedValue({
    items: [first, other].map((post) => ({
      ...fixture,
      id: post.id,
      post,
      unreadReplies: 0,
    })),
    nextBefore: null,
  });
  const destination = await account.readPostDestination(first.id);
  account.readPostDestination.mockImplementation(async (id) => ({
    ...destination,
    postId: id,
  }));
  account.readPostAnchor.mockImplementation(async (id) => ({
    postId: id,
    channelId: design,
    rootId: null,
    post: id === first.id ? first : other,
  }));
  const start = {
    ...reply,
    id: "k".repeat(26),
    rootId: first.id,
    channelId: design,
    userId: foreign,
    message: "Reading line before minimization",
  };
  const hidden = {
    ...start,
    id: "l".repeat(26),
    createAt: start.createAt + 1,
    updateAt: start.updateAt + 1,
    message: "Reply received while minimized",
  };
  const restored = {
    ...hidden,
    id: "m".repeat(26),
    createAt: start.createAt + 2,
    updateAt: start.updateAt + 2,
    message: "Reply received after restore",
  };
  const following = {
    ...restored,
    id: "n".repeat(26),
    createAt: start.createAt + 3,
    updateAt: start.updateAt + 3,
    message: "Reply after the reader follows the end",
  };
  const pending: PendingPost = {
    pendingId: "later-local-reply",
    channelId: design,
    rootId: first.id,
    sequence: 1,
    createdAt: following.createAt + 100,
    previousLogin: false,
    attempt: 1,
    refusal: null,
    confirmedPostId: null,
    files: [],
    message: "Later local reply still pending",
  };
  account.readPendingPosts.mockImplementation(async ({ rootId }) =>
    rootId === first.id ? [pending] : [],
  );
  let received = [start];
  account.readThreadPage.mockImplementation(async (query) => ({
    kind: "page",
    root: {
      ...(query.rootId === first.id ? first : other),
      rootId: "",
      messageSource: undefined,
    },
    replies:
      query.rootId !== first.id
        ? []
        : query.direction === "up"
          ? received.slice().reverse()
          : received.filter(
              ({ createAt }) => createAt > (query.cursor?.createAt ?? 0),
            ),
    next: null,
  }));
  const open = async (label: RegExp) => {
    await userEvent.click(await screen.findByRole("button", { name: label }));
    return within(await screen.findByRole("complementary", { name: "Thread" }));
  };
  function measure(feed: HTMLElement, row: HTMLElement) {
    let top = 600;
    const height = () =>
      800 +
      275 *
        [hidden, restored, following].filter(({ id }) =>
          feed.querySelector(`[data-post-id="${id}"]`),
        ).length;
    Object.defineProperties(feed, {
      clientHeight: { value: 200 },
      scrollHeight: { get: height },
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          top = Math.min(value, height() - 200);
        },
      },
    });
    vi.spyOn(feed, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 800, 200),
    );
    vi.spyOn(row, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 630 - feed.scrollTop, 800, 80),
    );
    fireEvent.scroll(feed);
  }
  try {
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    const original = await open(/Review this build/);
    const originalRow = (await original.findByText(start.message)).closest(
      "article",
    );
    if (!originalRow) throw Error("Missing initial reading line");
    measure(original.getByRole("region", { name: "Replies" }), originalRow);
    await (await open(/Another inbox row/)).findByText(other.message);
    const reopened = await open(/Review this build/);
    const row = (await reopened.findByText(start.message)).closest("article");
    if (!row) throw Error("Missing retained reading line");
    const feed = reopened.getByRole("region", { name: "Replies" });
    measure(feed, row);
    await act(async () => undefined);
    vi.spyOn(scrollRange, "clampedTimelineOffset").mockImplementation(
      (el, requested) => Math.min(requested, el.scrollHeight - el.clientHeight),
    );
    feed.scrollTop = 600 - distance;
    fireEvent.scroll(feed);
    focus.mockReturnValue(false);
    fireEvent(window, new Event("blur"));
    account.markFollowedThreadRead.mockClear();
    visibility.mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    received = [start, hidden];
    await deliver({
      ...liveReply,
      rootId: first.id,
      channelId: design,
      postId: hidden.id,
    });
    await reopened.findByText(hidden.message);
    expect(
      feed
        .querySelectorAll(".thread-reply [data-post-id]")
        .item(feed.querySelectorAll(".thread-reply [data-post-id]").length - 1)
        ?.getAttribute("data-post-id"),
    ).toBe(pending.pendingId);
    expect(feed.scrollTop).toBe(600 - distance);
    visibility.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    const follows = buildPlatform.targetPlatform === "darwin" && distance <= 10;
    expect(feed.scrollTop).toBe(follows ? 875 : 600 - distance);
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
    received = [...received, restored];
    await deliver({
      ...liveReply,
      rootId: first.id,
      channelId: design,
      postId: restored.id,
    });
    await reopened.findByText(restored.message);
    expect(feed.scrollTop).toBe(follows ? 1150 : 600 - distance);
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
    if (!follows) expect(row.getBoundingClientRect().top).toBe(30 + distance);
    focus.mockReturnValue(true);
    fireEvent(window, new Event("focus"));
    // A later pending row remains last while the new signed reply is inserted before it.
    feed.scrollTop = feed.scrollHeight - feed.clientHeight - 9;
    fireEvent.scroll(feed);
    received = [...received, following];
    await deliver({
      ...liveReply,
      rootId: first.id,
      channelId: design,
      postId: following.id,
    });
    expect(await reopened.findByText(following.message)).toBeTruthy();
    expect(feed.scrollTop).toBe(1425);
  } finally {
    visibility.mockRestore();
    focus.mockRestore();
  }
}

test("a tall latest channel retains its signed tail during and after minimization", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get");
  visibility.mockReturnValue("visible");
  const { account, deliver } = liveWorkspace();
  const post = (i: number) => ({
    ...localRoot(),
    id: `m${i.toString(36).padStart(25, "0")}`,
    createAt: i + 100,
    updateAt: i + 100,
    message: `Tall channel row ${i}`,
    userId: foreign,
  });
  const visible = Array.from({ length: 35 }, (_, i) => post(i));
  const newcomers = [post(35), post(36)];
  const afterRestore = post(37);
  const stored = [...visible];
  let incoming: LocalPost | undefined;
  const edge = (anchor: LocalPost | undefined) =>
    anchor
      ? { kind: "more" as const, postId: anchor.id }
      : { kind: "end" as const };
  account.readChannelWindow.mockImplementation(async (query) => {
    if (query.kind === "latest")
      return {
        posts: stored.slice(-query.limit).reverse(),
        newer: edge(undefined),
        older: edge(stored.at(-query.limit - 1)),
        firstInaccessiblePostTime: 0,
      };
    if (query.kind === "unread")
      throw Error("Unexpected cold channel read in a live window");
    expect(1 + query.newer + query.older).toBeLessThanOrEqual(200);
    const postId =
      query.kind === "around"
        ? query.postId
        : query.candidates.find((id) => stored.some((post) => post.id === id));
    const index = stored.findIndex(({ id }) => id === postId);
    if (index < 0) return null;
    const from = Math.max(0, index - query.older);
    const to = index + query.newer + 1;
    return {
      posts: stored.slice(from, to).reverse(),
      newer: edge(stored[to]),
      older: edge(stored[from - 1]),
      firstInaccessiblePostTime: 0,
    };
  });
  account.refreshChannelHistory.mockImplementation(async (query, signal) => {
    if (query.channelId === general && incoming) {
      const accepted = incoming;
      stored.push(accepted);
      incoming = undefined;
      account.notifyChannelHistoryChanged(
        general,
        signal,
        [{ ...accepted, kind: "save" }],
        [accepted.id],
      );
    }
    return { kind: "applied" };
  });
  try {
    const rows = new Map<string, HTMLElement>();
    for (const [index, post] of visible.entries()) {
      const row = (await screen.findByText(post.message)).closest("article");
      if (!row) throw Error("Missing a visible channel row");
      rows.set(post.id, row);
      vi.spyOn(row, "getBoundingClientRect").mockImplementation(
        () => new DOMRect(0, index * 24, 800, 24),
      );
    }
    const pane = screen.getByRole("region", { name: "Channel messages" });
    Object.defineProperties(pane, {
      clientHeight: { value: 840 },
      scrollHeight: {
        get: () =>
          840 +
          // Two hidden arrivals leave the reader outside the mobile follow distance.
          40 *
            [...newcomers, afterRestore].filter(({ id }) =>
              pane.querySelector(`[data-post-id="${id}"]`),
            ).length,
      },
    });
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 800, 840),
    );
    pane.scrollTop = 0;
    fireEvent.scroll(pane);
    expect(pane.hasAttribute("data-reading-end")).toBe(true);
    visibility.mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    const renderedTail: LocalPost[] = [];
    function expectTail() {
      expect(pane.hasAttribute("data-reading-end")).toBe(true);
      for (const original of visible)
        expect(pane.querySelector(`[data-post-id="${original.id}"]`)).toBe(
          rows.get(original.id),
        );
      for (const peer of renderedTail)
        expect(screen.queryByText(peer.message)).not.toBeNull();
      expect(pane.scrollTop).toBe(0);
    }
    for (const peer of newcomers) {
      incoming = peer;
      await deliver({ ...liveRoot, postId: peer.id });
      renderedTail.push(peer);
      expectTail();
    }
    visibility.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    const edited = {
      ...visible[0],
      updateAt: 900,
      message: "First visible row edited after restore",
    };
    account.applyChannelPostEvents.mockImplementationOnce(
      async (channelId, changes, signal) => {
        expect(channelId).toBe(general);
        expect(changes).toEqual([
          {
            kind: "edited",
            channelId: general,
            postId: edited.id,
            rootId: null,
          },
        ]);
        stored[0] = edited;
        const applied = [{ ...edited, kind: "save" as const }];
        account.notifyChannelHistoryChanged(general, signal, applied);
        return { result: { kind: "applied" }, changes: applied };
      },
    );
    await deliver({
      kind: "edited",
      channelId: general,
      postId: edited.id,
      rootId: null,
    });
    expect(screen.getByText(edited.message).closest("article")).toBe(
      rows.get(edited.id),
    );
    expectTail();
    incoming = afterRestore;
    await deliver({ ...liveRoot, postId: afterRestore.id });
    renderedTail.push(afterRestore);
    expectTail();
  } finally {
    visibility.mockRestore();
  }
});

test("the first signed post enters an empty latest channel while minimized", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get");
  visibility.mockReturnValue("visible");
  const { account, deliver } = liveWorkspace();
  const peer = {
    ...localRoot(),
    id: "h".repeat(26),
    message: "First post while minimized",
    userId: foreign,
    createAt: 300,
    updateAt: 300,
  };
  let latest: LocalChannelWindow = {
    posts: [],
    older: { kind: "end" },
    newer: { kind: "end" },
    firstInaccessiblePostTime: 0,
  };
  account.readChannelWindow.mockImplementation(async () => latest);
  await screen.findByText("There are no messages in this channel yet.");
  const pane = screen.getByRole("region", { name: "Channel messages" });
  Object.defineProperties(pane, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 200 },
  });
  await act(async () => undefined);
  account.readChannelWindow.mockClear();
  account.refreshChannelHistory.mockImplementation(async (query, signal) => {
    expect(query).toMatchObject({ kind: "latest", channelId: general });
    latest = { ...latest, posts: [peer] };
    account.notifyChannelHistoryChanged(
      general,
      signal,
      [{ ...peer, kind: "save" }],
      [peer.id],
    );
    return { kind: "applied" };
  });
  visibility.mockReturnValue("hidden");
  fireEvent(document, new Event("visibilitychange"));
  await deliver({ ...liveRoot, postId: peer.id });
  expect(account.readChannelWindow).toHaveBeenCalledExactlyOnceWith(
    {
      kind: "latest",
      channelId: general,
      collapsedThreads: true,
      limit: 60,
    },
    { signal: expect.any(AbortSignal) },
  );
  const first = await screen.findByText(peer.message);
  expect(pane.contains(first)).toBe(true);
  visibility.mockReturnValue("visible");
  fireEvent(document, new Event("visibilitychange"));
  expect(screen.getByText(peer.message)).toBe(first);
  expect(account.readChannelWindow).toHaveBeenCalledTimes(1);
});

test.each(["latest end", "scrolled above the end", "older window"] as const)(
  "a hidden channel handles its only visible post being deleted at %s",
  async (position) => {
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("visible");
    const { account, deliver } = liveWorkspace();
    const earlier = localRoot();
    const tall = {
      ...earlier,
      id: "h".repeat(26),
      createAt: 300,
      updateAt: 300,
      message: "The only visible post",
    };
    const recovering = position === "latest end";
    let latest: LocalChannelWindow = {
      posts: [tall, earlier],
      older: { kind: "end" },
      newer:
        position === "older window"
          ? { kind: "more", postId: tall.id }
          : { kind: "end" },
      firstInaccessiblePostTime: 0,
    };
    account.readChannelWindow.mockImplementation(async (query) =>
      query.kind === "around" &&
      !latest.posts.some((post) => post.id === query.postId)
        ? null
        : latest,
    );
    try {
      const tallRow = (await screen.findByText(tall.message)).closest(
        "article",
      );
      const previous = screen.getByText(earlier.message).closest("article");
      if (!tallRow || !previous) throw Error("Missing initial timeline rows");
      const pane = screen.getByRole("region", { name: "Channel messages" });
      Object.defineProperties(pane, {
        clientHeight: { value: 200 },
        scrollHeight: { value: 800 },
      });
      pane.scrollTop = position === "scrolled above the end" ? 400 : 600;
      vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 390, 200),
      );
      vi.spyOn(previous, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, -180, 390, 70),
      );
      vi.spyOn(tallRow, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, -95, 390, 295),
      );
      fireEvent.scroll(pane);
      await act(async () => undefined);
      account.readChannelWindow.mockClear();
      account.applyChannelPostEvents.mockImplementation(
        async (channelId, _posts, signal) => {
          expect(channelId).toBe(general);
          latest = { ...latest, posts: [earlier] };
          const changes = [{ kind: "remove" as const, id: tall.id, channelId }];
          account.notifyChannelHistoryChanged(channelId, signal, changes);
          return { result: { kind: "applied" }, changes };
        },
      );
      visibility.mockReturnValue("hidden");
      fireEvent(document, new Event("visibilitychange"));
      await deliver({
        kind: "deleted",
        channelId: general,
        postId: tall.id,
        rootId: null,
      });
      expect(
        account.readChannelWindow.mock.calls.map(([query]) => query.kind),
      ).toEqual(recovering ? ["around", "latest"] : ["around"]);
      visibility.mockReturnValue("visible");
      fireEvent(document, new Event("visibilitychange"));
      if (!recovering) {
        expect(
          screen.getByRole("button", { name: "Go to latest messages" }),
        ).toBeTruthy();
        return;
      }
      expect(
        screen.queryByRole("button", { name: "Go to latest messages" }),
      ).toBeNull();
      expect(screen.getByText(earlier.message).closest("article")).toBe(
        previous,
      );
      expect(screen.queryByText(tall.message)).toBeNull();
      const refreshed = {
        ...earlier,
        message: "Earlier post edited after restore",
        updateAt: 400,
      };
      latest = { ...latest, posts: [refreshed] };
      await act(async () =>
        account.notifyChannelHistoryChanged(general, undefined, [
          { kind: "save", ...refreshed },
        ]),
      );
      expect(screen.getByText(refreshed.message).closest("article")).toBe(
        previous,
      );
    } finally {
      visibility.mockRestore();
    }
  },
);

test("the timeline reserves a signed reconnect page before the socket reconciliation starts", async () => {
  const { account, target, deliver, pane, peer } = await unreadWorkspace();
  await act(async () => account.setOnline(false));
  expect(screen.getByText(root.message)).toBeTruthy();
  expect(account.refreshChannelHistory).not.toHaveBeenCalled();
  await act(async () => account.setOnline(true));
  const incoming = (await screen.findByText(peer.message)).closest("article");
  expect(pane.scrollTop).toBe(42);
  expect(
    account.refreshChannelHistory.mock.calls.map(([query]) => query.kind),
  ).toEqual(["latest"]);
  const owner = await waitFor(target);
  await act(async () => owner.apply({ kind: "reconcile" }, owner.signal));
  expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
  await deliver({ ...liveRoot, postId: peer.id });
  const divider = screen.getByRole("separator", { name: "Unread messages" });
  expect(divider.closest("[data-live-unread]")?.nextElementSibling).toBe(
    incoming,
  );
  expect(pane.scrollTop).toBe(42);
  expect(
    account.refreshChannelHistory.mock.calls.map(([query]) => query.kind),
  ).toEqual(["latest", "latest", "since", "latest"]);
  fireEvent.click(screen.getByRole("button", { name: "New messages" }));
  expect(document.activeElement).toBe(incoming);
});

test("the open channel reserves reconciled posts until their own signed addresses arrive", async () => {
  const { account, target, deliver, pane, peer, own } = await unreadWorkspace();
  const draft = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Message #General…",
  });
  fireEvent.change(draft, {
    target: { value: "Draft remains in this channel" },
  });
  const owner = target();
  await act(async () => owner.apply({ kind: "reconcile" }, owner.signal));
  expect(
    account.refreshChannelHistory.mock.calls.map(([query]) => query.kind),
  ).toEqual(["latest", "since"]);
  const incoming = (await screen.findByText(peer.message)).closest("article");
  expect(incoming?.dataset.postId).toBe(peer.id);
  const jump = () => screen.queryByRole("button", { name: "New messages" });
  expect(jump()).toBeNull();
  await deliver({ ...liveRoot, channelId: design, postId: peer.id });
  expect(account.refreshChannelHistory).toHaveBeenCalledTimes(2);
  expect(jump()).toBeNull();
  await deliver({ ...liveRoot, postId: peer.id });
  expect(
    await screen.findByRole("button", { name: "New messages" }),
  ).toBeTruthy();
  const divider = screen.getByRole("separator", { name: "Unread messages" });
  expect(divider.closest("[data-live-unread]")?.nextElementSibling).toBe(
    incoming,
  );
  expect(pane.scrollTop).toBe(42);
  fireEvent.click(await screen.findByRole("button", { name: "New messages" }));
  expect(document.activeElement).toBe(incoming);
  expect(draft.value).toBe("Draft remains in this channel");
  await deliver(
    { ...liveRoot, postId: own.id },
    { ...liveRoot, postId: peer.id },
  );
  expect(jump()).toBeNull();
});

test.each([false, true])(
  "the unread jump survives snapshot recovery (overflow: %s)",
  async (overflow) => {
    const { account, target, pane, peer } = await unreadWorkspace();
    type Account = Awaited<
      ReturnType<typeof accountRest.openAccountRestConnection>
    >;
    let receive!: Parameters<Account["observeChannelEvents"]>[0];
    const stop = new AbortController();
    const open = vi
      .spyOn(accountRest, "openAccountRestConnection")
      .mockResolvedValue({
        ...account,
        lifetime: stop.signal,
        discardChannelHistory: vi.fn(async () => {}),
        refreshWorkspaceServerPolicy: async () => true,
        observeChannelEvents: (apply: typeof receive) => {
          receive = apply;
          return new Promise<void>(() => {});
        },
        close: async () => {},
      } as unknown as Account);
    const listener = { opened: vi.fn(), closed: vi.fn(), notice: vi.fn() };
    const pool = accountEventConnections(listener);
    try {
      const lease = await pool.acquire("https://winter.test", foreign);
      let fail = true;
      const watching = lease.observeChannelEvents(async (notice, signal) => {
        if (fail) {
          fail = false;
          throw Error("offline");
        }
        if (notice.kind === "posts" || notice.kind === "reconcile")
          await target().apply(notice, signal);
      }, stop.signal);
      await act(async () => {
        if (overflow) {
          for (let i = 0; i < 125; i++)
            await receive(
              {
                kind: "posts",
                changes: [
                  {
                    kind: "edited",
                    postId: String(i),
                    channelId: general,
                    rootId: null,
                  },
                ],
              },
              stop.signal,
            );
          await receive(
            {
              kind: "posts",
              changes: [
                { ...liveRoot, postId: "own-before", authorId: userId },
              ],
            },
            stop.signal,
          );
        }
        await receive(
          { kind: "posts", changes: [{ ...liveRoot, postId: peer.id }] },
          stop.signal,
        );
        if (overflow) {
          await receive({ kind: "posts", changes: [liveReply] }, stop.signal);
          await receive(
            {
              kind: "posts",
              changes: [
                {
                  kind: "edited",
                  postId: "last-edit",
                  channelId: general,
                  rootId: null,
                },
              ],
            },
            stop.signal,
          );
        }
      });
      expect(listener.notice).toHaveBeenCalledTimes(overflow ? 129 : 1);
      expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
      const jump = await screen.findByRole(
        "button",
        { name: "New messages" },
        { timeout: 4000 },
      );
      const row = screen.getByText(peer.message).closest("article");
      expect(
        screen
          .getByRole("separator", { name: "Unread messages" })
          .closest("[data-live-unread]")?.nextElementSibling,
      ).toBe(row);
      expect(pane.scrollTop).toBe(42);
      fireEvent.click(jump);
      expect(document.activeElement).toBe(row);
      stop.abort();
      await watching;
      await lease.close();
    } finally {
      stop.abort();
      pool.close();
      open.mockRestore();
    }
  },
);

test("a visible tail root delivered by a focused reply read awaits its own posted address", async () => {
  const { account, deliver, pane, peer } = await unreadWorkspace({
    focusedTail: "complete",
  });
  await deliver(liveReply);
  expect(account.refreshChannelHistory.mock.calls.map(([q]) => q.kind)).toEqual(
    ["focused"],
  );
  const row = (await screen.findByText(peer.message)).closest("article");
  expect(row?.dataset.postId).toBe(peer.id);
  expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
  await deliver({ ...liveRoot, postId: peer.id });
  const divider = await screen.findByRole("separator", {
    name: "Unread messages",
  });
  expect(divider.closest("[data-live-unread]")?.nextElementSibling).toBe(row);
  expect(pane.scrollTop).toBe(42);
});

test.each(["omitted", "removed"] as const)(
  "a short focused read preserves the earlier signed root when $0",
  async (focusedTail) => {
    const { account, openThread, deliver, peer, past, finishAndPageBack } =
      await unreadWorkspace({ focusedTail });
    await act(async () => account.notifyChannelHistoryChanged(general));
    await screen.findByRole("button", { name: "Show earlier messages" });
    await openThread();
    await finishAndPageBack();
    await deliver({ ...liveRoot, postId: peer.id }, liveReply);
    expect(
      account.refreshChannelHistory.mock.calls.map(([q]) => q.kind),
    ).toEqual(["latest", "focused"]);
    expect(screen.getByText(past.message)).toBeTruthy();
    const jump = screen.queryByRole("button", { name: "New messages" });
    if (focusedTail === "omitted") expect(jump).toBeTruthy();
    else expect(jump).toBeNull();
  },
);

test("a reconciled post read at the end stays read after paging far enough backwards", async () => {
  const { account, target, deliver, pane, peer, past, finishAndPageBack } =
    await unreadWorkspace({ gap: 23 });
  pane.scrollTop = pane.scrollHeight - pane.clientHeight;
  fireEvent.scroll(pane);
  const owner = target();
  await act(async () => owner.apply({ kind: "reconcile" }, owner.signal));
  await screen.findByText(peer.message);
  expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
  await finishAndPageBack();
  expect(screen.getByText(peer.message)).toBeTruthy();

  await deliver({ ...liveRoot, postId: peer.id });
  expect(account.refreshChannelHistory.mock.calls.map(([q]) => q.kind)).toEqual(
    ["latest", "latest"],
  );
  expect(screen.getByText(past.message)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
});

test.each(["before", "during"] as const)(
  "visiting the old end %s a held signed read still preserves a post that has yet to commit",
  async (visit) => {
    const { account, target, deliver, pane, peer } = await unreadWorkspace();
    const refresh = account.refreshChannelHistory.getMockImplementation();
    if (!refresh) throw Error("Missing signed history fixture");
    const release = deferred<void>();
    account.refreshChannelHistory.mockImplementationOnce(
      async (query, signal) => {
        await release.promise;
        return refresh(query, signal);
      },
    );
    function readOldEnd() {
      pane.scrollTop = pane.scrollHeight - pane.clientHeight;
      fireEvent.scroll(pane);
    }
    if (visit === "before") readOldEnd();
    const owner = target();
    let pending!: Promise<void>;
    await act(async () => {
      pending = owner.apply({ kind: "reconcile" }, owner.signal);
    });
    expect(account.refreshChannelHistory).toHaveBeenCalledOnce();
    if (visit === "during") readOldEnd();
    pane.scrollTop = 42;
    fireEvent.scroll(pane);
    await act(async () => {
      release.resolve();
      await pending;
    });
    const row = (await screen.findByText(peer.message)).closest("article");
    expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
    await deliver({ ...liveRoot, postId: peer.id });
    const divider = screen.getByRole("separator", { name: "Unread messages" });
    expect(divider.closest("[data-live-unread]")?.nextElementSibling).toBe(row);
    expect(pane.scrollTop).toBe(42);
  },
);

test("the bottom of an older window cannot mark a pending signed channel tail as read", async () => {
  const { account, target, deliver, pane, peer, past, finishAndPageBack } =
    await unreadWorkspace({ gap: 23 });
  await act(async () => account.notifyChannelHistoryChanged(general));
  await screen.findByRole("button", { name: "Show earlier messages" });
  const refresh = account.refreshChannelHistory.getMockImplementation();
  if (!refresh) throw Error("Missing signed history fixture");
  const release = deferred<void>();
  account.refreshChannelHistory.mockImplementationOnce(
    async (query, signal) => {
      await release.promise;
      return refresh(query, signal);
    },
  );
  const owner = target();
  let pending!: Promise<void>;
  await act(async () => {
    pending = owner.apply({ kind: "reconcile" }, owner.signal);
  });
  expect(account.refreshChannelHistory.mock.calls.map(([q]) => q.kind)).toEqual(
    ["latest"],
  );
  await finishAndPageBack();
  const olderRow = screen.getByText(past.message).closest("article");
  if (!olderRow) throw Error("Missing older row");
  vi.spyOn(olderRow, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 100, 390, 40),
  );
  pane.scrollTop = pane.scrollHeight - pane.clientHeight;
  fireEvent.scroll(pane);
  expect(pane.hasAttribute("data-latest")).toBe(false);
  await act(async () => {
    release.resolve();
    await pending;
  });
  expect(screen.getByText(past.message)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
  await deliver({ ...liveRoot, postId: peer.id });
  expect(screen.getByRole("button", { name: "New messages" })).toBeTruthy();
});

test("reports a failed jump to the latest message without replacing the open page", async () => {
  const { account, pane, past, finishAndPageBack } = await unreadWorkspace({
    gap: 23,
  });
  await act(async () => account.notifyChannelHistoryChanged(general));
  await screen.findByRole("button", { name: "Show earlier messages" });
  await finishAndPageBack();
  expect(pane.hasAttribute("data-latest")).toBe(false);
  account.refreshChannelHistory.mockRejectedValueOnce(Error("History failed"));
  fireEvent.click(
    screen.getByRole("button", { name: "Jump to latest message" }),
  );
  const error = await screen.findByText("Couldn’t load the latest messages.");
  expect(error.closest(".workspace-feedback")?.getAttribute("data-shown")).toBe(
    "true",
  );
  expect(screen.getByText(past.message)).toBeTruthy();
});

test("a signed tail seen from an older window can outlive the next signed page", async () => {
  const { account, target, deliver, pane, peer, past, finishAndPageBack } =
    await unreadWorkspace({ gap: 23 });
  await act(async () => account.notifyChannelHistoryChanged(general));
  await screen.findByRole("button", { name: "Show earlier messages" });
  await finishAndPageBack();
  expect(pane.hasAttribute("data-latest")).toBe(false);
  const owner = target();
  await act(async () => owner.apply({ kind: "reconcile" }, owner.signal));
  expect(screen.getByText(past.message)).toBeTruthy();
  expect(screen.queryByText(peer.message)).toBeNull();
  expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
  const newer = Array.from({ length: 60 }, (_, index) => ({
    ...peer,
    id: `${index}`.padStart(26, "j"),
    createAt: 500 - index,
    updateAt: 500 - index,
    message: `New latest message ${index}`,
  }));
  account.refreshChannelHistory.mockImplementationOnce(
    async (query, signal) => {
      expect(query.kind).toBe("latest");
      account.notifyChannelHistoryChanged(
        general,
        signal,
        newer.map((row) => ({ ...row, kind: "save" as const })),
        newer.map(({ id }) => id),
      );
      return { kind: "applied" };
    },
  );
  await deliver({ ...liveRoot, postId: peer.id });
  expect(screen.getByText(past.message)).toBeTruthy();
  expect(screen.getByRole("button", { name: "New messages" })).toBeTruthy();
});

test("a jump from older history lands on the first peer in the revised signed same-time order", async () => {
  const {
    account,
    target,
    deliver,
    peer: second,
    past,
    finishAndPageBack,
  } = await unreadWorkspace({ gap: 23 });
  await act(async () => account.notifyChannelHistoryChanged(general));
  await screen.findByRole("button", { name: "Show earlier messages" });
  await finishAndPageBack();
  const owner = target();
  await act(async () => owner.apply({ kind: "reconcile" }, owner.signal));
  const first = {
    ...second,
    id: "k".repeat(26),
    message: "First peer in signed order",
  };
  account.refreshChannelHistory.mockImplementationOnce(
    async (query, signal) => {
      expect(query.kind).toBe("latest");
      account.notifyChannelHistoryChanged(
        general,
        signal,
        [second, first].map((row) => ({ ...row, kind: "save" as const })),
        [second.id, first.id],
      );
      return { kind: "applied" };
    },
  );
  const read = account.readChannelWindow.getMockImplementation();
  if (!read) throw Error("Missing channel window fixture");
  account.readChannelWindow.mockImplementation(async (query) => {
    if (query.kind === "aroundFirst" && query.candidates.includes(first.id))
      return {
        posts: [second, first],
        older: { kind: "more", postId: first.id },
        newer: { kind: "end" },
        firstInaccessiblePostTime: 0,
      };
    return read(query);
  });
  await deliver(
    { ...liveRoot, postId: second.id },
    { ...liveRoot, postId: first.id },
  );
  expect(screen.getByText(past.message)).toBeTruthy();
  expect(screen.queryByText(first.message)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "New messages" }));
  const row = (await screen.findByText(first.message)).closest("article");
  const divider = screen.getByRole("separator", { name: "Unread messages" });
  expect(divider.closest("[data-live-unread]")?.nextElementSibling).toBe(row);
  expect(account.readChannelWindow).toHaveBeenLastCalledWith(
    expect.objectContaining({
      kind: "aroundFirst",
      candidates: expect.arrayContaining([first.id, second.id]),
    }),
    { signal: expect.any(AbortSignal) },
  );
  await waitFor(() => expect(document.activeElement).toBe(row));
});

test("a reconnect started during the initial channel read observes a later commit against the painted page", async () => {
  const { account, target, deliver } = liveWorkspace();
  const old = localRoot();
  const peer = {
    ...old,
    id: "n".repeat(26),
    createAt: 300,
    updateAt: 300,
    userId: foreign,
    message: "Peer after the channel first painted",
  };
  const base = {
    posts: [old],
    older: { kind: "end" as const },
    newer: { kind: "end" as const },
    firstInaccessiblePostTime: 0,
  };
  const opened = deferred<typeof base>();
  const reached = deferred<void>();
  const release = deferred<void>();
  let current = base;
  account.readChannelWindow
    .mockReturnValueOnce(opened.promise)
    .mockImplementation(async () => current);
  let eventSignal: AbortSignal | undefined;
  account.refreshChannelHistory.mockImplementation(async (query, signal) => {
    if (eventSignal && signal === eventSignal && query.kind === "latest") {
      reached.resolve();
      await release.promise;
      current = { ...base, posts: [peer, old] };
      account.notifyChannelHistoryChanged(
        general,
        signal,
        current.posts.map((row) => ({ ...row, kind: "save" as const })),
        [peer.id, old.id],
      );
    }
    return { kind: "applied" };
  });
  const owner = await waitFor(target);
  eventSignal = owner.signal;
  let pending!: Promise<void>;
  await act(async () => {
    pending = owner.apply({ kind: "reconcile" }, owner.signal);
    await reached.promise;
  });
  expect(screen.queryByText(old.message)).toBeNull();
  await act(async () => opened.resolve(base));
  const row = (await screen.findByText(old.message)).closest("article");
  const pane = row?.closest<HTMLElement>(".timeline-scroll");
  if (!row || !pane) throw Error("Missing first visible row");
  Object.defineProperties(pane, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 800 },
  });
  vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 390, 200),
  );
  vi.spyOn(row, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 140 - pane.scrollTop, 390, 40),
  );
  pane.scrollTop = 42;
  fireEvent.scroll(pane);
  await act(async () => {
    release.resolve();
    await pending;
  });
  await screen.findByText(peer.message);
  expect(pane.scrollTop).toBe(42);
  expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
  await deliver({ ...liveRoot, postId: old.id });
  expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
  await deliver({ ...liveRoot, postId: peer.id });
  expect(screen.getByRole("button", { name: "New messages" })).toBeTruthy();
});

test.each(["before", "after"] as const)(
  "a peer address delivered %s the local projection stays unread if the reader leaves the old bottom",
  async (posted) => {
    const { account, target, deliver, pane, peer, later } =
      await unreadWorkspace({ burst: true });
    const read = account.readChannelWindow.getMockImplementation();
    if (!read) throw Error("Missing local history fixture");
    const entered = deferred<void>();
    const release = deferred<void>();
    account.readChannelWindow.mockImplementation(async (query) => {
      entered.resolve();
      await release.promise;
      return read(query);
    });
    pane.scrollTop = pane.scrollHeight - pane.clientHeight;
    fireEvent.scroll(pane);
    const owner = target();
    await act(async () => owner.apply({ kind: "reconcile" }, owner.signal));
    await entered.promise;
    const post = (id: string) => deliver({ ...liveRoot, postId: id });
    if (posted === "before") await post(peer.id);
    await post(later.id);
    expect(screen.queryByText(peer.message)).toBeNull();
    expect(screen.queryByText(later.message)).toBeNull();
    expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
    pane.scrollTop = 42;
    fireEvent.scroll(pane);
    await act(async () => release.resolve());
    const first = (await screen.findByText(peer.message)).closest("article");
    await screen.findByText(later.message);
    if (posted === "after") await post(peer.id);
    const divider = screen.getByRole("separator", { name: "Unread messages" });
    expect(divider.closest("[data-live-unread]")?.nextElementSibling).toBe(
      first,
    );
    expect(screen.getByRole("button", { name: "New messages" })).toBeTruthy();
    expect(screen.getByText("New messages below.")).toBeTruthy();
    expect(pane.scrollTop).toBe(42);
  },
);

test.each([120, 420])(
  "following a projected unread episode resets its divider while a later commit is still held at %i px",
  async (distance) => {
    let laterArrives = false;
    const { account, target, deliver, pane, peer, later, past } =
      await unreadWorkspace({ burst: () => laterArrives });
    await deliver({ ...liveRoot, postId: peer.id });
    const first = (await screen.findByText(peer.message)).closest("article");
    expect(
      screen
        .getByRole("separator", { name: "Unread messages" })
        .closest("[data-live-unread]")?.nextElementSibling,
    ).toBe(first);
    const read = account.readChannelWindow.getMockImplementation();
    if (!read) throw Error("Missing local history fixture");
    const previous = await read({
      kind: "latest",
      channelId: general,
      collapsedThreads: true,
      limit: 60,
    });
    if (!previous) throw Error("Missing initial page");
    const entered = deferred<void>();
    const release = deferred<void>();
    account.readChannelWindow.mockImplementation(async (query) => {
      entered.resolve();
      await release.promise;
      // The page above can be an earlier snapshot than the live commit.
      if (query.kind === "around" && query.older === 60)
        return {
          ...previous,
          posts: [...previous.posts, past],
          older: { kind: "end" },
        };
      return read(query);
    });
    laterArrives = true;
    const { apply, signal } = target();
    await act(async () => apply({ kind: "reconcile" }, signal));
    await entered.promise;
    expect(screen.queryByText(later.message)).toBeNull();
    pane.scrollTop = pane.scrollHeight - pane.clientHeight;
    fireEvent.scroll(pane);
    expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
    // Leave the live end both inside and outside the older page threshold.
    const anchor = pane.querySelector<HTMLElement>("[data-post-id]");
    if (!anchor) throw Error("Missing anchor");
    vi.spyOn(anchor, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, distance + 10 - pane.scrollTop, 390, 40),
    );
    pane.scrollTop = distance;
    fireEvent.scroll(pane);
    await act(async () => release.resolve());
    const next = (await screen.findByText(later.message)).closest("article");
    await deliver({ ...liveRoot, postId: later.id });
    const divider = screen.getByRole("separator", { name: "Unread messages" });
    expect(divider.closest("[data-live-unread]")?.nextElementSibling).toBe(
      next,
    );
    fireEvent.click(screen.getByRole("button", { name: "New messages" }));
    expect(document.activeElement).toBe(next);
  },
);

test.each(["no paging", "edge first", "jump first"] as const)(
  "an off-screen unread jump follows committed order with %s",
  checkUnreadJump,
);

async function checkUnreadJump(
  order: "no paging" | "edge first" | "jump first",
) {
  const { account, target, deliver, pane, peer, past, finishAndPageBack } =
    await unreadWorkspace();
  await act(async () => account.notifyChannelHistoryChanged(general));
  await screen.findByRole("button", { name: "Show earlier messages" });
  await finishAndPageBack();
  const [a, b, c] = ["a", "b", "c"].map((letter) => ({
    ...peer,
    id: letter.repeat(26),
    message: `Same-time signed peer ${letter}`,
  }));
  const old = localRoot();
  const committed = {
    posts: [a, c, b, old],
    newer: { kind: "end" as const },
    older: { kind: "end" as const },
    firstInaccessiblePostTime: 0,
  };
  const earlier = {
    ...committed,
    posts: [old, past],
    newer: { kind: "more" as const, postId: old.id },
  };
  const release = deferred<void>();
  let hold = false;
  let pageReads = 0;
  account.readChannelWindow.mockImplementation(async (query) => {
    if (hold && query.kind === "around" && query.newer === 60) {
      pageReads++;
      await release.promise;
    }
    if (query.kind === "aroundFirst") {
      await release.promise;
      expect(new Set(query.candidates)).toEqual(new Set([a.id, b.id, c.id]));
      return committed;
    }
    if (query.kind === "around" && [a.id, b.id, c.id].includes(query.postId))
      return committed;
    return earlier;
  });
  let first = true;
  account.refreshChannelHistory.mockImplementation(async (query, signal) => {
    if (query.kind === "latest") {
      const rows = first ? [c, b, a, old] : [a, c, old];
      first = false;
      account.notifyChannelHistoryChanged(
        general,
        signal,
        rows.map((row) => ({ ...row, kind: "save" as const })),
        rows.map(({ id }) => id),
      );
    }
    return { kind: "applied" };
  });
  const { apply, signal } = target();
  for (let count = 0; count < 2; count++)
    await act(async () => apply({ kind: "reconcile" }, signal));
  await deliver(...[a, b, c].map(({ id }) => ({ ...liveRoot, postId: id })));
  expect(screen.queryByText(b.message)).toBeNull();
  const jump = screen.getByRole("button", { name: "New messages" });
  hold = true;
  const scrollToEnd = () => {
    setTimelineScrollTop(pane, 600);
    fireEvent.wheel(pane, { deltaY: 72 });
  };
  if (order === "edge first") scrollToEnd();
  fireEvent.click(jump);
  if (order === "jump first") scrollToEnd();
  expect(pageReads).toBe(order === "edge first" ? 1 : 0);
  await act(async () => release.resolve());
  const firstInDatabase = (await screen.findByText(b.message)).closest(
    "article",
  );
  const divider = screen.getByRole("separator", { name: "Unread messages" });
  expect(divider.closest("[data-live-unread]")?.nextElementSibling).toBe(
    firstInDatabase,
  );
  await waitFor(() => expect(document.activeElement).toBe(firstInDatabase));
  expect(pane.contains(firstInDatabase)).toBe(true);
  expect(
    account.readChannelWindow.mock.calls.filter(
      ([query]) => query.kind === "aroundFirst",
    ),
  ).toHaveLength(1);
}

test.each(["compact cursor", "complete tail"] as const)(
  "an ordinary newer channel page reserves a signed peer before its late address (%s)",
  async (extent) => {
    const { account, deliver, pane, peer, past, finishAndPageBack } =
      await unreadWorkspace();
    const old = localRoot();
    await act(async () => account.notifyChannelHistoryChanged(general));
    await screen.findByRole("button", { name: "Show earlier messages" });
    await finishAndPageBack();
    const prior = {
      posts: [old, past],
      newer: { kind: "more" as const, postId: old.id },
      older: { kind: "end" as const },
      firstInaccessiblePostTime: 0,
    };
    const next = {
      ...prior,
      posts: [peer, old, past],
      newer:
        extent === "complete tail"
          ? { kind: "end" as const }
          : { kind: "more" as const, postId: peer.id },
    };
    let committed = false;
    account.readChannelWindow.mockImplementation(async () =>
      committed ? next : prior,
    );
    account.refreshChannelHistory.mockImplementation(async (query, signal) => {
      if (query.kind === "after") {
        committed = true;
        account.notifyChannelHistoryChanged(
          general,
          signal,
          [{ ...peer, kind: "save" }],
          [peer.id],
        );
      }
      return { kind: "applied" };
    });
    account.refreshChannelHistory.mockClear();
    const before = pane.scrollTop;
    fireEvent.click(
      screen.getByRole("button", { name: "Show later messages" }),
    );
    const incoming = (await screen.findByText(peer.message)).closest("article");
    expect(account.refreshChannelHistory).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ kind: "after", postId: old.id }),
      expect.any(AbortSignal),
    );
    expect(pane.scrollTop).toBe(before);
    expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
    await deliver({ ...liveRoot, postId: peer.id });
    const divider = screen.getByRole("separator", { name: "Unread messages" });
    expect(divider.closest("[data-live-unread]")?.nextElementSibling).toBe(
      incoming,
    );
    fireEvent.click(screen.getByRole("button", { name: "New messages" }));
    expect(document.activeElement).toBe(incoming);
  },
);

test("a delayed posted event stays read after using the ordinary earlier page control", async () => {
  const { account, deliver, peer, own, past, finishAndPageBack } =
    await unreadWorkspace();
  await deliver({ ...liveRoot, postId: own.id });
  expect(account.refreshChannelHistory.mock.calls.map(([q]) => q.kind)).toEqual(
    ["latest"],
  );
  await screen.findByText(peer.message);
  expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
  await finishAndPageBack();

  await deliver({ ...liveRoot, postId: peer.id });
  expect(account.refreshChannelHistory.mock.calls.map(([q]) => q.kind)).toEqual(
    ["latest", "latest"],
  );
  expect(screen.getByText(past.message)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
  expect(
    screen.queryByRole("separator", { name: "Unread messages" }),
  ).toBeNull();
});

test("reading the newly committed page during reconciliation retires the late address", async () => {
  const { account, deliver, peer, past, target, finishAndPageBack } =
    await unreadWorkspace();
  const finish = deferred<void>();
  const refresh = account.refreshChannelHistory.getMockImplementation();
  if (!refresh) throw Error("Missing signed history fixture");
  account.refreshChannelHistory.mockImplementation(async (query, signal) => {
    if (query.kind === "since") await finish.promise;
    return refresh(query, signal);
  });
  const owner = target();
  let pending!: Promise<void>;
  act(() => {
    pending = owner.apply({ kind: "reconcile" }, owner.signal);
  });
  await screen.findByText(peer.message);
  expect(account.refreshChannelHistory.mock.calls.map(([q]) => q.kind)).toEqual(
    ["latest", "since"],
  );
  expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
  await finishAndPageBack();
  await act(async () => {
    finish.resolve();
    await pending;
  });
  await deliver({ ...liveRoot, postId: peer.id });
  expect(screen.getByText(past.message)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
});

test("a latest read that checks access after an edit reserves the next posted address", async () => {
  const { account, deliver, peer } = await unreadWorkspace();
  account.readSavedPost.mockResolvedValueOnce({
    ...localRoot(),
    id: secondRoot.id,
  });
  account.applyChannelPostEvents.mockResolvedValueOnce({
    result: { kind: "applied" },
    changes: [],
    refused: [secondRoot.id],
  });
  const edit = {
    kind: "edited" as const,
    channelId: general,
    postId: secondRoot.id,
    rootId: null,
  };
  await deliver(edit);
  expect(account.applyChannelPostEvents).toHaveBeenCalledWith(
    general,
    [edit],
    expect.any(AbortSignal),
  );
  expect(account.refreshChannelHistory.mock.calls.map(([q]) => q.kind)).toEqual(
    ["latest"],
  );
  await screen.findByText(peer.message);
  expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
  await deliver({ ...liveRoot, postId: peer.id });
  expect(
    await screen.findByRole("button", { name: "New messages" }),
  ).toBeTruthy();
});
