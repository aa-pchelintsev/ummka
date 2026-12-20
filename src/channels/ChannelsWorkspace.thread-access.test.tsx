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
import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { PendingPost } from "../mattermost/account-delivery.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { outgoingRowState } from "../mattermost/outgoing-row-state.ts";
import type { OpenEventTarget } from "./use-account-post-observer.ts";
import { observePageMarkers } from "./workspace-dom.test-utils.ts";
import {
  foreign,
  general,
  liveReply,
  liveRoot,
  page,
  reply,
  root,
  secondRoot,
  team,
  userId,
} from "./workspace-thread.test-utils.ts";
import { liveWorkspace } from "./workspace-thread-actions.test-utils.tsx";

test("a denied live channel read removes the open messages and the thread composer from the current workspace", async () => {
  const slot: { current: OpenEventTarget | null } = { current: null };
  const account = mount(true, true, { eventSlot: slot });
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  await screen.findByRole("textbox", { name: "Reply in thread…" });
  account.refreshChannelHistory.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  const target = slot.current;
  if (!target) throw Error("No current channel event consumer");
  await act(async () =>
    target.apply(
      {
        kind: "posts",
        changes: [
          {
            kind: "created",
            audience: { mentioned: false, following: false },
            notification: { image: false, otherFile: false },
            channelId: general,
            postId: "j".repeat(26),
            rootId: null,
          },
        ],
      },
      new AbortController().signal,
    ),
  );
  expect(
    await screen.findByRole("heading", {
      name: "This content is no longer available to your account.",
    }),
  ).toBeTruthy();
  expect(screen.queryByText(root.message)).toBeNull();
  expect(
    screen.queryByRole("textbox", { name: "Reply in thread…" }),
  ).toBeNull();
  expect(target.signal.aborted).toBe(true);
  const sidebar = slot.current;
  if (!sidebar) throw Error("No team event consumer after channel denial");
});

