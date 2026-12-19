import {
  type Connection,
  deferred,
  handleEscape,
  inboxRow,
  mount,
  savingMenu,
  unreadInbox,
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
import { ResponseError } from "../../vendor/mattermost/index.js";
import { isMobile } from "../build-platform.ts";
import { channelPostChange } from "../mattermost/channel-post-records.ts";
import * as threadInbox from "./thread-inbox.ts";
import {
  checkSeenArrival,
  foreign,
  general,
  inboxItem,
  liveReply,
  localRoot,
  notificationHistory,
  notificationMembership,
  page,
  reply,
  replyNotification,
  root,
  secondRoot,
  sizeNotificationFeed,
  team,
  visitReadThread,
} from "./workspace-thread.test-utils.ts";
import {
  liveWorkspace,
  ownPostRights,
} from "./workspace-thread-actions.test-utils.tsx";

test("returning to a retained channel applies a body receipt before SQLite responds", async () => {
  const account = mount(false);
  await screen.findByText(reply.message);
  const viewport = document.querySelector<HTMLElement>(".timeline-scroll");
  if (!viewport) throw Error("Missing timeline");
  Object.defineProperty(viewport, "clientHeight", { value: 480 });
  const select = async (name: string) => {
    const drawer = screen.queryByRole("button", { name: "Open channels" });
    if (drawer) fireEvent.click(drawer);
    fireEvent.click(await screen.findByRole("button", { name }));
    await screen.findByRole("main", { name });
  };
  await select("Design");
  act(() =>
    account.notifyChannelHistoryChanged(
      general,
      undefined,
      [],
      undefined,
      undefined,
      [{ kind: "body", postId: root.id }],
    ),
  );
  const held = deferred<Awaited<ReturnType<Connection["readChannelWindow"]>>>();
  account.readChannelWindow.mockReturnValue(held.promise);
  await select("General");
  expect(await screen.findByText(reply.message)).toBeTruthy();
  expect(screen.queryByText(root.message)).toBeNull();
});

test("a signed history limit in Threads keeps its reader for the confirmed root", async () => {
  const { account } = liveWorkspace();
  const post = unreadInbox(account);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Review this build/ }),
  );
  const element = await screen.findByRole("complementary", { name: "Thread" });
  const pane = within(element);
  await pane.findByText("Unread proof");
  await act(async () =>
    account.notifyChannelHistoryChanged(
      post.channelId,
      undefined,
      [],
      undefined,
      undefined,
      [
        { kind: "body", postId: post.id },
        { kind: "cutoff", time: post.createAt },
      ],
    ),
  );
  expect(pane.queryByText("Unread proof")).toBeNull();
  expect(
    screen.queryByRole("button", { name: /Review this build/ }),
  ).toBeNull();
  expect(pane.queryByText(/Review this build/)).toBeNull();
  account.readThreadPage.mockReturnValue(deferred<typeof page>().promise);
  fireEvent.click(screen.getByRole("tab", { name: /Unread/ }));
  await waitFor(() =>
    expect(account.readFollowedThreads.mock.lastCall?.[0].unread).toBe(true),
  );
  expect(
    screen.queryByRole("button", { name: /Review this build/ }),
  ).toBeNull();
  const confirmed = {
    ...post,
    kind: "save" as const,
    message: "Verified again from Threads",
    updateAt: 502,
  };
  await act(async () =>
    account.notifyChannelHistoryChanged(post.channelId, undefined, [confirmed]),
  );
  expect(await pane.findByText(confirmed.message)).toBeTruthy();
  expect(pane.queryByText("Unread proof")).toBeNull();
  expect(screen.getByRole("complementary", { name: "Thread" })).toBe(element);
});

test("a channel still mounted under another channel's inbox thread observes a restricted body", async () => {
  const { account } = liveWorkspace();
  const post = unreadInbox(account);
  await screen.findByText(root.message);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Review this build/ }),
  );
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  await within(pane).findByText("Unread proof");
  expect(post.channelId).not.toBe(general);
  account.readChannelWindow.mockReturnValue(
    deferred<Awaited<ReturnType<Connection["readChannelWindow"]>>>().promise,
  );
  await act(async () =>
    account.notifyChannelHistoryChanged(
      general,
      undefined,
      [],
      undefined,
      undefined,
      [{ kind: "body", postId: root.id }],
    ),
  );
  if (isMobile)
    fireEvent.click(screen.getByRole("button", { name: "Open channels" }));
  fireEvent.click(await screen.findByRole("button", { name: "General" }));
  await screen.findByRole("main", { name: "General" });
  expect(screen.queryByText(root.message)).toBeNull();
});

test.each([
  "notification",
  "seen fits",
  "seen scroll",
  "saved",
  "inbox",
  "late reply",
  "live",
  "fits",
  "fits pair",
  "live fits",
  "lost fits",
  "partial",
  "partial manual",
  "partial deleted",
  "tie fits",
  "retry",
  "tie",
  "tie retry",
] as const)(
  "a reply opened after a previous read respects the visible boundary (%s)",
  async (entry) => {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const opened = vi.spyOn(threadInbox, "openThreadInbox");
    const { account, target } = liveWorkspace();
    const write = account.markFollowedThreadRead;
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    const post = localRoot();
    const incoming = { ...reply, userId: foreign };
    const late =
      entry !== "notification" && entry !== "saved" && entry !== "inbox";
    const { state, mark } = notificationMembership(
      account,
      post,
      incoming,
      entry,
    );
    const receipt = deferred<void>();
    write.mockImplementation(async () => {
      await receipt.promise;
      state.unreadReplies = 0;
      return mark();
    });
    const { threads, row, pane } = await visitReadThread();

    const seen = entry.startsWith("seen");
    if (!seen) state.unreadReplies = 1;
    if (entry === "saved")
      await act(() => opened.mock.results.at(-1)?.value.refreshTotals());
    const deliver =
      entry !== "inbox"
        ? notificationHistory(account, post, incoming, entry, target)
        : undefined;
    const membership =
      deferred<Awaited<ReturnType<Connection["readFollowedThreadState"]>>>();
    account.readFollowedThreadState.mockReturnValueOnce(membership.promise);
    focus.mockReturnValue(entry !== "inbox");
    account.setPosition(replyNotification(account.rid, incoming));
    await (await pane()).findByText(incoming.message);
    expect(write).not.toHaveBeenCalled();
    const feed = (await pane()).getByRole("region", { name: "Replies" });
    if (late) {
      if (!seen && !entry.startsWith("fits") && entry !== "lost fits")
        state.unreadReplies = 2;
      sizeNotificationFeed(feed, entry);
    }
    await act(async () => membership.resolve({ ...mark(), following: true }));
    if (seen) {
      await checkSeenArrival(entry, deliver, feed, write);
      await act(async () => receipt.resolve());
      return;
    }
    if (entry !== "inbox") {
      if (entry.startsWith("partial") || entry === "lost fits") {
        const check = await (await pane()).findByRole("button", {
          name: "Check read status",
        });
        await act(async () => receipt.resolve());
        fireEvent.click(check);
        await waitFor(() => expect(check.isConnected).toBe(false));
        if (entry.startsWith("partial")) {
          feed.scrollTop = 800;
          await act(async () => fireEvent.scroll(feed));
          if (entry !== "partial") {
            expect(write).toHaveBeenCalledOnce();
            return;
          }
        }
        await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
        expect(write.mock.calls.map((call) => call[2])).toEqual([
          200,
          entry === "partial" ? 300 : 200,
        ]);
        return;
      }
      if (entry.endsWith("retry")) {
        const retry = await (await pane()).findByRole("button", {
          name: /Try again/i,
        });
        expect(write).not.toHaveBeenCalled();
        fireEvent.click(retry);
      }
      const tied = entry.startsWith("tie");
      if (late && !entry.startsWith("fits"))
        await (await pane()).findByText("Later reply");
      if (tied && entry !== "tie fits") {
        expect(write).not.toHaveBeenCalled();
        feed.scrollTop = 800;
        fireEvent.scroll(feed);
      }
      if (entry === "live fits") {
        await act(async () => receipt.resolve());
        await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
        expect(write.mock.calls.map((call) => call[2])).toEqual([200, 300]);
        return;
      }
      await waitFor(() => expect(write).toHaveBeenCalledOnce());
      const at = write.mock.calls[0][2];
      if (!tied) expect(at).toBe(incoming.createAt);
      else expect(at).toBeGreaterThanOrEqual(incoming.createAt);
      if (entry === "live" || entry.startsWith("fits")) {
        await act(async () => receipt.resolve());
        expect(write).toHaveBeenCalledOnce();
        if (entry.startsWith("fits")) {
          await act(async () => deliver?.());
          await (await pane()).findByText("Later reply");
        } else {
          feed.scrollTop = 800;
          fireEvent.scroll(feed);
        }
        await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
        expect(write.mock.calls[1][2]).toBe(300);
      }
      if (late) return;
      if (entry === "saved")
        account.readFollowedThreadTotals.mockReturnValue(new Promise(() => {}));
      await act(async () => receipt.resolve());
      if (entry === "saved")
        expect(threads().getAttribute("aria-label")).toBe("Threads");
    } else {
      expect(write).not.toHaveBeenCalled();
      focus.mockReturnValue(true);
    }
    fireEvent.click(threads());
    const selected = await row();
    if (entry === "inbox") {
      await waitFor(() =>
        expect(selected.closest("[data-unread]")).not.toBeNull(),
      );
      await waitFor(() => expect(write).toHaveBeenCalledOnce());
      await act(async () => receipt.resolve());
    }
    await waitFor(() => expect(selected.closest("[data-unread]")).toBeNull());
    expect(write).toHaveBeenCalledOnce();
  },
);

