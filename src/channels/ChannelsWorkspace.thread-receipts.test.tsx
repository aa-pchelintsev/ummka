import {
  type Connection,
  deferred,
  inboxRow,
} from "./workspace-thread-mount.test-utils.tsx";

// Install the native mocks before importing Tauri.

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import * as threadInbox from "./thread-inbox.ts";
import {
  design,
  foreign,
  general,
  inboxItem,
  liveReply,
  page,
  reply,
  root,
  team,
  userId,
} from "./workspace-thread.test-utils.ts";
import { liveWorkspace } from "./workspace-thread-actions.test-utils.tsx";

test.each([true, false])(
  "a partial opening receipt keeps the optimistic total for a queued live reply (entry owned a preview: %s)",
  async (initiallyCovered) => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const opened = vi.spyOn(threadInbox, "openThreadInbox");
    const { account, openThread, deliver } = liveWorkspace();
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    const first = { ...reply, userId: foreign };
    const arrival = {
      ...first,
      id: liveReply.postId,
      createAt: Date.now() + 5000,
      message: "Reply before the first receipt",
    };
    const mark = {
      id: root.id,
      lastViewedAt: first.createAt - 1,
      unreadReplies: 1,
      unreadMentions: 0,
    };
    account.readFollowedThreadState.mockResolvedValue({
      ...mark,
      lastReplyAt: initiallyCovered ? first.createAt : arrival.createAt,
      following: true,
    });
    const initial = deferred<typeof mark>();
    const subsequent = deferred<typeof mark>();
    account.markFollowedThreadRead
      .mockImplementationOnce((_team, _root, _at, _signal, sent) => {
        sent?.();
        return initial.promise;
      })
      .mockImplementation((_team, _root, _at, _signal, sent) => {
        sent?.();
        return subsequent.promise;
      });
    account.readThreadPage.mockResolvedValue({
      ...page,
      root: { ...root, isFollowing: true },
      replies: [first],
    });
    await screen.findByText(root.message);
    const model = opened.mock.results.at(-1)?.value;
    if (!model) throw Error("Missing mounted thread inbox");
    account.readFollowedThreadTotals.mockResolvedValue({
      total: 2,
      totalUnreadThreads: 2,
      totalUnreadMentions: 0,
      totalUnreadUrgentMentions: 0,
    });
    await act(async () => model.refreshTotals());
    const pane = within(await openThread());
    await waitFor(() =>
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
    );
    expect(model.getSnapshot().totals.value?.totalUnreadThreads).toBe(
      initiallyCovered ? 1 : 2,
    );
    account.readThreadPage.mockResolvedValue({
      ...page,
      root: { ...root, isFollowing: true },
      replies: [first, arrival],
    });
    await deliver(liveReply);
    await pane.findByText(arrival.message);
    await waitFor(() =>
      expect(model.getSnapshot().previewReads).toContainEqual(
        expect.objectContaining({
          id: root.id,
          through: arrival.createAt,
        }),
      ),
    );
    await act(async () =>
      initial.resolve({ ...mark, lastViewedAt: first.createAt + 1 }),
    );
    await waitFor(() =>
      expect(account.markFollowedThreadRead).toHaveBeenCalledTimes(2),
    );
    expect(model.getSnapshot().previewReads).toHaveLength(1);
    expect(model.getSnapshot().totals.value?.totalUnreadThreads).toBe(1);
    await act(async () =>
      subsequent.resolve({
        ...mark,
        lastViewedAt: arrival.createAt + 1,
        unreadReplies: 0,
      }),
    );
  },
);