test.each([
  { state: "first reply during reconnect", existing: [], ownFirst: false },
  {
    state: "additional reply during reconnect",
    existing: [reply],
    ownFirst: false,
  },
  {
    state: "same-time peer reply ordered before the reader's first reply",
    existing: [],
    ownFirst: true,
  },
])(
  "the signed thread refresh reserves a late address for $state",
  async ({ existing, ownFirst }) => {
    const { account, openThread, deliver, target } = liveWorkspace();
    const message = "Reading the beginning of a long root. ".repeat(90).trim();
    const loaded = {
      ...page,
      root: { ...page.root, message, replyCount: existing.length },
      replies: existing,
    };
    account.readThreadPage.mockResolvedValue(loaded);
    const thread = within(await openThread());
    await thread.findByText(message);
    expect(account.readThreadPage).toHaveBeenCalledWith(
      expect.objectContaining({ direction: "up", rootId: root.id }),
      expect.any(AbortSignal),
    );
    const pane = thread.getByRole("region", { name: "Replies" });
    const peer = {
      ...reply,
      id: liveReply.postId,
      userId: foreign,
      createAt: 300,
      updateAt: 300,
      message: "Peer reconciled reply",
    };
    Object.defineProperties(pane, {
      clientHeight: { value: 200 },
      scrollHeight: { value: 800 },
    });
    pane.scrollTop = 42;
    fireEvent.scroll(pane);
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    const own = {
      ...peer,
      id: "w".repeat(26),
      userId,
      message: "Own first reply",
    };
    const replies = ownFirst ? [own, peer] : [...existing, peer];
    account.readThreadPage.mockResolvedValue({
      ...loaded,
      root: { ...loaded.root, replyCount: replies.length },
      replies,
    });
    if (ownFirst) await deliver({ ...liveReply, postId: own.id });
    else {
      const owner = target();
      await act(async () => owner.apply({ kind: "reconcile" }, owner.signal));
    }
    const peerRow = (await thread.findByText(peer.message)).closest("article");
    if (!peerRow) throw Error("Missing peer reply row");
    if (ownFirst) {
      const ownRow = (await thread.findByText(own.message)).closest("article");
      if (!ownRow) throw Error("Missing own first reply row");
      expect(
        peerRow.compareDocumentPosition(ownRow) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    expect(pane.scrollTop).toBe(42);
    expect(
      thread.queryByRole("separator", { name: "Unread replies" }),
    ).toBeNull();
    const before = account.readThreadPage.mock.calls.length;
    await deliver({ ...liveReply, rootId: secondRoot.id });
    expect(account.readThreadPage).toHaveBeenCalledTimes(before);
    expect(
      thread.queryByRole("separator", { name: "Unread replies" }),
    ).toBeNull();
    await deliver(liveReply);
    const divider = await thread.findByRole("separator", {
      name: "Unread replies",
    });
    expect(divider.closest("[data-live-unread]")?.nextElementSibling).toBe(
      peerRow,
    );
    expect(pane.scrollTop).toBe(42);
    expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
  },
);

test("reconnect during the initial reply read reserves only the later reply", async () => {
  const { account, openThread, deliver, target } = liveWorkspace();
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  const initial = deferred<typeof page>();
  const reconciled = deferred<typeof page>();
  const historical = {
    ...reply,
    userId: foreign,
    message: "Initial signed reply",
  };
  const peer = {
    ...historical,
    id: liveReply.postId,
    createAt: 300,
    updateAt: 300,
    message: "Reply arriving during initial read",
  };
  account.readThreadPage
    .mockReturnValueOnce(initial.promise)
    .mockReturnValueOnce(reconciled.promise)
    .mockResolvedValue({ ...page, replies: [historical, peer] });
  const thread = within(await openThread());
  await waitFor(() => expect(account.readThreadPage).toHaveBeenCalledOnce());
  const pane = thread.getByRole("region", { name: "Replies" });
  Object.defineProperties(pane, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 800 },
  });
  fireEvent.wheel(pane, { deltaY: -100 });
  pane.scrollTop = 42;
  fireEvent.scroll(pane);
  const owner = target();
  let pending!: Promise<void>;
  await act(async () => {
    pending = owner.apply({ kind: "reconcile" }, owner.signal);
  });
  expect(account.readThreadPage).toHaveBeenCalledOnce();
  expect(thread.queryByText(historical.message)).toBeNull();
  await act(async () => initial.resolve({ ...page, replies: [historical] }));
  await waitFor(() => expect(account.readThreadPage).toHaveBeenCalledTimes(2));
  expect(pane.scrollTop).toBe(42);
  expect(account.readThreadPage.mock.calls.map(([q]) => q.direction)).toEqual([
    "up",
    "down",
  ]);
  await act(async () => {
    reconciled.resolve({ ...page, replies: [historical, peer] });
    await pending;
  });
  const row = (await thread.findByText(peer.message)).closest("article");
  expect(row?.dataset.postId).toBe(peer.id);
  await deliver({ ...liveReply, postId: historical.id });
  expect(
    thread.queryByRole("separator", { name: "Unread replies" }),
  ).toBeNull();
  await deliver(liveReply);
  const divider = await thread.findByRole("separator", {
    name: "Unread replies",
  });
  expect(divider.closest("[data-live-unread]")?.nextElementSibling).toBe(row);
  expect(pane.scrollTop).toBe(42);
});

test("the old reply bottom does not mark new rows read when reconciliation leaves a forward cursor", async () => {
  const { account, openThread, deliver, target } = liveWorkspace();
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  const prior = { ...reply, userId: foreign };
  const peer = {
    ...prior,
    id: liveReply.postId,
    createAt: 300,
    updateAt: 300,
    message: "Peer before the later reply boundary",
  };
  account.readThreadPage.mockResolvedValue({ ...page, replies: [prior] });
  const thread = within(await openThread());
  const previous = (await thread.findByText(prior.message)).closest("article");
  if (!previous) throw Error("Missing old tail reply");
  const pane = thread.getByRole("region", { name: "Replies" });
  Object.defineProperties(pane, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 800 },
  });
  vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 390, 200),
  );
  vi.spyOn(previous, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 140, 390, 40),
  );
  pane.scrollTop = 600;
  fireEvent.scroll(pane);
  account.readThreadPage.mockResolvedValueOnce({
    ...page,
    replies: [prior, peer],
    next: { id: peer.id, createAt: peer.createAt },
  });
  const owner = target();
  await act(async () => owner.apply({ kind: "reconcile" }, owner.signal));
  const row = (await thread.findByText(peer.message)).closest("article");
  expect(pane.scrollTop).toBe(600);
  expect(
    thread.queryByRole("separator", { name: "Unread replies" }),
  ).toBeNull();
  expect(account.readThreadPage.mock.calls.map(([q]) => q.direction)).toEqual([
    "up",
    "down",
  ]);
  await deliver(liveReply);
  const divider = thread.getByRole("separator", { name: "Unread replies" });
  expect(divider.closest("[data-live-unread]")?.nextElementSibling).toBe(row);
});