test.each(["network", "missing", "read"] as const)(
  "a retained thread displays replies during a slow membership check and respects its %s result offline",
  async (result) => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { account, teamRead } = liveWorkspace();
    const post = unreadInbox(account);
    const threads = () => screen.getByRole("button", { name: /^Threads/ });
    const row = () =>
      screen.findByRole("button", { name: /Review this build/ });
    await screen.findByRole("button", { name: /^Threads/ });
    fireEvent.click(threads());
    fireEvent.click(await row());
    await within(
      await screen.findByRole("complementary", { name: "Thread" }),
    ).findByText("Unread proof");
    handleEscape();
    fireEvent.click(screen.getByRole("button", { name: "General" }));

    const refresh =
      deferred<Awaited<ReturnType<Connection["readFollowedThreads"]>>>();
    account.readFollowedThreads.mockReturnValue(refresh.promise);
    const point =
      deferred<Awaited<ReturnType<Connection["readFollowedThreadState"]>>>();
    account.readFollowedThreadState.mockReturnValue(point.promise);
    await teamRead();
    fireEvent.click(threads());
    fireEvent.click(await row());
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    await pane.findByText("Unread proof");
    const divider = { name: "Unread replies" };
    expect(pane.queryByRole("separator", divider)).toBeNull();
    await waitFor(() =>
      expect(account.readFollowedThreadState).toHaveBeenCalledOnce(),
    );
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();

    await act(async () => {
      if (result === "network") point.reject(new TypeError("Connection lost"));
      else if (result === "missing")
        point.reject(new ResponseError(new Response(null, { status: 404 })));
      else
        point.resolve({
          id: post.id,
          following: true,
          lastViewedAt: 202,
          unreadReplies: 0,
          unreadMentions: 0,
        });
    });
    account.setOnline(false);
    expect(pane.getByText("Unread proof")).toBeTruthy();
    if (result === "network") await pane.findByRole("separator", divider);
    else expect(pane.queryByRole("separator", divider)).toBeNull();
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  },
);

test.each([
  "warm inbox",
  "offline channel",
  "restored history",
  "parked recovery before mark",
  "parked recovery after mark",
  "reconnect after error",
  "retry after error",
] as const)(
  "a late membership opens the first unread page before a %s visit can mark it",
  async (entry) => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { account, teamRead } = liveWorkspace();
    const parked = entry.startsWith("parked recovery");
    const fromInbox = entry === "warm inbox" || parked;
    const post = fromInbox ? inboxRow(account) : localRoot();
    account.readFollowedThreads.mockResolvedValue({
      items: [{ ...inboxItem(post), unreadReplies: 0 }],
      nextBefore: null,
    });
    let point =
      deferred<Awaited<ReturnType<Connection["readFollowedThreadState"]>>>();
    const transient = entry.endsWith("after error");
    if (transient)
      account.readFollowedThreadState.mockRejectedValueOnce(
        new TypeError("Connection lost"),
      );
    account.readFollowedThreadState.mockReturnValue(point.promise);
    const unreadPage = deferred<void>();
    const replies = Array.from({ length: 61 }, (_, i) => ({
      ...reply,
      channelId: post.channelId,
      rootId: post.id,
      userId: foreign,
      id: (i + 1).toString(36).padStart(26, "0"),
      message: `Reply number ${i + 1}`,
      createAt: 201 + i,
      updateAt: 201 + i,
    }));
    account.readThreadPage.mockImplementation(
      async ({ direction, fromCreateAt, cursor }) => {
        if (cursor && direction === "down")
          return {
            ...page,
            root: { ...post, rootId: "", messageSource: undefined },
            replies: [],
            next: null,
          };
        const latest = replies.slice(1).reverse();
        if (fromCreateAt === undefined)
          return {
            ...page,
            root: { ...post, rootId: "", messageSource: undefined },
            replies: latest,
            next: { id: replies[1].id, createAt: replies[1].createAt },
          };
        if (entry === "parked recovery before mark" && direction === "up")
          return {
            ...page,
            root: { ...post, rootId: "", messageSource: undefined },
            replies: [
              {
                ...replies[0],
                id: "z".repeat(26),
                createAt: 199,
                message: "Already read reply",
              },
            ],
            next: null,
          };
        await unreadPage.promise;
        return {
          ...page,
          root: { ...post, rootId: "", messageSource: undefined },
          replies: direction === "down" ? replies.slice(0, 60) : [],
          next:
            direction === "down"
              ? { id: replies[59].id, createAt: replies[59].createAt }
              : null,
        };
      },
    );
    account.markFollowedThreadRead.mockResolvedValue({
      id: post.id,
      lastViewedAt: 300,
      unreadReplies: 0,
      unreadMentions: 0,
    });
    const threads = () => screen.getByRole("button", { name: /^Threads/ });
    await screen.findByRole("button", { name: /^Threads/ });
    fireEvent.click(threads());
    const row = () =>
      screen.findByRole("button", {
        name: fromInbox ? /Review this build/ : /Original question/,
      });
    await row();
    if (parked) {
      fireEvent.click(await row());
      await within(
        await screen.findByRole("complementary", { name: "Thread" }),
      ).findByText("Reply number 61");
      handleEscape();
    }
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    account.readFollowedThreads.mockReturnValue(
      deferred<Awaited<ReturnType<Connection["readFollowedThreads"]>>>()
        .promise,
    );
    if (fromInbox) {
      await teamRead();
      fireEvent.click(threads());
      fireEvent.click(await row());
    } else {
      account.setOnline(false);
      fireEvent.click(
        await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
      );
      await screen.findByRole("complementary", { name: "Thread" });
      account.setOnline(true);
    }
    let pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    await waitFor(() =>
      expect(account.readFollowedThreadState).toHaveBeenCalledOnce(),
    );
    if (transient) {
      const retry = await pane.findByRole("button", { name: "Try again" });
      expect(account.readThreadPage).not.toHaveBeenCalled();
      retry.focus();
      if (entry === "retry after error") {
        fireEvent.click(retry);
        expect(document.activeElement).toBe(pane.getByLabelText("Replies"));
      } else {
        account.setOnline(false);
        account.setOnline(true);
        expect(document.activeElement).toBe(pane.getByLabelText("Replies"));
      }
      await waitFor(() =>
        expect(account.readFollowedThreadState).toHaveBeenCalledTimes(2),
      );
    }
    async function restoreHistory() {
      await act(async () =>
        account.notifyChannelHistoryChanged(
          post.channelId,
          undefined,
          [],
          undefined,
          undefined,
          [{ kind: "body", postId: post.id }],
        ),
      );
      expect(
        pane.queryByRole("textbox", { name: "Reply in thread…" }),
      ).toBeNull();
      account.readThreadPage.mockClear();
      await act(async () =>
        account.notifyChannelHistoryChanged(post.channelId, undefined, [
          ...(parked
            ? [{ ...replies[60], kind: "save" as const, messageSource: null }]
            : []),
          { ...post, kind: "save", rootId: null, messageSource: null },
        ]),
      );
      await pane.findByRole("textbox", { name: "Reply in thread…" });
      if (parked) await pane.findByText("Reply number 61");
    }
    if (parked) await pane.findByText("Reply number 61");
    if (entry === "parked recovery before mark") {
      await restoreHistory();
      await act(async () => point.reject(new TypeError("Connection lost")));
      const retry = await pane.findByRole("button", { name: "Try again" });
      expect(pane.getByText("Reply number 61")).toBeTruthy();
      point =
        deferred<Awaited<ReturnType<Connection["readFollowedThreadState"]>>>();
      account.readFollowedThreadState.mockReturnValue(point.promise);
      fireEvent.click(retry);
    }
    if (!parked || entry === "parked recovery before mark")
      expect(account.readThreadPage).not.toHaveBeenCalled();
    await act(async () =>
      point.resolve({
        id: post.id,
        following: true,
        lastViewedAt: 200,
        unreadReplies: 61,
        unreadMentions: 0,
      }),
    );
    if (
      entry === "restored history" ||
      entry === "parked recovery after mark"
    ) {
      if (!parked)
        await waitFor(() =>
          expect(account.readThreadPage).toHaveBeenCalledTimes(2),
        );
      await restoreHistory();
    }
    if (entry === "parked recovery before mark") {
      await pane.findByText("Already read reply");
      handleEscape();
      fireEvent.click(screen.getByRole("button", { name: "General" }));
      const nextMark =
        deferred<Awaited<ReturnType<Connection["readFollowedThreadState"]>>>();
      account.readFollowedThreadState.mockReturnValue(nextMark.promise);
      account.readThreadPage.mockClear();
      fireEvent.click(threads());
      fireEvent.click(await row());
      pane = within(
        await screen.findByRole("complementary", { name: "Thread" }),
      );
      // The preceding point read updated the loaded row. Reopening uses its
      // confirmed unread boundary immediately while the next page is held.
      await pane.findByText("Already read reply");
      expect(account.readThreadPage).not.toHaveBeenCalled();
      await act(async () =>
        nextMark.resolve({
          id: post.id,
          following: true,
          lastViewedAt: 200,
          unreadReplies: 61,
          unreadMentions: 0,
        }),
      );
    }
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
    expect(
      pane.queryByRole("separator", { name: "Unread replies" }),
    ).toBeNull();
    await act(async () => unreadPage.resolve());
    await pane.findByText("Reply number 1");
    if (entry === "retry after error")
      expect(document.activeElement).toBe(pane.getByLabelText("Replies"));
    if (parked) {
      const first = pane.getByText("Reply number 1"),
        restored = pane.getByText("Reply number 61");
      expect(
        first.compareDocumentPosition(restored) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    const divider = await pane.findByRole("separator", {
      name: "Unread replies",
    });
    expect(divider.closest(".thread-reply")).toBe(
      pane.getByText("Reply number 1").closest(".thread-reply"),
    );
    await waitFor(() =>
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
    );
    expect(
      account.readThreadPage.mock.calls
        .filter(([q]) => !q.cursor)
        .map(([q]) => [q.direction, q.fromCreateAt]),
    ).toEqual(
      entry === "parked recovery before mark"
        ? [["down", 200]]
        : [
            ["up", 201],
            ["down", 200],
          ],
    );
  },
);

test.each([true, false])(
  "reading a partial thread bounds the write and preserves its unread count (listed: %s)",
  async (listed) => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const opened = vi.spyOn(threadInbox, "openThreadInbox");
    const account = mount(true);
    const post = listed ? inboxRow(account) : localRoot();
    const first = {
      ...reply,
      userId: foreign,
      rootId: post.id,
      channelId: post.channelId,
      createAt: 201,
      updateAt: 201,
      message: "First unread of two",
    };
    account.readFollowedThreads.mockResolvedValue({
      items: listed
        ? [{ ...inboxItem(post), lastReplyAt: first.createAt }]
        : [],
      nextBefore: null,
    });
    account.readFollowedThreadState.mockResolvedValue({
      id: post.id,
      following: true,
      ...(listed && { lastReplyAt: first.createAt }),
      lastViewedAt: 200,
      unreadReplies: 2,
      unreadMentions: 0,
    });
    const pendingWrite =
      deferred<Awaited<ReturnType<Connection["markFollowedThreadRead"]>>>();
    account.markFollowedThreadRead.mockReturnValue(pendingWrite.promise);
    account.readThreadPage.mockImplementation(async ({ direction }) => ({
      ...page,
      root: {
        ...post,
        rootId: "",
        messageSource: undefined,
        threadSummary: undefined,
        lastReplyAt: undefined,
      },
      replies: direction === "down" ? [first] : [],
      next:
        direction === "down"
          ? { id: first.id, createAt: first.createAt }
          : null,
    }));
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    const tab = await screen.findByRole("tab", { name: /Unread/ });
    await waitFor(() => expect(tab.textContent).toBe("Unread1"));
    if (listed) {
      fireEvent.click(tab);
      fireEvent.click(
        await screen.findByRole("button", { name: /Review this build/ }),
      );
    } else {
      fireEvent.click(screen.getByRole("button", { name: "General" }));
      fireEvent.click(
        await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
      );
    }
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    await pane.findByText(first.message);
    await waitFor(() =>
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
    );
    const state = opened.mock.results.at(-1)?.value?.getSnapshot();
    expect(account.markFollowedThreadRead.mock.calls[0][2]).toBe(
      first.createAt,
    );
    expect(state?.previewReads).toEqual([]);
    if (listed) expect(tab.textContent).toBe("Unread1");
    expect(state?.totals.value?.totalUnreadThreads).toBe(1);
    fireEvent.click(pane.getByRole("button", { name: "Discussion actions" }));
    const menu = within(
      await screen.findByRole("dialog", { name: "Discussion actions" }),
    );
    expect(menu.getByRole("button", { name: "Mark as read" })).toBeTruthy();
    expect(menu.queryByRole("button", { name: "Mark as unread" })).toBeNull();
    await act(async () =>
      pendingWrite.resolve({
        id: post.id,
        lastViewedAt: 201,
        unreadReplies: 1,
        unreadMentions: 0,
      }),
    );
  },
);