test.each(["focused", "background"] as const)(
  "a %s open thread confirms another author's live reply without reopening",
  async (mode) => {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { account, openThread, deliver } = liveWorkspace();
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    const first = { ...reply, userId: foreign };
    const arrival = {
      ...first,
      id: liveReply.postId,
      createAt: Date.now() + 5000,
      message: "Another reply during the same visit",
    };
    const read = {
      id: root.id,
      lastViewedAt: first.createAt - 1,
      unreadReplies: 1,
      unreadMentions: 0,
    };
    account.readFollowedThreadState.mockResolvedValue({
      ...read,
      following: true,
    });
    account.markFollowedThreadRead.mockImplementation(
      async (_team, _root, at) => ({
        ...read,
        lastViewedAt: at ?? Date.now(),
        unreadReplies: 0,
      }),
    );
    account.readThreadPage.mockResolvedValue({
      ...page,
      root: { ...root, isFollowing: true },
      replies: [first],
    });
    const pane = within(await openThread());
    await waitFor(() =>
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
    );
    if (mode === "background") {
      focus.mockReturnValue(false);
      fireEvent(window, new Event("blur"));
    }
    account.readThreadPage.mockResolvedValue({
      ...page,
      root: { ...root, isFollowing: true },
      replies: [first, arrival],
    });
    await deliver(liveReply);
    await pane.findByText(arrival.message);
    if (mode === "background") {
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
      focus.mockReturnValue(true);
      fireEvent(window, new Event("focus"));
    }
    await waitFor(() =>
      expect(account.markFollowedThreadRead).toHaveBeenCalledTimes(2),
    );
    expect(account.markFollowedThreadRead.mock.lastCall?.[2]).toBeGreaterThan(
      arrival.createAt,
    );
    await deliver(liveReply);
    expect(account.markFollowedThreadRead).toHaveBeenCalledTimes(2);
  },
);

test.each([
  "before opening page",
  "after opening page",
  "already read replay",
] as const)(
  "a live address %s is matched to the signed opening mark and history",
  async (timing) => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { account, openThread, deliver } = liveWorkspace();
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    const first = {
      ...reply,
      id: liveReply.postId,
      userId: foreign,
      createAt: 400,
    };
    const read = {
      id: root.id,
      lastViewedAt: timing === "already read replay" ? 401 : 390,
      unreadReplies: 0,
      unreadMentions: 0,
      following: true as const,
    };
    const membership = deferred<typeof read>();
    account.readFollowedThreadState.mockReturnValue(membership.promise);
    account.readThreadPage.mockResolvedValue({
      ...page,
      root: { ...root, isFollowing: true },
      replies: [first],
    });
    account.markFollowedThreadRead.mockResolvedValue({
      ...read,
      lastViewedAt: 401,
    });
    const open = openThread();
    await waitFor(() =>
      expect(account.readFollowedThreadState).toHaveBeenCalledOnce(),
    );
    if (timing === "before opening page") await deliver(liveReply);
    expect(account.readThreadPage).not.toHaveBeenCalled();
    await act(async () => membership.resolve(read));
    const pane = within(await open);
    await pane.findByText(first.message);
    if (timing !== "before opening page") {
      expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
      await deliver(liveReply);
    }
    if (timing === "already read replay")
      expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
    else
      await waitFor(() =>
        expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
      );
  },
);

test("the opening receipt covers its rendered reply when a posted event replays", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { account, openThread, deliver } = liveWorkspace();
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  const first = {
    ...reply,
    id: liveReply.postId,
    userId: foreign,
    createAt: 400,
  };
  const membership = {
    id: root.id,
    lastViewedAt: 390,
    unreadReplies: 1,
    unreadMentions: 0,
    following: true as const,
  };
  account.readFollowedThreadState.mockResolvedValue(membership);
  account.readThreadPage.mockResolvedValue({
    ...page,
    root: { ...root, isFollowing: true },
    replies: [first],
  });
  account.markFollowedThreadRead.mockResolvedValue({
    ...membership,
    unreadReplies: 0,
    lastViewedAt: 401,
  });
  const pane = within(await openThread());
  await pane.findByText(first.message);
  await waitFor(() =>
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
  );
  await deliver(liveReply);
  expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
});