test("an additional reply stays eligible across two signed reconciliations with forward cursors", async () => {
  const { account, openThread, deliver, target } = liveWorkspace();
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  const replies = Array.from({ length: 63 }, (_, index) => ({
    ...reply,
    id: `g${index.toString(36).padStart(25, "x")}`,
    userId: foreign,
    createAt: 300 + index,
    updateAt: 300 + index,
    message: `Forward range reply ${index + 1}`,
  }));
  const cursor = ({ id, createAt }: Pick<LocalPost, "id" | "createAt">) => ({
    id,
    createAt,
  });
  const first = replies[0];
  account.readThreadPage.mockResolvedValueOnce({ ...page, replies: [first] });
  const thread = within(await openThread());
  await thread.findByText(first.message);
  const pane = thread.getByRole("region", { name: "Replies" });
  Object.defineProperties(pane, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 800 },
  });
  vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 390, 200),
  );
  pane.scrollTop = 600;
  fireEvent.scroll(pane);
  account.readThreadPage.mockResolvedValueOnce({
    ...page,
    replies: replies.slice(0, 60),
    next: cursor(replies[59]),
  });
  const current = target();
  const reconcile = () =>
    act(async () => current.apply({ kind: "reconcile" }, current.signal));
  await reconcile();
  await thread.findByText(replies[59].message);
  expect(pane.querySelector('[data-thread-edge="down"]')).toBeTruthy();
  pane.scrollTop = 42;
  // Keep the third reply alone in view, with later replies below the fold.
  const rows = [...pane.querySelectorAll("article")];
  const anchor = rows.findIndex((row) => row.dataset.postId === replies[2].id);
  expect(anchor).toBeGreaterThan(0);
  for (const [index, row] of rows.entries())
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 100 + (index - anchor) * 200, 390, 40),
    );
  fireEvent.scroll(pane);
  account.readThreadPage.mockResolvedValueOnce({
    ...page,
    replies: replies.slice(2, 62),
    next: cursor(replies[61]),
  });
  await reconcile();
  const peer = replies[61];
  const targetRow = (await thread.findByText(peer.message)).closest("article");
  expect(account.readThreadPage.mock.calls.at(-1)?.[0]).toMatchObject({
    direction: "down",
    cursor: cursor(replies[1]),
  });
  expect(pane.querySelector('[data-thread-edge="down"]')).toBeTruthy();
  expect(
    thread.queryByRole("separator", { name: "Unread replies" }),
  ).toBeNull();
  await deliver({ ...liveReply, postId: peer.id });
  expect(account.readThreadPage).toHaveBeenCalledTimes(3);
  const divider = thread.getByRole("separator", { name: "Unread replies" });
  expect(divider.closest("[data-live-unread]")?.nextElementSibling).toBe(
    targetRow,
  );
});