test("a late unread mark before a saved window fetches the first unread without scrolling", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { account, teamRead } = liveWorkspace();
  const post = inboxRow(account);
  account.readFollowedThreads.mockResolvedValue({
    items: [{ ...inboxItem(post), unreadReplies: 0 }],
    nextBefore: null,
  });
  const point =
    deferred<Awaited<ReturnType<Connection["readFollowedThreadState"]>>>();
  account.readFollowedThreadState.mockReturnValue(point.promise);
  const first = {
    ...reply,
    id: "1".repeat(26),
    channelId: post.channelId,
    rootId: post.id,
    userId: foreign,
    createAt: 201,
    message: "Earlier unread",
  };
  const last = {
    ...first,
    id: "2".repeat(26),
    createAt: 202,
    message: "Parked reply",
  };
  const tail = {
    ...last,
    id: "3".repeat(26),
    createAt: 203,
    message: "New tail reply",
  };
  const refresh = deferred<void>();
  const root = { ...post, rootId: "", messageSource: undefined };
  account.readThreadPage.mockImplementation(
    async ({ direction, cursor, fromCreateAt }) =>
      direction === "down"
        ? refresh.promise.then(() => ({
            ...page,
            root,
            replies: fromCreateAt === 200 ? [first, last, tail] : [tail],
            next: null,
          }))
        : fromCreateAt === 201
          ? { ...page, root, replies: [], next: null }
          : cursor
            ? { ...page, root, replies: [first], next: null }
            : {
                ...page,
                root,
                replies: [last],
                next: { id: last.id, createAt: last.createAt },
              },
  );
  account.markFollowedThreadRead.mockResolvedValue({
    id: post.id,
    lastViewedAt: 202,
    unreadReplies: 0,
    unreadMentions: 0,
  });
  const threads = () => screen.getByRole("button", { name: /^Threads/ });
  const row = () => screen.findByRole("button", { name: /Review this build/ });
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(await row());
  await within(
    await screen.findByRole("complementary", { name: "Thread" }),
  ).findByText(last.message);
  handleEscape();
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  account.readFollowedThreads.mockReturnValue(
    deferred<Awaited<ReturnType<Connection["readFollowedThreads"]>>>().promise,
  );
  await teamRead();
  fireEvent.click(threads());
  fireEvent.click(await row());
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await pane.findByText(last.message);
  await act(async () =>
    point.resolve({
      id: post.id,
      following: true,
      lastViewedAt: 200,
      unreadReplies: 2,
      unreadMentions: 0,
    }),
  );
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  expect(pane.queryByRole("separator", { name: "Unread replies" })).toBeNull();
  await act(async () => refresh.resolve());
  await pane.findByText(tail.message);
  await pane.findByText(first.message);
  expect(
    pane
      .getByRole("separator", { name: "Unread replies" })
      .closest(".thread-reply"),
  ).toBe(pane.getByText(first.message).closest(".thread-reply"));
  await waitFor(() =>
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
  );
});

async function coldInboxVisit() {
  const { account, deliver, teamRead } = liveWorkspace();
  const post = inboxRow(account);
  const threads = () => screen.getByRole("button", { name: /^Threads/ });
  const row = () => screen.findByRole("button", { name: /Review this build/ });
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  await row();
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  account.readFollowedThreads.mockReturnValue(
    deferred<Awaited<ReturnType<Connection["readFollowedThreads"]>>>().promise,
  );
  const point =
    deferred<Awaited<ReturnType<Connection["readFollowedThreadState"]>>>();
  account.readFollowedThreadState.mockReturnValue(point.promise);
  await teamRead();
  fireEvent.click(threads());
  fireEvent.click(await row());
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const field = await pane.findByRole("textbox", { name: "Reply in thread…" });
  return { account, deliver, post, point, pane, field };
}

test("a signed root edit survives the arrival of the opening mark", async () => {
  const { account, deliver, post, point, pane } = await coldInboxVisit();
  const updated = {
    ...post,
    message: "Edited while opening",
    updateAt: post.updateAt + 1,
  };
  account.applyChannelPostEvents.mockResolvedValue({
    result: { kind: "applied" },
    changes: [{ ...updated, kind: "save" as const }],
  });
  const held = deferred<Awaited<ReturnType<Connection["readThreadPage"]>>>();
  account.readThreadPage.mockReturnValue(held.promise);
  await deliver({
    kind: "edited",
    channelId: post.channelId,
    postId: post.id,
    rootId: null,
  });
  await pane.findByText(updated.message);
  await act(async () =>
    point.resolve({
      id: post.id,
      following: true,
      lastViewedAt: 200,
      unreadReplies: 1,
      unreadMentions: 0,
    }),
  );
  await waitFor(() => expect(account.readThreadPage).toHaveBeenCalledTimes(2));
  expect(pane.getByText(updated.message)).toBeTruthy();
});

test("a confirmed root mark opens replies while the old membership request is pending", async () => {
  const { account, post, point, pane } = await coldInboxVisit();
  const lastViewedAt = post.createAt - 1;
  account.markThreadUnreadFromPost.mockResolvedValue({
    id: post.id,
    lastViewedAt,
    unreadReplies: 1,
    unreadMentions: 0,
  });
  account.readThreadPage.mockResolvedValue({
    ...page,
    root: { ...post, rootId: "", messageSource: undefined },
    replies: [],
  });
  fireEvent.click(pane.getByRole("button", { name: "Message actions" }));
  fireEvent.click(
    (await savingMenu()).getByRole("button", { name: "Mark as unread" }),
  );
  await waitFor(() => expect(account.readThreadPage).toHaveBeenCalled());
  expect(
    account.readThreadPage.mock.calls.map(([q]) => q.fromCreateAt),
  ).toEqual([lastViewedAt + 1, lastViewedAt]);
  await act(async () =>
    point.resolve({
      id: post.id,
      following: true,
      lastViewedAt: 300,
      unreadReplies: 0,
      unreadMentions: 0,
    }),
  );
  expect(pane.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
});

test("deleting the root locks a cold inbox thread while its opening mark is pending", async () => {
  const { account, deliver, post, point, pane, field } = await coldInboxVisit();
  fireEvent.change(field, { target: { value: "A draft before deletion" } });
  expect(account.readThreadPage).not.toHaveBeenCalled();
  account.applyChannelPostEvents.mockResolvedValue({
    result: { kind: "applied" },
    changes: [{ kind: "remove", id: post.id, channelId: post.channelId }],
  });
  await deliver({
    kind: "deleted",
    channelId: post.channelId,
    postId: post.id,
    rootId: null,
  });
  const locked = await pane.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
    description: "Message deleted",
  });
  expect(locked.readOnly).toBe(true);
  expect(locked.value).toBe("A draft before deletion");
  await act(async () =>
    point.resolve({
      id: post.id,
      following: true,
      lastViewedAt: 200,
      unreadReplies: 1,
      unreadMentions: 0,
    }),
  );
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  expect(pane.queryByText("Review", { exact: false })).toBeNull();
});