test("focus reads the surviving reply after the newer background reply is deleted", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { account, openThread, deliver } = liveWorkspace();
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  const first = { ...reply, userId: foreign };
  const a = {
    ...first,
    id: liveReply.postId,
    createAt: 400,
    message: "Earlier live answer",
  };
  const b = {
    ...a,
    id: "k".repeat(26),
    createAt: 450,
    message: "Temporary live answer",
  };
  const read = {
    id: root.id,
    lastViewedAt: 300,
    unreadReplies: 0,
    unreadMentions: 0,
  };
  account.readFollowedThreadState.mockResolvedValue({
    ...read,
    following: true,
  });
  account.markFollowedThreadRead.mockResolvedValue({
    ...read,
    lastViewedAt: 401,
  });
  const send = (replies: (typeof first)[]) =>
    account.readThreadPage.mockResolvedValue({ ...page, replies });
  send([first]);
  const pane = within(await openThread());
  await pane.findByText(first.message);
  focus.mockReturnValue(false);
  fireEvent.blur(window);
  send([first, a, b]);
  await deliver(liveReply, { ...liveReply, postId: b.id });
  await pane.findByText(b.message);
  send([first, a]);
  account.applyChannelPostEvents.mockResolvedValue({
    result: { kind: "applied" },
    changes: [{ kind: "remove", id: b.id, channelId: general }],
  });
  await deliver({
    channelId: general,
    rootId: root.id,
    postId: b.id,
    kind: "deleted",
  });
  expect(pane.queryByText(b.message)).toBeNull();
  expect(pane.getByText(a.message)).toBeTruthy();
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  focus.mockReturnValue(true);
  fireEvent.focus(window);
  await waitFor(() =>
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
  );
});