test.each(["before", "after"] as const)(
  "an ordinary forward page verifies a reply whose address arrived %s the page",
  async (order) => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const intersections = observePageMarkers();
    const { account, openThread, deliver, target } = liveWorkspace();
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    const read = {
      id: root.id,
      lastViewedAt: 250,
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
    const preceding = { ...reply, userId: foreign };
    const anchor = {
      ...preceding,
      id: "h".repeat(26),
      createAt: 300,
      updateAt: 300,
      message: "Forward page anchor",
    };
    const peer = {
      ...preceding,
      id: liveReply.postId,
      createAt: 400,
      updateAt: 400,
      message: "Peer on an ordinary forward page",
    };
    account.readThreadPage.mockResolvedValueOnce({
      ...page,
      replies: [preceding],
    });
    const thread = within(await openThread());
    await thread.findByText(preceding.message);
    const pane = thread.getByRole("region", { name: "Replies" });
    Object.defineProperties(pane, {
      clientHeight: { value: 200 },
      scrollHeight: { value: 800 },
    });
    pane.scrollTop = 42;
    fireEvent.scroll(pane);
    const cursor = ({ id, createAt }: Pick<LocalPost, "id" | "createAt">) => ({
      id,
      createAt,
    });
    account.readThreadPage.mockResolvedValueOnce({
      ...page,
      replies: [preceding, anchor],
      next: cursor(anchor),
    });
    const owner = target();
    await act(async () => owner.apply({ kind: "reconcile" }, owner.signal));
    await thread.findByText(anchor.message);
    const forward = pane.querySelector('[data-thread-edge="down"]');
    if (!forward) throw Error("Missing forward edge");
    const intersect = intersections.get(forward);
    if (!intersect) throw Error("Missing forward intersection");
    if (order === "before") {
      await deliver(liveReply);
      expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
    }
    account.readThreadPage.mockResolvedValueOnce({
      ...page,
      replies: [peer],
      next: order === "before" ? null : cursor(peer),
    });
    await act(async () => intersect());
    const row = (await thread.findByText(peer.message)).closest("article");
    if (order === "before") {
      expect(pane.querySelector('[data-thread-edge="down"]')).toBeNull();
      await waitFor(() =>
        expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
      );
      return;
    }
    expect(pane.querySelector('[data-thread-edge="down"]')).toBeTruthy();
    expect(
      thread.queryByRole("separator", { name: "Unread replies" }),
    ).toBeNull();
    await deliver(liveReply);
    const divider = thread.getByRole("separator", { name: "Unread replies" });
    expect(divider.closest("[data-live-unread]")?.nextElementSibling).toBe(row);
    expect(
      account.readThreadPage.mock.calls.map(([query]) => query.direction),
    ).toEqual(["up", "down", "down"]);
    expect(account.readThreadPage.mock.calls.at(-1)?.[0].cursor).toEqual(
      cursor(anchor),
    );
    expect(pane.scrollTop).toBe(42);
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
    const last = {
      ...peer,
      id: "l".repeat(26),
      createAt: 500,
      message: "Last reply beyond the forward gap",
    };
    account.readThreadPage.mockResolvedValueOnce({
      ...page,
      replies: [last],
      next: null,
    });
    const edge = pane.querySelector('[data-thread-edge="down"]');
    const load = edge && intersections.get(edge);
    if (!load) throw Error("Missing final forward intersection");
    await act(async () => load(false));
    await act(async () => load());
    await thread.findByText(last.message);
    await waitFor(() =>
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
    );
    expect(account.markFollowedThreadRead.mock.lastCall?.[2]).toBeGreaterThan(
      last.createAt,
    );
  },
);

test("a reconciled reply omitted from the next covered range cannot announce itself later", async () => {
  const { account, openThread, deliver, target } = liveWorkspace();
  const original = { ...reply, userId: foreign };
  const peer = {
    ...original,
    id: liveReply.postId,
    createAt: 300,
    updateAt: 300,
    message: "A reply omitted from the next reconciliation",
  };
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  account.readThreadPage.mockResolvedValue({ ...page, replies: [original] });
  const thread = within(await openThread());
  await thread.findByText(original.message);
  const pane = thread.getByRole("region", { name: "Replies" });
  Object.defineProperties(pane, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 800 },
  });
  pane.scrollTop = 42;
  fireEvent.scroll(pane);
  const reconnect = async () => {
    const owner = target();
    await act(async () => owner.apply({ kind: "reconcile" }, owner.signal));
  };
  account.readThreadPage.mockResolvedValueOnce({
    ...page,
    replies: [original, peer],
  });
  await reconnect();
  await thread.findByText(peer.message);
  expect(thread.queryByText("New reply below.")).toBeNull();
  await reconnect();
  expect(thread.queryByText(peer.message)).toBeNull();
  await deliver(liveReply);
  expect(thread.queryByText(peer.message)).toBeNull();
  expect(
    thread.queryByRole("separator", { name: "Unread replies" }),
  ).toBeNull();
  expect(thread.queryByText("New reply below.")).toBeNull();
});