test("opening a cached thread already read on another device preserves the other unread thread", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const opened = vi.spyOn(threadInbox, "openThreadInbox");
  const account = mount(true);
  const post = unreadInbox(account);
  const remaining = {
    total: 3,
    totalUnreadThreads: 1,
    totalUnreadMentions: 0,
    totalUnreadUrgentMentions: 0,
  };
  account.readFollowedThreadTotals.mockResolvedValue({
    ...remaining,
    totalUnreadThreads: 2,
  });
  const membership =
    deferred<Awaited<ReturnType<Connection["readFollowedThreadState"]>>>();
  account.readFollowedThreadState.mockReturnValue(membership.promise);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  const row = await screen.findByRole("button", { name: /Review this build/ });
  const model = opened.mock.results.at(-1)?.value;
  if (!model) throw Error("Missing mounted thread inbox");
  account.readFollowedThreadTotals.mockResolvedValue(remaining);
  const refreshed = deferred<typeof remaining>();
  account.readFollowedThreadTotals.mockReturnValueOnce(refreshed.promise);
  const pages = account.readFollowedThreads.mock.calls.length;
  let refreshing!: Promise<void>;
  await act(async () => {
    refreshing = model.refreshReadState();
  });
  await waitFor(() => {
    expect(account.readFollowedThreads.mock.calls.length).toBeGreaterThan(
      pages,
    );
    expect(model.getSnapshot().page.status).toBe("ready");
  });
  await act(async () => {
    refreshed.resolve(remaining);
    await refreshing;
  });
  const tab = screen.getByRole("tab", { name: /Unread/ });
  expect(tab.textContent).toBe("Unread1");
  fireEvent.click(row);
  await waitFor(() =>
    expect(account.readFollowedThreadState).toHaveBeenCalledOnce(),
  );
  expect(tab.textContent).toBe("Unread1");
  await act(async () =>
    membership.resolve({
      id: post.id,
      following: true,
      lastViewedAt: 202,
      unreadReplies: 0,
      unreadMentions: 0,
    }),
  );
  await waitFor(() =>
    expect(model.getSnapshot().page.rows?.[0]?.unreadReplies).toBe(0),
  );
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  expect(tab.textContent).toBe("Unread1");
});

test.each(["history", "write queue", "unseen reply"] as const)(
  "a team total accepted during %s rechecks the thread before projecting a covering read",
  async (phase) => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const opened = vi.spyOn(threadInbox, "openThreadInbox");
    const account = mount(true);
    const post = unreadInbox(account);
    const page = account.readThreadPage.getMockImplementation();
    if (!page) throw Error("Missing signed page fixture");
    const gate = deferred<void>();
    account.readThreadPage.mockImplementation(async (...args) => {
      if (phase !== "write queue") await gate.promise;
      return page(...args);
    });
    const connection = account.accountConnection;
    const queued = deferred<void>();
    if (phase === "write queue") {
      const write = connection.markFollowedThreadRead.bind(connection);
      vi.spyOn(connection, "markFollowedThreadRead").mockImplementation(
        async (...args) => {
          queued.resolve();
          await gate.promise;
          return write(...args);
        },
      );
    }
    const result = {
      total: 3,
      totalUnreadThreads: 2,
      totalUnreadMentions: 0,
      totalUnreadUrgentMentions: 0,
    };
    account.readFollowedThreadTotals.mockResolvedValue(result);
    const membership =
      deferred<Awaited<ReturnType<Connection["readFollowedThreadState"]>>>();
    account.readFollowedThreadState.mockReturnValue(membership.promise);
    const receipt =
      deferred<Awaited<ReturnType<Connection["markFollowedThreadRead"]>>>();
    account.markFollowedThreadRead.mockReturnValue(receipt.promise);
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    const row = await screen.findByRole("button", {
      name: /Review this build/,
    });
    fireEvent.click(row);
    await waitFor(() => expect(account.readThreadPage).toHaveBeenCalled());
    if (phase === "write queue") await queued.promise;
    const model = opened.mock.results.at(-1)?.value;
    if (!model) throw Error("Missing mounted thread inbox");
    account.readFollowedThreadTotals.mockResolvedValue({
      ...result,
      totalUnreadThreads: 1,
    });
    await act(async () => model.refreshTotals());
    await act(async () => gate.resolve());
    await screen.findByText("Unread proof");
    await waitFor(() =>
      expect(account.readFollowedThreadState).toHaveBeenCalledOnce(),
    );
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
    expect(screen.getByRole("tab", { name: /Unread/ }).textContent).toBe(
      "Unread1",
    );
    const read = {
      id: post.id,
      following: true as const,
      lastViewedAt: 200,
      unreadReplies: phase === "unseen reply" ? 2 : 1,
      unreadMentions: 0,
      lastReplyAt: phase === "unseen reply" ? 350 : 202,
    };
    await act(async () => membership.resolve(read));
    await waitFor(() =>
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
    );
    if (phase === "unseen reply") {
      expect(model.getSnapshot().previewReads).toEqual([]);
      expect(account.markFollowedThreadRead.mock.calls[0]?.[2]).toBe(202);
    } else {
      expect(model.getSnapshot().previewReads).toContainEqual(
        expect.objectContaining({ id: post.id }),
      );
    }
    expect(screen.getByRole("tab", { name: /Unread/ }).textContent).toBe(
      phase === "unseen reply" ? "Unread1" : "Unread",
    );
    await act(async () =>
      receipt.resolve({ ...read, lastViewedAt: 202, unreadReplies: 0 }),
    );
  },
);

test.each([true, false])(
  "a delayed opening receipt reconciles a signed refresh (new reply: %s)",
  async (newReply) => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const opened = vi.spyOn(threadInbox, "openThreadInbox");
    const account = mount(true);
    const post = unreadInbox(account);
    const original = inboxItem(post);
    const receipt =
      deferred<Awaited<ReturnType<Connection["markFollowedThreadRead"]>>>();
    account.markFollowedThreadRead.mockReturnValue(receipt.promise);
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    const row = await screen.findByRole("button", {
      name: /Review this build/,
    });
    fireEvent.click(row);
    await waitFor(() =>
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
    );
    expect(row.querySelector(".inbox-unread-dot")).toBeNull();
    const model = opened.mock.results.at(-1)?.value;
    if (!model) throw Error("Missing mounted thread inbox");
    const advanced = newReply
      ? { ...original, lastReplyAt: 300, unreadReplies: 2 }
      : original;
    account.readFollowedThreads.mockResolvedValue({
      items: [advanced],
      nextBefore: null,
    });
    await act(async () => model.refreshReadState());
    expect(Boolean(row.querySelector(".inbox-unread-dot"))).toBe(newReply);
    const held =
      deferred<Awaited<ReturnType<Connection["readFollowedThreads"]>>>();
    account.readFollowedThreads.mockReturnValue(held.promise);
    await act(async () =>
      receipt.resolve({
        id: post.id,
        lastViewedAt: 202,
        lastReplyAt: 202,
        unreadReplies: 0,
        unreadMentions: 0,
      }),
    );
    expect(model.getSnapshot().page.rows?.[0]?.lastReplyAt).toBe(
      advanced.lastReplyAt,
    );
    expect(Boolean(row.querySelector(".inbox-unread-dot"))).toBe(newReply);
    const pane = within(screen.getByRole("complementary", { name: "Thread" }));
    fireEvent.click(pane.getByRole("button", { name: "Discussion actions" }));
    const menu = within(
      await screen.findByRole("dialog", { name: "Discussion actions" }),
    );
    expect(
      menu.getByRole("button", {
        name: newReply ? "Mark as read" : "Mark as unread",
      }),
    ).toBeTruthy();
    await act(async () =>
      held.resolve({ items: [advanced], nextBefore: null }),
    );
  },
);

test("a superseded point read cannot rewind a newer signed list row or the header action", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const opened = vi.spyOn(threadInbox, "openThreadInbox");
  const account = mount(true);
  const post = unreadInbox(account);
  const point =
    deferred<Awaited<ReturnType<Connection["readFollowedThreadState"]>>>();
  account.readFollowedThreadState.mockReturnValue(point.promise);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  const row = await screen.findByRole("button", { name: /Review this build/ });
  const model = opened.mock.results.at(-1)?.value;
  if (!model) throw Error("Missing mounted thread inbox");
  await act(async () => model.refreshTotals());
  fireEvent.click(row);
  await waitFor(() =>
    expect(account.readFollowedThreadState).toHaveBeenCalledOnce(),
  );
  const advanced = { ...inboxItem(post), lastReplyAt: 300, unreadReplies: 2 };
  account.readFollowedThreads.mockResolvedValue({
    items: [advanced],
    nextBefore: null,
  });
  await act(async () => model.refreshReadState());
  const held =
    deferred<Awaited<ReturnType<Connection["readFollowedThreads"]>>>();
  account.readFollowedThreads.mockReturnValue(held.promise);
  await act(async () =>
    point.resolve({
      id: post.id,
      following: true,
      lastReplyAt: 202,
      lastViewedAt: 202,
      unreadReplies: 0,
      unreadMentions: 0,
    }),
  );
  expect(model.getSnapshot().page.rows?.[0]).toMatchObject({
    lastReplyAt: 300,
    unreadReplies: 2,
  });
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  fireEvent.click(pane.getByRole("button", { name: "Discussion actions" }));
  expect(
    within(
      await screen.findByRole("dialog", { name: "Discussion actions" }),
    ).getByRole("button", { name: "Mark as read" }),
  ).toBeTruthy();
  await act(async () => held.resolve({ items: [advanced], nextBefore: null }));
});