test.each([400, 403])(
  "a dispatched inbox receipt retains its preview across blur and applies a %s response",
  async (status) => {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { account, deliver, target } = liveWorkspace();
    const post = inboxRow(account);
    const arrival = {
      ...reply,
      id: liveReply.postId,
      channelId: design,
      rootId: post.id,
      userId: foreign,
      createAt: 350,
      message: "New answer in the open discussion",
    };
    const own = {
      ...arrival,
      id: "v".repeat(26),
      userId: root.userId,
      createAt: 351,
      message: "My later reply",
    };
    let unread = 0;
    account.readFollowedThreads.mockImplementation(async () => ({
      items: [
        {
          ...inboxItem(post),
          unreadReplies: unread,
          lastViewedAt: 300,
          lastReplyAt: unread ? own.createAt : 202,
        },
      ],
      nextBefore: null,
    }));
    account.readThreadPage.mockImplementation(async () => ({
      ...page,
      root: {
        ...post,
        rootId: "",
        messageSource: undefined,
        isFollowing: true,
      },
      replies: unread ? [own, arrival] : [],
    }));
    const writing =
      deferred<Awaited<ReturnType<Connection["markFollowedThreadRead"]>>>();
    account.markFollowedThreadRead.mockImplementation(
      (_team, _root, _at, _signal, sent) => {
        sent?.();
        return writing.promise;
      },
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    const row = await screen.findByRole("button", {
      name: /Review this build/,
    });
    fireEvent.click(row);
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    await pane.findByRole("textbox", { name: "Reply in thread…" });
    await waitFor(() => expect(account.readThreadPage).toHaveBeenCalled());
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
    unread = 2;
    await deliver({ ...liveReply, channelId: design, rootId: post.id });
    await pane.findByText(arrival.message);
    await pane.findByText(own.message);
    await waitFor(() =>
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
    );
    const current = target();
    await act(async () =>
      current.apply(
        {
          kind: "ownReadChange",
          scope: "teamThreads",
          teamId: team.id,
          timestamp: 300,
        },
        current.signal,
      ),
    );
    expect(row.hasAttribute("data-unread")).toBe(false);
    expect(row.textContent).not.toContain("new reply");
    focus.mockReturnValue(false);
    await act(async () => fireEvent.blur(window));
    expect(account.markFollowedThreadRead.mock.lastCall?.[3]?.aborted).toBe(
      false,
    );
    if (status === 400) {
      expect(row.hasAttribute("data-unread")).toBe(false);
      focus.mockReturnValue(true);
      await act(async () => fireEvent.focus(window));
      focus.mockReturnValue(false);
      await act(async () => fireEvent.blur(window));
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
      expect(row.hasAttribute("data-unread")).toBe(false);
    }
    await act(async () =>
      writing.reject(new ResponseError(new Response(null, { status }))),
    );
    if (status === 403) {
      await waitFor(() => expect(row.isConnected).toBe(false));
      expect(pane.queryByText(arrival.message)).toBeNull();
      return;
    }
    await waitFor(() => expect(row.getAttribute("data-unread")).toBe("true"));
    expect(
      await pane.findByText("Couldn’t mark this discussion as read."),
    ).toBeTruthy();
    expect(pane.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(row.textContent).toContain("2 new replies");
    expect(pane.getByText(arrival.message)).toBeTruthy();
  },
);

test("a late posted address reads a verified reply still mounted outside the new page", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { account, openThread, deliver, target } = liveWorkspace();
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  const first = { ...reply, userId: foreign };
  const peer = {
    ...first,
    id: liveReply.postId,
    createAt: 350,
    message: "Earlier verified peer reply",
  };
  const overlap = {
    ...peer,
    id: "p".repeat(26),
    createAt: 351,
    message: "Overlapping row",
  };
  const own = {
    ...overlap,
    id: "v".repeat(26),
    userId,
    createAt: 352,
    message: "Newer own reply",
  };
  const read = {
    id: root.id,
    lastViewedAt: 300,
    unreadReplies: 0,
    unreadMentions: 0,
    following: true as const,
  };
  account.readFollowedThreadState.mockResolvedValue(read);
  account.markFollowedThreadRead.mockResolvedValue({
    ...read,
    lastViewedAt: 353,
  });
  account.readThreadPage.mockResolvedValue({ ...page, replies: [first] });
  const pane = within(await openThread());
  await pane.findByText(first.message);
  account.readThreadPage.mockResolvedValue({
    ...page,
    replies: [first, peer, overlap],
  });
  const current = target();
  await act(async () => current.apply({ kind: "reconcile" }, current.signal));
  await pane.findByText(peer.message);
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  account.readThreadPage.mockResolvedValue({
    ...page,
    replies: [own, overlap],
    next: { id: overlap.id, createAt: overlap.createAt },
  });
  await deliver(liveReply);
  await pane.findByText(own.message);
  expect(pane.getByText(peer.message)).toBeTruthy();
  await waitFor(() =>
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
  );
});

test.each([340, 360])(
  "a live arrival during a manual row read uses its signed boundary at %i",
  async (through) => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { account, deliver, target } = liveWorkspace();
    const post = inboxRow(account);
    const arrival = {
      ...reply,
      id: liveReply.postId,
      channelId: design,
      rootId: post.id,
      userId: foreign,
      createAt: 350,
      message: "Reply during a manual read",
    };
    let unread = 0;
    let arrived = false;
    account.readFollowedThreads.mockImplementation(async () => ({
      items: [
        {
          ...inboxItem(post),
          unreadReplies: unread,
          lastViewedAt: 300,
          lastReplyAt: arrived ? 350 : 320,
        },
      ],
      nextBefore: null,
    }));
    account.readThreadPage.mockImplementation(async () => ({
      ...page,
      root: {
        ...post,
        rootId: "",
        messageSource: undefined,
        isFollowing: true,
      },
      replies: arrived ? [arrival] : [],
    }));
    const read = {
      id: post.id,
      lastViewedAt: through,
      unreadMentions: 0,
      unreadReplies: through < arrival.createAt ? 1 : 0,
    };
    account.readFollowedThreadState.mockResolvedValue({
      ...read,
      following: true,
    });
    const held = deferred<typeof read>();
    account.markFollowedThreadRead
      .mockImplementationOnce((_team, _root, _at, _signal, sent) => {
        sent?.();
        return held.promise;
      })
      .mockResolvedValue({ ...read, lastViewedAt: 361 });
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    const row = await screen.findByRole("button", {
      name: /Review this build/,
    });
    fireEvent.click(row);
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    await pane.findByRole("textbox", { name: "Reply in thread…" });
    await waitFor(() => expect(account.readThreadPage).toHaveBeenCalled());
    unread = 1;
    const current = target();
    await act(async () =>
      current.apply(
        {
          kind: "ownReadChange",
          scope: "teamThreads",
          teamId: team.id,
          timestamp: 300,
        },
        current.signal,
      ),
    );
    const item = row.closest("li");
    if (!item) throw Error("Missing inbox row");
    fireEvent.click(
      within(item).getByRole("button", { name: "Discussion actions" }),
    );
    fireEvent.click(
      within(
        await screen.findByRole("dialog", { name: "Discussion actions" }),
      ).getByRole("button", { name: "Mark as read" }),
    );
    await waitFor(() =>
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
    );
    arrived = true;
    await deliver({ ...liveReply, channelId: design, rootId: post.id });
    await pane.findByText(arrival.message);
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
    await act(async () => held.resolve(read));
    await waitFor(() =>
      expect(account.markFollowedThreadRead).toHaveBeenCalledTimes(
        through < arrival.createAt ? 2 : 1,
      ),
    );
  },
);