test.each(["accepted", "refused"] as const)(
  "the first outgoing reply and its count appear together before it is %s",
  async (outcome) => {
    const { account, openThread, target } = liveWorkspace();
    const empty = {
      ...page,
      root: { ...root, replyCount: 0, lastReplyAt: 0 },
      replies: [],
    };
    account.readThreadPage.mockResolvedValue(empty);
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    const thread = within(await openThread());
    const feed = thread.getByRole("region", { name: "Replies" });
    const replies = within(feed);
    const count = () => feed.querySelector(".thread-count")?.textContent;
    await thread.findByText("No replies yet.");
    expect(count()).toBeUndefined();

    const answer = { ...reply, message: "First outgoing answer" };
    const pending: PendingPost = {
      pendingId: "local-first-thread-reply",
      channelId: general,
      rootId: root.id,
      sequence: 1,
      createdAt: answer.createAt,
      previousLogin: false,
      attempt: 1,
      refusal: null,
      confirmedPostId: null,
      files: [],
      message: answer.message,
    };
    const refusal = { status: 403, code: "fixture", message: "Not allowed" };
    const completion = deferred<
      | { kind: "accepted"; post: typeof answer; matched: boolean }
      | { kind: "refused"; refusal: typeof refusal }
    >();
    const attempt = {
      startedAt: performance.now(),
      finished: new AbortController().signal,
    };
    vi.spyOn(
      account.accountConnection,
      "getOutgoingPostState",
    ).mockImplementation((post) => outgoingRowState(post, attempt, true));
    account.submitDraft.mockImplementation(async () => {
      account.readPendingPosts.mockResolvedValue([pending]);
      return {
        kind: "sending",
        post: pending,
        draft: { message: "", revision: "sent", clearedBySubmission: true },
        completion: completion.promise,
      };
    });
    const editor = thread.getByRole("textbox", { name: "Reply in thread…" });
    const send = thread.getByRole("button", { name: "Send message" });
    fireEvent.change(editor, { target: { value: answer.message } });
    fireEvent.click(send);
    await waitFor(() => expect(account.submitDraft).toHaveBeenCalledOnce());
    fireEvent.focus(window);
    const row = (await replies.findByText(answer.message)).closest("article");
    expect(row?.getAttribute("data-outgoing")).toBe("sending");
    expect(count()).toBe("1 reply");

    account.readPendingPosts.mockResolvedValue([
      outcome === "accepted"
        ? { ...pending, confirmedPostId: answer.id }
        : { ...pending, refusal },
    ]);
    await act(async () => {
      completion.resolve(
        outcome === "accepted"
          ? { kind: "accepted", post: answer, matched: true }
          : { kind: "refused", refusal },
      );
      fireEvent.focus(window);
    });
    expect(replies.getByText(answer.message).closest("article")).toBe(row);
    expect(row?.getAttribute("data-outgoing")).toBe(
      outcome === "accepted" ? "delivered" : "refused",
    );
    expect(count()).toBe(outcome === "accepted" ? "1 reply" : undefined);

    if (outcome === "accepted") {
      const firstReceipt = { ...pending, confirmedPostId: answer.id };
      const second = {
        ...answer,
        id: "j".repeat(26),
        message: "Second outgoing answer",
        createAt: answer.createAt + 1,
      };
      const nextPending = {
        ...pending,
        pendingId: "local-second-thread-reply",
        sequence: 2,
        createdAt: second.createAt,
        message: second.message,
      };
      const nextCompletion = deferred<{
        kind: "accepted";
        post: typeof second;
        matched: boolean;
      }>();
      account.submitDraft.mockImplementationOnce(async () => {
        account.readPendingPosts.mockResolvedValue([nextPending, firstReceipt]);
        return {
          kind: "sending",
          post: nextPending,
          draft: {
            message: "",
            revision: "sent-again",
            clearedBySubmission: true,
          },
          completion: nextCompletion.promise,
        };
      });
      fireEvent.change(editor, { target: { value: second.message } });
      fireEvent.click(send);
      await waitFor(() => expect(account.submitDraft).toHaveBeenCalledTimes(2));
      fireEvent.focus(window);
      const secondRow = (await replies.findByText(second.message)).closest(
        "article",
      );
      expect(secondRow?.getAttribute("data-outgoing")).toBe("sending");
      expect(count()).toBe("2 replies");

      account.readPendingPosts.mockResolvedValue([
        { ...nextPending, confirmedPostId: second.id },
        firstReceipt,
      ]);
      await act(async () => {
        nextCompletion.resolve({
          kind: "accepted",
          post: second,
          matched: true,
        });
        fireEvent.focus(window);
      });
      expect(secondRow?.getAttribute("data-outgoing")).toBe("delivered");
      expect(count()).toBe("2 replies");

      account.readThreadPage.mockResolvedValue({
        ...empty,
        root: { ...empty.root, replyCount: 1, lastReplyAt: answer.createAt },
        replies: [second, answer],
      });
      const current = target();
      await act(async () =>
        current.apply({ kind: "reconcile" }, current.signal),
      );
      expect(replies.getByText(answer.message).closest("article")).toBe(row);
      expect(row?.hasAttribute("data-outgoing")).toBe(false);
      expect(replies.getByText(second.message).closest("article")).toBe(
        secondRow,
      );
      expect(secondRow?.hasAttribute("data-outgoing")).toBe(false);
      expect(count()).toBe("2 replies");
    }
  },
);