test("a late list keeps the membership from a newer point request in both the row and header", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const opened = vi.spyOn(threadInbox, "openThreadInbox");
  const account = mount(true);
  const post = unreadInbox(account);
  const rowMark = inboxItem(post);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  const row = await screen.findByRole("button", { name: /Review this build/ });
  const model = opened.mock.results.at(-1)?.value;
  if (!model) throw Error("Missing mounted thread inbox");
  const list =
    deferred<Awaited<ReturnType<Connection["readFollowedThreads"]>>>();
  account.readFollowedThreads.mockReturnValueOnce(list.promise);
  const before = account.readFollowedThreads.mock.calls.length;
  let refresh!: Promise<void>;
  await act(async () => {
    refresh = model.refreshReadState();
  });
  await waitFor(() =>
    expect(account.readFollowedThreads.mock.calls.length).toBeGreaterThan(
      before,
    ),
  );
  account.readFollowedThreadState.mockResolvedValue({
    ...rowMark,
    following: true,
    lastReplyAt: 300,
    unreadReplies: 2,
  });
  fireEvent.click(row);
  await waitFor(() =>
    expect(model.latestMembership(post.id)?.lastReplyAt).toBe(300),
  );
  await act(async () => {
    list.resolve({
      items: [{ ...rowMark, lastViewedAt: 202, unreadReplies: 0 }],
      nextBefore: null,
    });
    await refresh;
  });
  expect(row.querySelector(".inbox-unread-dot")).toBeTruthy();
  expect(model.getSnapshot().page.rows?.[0]?.lastReplyAt).toBe(300);
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  fireEvent.click(pane.getByRole("button", { name: "Discussion actions" }));
  const menu = within(
    await screen.findByRole("dialog", { name: "Discussion actions" }),
  );
  expect(menu.getByRole("button", { name: "Mark as read" })).toBeTruthy();
});

test("retrying a failed opening page confirms the visible thread once", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const account = mount(true);
  const post = unreadInbox(account);
  const readPage = account.readThreadPage.getMockImplementation();
  if (!readPage) throw Error("Missing signed page fixture");
  let failed = false;
  account.readThreadPage.mockImplementation((query, signal) => {
    if (query.direction === "down" && !failed) {
      failed = true;
      return Promise.reject(new TypeError("Connection lost"));
    }
    return readPage(query, signal);
  });
  account.markFollowedThreadRead.mockResolvedValue({
    id: post.id,
    lastViewedAt: 202,
    unreadReplies: 0,
    unreadMentions: 0,
  });
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Review this build/ }),
  );
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const retry = await pane.findByRole("button", { name: /Try again/i });
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await pane.findByText("Unread proof");
  await waitFor(() =>
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
  );
});

test("channel read recovery refreshes the badge only", async () => {
  const account = mount(true);
  await screen.findByRole("button", {
    name: /^Threads, unread discussions: 1/,
  });
  account.readFollowedThreadTotals.mockResolvedValue({
    total: 2,
    totalUnreadThreads: 0,
    totalUnreadMentions: 0,
    totalUnreadUrgentMentions: 0,
  });
  const initial = {
    id: root.id,
    lastViewedAt: 150,
    unreadReplies: 1,
    unreadMentions: 0,
    following: true as const,
  };
  account.readFollowedThreadState
    .mockResolvedValueOnce(initial)
    .mockResolvedValue({ ...initial, lastViewedAt: 250, unreadReplies: 0 });
  account.readThreadPage.mockImplementation(async ({ direction }) => ({
    ...page,
    root: { ...root, isFollowing: true },
    replies: direction === "down" ? [{ ...reply, userId: foreign }] : [],
  }));
  account.markFollowedThreadRead.mockImplementationOnce(
    async (_team, _root, _at, _signal, sent) => {
      sent?.();
      throw new TypeError("Lost receipt");
    },
  );
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const check = await screen.findByRole("button", {
    name: "Check read status",
  });
  fireEvent.focus(window);
  await waitFor(() => expect(check.isConnected).toBe(false));
  await screen.findByRole("button", { name: "Threads" });
  expect(account.readFollowedThreadTotals).toHaveBeenCalledTimes(2);
  expect(account.readFollowedThreads).toHaveBeenCalledOnce();
  expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
});

test("a channel thread uses its signed unread boundary", async () => {
  const account = mount(true);
  account.readFollowedThreadState.mockResolvedValue({
    id: root.id,
    lastViewedAt: 150,
    unreadReplies: 1,
    unreadMentions: 0,
    following: true,
  });
  account.readThreadPage.mockImplementation(async ({ direction }) => ({
    ...page,
    root: { ...root, isFollowing: true },
    replies: direction === "down" ? [{ ...reply, userId: foreign }] : [],
  }));
  account.markFollowedThreadRead.mockResolvedValue({
    id: root.id,
    lastViewedAt: 250,
    unreadReplies: 0,
    unreadMentions: 0,
  });
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await pane.findByRole("separator", { name: "Unread replies" });
  expect(account.readFollowedThreadState).toHaveBeenCalledExactlyOnceWith(
    { teamId: team.id, channelId: general, rootId: root.id },
    expect.any(AbortSignal),
  );
  expect(
    account.readThreadPage.mock.calls.map(([q]) => [
      q.direction,
      q.fromCreateAt,
    ]),
  ).toEqual([
    ["up", 151],
    ["down", 150],
  ]);
  await waitFor(() =>
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
  );
  expect(account.readFollowedThreads).toHaveBeenCalledOnce();
  expect(pane.getByRole("separator", { name: "Unread replies" })).toBeTruthy();
});

test.each([
  { userScrolled: false, reopen: false },
  { userScrolled: true, reopen: false },
  { userScrolled: false, reopen: true },
  { userScrolled: true, reopen: true },
  { userScrolled: true, reopen: true, newUnread: true },
  { userScrolled: true, reopen: true, newUnread: true, scrollOnReturn: true },
])(
  "a warm channel thread positions at a delayed unread mark %j",
  async ({
    userScrolled,
    reopen,
    newUnread = false,
    scrollOnReturn = false,
  }) => {
    const account = mount(true);
    const mark =
      deferred<Awaited<ReturnType<Connection["readFollowedThreadState"]>>>();
    if (newUnread)
      account.readFollowedThreadState.mockResolvedValueOnce({
        id: root.id,
        lastViewedAt: reply.createAt,
        lastReplyAt: reply.createAt,
        unreadReplies: 0,
        unreadMentions: 0,
        following: true,
      });
    account.readFollowedThreadState.mockReturnValue(mark.promise);
    const local = {
      ...reply,
      userId: foreign,
      rootId: root.id,
      messageSource: null,
    };
    account.readThreadWindow.mockResolvedValue({
      kind: "ready",
      root: localRoot(),
      replies: [local],
      up: { kind: "end" },
      down: { kind: "end" },
    });
    account.readThreadPage.mockImplementation(async ({ direction }) => ({
      ...page,
      root: { ...root, isFollowing: true },
      replies: direction === "down" ? [{ ...reply, userId: foreign }] : [],
    }));
    const zoom = 1.25;
    const bounds = Element.prototype.getBoundingClientRect;
    const geometry = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        const feed = this.closest<HTMLElement>(".thread-feed");
        if (this.matches("[data-live-unread]") && feed)
          return new DOMRect(
            0,
            (320 - feed.scrollTop) * zoom,
            400 * zoom,
            20 * zoom,
          );
        if (this.matches(".thread-feed")) {
          Object.defineProperty(this, "currentCSSZoom", {
            value: zoom,
            configurable: true,
          });
          return new DOMRect(0, 0, 400 * zoom, 300 * zoom);
        }
        return bounds.call(this);
      });
    const height = vi
      .spyOn(Element.prototype, "scrollHeight", "get")
      .mockImplementation(function (this: Element) {
        return this.matches(".thread-feed") ? 1200 : 0;
      });
    const client = vi
      .spyOn(Element.prototype, "clientHeight", "get")
      .mockImplementation(function (this: Element) {
        return this.matches(".thread-feed") ? 300 : 0;
      });
    try {
      fireEvent.click(
        await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
      );
      let pane = within(
        await screen.findByRole("complementary", { name: "Thread" }),
      );
      await pane.findByText(reply.message);
      let feed = pane.getByLabelText("Replies");
      expect(feed.scrollTop).toBe(1200);
      if (!newUnread) expect(account.readThreadPage).not.toHaveBeenCalled();
      if (userScrolled) {
        fireEvent.wheel(feed);
        feed.scrollTop = 137;
        fireEvent.scroll(feed);
      }
      if (reopen) {
        handleEscape();
        fireEvent.click(
          await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
        );
        pane = within(
          await screen.findByRole("complementary", { name: "Thread" }),
        );
        await pane.findByText(reply.message);
        feed = pane.getByLabelText("Replies");
        if (scrollOnReturn) {
          fireEvent.wheel(feed);
          feed.scrollTop = 73;
          fireEvent.scroll(feed);
        }
      }
      await act(async () =>
        mark.resolve({
          id: root.id,
          lastViewedAt: 150,
          unreadReplies: 1,
          unreadMentions: 0,
          following: true,
        }),
      );
      await pane.findByRole("separator", { name: "Unread replies" });
      expect(feed.scrollTop).toBe(
        scrollOnReturn ? 73 : userScrolled && !newUnread ? 137 : 260,
      );
    } finally {
      geometry.mockRestore();
      height.mockRestore();
      client.mockRestore();
    }
  },
);