test("a confirmed live retry dismisses its error before the inbox totals finish refreshing", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { account, openThread, deliver } = liveWorkspace();
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  const mark = {
    id: root.id,
    lastViewedAt: 300,
    unreadReplies: 0,
    unreadMentions: 0,
    following: true as const,
  };
  account.readFollowedThreadState.mockResolvedValue(mark);
  account.readThreadPage.mockResolvedValue(page);
  account.markFollowedThreadRead
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 400 })),
    )
    .mockResolvedValue({ ...mark, lastViewedAt: 401 });
  const pane = within(await openThread());
  await pane.findByText(reply.message);
  const next = {
    ...reply,
    id: liveReply.postId,
    userId: foreign,
    createAt: 400,
    message: "Replied during this visit",
  };
  account.readThreadPage.mockResolvedValue({ ...page, replies: [next, reply] });
  await deliver(liveReply);
  const error = "Couldn’t mark this discussion as read.";
  await pane.findByText(error);
  const totals =
    deferred<Awaited<ReturnType<Connection["readFollowedThreadTotals"]>>>();
  account.readFollowedThreadTotals.mockReturnValue(totals.promise);
  fireEvent.click(pane.getByRole("button", { name: "Try again" }));
  try {
    await waitFor(() =>
      expect(account.markFollowedThreadRead).toHaveBeenCalledTimes(2),
    );
    await waitFor(() => expect(pane.queryByText(error)).toBeNull());
    expect(pane.queryByRole("button", { name: "Try again" })).toBeNull();
  } finally {
    await act(async () =>
      totals.resolve({
        total: 1,
        totalUnreadThreads: 0,
        totalUnreadMentions: 0,
        totalUnreadUrgentMentions: 0,
      }),
    );
  }
});