test("an updated server reply count preserves the visible reply at the top of the thread", async () => {
  const { account, target } = liveWorkspace();
  const source = inboxRow(account);
  const fixture = (
    await account.readFollowedThreads({ teamId: team.id, unread: false })
  ).items[0];
  account.readFollowedThreads.mockResolvedValue({
    items: [{ ...fixture, replyCount: 0, unreadReplies: 0 }],
    nextBefore: null,
  });
  const answer = { ...reply, rootId: source.id, channelId: source.channelId };
  const page = {
    kind: "page" as const,
    root: {
      ...source,
      rootId: "",
      messageSource: undefined,
      replyCount: 0,
      lastReplyAt: answer.createAt,
    },
    replies: [answer],
    next: null,
  };
  account.readThreadPage
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce({ ...page, root: { ...page.root, replyCount: 2 } });
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Review this build/ }),
  );
  const thread = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const pane = thread.getByRole("region", { name: "Replies" });
  const row = (await thread.findByText(answer.message)).closest("article");
  if (!row) throw Error("Missing reply row");
  expect(pane.querySelector(".thread-count")?.textContent).toBe("1 reply");
  Object.defineProperties(pane, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 700 },
  });
  vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 390, 200),
  );
  vi.spyOn(row, "getBoundingClientRect").mockImplementation(
    () =>
      new DOMRect(
        0,
        90 +
          (pane.querySelector(".thread-count")?.textContent === "2 replies"
            ? 26
            : 0) -
          pane.scrollTop,
        390,
        40,
      ),
  );
  expect(pane.scrollTop).toBe(0);
  const before = row.getBoundingClientRect().top;
  const current = target();
  await act(async () => current.apply({ kind: "reconcile" }, current.signal));
  expect(pane.querySelector(".thread-count")?.textContent).toBe("2 replies");
  expect(row.getBoundingClientRect().top).toBe(before);
});

test("a refused focused CRT refresh clears the channel after a signed channel refusal", async () => {
  const { account, openThread, deliver } = liveWorkspace();
  const pane = within(await openThread());
  const draft = "Hidden after the channel refusal";
  fireEvent.change(pane.getByRole("textbox", { name: "Reply in thread…" }), {
    target: { value: draft },
  });
  account.refreshChannelHistory.mockClear();
  account.refreshChannelHistory.mockRejectedValue(
    new ResponseError(new Response(null, { status: 403 })),
  );
  await deliver(liveReply);
  expect(account.refreshChannelHistory.mock.calls.map(([q]) => q.kind)).toEqual(
    ["focused", "latest"],
  );
  expect(screen.queryByText(root.message)).toBeNull();
  expect(screen.queryByDisplayValue(draft)).toBeNull();
  expect(
    screen.queryByRole("textbox", { name: "Reply in thread…" }),
  ).toBeNull();
  expect(
    screen.queryByRole("textbox", { name: "Message #General…" }),
  ).toBeNull();
});

test.each(["focused", "exact"] as const)(
  "a %s thread cutoff with a readable channel lets the same pane recover its root",
  async (source) => {
    const { account, openThread, deliver } = liveWorkspace();
    const element = await openThread();
    const pane = within(element);
    await pane.findByText(reply.message);
    const limited = {
      kind: "inaccessible" as const,
      firstInaccessiblePostTime: root.createAt,
    };
    const receipt = () =>
      account.notifyChannelHistoryChanged(
        general,
        undefined,
        [],
        undefined,
        undefined,
        [{ kind: "body", postId: root.id }],
      );
    if (source === "focused") {
      account.refreshChannelHistory.mockImplementationOnce(async () => {
        receipt();
        return { ...limited, channelCutoff: 0 };
      });
    } else {
      account.refreshChannelHistory
        .mockRejectedValueOnce(
          new ResponseError(new Response(null, { status: 404 })),
        )
        .mockResolvedValueOnce({ kind: "applied" });
      account.readThreadPage.mockImplementationOnce(async () => {
        receipt();
        return limited;
      });
    }
    await deliver(liveReply);
    expect(pane.queryByText(root.message)).toBeNull();
    expect(pane.queryByText(reply.message)).toBeNull();
    account.readThreadPage.mockReturnValue(deferred<typeof page>().promise);
    const confirmed = {
      ...root,
      kind: "save" as const,
      rootId: null,
      messageSource: null,
      message: "Signed root after the limit",
      updateAt: 500,
    };
    await act(async () =>
      account.notifyChannelHistoryChanged(general, undefined, [confirmed]),
    );
    expect(await pane.findByText(confirmed.message)).toBeTruthy();
    expect(pane.queryByText(reply.message)).toBeNull();
    expect(screen.getByRole("complementary", { name: "Thread" })).toBe(element);
  },
);