test("a signed 401 while rechecking refused history retires the workspace session", async () => {
  const account = mount(true);
  account.readThreadWindow.mockResolvedValue({
    kind: "unavailable",
    reason: "root",
  });
  account.readPostAnchor.mockRejectedValue(
    new ResponseError(new Response(null, { status: 401 })),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  await waitFor(() =>
    expect(account.sessionIssue).toHaveBeenCalledWith("unauthorized"),
  );
  expect(account.readThreadPage).not.toHaveBeenCalled();
});

test("reopening a channel thread retains replies and the draft while its membership is being checked", async () => {
  const account = mount(true);
  account.readThreadPage.mockResolvedValue({
    ...page,
    replies: [{ ...reply, userId: foreign }],
  });
  const openButton = await screen.findByRole("button", {
    name: /Open thread, 1 reply/,
  });
  fireEvent.click(openButton);
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await pane.findByText(reply.message);
  fireEvent.change(pane.getByRole("textbox", { name: "Reply in thread…" }), {
    target: { value: "Unsent local reply" },
  });
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  handleEscape();
  const membership =
    deferred<Awaited<ReturnType<Connection["readFollowedThreadState"]>>>();
  account.readFollowedThreadState.mockReturnValueOnce(membership.promise);
  fireEvent.click(openButton);
  const reopened = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await reopened.findByText(reply.message);
  expect(
    (
      reopened.getByRole("textbox", {
        name: "Reply in thread…",
      }) as HTMLTextAreaElement
    ).value,
  ).toBe("Unsent local reply");
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  await act(async () =>
    membership.reject(new ResponseError(new Response(null, { status: 404 }))),
  );
  expect(reopened.getByText(reply.message)).toBeTruthy();
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
});

test.each(["wheel", "keyboard", "overlay", "overlay before event", "none"])(
  "a distant delayed mark keeps the warm tail only after user scrolling (%s)",
  async (gesture) => {
    const scrolled = gesture !== "none";
    const account = mount(true);
    const mark =
      deferred<Awaited<ReturnType<Connection["readFollowedThreadState"]>>>();
    account.readFollowedThreadState.mockReturnValue(mark.promise);
    const rows = Array.from({ length: 420 }, (_, i) => ({
      ...reply,
      id: String(i + 1).padStart(26, "p"),
      rootId: root.id,
      userId: foreign,
      createAt: root.createAt + i + 1,
      updateAt: root.createAt + i + 1,
      message: "Numbered reply " + (i + 1),
    }));
    const windowRows = (tail: boolean) =>
      (tail ? rows.slice(300) : rows.slice(0, 120)).map((r) => ({
        ...r,
        messageSource: null,
      }));
    account.readThreadWindow.mockImplementation(async ({ position }) => {
      const tail =
        position.kind === "latest" ||
        (position.kind === "around" && position.postId === rows[330].id);
      return {
        kind: "ready",
        root: localRoot(),
        replies: windowRows(tail),
        up: tail ? { kind: "local", cursor: rows[300] } : { kind: "end" },
        down: tail ? { kind: "end" } : { kind: "local", cursor: rows[119] },
      };
    });
    const fetching = deferred<void>();
    account.readThreadPage.mockImplementation(async ({ direction }) => {
      await fetching.promise;
      return {
        ...page,
        root: { ...root, isFollowing: true },
        replies:
          direction === "up" ? rows.slice(0, 20).reverse() : rows.slice(20, 80),
        next: direction === "up" ? null : rows[79],
      };
    });
    const rect = Element.prototype.getBoundingClientRect;
    const geometry = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        if (this.matches(".thread-feed")) return new DOMRect(0, 0, 400, 300);
        const feed = this.closest<HTMLElement>(".thread-feed");
        if (feed && this.matches("[data-thread-edge]")) {
          const y =
            this.getAttribute("data-thread-edge") === "up"
              ? 0
              : feed.scrollHeight;
          return new DOMRect(0, y - feed.scrollTop, 400, 0);
        }
        if (feed && this.matches(".thread-reply [data-post-id]")) {
          const index =
            Number(this.getAttribute("data-post-id")?.replace(/^p+/, "")) - 1;
          return new DOMRect(
            0,
            20 * (index >= 300 ? index - 300 : index) - feed.scrollTop,
            400,
            20,
          );
        }
        if (feed && this.matches("[data-live-unread]"))
          return new DOMRect(0, 400 - feed.scrollTop, 400, 20);
        return rect.call(this);
      });
    const height = vi
      .spyOn(Element.prototype, "scrollHeight", "get")
      .mockImplementation(function (this: Element) {
        return this.matches(".thread-feed") ? 2400 : 0;
      });
    const client = vi
      .spyOn(Element.prototype, "clientHeight", "get")
      .mockImplementation(function (this: Element) {
        return this.matches(".thread-feed") ? 300 : 0;
      });
    try {
      fireEvent.click(
        await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
      );
      const pane = within(
        await screen.findByRole("complementary", { name: "Thread" }),
      );
      await pane.findByText(rows[330].message);
      const feed = pane.getByLabelText("Replies");
      if (scrolled) {
        if (gesture === "keyboard") {
          const row = pane
            .getByText(rows[330].message)
            .closest<HTMLElement>("[data-post-id]");
          if (!row) throw Error("Missing focusable reply");
          row.focus();
          expect(document.activeElement).toBe(row);
          fireEvent.keyDown(row, { key: "PageUp" });
        } else if (gesture.startsWith("overlay")) {
          Object.defineProperty(feed, "clientWidth", { value: 400 });
          fireEvent.pointerDown(feed, { clientX: 397 });
        } else fireEvent.wheel(feed);
        feed.scrollTop = 600;
        if (gesture !== "overlay before event") fireEvent.scroll(feed);
      }
      await act(async () =>
        mark.resolve({
          id: root.id,
          lastViewedAt: rows[19].createAt,
          unreadReplies: 400,
          unreadMentions: 0,
          following: true,
        }),
      );
      await waitFor(() =>
        expect(account.readThreadPage).toHaveBeenCalledTimes(2),
      );
      expect(pane.getByText(rows[330].message)).toBeTruthy();
      await act(async () => fetching.resolve());
      await pane.findByText(rows[scrolled ? 330 : 20].message);
      expect(pane.queryByText(rows[scrolled ? 20 : 330].message)).toBeNull();
      expect(feed.scrollTop).toBe(scrolled ? 600 : 340);
    } finally {
      geometry.mockRestore();
      height.mockRestore();
      client.mockRestore();
    }
  },
);

test("an offline thread can page back after a local continuation trims its older replies", async () => {
  const edges = new Map<string, () => void>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private side?: string;
      constructor(private callback: IntersectionObserverCallback) {}
      observe(node: Element) {
        const side = node.getAttribute("data-thread-edge");
        if (!side) return;
        this.side = side;
        edges.set(side, () =>
          this.callback(
            [
              {
                target: node,
                isIntersecting: true,
              } as IntersectionObserverEntry,
            ],
            this as unknown as IntersectionObserver,
          ),
        );
      }
      disconnect() {
        if (this.side) edges.delete(this.side);
      }
    },
  );
  const account = mount(true);
  const rows = Array.from({ length: 240 }, (_, i) => ({
    ...reply,
    id: String(i + 1).padStart(26, "p"),
    rootId: root.id,
    messageSource: null,
    createAt: root.createAt + i + 1,
    updateAt: root.createAt + i + 1,
    message: "Cached row " + (i + 1),
  }));
  account.readThreadWindow.mockImplementation(async ({ position }) => {
    const replies =
      position.kind === "after"
        ? rows.slice(120)
        : position.kind === "before"
          ? rows.slice(0, 60)
          : rows.slice(0, 120);
    return {
      kind: "ready",
      root: localRoot(),
      replies,
      up: { kind: "remote", cursor: replies[0] },
      down:
        position.kind === "after"
          ? { kind: "end" }
          : { kind: "local", cursor: replies[replies.length - 1] },
    };
  });
  const open = await screen.findByRole("button", {
    name: /Open thread, 1 reply/,
  });
  await act(async () => account.setOnline(false));
  fireEvent.click(open);
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await pane.findByText(rows[0].message);
  await waitFor(() => expect(edges.has("down")).toBe(true));
  expect(edges.has("up")).toBe(false);
  await act(async () => edges.get("down")?.());
  await pane.findByText(rows[239].message);
  expect(pane.queryByText(rows[59].message)).toBeNull();
  expect(pane.getByText(rows[60].message)).toBeTruthy();
  await waitFor(() =>
    expect(
      account.readThreadWindow.mock.calls.some(
        ([q]) => q.position.kind === "before" && q.limit === 120,
      ),
    ).toBe(true),
  );
  await waitFor(() => expect(edges.has("up")).toBe(true));
  await act(async () => edges.get("up")?.());
  await pane.findByText(rows[0].message);
  expect(account.readThreadPage).not.toHaveBeenCalled();
});