test("a queued live write includes later verified replies when the opening write settles", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { account, deliver, target } = liveWorkspace();
  const post = inboxRow(account);
  const start = {
    ...reply,
    channelId: design,
    rootId: post.id,
    userId: foreign,
    createAt: 320,
    message: "First unread answer",
  };
  const peer = {
    ...start,
    id: liveReply.postId,
    createAt: Date.now() + 10000,
    message: "Peer while opening",
  };
  const own = {
    ...start,
    id: "v".repeat(26),
    userId,
    createAt: peer.createAt + 2,
    message: "Mine before second dispatch",
  };
  let rows = [start];
  account.readFollowedThreads.mockImplementation(async () => ({
    items: [
      {
        ...inboxItem(post),
        unreadReplies: rows.length,
        lastViewedAt: 300,
        lastReplyAt: rows.at(-1)?.createAt ?? 320,
      },
    ],
    nextBefore: null,
  }));
  account.readThreadPage.mockImplementation(async () => ({
    ...page,
    root: { ...post, rootId: "", messageSource: undefined, isFollowing: true },
    replies: rows,
  }));
  const outcome = (at: number) => ({
    id: post.id,
    lastViewedAt: at,
    unreadReplies: 0,
    unreadMentions: 0,
  });
  const opening = deferred<ReturnType<typeof outcome>>(),
    live = deferred<ReturnType<typeof outcome>>();
  account.markFollowedThreadRead
    .mockImplementationOnce((_team, _root, _at, _signal, sent) => {
      sent?.();
      return opening.promise;
    })
    .mockImplementationOnce((_team, _root, _at, _signal, sent) => {
      sent?.();
      return live.promise;
    });
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  const row = await screen.findByRole("button", { name: /Review this build/ });
  fireEvent.click(row);
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await pane.findByText(start.message);
  await waitFor(() =>
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
  );
  try {
    rows = [start, peer];
    await deliver({ ...liveReply, channelId: design, rootId: post.id });
    await pane.findByText(peer.message);
    rows = [start, peer, own];
    await deliver({
      ...liveReply,
      channelId: design,
      rootId: post.id,
      postId: own.id,
    });
    await pane.findByText(own.message);
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
    await act(async () => opening.resolve(outcome(321)));
    await waitFor(() =>
      expect(account.markFollowedThreadRead).toHaveBeenCalledTimes(2),
    );
    const current = target();
    await act(async () =>
      current.apply(
        {
          kind: "ownReadChange",
          scope: "teamThreads",
          teamId: team.id,
          timestamp: 321,
        },
        current.signal,
      ),
    );
    expect.soft(row.hasAttribute("data-unread")).toBe(false);
    expect(account.markFollowedThreadRead.mock.lastCall?.[2]).toBeGreaterThan(
      own.createAt,
    );
  } finally {
    await act(async () => {
      opening.resolve(outcome(321));
      live.resolve(outcome(own.createAt + 1));
    });
  }
});

test("a later refusal cannot leave a retry button for a deleted live reply", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { account, openThread, deliver } = liveWorkspace();
  const mark = {
    id: root.id,
    lastViewedAt: 300,
    unreadReplies: 0,
    unreadMentions: 0,
    following: true as const,
  };
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  account.readFollowedThreadState.mockResolvedValue(mark);
  account.readThreadPage.mockResolvedValue(page);
  const write = deferred<typeof mark>();
  account.markFollowedThreadRead.mockImplementation((_t, _r, _at, _s, sent) => {
    sent?.();
    return write.promise;
  });
  const pane = within(await openThread());
  await pane.findByText(reply.message);
  const peer = {
    ...reply,
    id: liveReply.postId,
    userId: foreign,
    createAt: 350,
    message: "Soon deleted reply",
  };
  account.readThreadPage.mockResolvedValue({ ...page, replies: [peer, reply] });
  await deliver(liveReply);
  await pane.findByText(peer.message);
  await waitFor(() =>
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
  );
  account.readThreadPage.mockResolvedValue(page);
  account.applyChannelPostEvents.mockResolvedValue({
    result: { kind: "applied" },
    changes: [{ kind: "remove", id: peer.id, channelId: general }],
  });
  await deliver({
    kind: "deleted",
    channelId: general,
    rootId: root.id,
    postId: peer.id,
  });
  expect(pane.queryByText(peer.message)).toBeNull();
  await act(async () =>
    write.reject(new ResponseError(new Response(null, { status: 400 }))),
  );
  expect(pane.queryByText("Couldn’t mark this discussion as read.")).toBeNull();
  expect(pane.queryByRole("button", { name: "Try again" })).toBeNull();
});