test("the sole focused CRT root can disappear while the channel stays accessible", async () => {
  const { account, openThread, deliver } = liveWorkspace();
  const pane = await openThread();
  const draft = "Hidden after the thread refusal";
  fireEvent.change(
    within(pane).getByRole("textbox", { name: "Reply in thread…" }),
    {
      target: { value: draft },
    },
  );
  const missing = new ResponseError(new Response(null, { status: 404 }));
  account.refreshChannelHistory.mockClear();
  account.refreshChannelHistory
    .mockRejectedValueOnce(missing)
    .mockResolvedValueOnce({ kind: "applied" });
  account.readThreadPage.mockRejectedValue(missing);
  await deliver(liveReply);
  expect(
    await within(pane).findByText("This thread is no longer available."),
  ).toBeTruthy();
  expect(screen.queryByText(root.message)).toBeNull();
  expect(screen.queryByDisplayValue(draft)).toBeNull();
  expect(
    screen.getByRole("textbox", { name: "Message #General…" }),
  ).toBeTruthy();
  expect(account.applyChannelPostEvents).not.toHaveBeenCalled();
});

test.each(["inaccessible", "applied"] as const)(
  "a live %s cutoff hides cached rows while an accessible message still arrives",
  async (kind) => {
    const { account, openThread, deliver } = liveWorkspace();
    const threadPane = await openThread();
    const pane = document.querySelector<HTMLElement>(
      ".channels-conversation .timeline-scroll",
    );
    if (!pane) throw Error("Missing timeline viewport");
    Object.defineProperty(pane, "clientHeight", { value: 120 });
    account.refreshChannelHistory.mockClear();
    account.refreshChannelHistory.mockImplementationOnce(async (_, active) => {
      account.notifyChannelHistoryChanged(
        general,
        active,
        [],
        undefined,
        undefined,
        [{ kind: "body", postId: root.id }],
      );
      return { kind, firstInaccessiblePostTime: root.createAt };
    });
    await deliver(liveReply);
    expect(screen.queryByText(root.message)).toBeNull();
    expect(within(threadPane).queryByRole("textbox")).toBeNull();
    expect(within(threadPane).getByRole("alert").textContent).toMatch(
      /available history/i,
    );

    const allowed = {
      ...root,
      id: liveRoot.postId,
      rootId: null,
      createAt: 300,
      updateAt: 300,
      message: "New accessible message",
      messageSource: null,
    };
    account.refreshChannelHistory.mockImplementationOnce(async (_, active) => {
      account.readChannelWindow.mockResolvedValue({
        posts: [allowed, { ...root, messageSource: null, rootId: null }],
        older: { kind: "end" },
        newer: { kind: "end" },
        firstInaccessiblePostTime: 0,
      });
      account.notifyChannelHistoryChanged(general, active);
      return { kind: "applied" };
    });
    await deliver(liveRoot);
    expect(await screen.findByText(allowed.message)).toBeTruthy();
    expect(screen.queryByText(root.message)).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Message #General…" }),
    ).toBeTruthy();
    const revised = {
      ...root,
      kind: "save" as const,
      rootId: null,
      messageSource: null,
      updateAt: 400,
      message: "Thread restored after channel cutoff",
    };
    const loading = deferred<typeof page>();
    account.readThreadPage.mockReturnValue(loading.promise);
    await act(async () =>
      account.notifyChannelHistoryChanged(general, undefined, [revised]),
    );
    expect(await within(threadPane).findByText(revised.message)).toBeTruthy();
    expect(within(threadPane).queryByText(reply.message)).toBeNull();
    await act(async () =>
      loading.resolve({
        ...page,
        root: { ...root, message: revised.message, updateAt: 400 },
        replies: [],
      }),
    );
  },
);