test.each([
  ["closed", "root"],
  ["open", "root"],
  ["closed", "mark"],
])(
  "a channel thread opens with the pane %s and a newer %s during the SQLite read",
  async (paneState, change) => {
    const opened = vi.spyOn(threadInbox, "openThreadInbox");
    const account = mount(true, true, { second: true });
    const destination = { ...secondRoot, rootId: null, messageSource: null };
    const item = { ...inboxItem(destination), lastViewedAt: 190 };
    account.readFollowedThreads.mockResolvedValue({
      items: [item],
      nextBefore: null,
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    await screen.findByRole("button", { name: /Another question/ });
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    if (paneState === "open") {
      fireEvent.click(
        await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
      );
      const firstPane = within(
        await screen.findByRole("complementary", { name: "Thread" }),
      );
      await firstPane.findByText(reply.message);
    }
    const held = deferred<{ kind: "missing" }>();
    const pending = deferred<never>();
    account.readFollowedThreadState.mockReturnValue(pending.promise);
    account.readThreadPage.mockClear().mockReturnValue(pending.promise);
    account.readThreadWindow
      .mockClear()
      .mockReturnValueOnce(held.promise)
      .mockResolvedValue({ kind: "missing" });
    const row = within(screen.getByRole("main", { name: "General" }))
      .getByText(secondRoot.message, { selector: "article p" })
      .closest("article");
    if (!row) throw Error("Missing destination thread");
    fireEvent.click(within(row).getByRole("button", { name: "Open thread" }));
    await waitFor(() =>
      expect(account.readThreadWindow).toHaveBeenCalledWith(
        expect.objectContaining({
          rootId: destination.id,
          position: { kind: "unread", lastViewedAt: 190 },
        }),
        { signal: expect.any(AbortSignal) },
      ),
    );
    const edited = {
      ...secondRoot,
      message: "Edited during selection",
      updateAt: secondRoot.updateAt + 1,
    };
    await act(async () => {
      if (change === "root") {
        account.notifyChannelHistoryChanged(general, undefined, [
          channelPostChange(general, edited.id, edited),
        ]);
      } else {
        const model = opened.mock.results.at(-1)?.value;
        if (!model) throw Error("Missing mounted thread inbox");
        model.beginMembershipRead()({ ...item, lastViewedAt: 195 });
      }
      held.resolve({ kind: "missing" });
    });
    const selected = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    if (change === "root") {
      await selected.findByText(edited.message);
      expect(selected.queryByText(secondRoot.message)).toBeNull();
    } else {
      await selected.findByText(secondRoot.message);
      expect(account.readThreadWindow).toHaveBeenLastCalledWith(
        expect.objectContaining({
          position: { kind: "unread", lastViewedAt: 195 },
        }),
        { signal: expect.any(AbortSignal) },
      );
    }
    await waitFor(() =>
      expect(
        account.readThreadPage.mock.calls.some(
          ([query]) =>
            query.rootId === destination.id &&
            query.direction === "down" &&
            query.fromCreateAt === (change === "mark" ? 195 : 190),
        ),
      ).toBe(true),
    );
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  },
);

test.each([0, 3])(
  "the point check can move an opening request while pages are held (%i unread at selection)",
  async (unreadReplies) => {
    const account = mount(true, true, { second: true });
    const post = { ...secondRoot, rootId: null, messageSource: null };
    const item = { ...inboxItem(post), lastViewedAt: 190, unreadReplies };
    account.readFollowedThreads.mockResolvedValue({
      items: [item],
      nextBefore: null,
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    await screen.findByRole("button", { name: /Another question/ });
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    await within(
      await screen.findByRole("complementary", { name: "Thread" }),
    ).findByText(reply.message);
    const point =
      deferred<Awaited<ReturnType<Connection["readFollowedThreadState"]>>>();
    account.readFollowedThreadState.mockReturnValue(point.promise);
    account.readThreadWindow.mockResolvedValue({ kind: "missing" });
    account.readThreadPage
      .mockClear()
      .mockReturnValue(deferred<never>().promise);
    const row = within(screen.getByRole("main", { name: "General" }))
      .getByText(secondRoot.message, { selector: "article p" })
      .closest("article");
    if (!row) throw Error("Missing destination thread");
    fireEvent.click(within(row).getByRole("button", { name: "Open thread" }));
    const queries = () =>
      account.readThreadPage.mock.calls.map(([q]) => [
        q.direction,
        q.fromCreateAt,
      ]);
    await waitFor(() =>
      expect(queries()).toContainEqual(
        unreadReplies ? ["down", 190] : ["up", undefined],
      ),
    );
    await act(async () =>
      point.resolve({
        ...item,
        following: true,
        lastViewedAt: 180,
        unreadReplies: 3,
      }),
    );
    await waitFor(() => expect(queries()).toContainEqual(["down", 180]));
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  },
);

test("switching away from an addressed reply keeps it visible until the saved destination opens", async () => {
  const account = mount(true, true, { second: true });
  await screen.findByText(root.message);
  account.setPosition({
    request: {
      kind: "focus",
      requestId: 1,
      rid: account.rid,
      teamId: team.id,
      post: { ...reply, messageSource: null },
    },
    membership: "",
  });
  const pane = () =>
    within(screen.getByRole("complementary", { name: "Thread" }));
  await screen.findByRole("complementary", { name: "Thread" });
  await pane().findByText(reply.message);
  const held = deferred<Awaited<ReturnType<Connection["readThreadWindow"]>>>();
  account.readThreadWindow.mockClear().mockReturnValueOnce(held.promise);
  const row = within(screen.getByRole("main", { name: "General" }))
    .getByText(secondRoot.message, { selector: "article p" })
    .closest("article");
  if (!row) throw Error("Missing destination thread");
  fireEvent.click(within(row).getByRole("button", { name: "Open thread" }));
  await waitFor(() =>
    expect(account.readThreadWindow).toHaveBeenCalledWith(
      expect.objectContaining({ rootId: secondRoot.id }),
      { signal: expect.any(AbortSignal) },
    ),
  );
  expect(pane().getByText(reply.message)).toBeTruthy();
  await act(async () =>
    held.resolve({
      kind: "ready",
      root: { ...secondRoot, rootId: null, messageSource: null },
      replies: [],
      up: { kind: "end" },
      down: { kind: "end" },
    }),
  );
  await pane().findByText(secondRoot.message);
  expect(pane().queryByText(reply.message)).toBeNull();
});

test.each(["inbox", "channel"] as const)(
  "opening an unchanged saved thread via %s confirms the visible last unread reply",
  async (entry) => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const openInbox = vi.spyOn(threadInbox, "openThreadInbox");
    const account = mount(true, true);
    const parent = entry === "inbox" ? inboxRow(account) : localRoot();
    const replies = Array.from({ length: 23 }, (_, i) => ({
      ...reply,
      id: (i + 1).toString(36).padStart(26, "0"),
      channelId: parent.channelId,
      rootId: parent.id,
      createAt: 200 + i,
      updateAt: 200 + i,
      userId: foreign,
      message: `Saved reply ${i + 1}`,
      messageSource: null,
    }));
    const last = replies[22];
    const previous = replies[21];
    const item = {
      ...inboxItem(parent),
      replyCount: replies.length,
      lastReplyAt: last.createAt,
      lastViewedAt: previous.createAt,
      unreadReplies: 1,
    };
    account.readFollowedThreads.mockResolvedValue({
      items: [item],
      nextBefore: null,
    });
    account.readFollowedThreadState.mockResolvedValue({
      ...item,
      following: true,
    });
    account.readThreadWindow.mockResolvedValue({
      kind: "ready",
      root: parent,
      replies,
      up: { kind: "end" },
      down: { kind: "end" },
    });
    const checking = deferred<void>();
    account.readThreadPage.mockImplementation(
      async ({ direction, cursor, fromCreateAt }) => {
        await checking.promise;
        const boundary = cursor?.createAt ?? fromCreateAt;
        const ordered = direction === "down" ? replies : [...replies].reverse();
        const page = ordered.filter(
          (row) =>
            boundary === undefined ||
            (direction === "down"
              ? row.createAt > boundary
              : row.createAt < boundary),
        );
        return {
          kind: "page",
          root: {
            ...parent,
            rootId: "",
            messageSource: undefined,
            isFollowing: true,
          },
          replies: page.map((row) => ({ ...row, messageSource: undefined })),
          next: null,
        };
      },
    );
    account.markFollowedThreadRead.mockResolvedValue({
      ...item,
      lastViewedAt: last.createAt,
      unreadReplies: 0,
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    const row = await screen.findByRole("button", {
      name: entry === "inbox" ? /Review this build/ : /Original question/,
    });
    if (entry === "inbox") {
      fireEvent.click(row);
    } else {
      fireEvent.click(screen.getByRole("button", { name: "General" }));
      const inbox = openInbox.mock.results.at(-1)?.value;
      if (!inbox) throw Error("Missing thread inbox");
      act(() =>
        inbox.rememberPlace({
          channelId: parent.channelId,
          rootId: parent.id,
          rootCreatedAt: parent.createAt,
          place: {
            id: replies[20].id,
            top: 25,
            offset: 8,
            atEnd: false,
            markAtLeave: item,
          },
        }),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
      );
    }
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    await pane.findByText(last.message);
    await pane.findByRole("separator", { name: "Unread replies" });
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
    await act(async () => checking.resolve());
    await waitFor(() =>
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
    );
  },
);

async function openLinkedReply(
  options: {
    more?: "up" | "down";
    rootMessage?: string;
    short?: boolean;
    earlierCommitted?: boolean;
    shortAppend?: boolean;
  } = {},
) {
  const openInbox = vi.spyOn(threadInbox, "openThreadInbox");
  const later = {
    ...reply,
    id: liveReply.postId,
    userId: foreign,
    message: "Later reply",
    createAt: 250,
    updateAt: 250,
  };
  const continuation: { id: string; createAt: number } | null =
    options.more === "down" ? { id: later.id, createAt: later.createAt } : null;
  const { account, deliver } = liveWorkspace(true, false, undefined, {
    directoryPermissions: ownPostRights,
    rootMessage: options.rootMessage,
  });
  let live = false;
  const incoming = { ...reply, userId: foreign };
  const earlier = {
    ...reply,
    id: "k".repeat(26),
    message: "Earlier reply",
    createAt: 150,
    updateAt: 150,
  };
  const older =
    options.more === "up"
      ? { id: earlier.id, createAt: earlier.createAt }
      : null;
  const post = localRoot();
  post.message = options.rootMessage ?? root.message;
  const { state } = notificationMembership(
    account,
    post,
    incoming,
    "notification",
  );
  state.unreadReplies = 1;
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  const gates = { up: deferred<void>(), down: deferred<void>() };
  let up = options.earlierCommitted ?? false;
  let down = false;
  account.readThreadWindow.mockResolvedValueOnce({ kind: "missing" });
  const boundary = (loaded: boolean, next: typeof continuation) => {
    const cursor = loaded
      ? next
      : { id: incoming.id, createAt: incoming.createAt };
    return cursor
      ? { kind: "remote" as const, cursor }
      : { kind: "end" as const };
  };
  account.readThreadWindow.mockImplementation(async () => ({
    kind: "ready",
    root: post,
    replies: [
      ...(up ? [earlier] : []),
      incoming,
      ...((continuation && down) || live ? [later] : []),
    ].map((r) => ({
      ...r,
      messageSource: null,
    })),
    up: boundary(up, older),
    down: boundary(down, continuation),
  }));
  account.readThreadPage.mockImplementation(async ({ direction, cursor }) => {
    if (!cursor)
      return {
        ...page,
        root: { ...root, message: post.message, isFollowing: true },
        replies: live ? [incoming, later] : [incoming],
      };
    await gates[direction].promise;
    if (direction === "up") up = true;
    else down = true;
    return {
      ...page,
      root: { ...root, message: post.message, isFollowing: true },
      replies:
        direction === "up" ? [earlier] : continuation || live ? [later] : [],
      next: direction === "up" ? older : continuation,
    };
  });
  await screen.findByText(root.message);
  account.setPosition(replyNotification(account.rid, incoming));
  const feed = await screen.findByRole("region", { name: "Replies" });
  const row = (await within(feed).findByText(incoming.message)).closest(
    "article",
  );
  if (!row) throw Error("Missing linked reply");
  const editor = await screen.findByRole("textbox", {
    name: "Reply in thread…",
  });
  const expanded = () =>
    !options.short && feed.textContent?.includes(earlier.message);
  let top = 0;
  Object.defineProperties(feed, {
    clientHeight: { value: 300 },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = Math.max(
          0,
          Math.min(value, feed.scrollHeight - feed.clientHeight),
        );
      },
    },
    scrollHeight: {
      get: () =>
        expanded()
          ? 1200
          : !options.shortAppend &&
              feed.textContent?.includes(later.message) &&
              live
            ? 550
            : 300,
    },
  });
  feed.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
  row.getBoundingClientRect = () =>
    new DOMRect(0, (expanded() ? 1090 : 120) - feed.scrollTop, 400, 60);
  const start = feed.querySelector<HTMLElement>(".thread-root [data-post-id]");
  if (!start) throw Error("Missing opening root");
  start.getBoundingClientRect = () => new DOMRect(0, -feed.scrollTop, 400, 70);

  return {
    feed,
    row,
    editor,
    start,
    settle: (edge: "up" | "down") => act(async () => gates[edge].resolve()),
    async failOlder() {
      await act(async () =>
        gates.up.reject(new ResponseError(new Response(null, { status: 503 }))),
      );
      up = true;
    },
    async append(source: "event" | "page") {
      live = true;
      if (source === "event") await deliver(liveReply);
      else await act(async () => gates.up.resolve());
      await within(feed).findByText(later.message);
    },
    parked: () =>
      openInbox.mock.results.at(-1)?.value.readingPlace(general, post.id),
  };
}

test.each([
  ["up", "editor"],
  ["down", "editor"],
  ["up", "feed"],
  ["down", "feed"],
] as const)(
  "a notification keeps the linked reply visible (%s first, focus on %s)",
  async (first, focus) => {
    const { feed, row, editor, start, settle } = await openLinkedReply();
    const control = focus === "feed" ? feed : editor;
    if (focus === "feed") {
      const firstButton = start.querySelector("button");
      if (!firstButton) throw Error("Missing root control");
      act(() => firstButton.focus());
      await userEvent.tab({ shift: true });
      expect(document.activeElement === feed).toBe(true);
    } else act(() => editor.focus());
    for (const edge of [first, first === "up" ? "down" : "up"] as const) {
      await settle(edge);
      if (first === "down" && edge === "down")
        expect(feed.contains(start)).toBe(true);
      expect(document.activeElement).toBe(control);
      expect(row.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
      expect(row.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        feed.clientHeight,
      );
    }
    expect(within(feed).getByText("Earlier reply")).toBeTruthy();
  },
);

test("scroll input releases the notification anchor", async () => {
  const { feed, editor, settle } = await openLinkedReply();
  act(() => editor.focus());
  fireEvent.wheel(feed, { deltaY: 30 });
  await settle("up");
  await settle("down");
  expect(feed.scrollTop).toBe(0);
});

test.each(["up", "down", undefined] as const)(
  "a focused root control keeps its place or returns focus to the feed (continuation %s)",
  async (more) => {
    const { feed, editor, start, settle } = await openLinkedReply({ more });
    act(() => editor.focus());
    await settle("down");
    const control = start.querySelector("button");
    if (!control) throw Error("Missing root control");
    act(() => control.focus());
    await settle("up");
    if (more === "up") {
      expect(feed.contains(start)).toBe(false);
      expect(document.activeElement).toBe(feed);
    } else {
      expect(document.activeElement).toBe(control);
      expect(feed.scrollTop).toBe(0);
    }
  },
);

test("a short notification thread parks at its verified end", async () => {
  const { editor, settle, parked } = await openLinkedReply({ short: true });
  await settle("down");
  act(() => editor.focus());
  await settle("up");
  handleEscape();
  expect(parked()?.place.atEnd).toBe(true);
});

test.each(["event", "page"] as const)(
  "a notification at the verified end follows an append (%s)",
  async (source) => {
    const { editor, feed, settle, append } = await openLinkedReply({
      short: true,
    });
    act(() => editor.focus());
    await settle("down");
    await append(source);
    expect(document.activeElement).toBe(editor);
    expect(feed.scrollHeight - feed.clientHeight).toBe(250);
    expect(feed.scrollTop).toBeGreaterThanOrEqual(250);
    if (source === "event") await settle("up");
  },
);

test("a forward page that projects earlier replies keeps the focused root until the older request settles", async () => {
  const { feed, start, settle, append } = await openLinkedReply({
    more: "up",
    earlierCommitted: true,
  });
  const control = start.querySelector("button");
  if (!control) throw Error("Missing root control");
  act(() => control.focus());
  await settle("down");
  expect(within(feed).getByText("Earlier reply")).toBeTruthy();
  expect(feed.contains(start)).toBe(true);
  expect(document.activeElement).toBe(control);
  await append("event");
  expect(feed.contains(start)).toBe(true);
  expect(document.activeElement).toBe(control);
  expect(feed.scrollTop).toBe(0);
  await settle("up");
  expect(feed.contains(start)).toBe(false);
  expect(document.activeElement).toBe(feed);
});

test("a complete live page clears a failed older request after notification arrival", async () => {
  const { feed, settle, failOlder, append } = await openLinkedReply({
    short: true,
  });
  await settle("down");
  await failOlder();
  const retry = await within(feed).findByRole("button", {
    name: /load earlier replies.*Try again/i,
  });
  act(() => retry.focus());
  await append("event");
  expect(within(feed).getByText("Earlier reply")).toBeTruthy();
  expect(feed.contains(retry)).toBe(false);
  expect(within(feed).getByText(root.message)).toBeTruthy();
  expect(feed.contains(document.activeElement)).toBe(true);
});

test.each(["event", "page"] as const)(
  "a notification keeps a focused root control visible during an append (%s)",
  async (source) => {
    const { editor, start, settle, append } = await openLinkedReply({
      short: true,
    });
    act(() => editor.focus());
    await settle("down");
    const control = start.querySelector("button");
    if (!control) throw Error("Missing root control");
    act(() => control.focus());
    await append(source);
    expect(document.activeElement).toBe(control);
    expect(start.getBoundingClientRect().bottom).toBeGreaterThan(0);
    if (source === "event") await settle("up");
    expect(start.getBoundingClientRect().bottom).toBeGreaterThan(0);
  },
);

test("an opening still honors root focus after a short live reply", async () => {
  const { editor, feed, start, settle, append } = await openLinkedReply({
    shortAppend: true,
  });
  act(() => editor.focus());
  await settle("down");
  await append("event");
  expect(feed.scrollHeight).toBe(feed.clientHeight);
  const control = start.querySelector("button");
  if (!control) throw Error("Missing root control");
  act(() => control.focus());
  await settle("up");
  expect(feed.scrollHeight).toBeGreaterThan(feed.clientHeight);
  expect(document.activeElement).toBe(control);
  expect(start.getBoundingClientRect().bottom).toBeGreaterThan(0);
});

test.each(["menu", "confirmation", "confirmation without root"])(
  "a notification returns focus to the visible opener or feed after %s",
  async (step) => {
    const removed = step === "confirmation without root";
    const { feed, start, settle } = await openLinkedReply(
      removed ? { more: "up" } : {},
    );
    if (removed) await settle("down");
    const control = within(start).getByRole("button", {
      name: /Message actions/,
    });
    act(() => control.focus());
    await userEvent.keyboard("{Enter}");
    let dialog = screen.getByRole("dialog", { name: "Message actions" });
    if (step !== "menu") {
      const remove = within(dialog).getByRole("button", { name: "Delete" });
      act(() => remove.focus());
      await userEvent.keyboard("{Enter}");
      dialog = await screen.findByRole("dialog", { name: "Delete message?" });
    }
    expect(dialog.contains(document.activeElement)).toBe(true);
    await settle("up");
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    if (removed) {
      expect(feed.contains(start)).toBe(false);
      await waitFor(() => expect(document.activeElement === feed).toBe(true));
      return;
    }
    await waitFor(() => expect(document.activeElement === control).toBe(true));
    expect(start.getBoundingClientRect().bottom).toBeGreaterThan(0);
    await settle("down");
    expect(start.getBoundingClientRect().bottom).toBeGreaterThan(0);
  },
);

test.runIf(isMobile)(
  "a notification keeps the code reader opener visible on the root",
  async () => {
    const { start, settle } = await openLinkedReply({
      rootMessage: root.message + "\n\n```js\nconst a = 1;\n```",
    });
    const control = within(start).getByRole("button", { name: /Open code/ });
    fireEvent.click(control);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.contains(document.activeElement)).toBe(true);
    await settle("up");
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    await waitFor(() => expect(document.activeElement === control).toBe(true));
    expect(start.getBoundingClientRect().bottom).toBeGreaterThan(0);
    await settle("down");
  },
);
