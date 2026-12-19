import {
  type Connection,
  deferred,
  inboxRow,
  mount,
  rowActions,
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
import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import * as buildPlatform from "../build-platform";
import { isAndroid, isMobile, usesMacOSOverlay } from "../build-platform.ts";
import {
  design,
  foreign,
  general,
  inboxItem,
  page,
  reply,
  root,
  team,
} from "./workspace-thread.test-utils.ts";
import { ownPostRights } from "./workspace-thread-actions.test-utils.tsx";

test("a manual mark from the channel menu waits for confirmation and survives a change of focus", async () => {
  const account = mount(true);
  const held =
    deferred<Awaited<ReturnType<Connection["recordChannelUnread"]>>>();
  account.recordChannelUnread.mockReturnValueOnce(held.promise);
  const origin = await rowActions(root.message);
  fireEvent.click(origin);
  fireEvent.click(
    (await savingMenu()).getByRole("button", { name: "Mark as unread" }),
  );
  await waitFor(() =>
    expect(account.recordChannelUnread).toHaveBeenCalledExactlyOnceWith(
      team.id,
      general,
      root.id,
      true,
    ),
  );
  expect(
    screen.queryByRole("separator", { name: "Unread messages" }),
  ).toBeNull();
  fireEvent.click(origin);
  const pending = (await savingMenu()).getByRole("button", {
    name: "Mark as unread",
  });
  expect(pending.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(pending);
  fireEvent.click((await savingMenu()).getByRole("button", { name: "Close" }));
  const stored = {
    channelId: general,
    order: "12",
    counts: {
      lastViewedAt: 123,
      msgCount: 0,
      msgCountRoot: 0,
      mentionCount: 1,
      mentionCountRoot: 0,
      urgentMentionCount: 0,
    },
  };
  await act(async () => held.resolve(stored));
  const marker = await screen.findByRole("separator", {
    name: "Unread messages",
  });
  expect(
    marker
      .closest("[data-live-unread]")
      ?.nextElementSibling?.getAttribute("data-post-id"),
  ).toBe(root.id);
  account.recordChannelVisit.mockClear();
  fireEvent(window, new Event("blur"));
  fireEvent(window, new Event("focus"));
  expect(account.recordChannelVisit).not.toHaveBeenCalled();
  expect(account.recordChannelUnread).toHaveBeenCalledTimes(1);
});

test.each([true, false])(
  "checking an unconfirmed channel mark uses the signed boundary for an own post (matches: %s)",
  async (matches) => {
    const later = {
      ...root,
      id: "l".repeat(26),
      rootId: null,
      createAt: 180,
      message: "Later incoming post",
      userId: foreign,
      messageSource: null,
    };
    const account = mount(true, true, { additionalPosts: [later] });
    account.recordChannelUnread.mockRejectedValueOnce(Error("response lost"));
    fireEvent.click(await rowActions(root.message));
    fireEvent.click(
      (await savingMenu()).getByRole("button", { name: "Mark as unread" }),
    );
    const check = await screen.findByRole("button", {
      name: "Check unread mark",
    });
    expect(
      screen.queryByRole("separator", { name: "Unread messages" }),
    ).toBeNull();
    account.checkChannelMember.mockResolvedValueOnce({
      channelId: general,
      order: "13",
      counts: {
        lastViewedAt: matches ? root.createAt - 1 : 123,
        msgCount: 0,
        msgCountRoot: 0,
        mentionCount: 1,
        mentionCountRoot: 1,
        urgentMentionCount: 0,
      },
    });
    const before = account.refreshTeamSidebar.mock.calls.length;
    fireEvent.click(check);
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Check unread mark" }),
      ).toBeNull(),
    );
    const divider = screen.getByRole("separator", { name: "Unread messages" });
    expect(
      divider
        .closest("[data-live-unread]")
        ?.nextElementSibling?.getAttribute("data-post-id"),
    ).toBe(matches ? root.id : later.id);
    expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(before);
    expect(account.checkChannelMember).toHaveBeenCalledExactlyOnceWith(
      team.id,
      general,
    );
    expect(account.recordChannelUnread).toHaveBeenCalledTimes(1);
    const held =
      deferred<Awaited<ReturnType<Connection["recordChannelUnread"]>>>();
    account.recordChannelUnread.mockReturnValueOnce(held.promise);
    fireEvent.click(await rowActions(root.message));
    fireEvent.click(
      (await savingMenu()).getByRole("button", { name: "Mark as unread" }),
    );
    await waitFor(() =>
      expect(account.recordChannelUnread).toHaveBeenCalledTimes(2),
    );
    expect(screen.getByRole("separator", { name: "Unread messages" })).toBe(
      divider,
    );
    await act(async () => held.reject(new Error("lost second receipt")));
    await screen.findByRole("button", { name: "Check unread mark" });
    expect(screen.getByRole("separator", { name: "Unread messages" })).toBe(
      divider,
    );
  },
);

test("marking a reply in its mounted thread waits for its own receipt and preserves the channel", async () => {
  const account = mount(true);
  const held =
    deferred<Awaited<ReturnType<Connection["markThreadUnreadFromPost"]>>>();
  account.markThreadUnreadFromPost.mockReturnValueOnce(held.promise);
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  const pane = within(thread);
  const origin = await rowActions(reply.message, thread);
  fireEvent.change(pane.getByRole("textbox", { name: "Reply in thread…" }), {
    target: { value: "Local reply draft" },
  });
  fireEvent.click(origin);
  fireEvent.click(
    (await savingMenu()).getByRole("button", { name: "Mark as unread" }),
  );
  await waitFor(() =>
    expect(account.markThreadUnreadFromPost).toHaveBeenCalledExactlyOnceWith(
      team.id,
      expect.objectContaining({ id: reply.id, rootId: root.id }),
      expect.any(AbortSignal),
      expect.any(Function),
    ),
  );
  expect(pane.getByText("Marking the thread unread…").className).toBe(
    "post-action-announcement",
  );
  expect(thread.querySelector(".thread-view-status")).toBeNull();
  expect(pane.queryByRole("separator", { name: "Unread replies" })).toBeNull();
  expect(account.recordChannelUnread).not.toHaveBeenCalled();
  fireEvent.click(pane.getByRole("button", { name: "Discussion actions" }));
  const header = within(
    await screen.findByRole("dialog", { name: "Discussion actions" }),
  );
  const repeated = header.getByRole("button", { name: "Mark as unread" });
  expect(repeated.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(repeated);
  expect(account.markThreadUnreadFromPost).toHaveBeenCalledOnce();
  await act(async () =>
    held.resolve({
      id: root.id,
      lastViewedAt: reply.createAt - 1,
      unreadReplies: 1,
      unreadMentions: 0,
    }),
  );
  const marker = await pane.findByRole("separator", { name: "Unread replies" });
  expect(
    marker
      .closest(".thread-reply")
      ?.querySelector("[data-post-id]")
      ?.getAttribute("data-post-id"),
  ).toBe(reply.id);
  expect(
    header
      .getByRole("button", { name: "Mark as read" })
      .getAttribute("aria-disabled"),
  ).toBe("false");
  expect(screen.queryByText("Couldn’t update the read status.")).toBeNull();
  fireEvent(window, new Event("focus"));
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  expect(
    (
      pane.getByRole("textbox", {
        name: "Reply in thread…",
      }) as HTMLTextAreaElement
    ).value,
  ).toBe("Local reply draft");
});

test("checking a lost reply mark reads membership without another thread or channel write", async () => {
  const account = mount(true);
  account.markThreadUnreadFromPost.mockImplementationOnce(
    async (_team, _post, _signal, sent) => {
      sent?.();
      throw new Error("Connection lost after dispatch");
    },
  );
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  const pane = within(thread);
  fireEvent.click(await rowActions(reply.message, thread));
  fireEvent.click(
    (await savingMenu()).getByRole("button", { name: "Mark as unread" }),
  );
  const check = await pane.findByRole("button", { name: "Check read status" });
  expect(pane.queryByRole("separator", { name: "Unread replies" })).toBeNull();
  const priorReads = account.readFollowedThreadState.mock.calls.length;
  const receipt =
    deferred<Awaited<ReturnType<Connection["readFollowedThreadState"]>>>();
  account.readFollowedThreadState.mockReturnValueOnce(receipt.promise);
  fireEvent.click(check);
  const header = pane.getByRole("button", { name: "Discussion actions" });
  fireEvent.click(header);
  const menu = within(
    await screen.findByRole("dialog", { name: "Discussion actions" }),
  );
  expect(menu.getByRole("button", { name: "Check read status" })).toBeTruthy();
  await act(async () =>
    receipt.resolve({
      id: root.id,
      lastViewedAt: reply.createAt - 1,
      unreadReplies: 1,
      unreadMentions: 0,
      following: true,
    }),
  );
  await pane.findByText("Checked: the thread is marked unread");
  expect(pane.getByRole("separator", { name: "Unread replies" })).toBeTruthy();
  expect(menu.getByRole("button", { name: "Mark as read" })).toBeTruthy();
  expect(menu.queryByRole("button", { name: "Check read status" })).toBeNull();
  expect(account.readFollowedThreadState).toHaveBeenCalledTimes(priorReads + 1);
  expect(account.markThreadUnreadFromPost).toHaveBeenCalledTimes(1);
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  expect(account.recordChannelUnread).not.toHaveBeenCalled();
});

test("thread navigation keeps the previous conversation until the latest selection has a local window", async () => {
  const account = mount(true, true);
  const a = inboxRow(account, false, "Thread Alpha");
  const b = { ...a, id: "y".repeat(26), message: "Thread Beta" };
  const c = { ...a, id: "z".repeat(26), message: "Thread Gamma" };
  const roots = [a, b, c];
  const held = new Map<string, ReturnType<typeof deferred<void>>>();
  const rootFor = (id: string) => {
    const post = roots.find((post) => post.id === id);
    if (!post) throw Error("Unexpected fixture thread");
    return post;
  };
  account.readFollowedThreads.mockResolvedValue({
    items: roots.map((post) => ({ ...inboxItem(post), unreadReplies: 0 })),
    nextBefore: null,
  });
  const slowServer = deferred<never>();
  account.readPostDestination.mockReturnValue(slowServer.promise);
  account.readThreadPage.mockReturnValue(slowServer.promise);
  account.readThreadWindow.mockImplementation(async ({ rootId }) => {
    const root = rootFor(rootId);
    await held.get(rootId)?.promise;
    return {
      kind: "ready",
      root,
      replies: [
        {
          ...reply,
          messageSource: null,
          rootId,
          channelId: design,
          message: "Reply to " + root.message,
        },
      ],
      up: { kind: "end" },
      down: { kind: "end" },
    };
  });
  const threads = () => screen.getByRole("button", { name: /^Threads/ });
  const select = async (name: string) =>
    fireEvent.click(
      await screen.findByRole("button", { name: new RegExp(name) }),
    );
  const shown = (message: string) =>
    within(screen.getByRole("complementary", { name: "Thread" })).findByText(
      "Reply to " + message,
    );
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  await select(a.message);
  await shown(a.message);
  for (const root of [b, c]) held.set(root.id, deferred<void>());
  await select(b.message);
  await shown(a.message);
  expect(screen.queryByText("Loading replies…")).toBeNull();
  await select(c.message);
  await shown(a.message);
  // The host can publish a cutoff with no accompanying post bodies.
  for (let time = 1; time <= 5; time++) {
    await act(async () =>
      account.notifyChannelHistoryChanged(
        c.channelId,
        undefined,
        undefined,
        undefined,
        undefined,
        [{ kind: "cutoff", rootId: b.id, time }],
      ),
    );
  }
  await act(async () => held.get(c.id)?.resolve());
  await shown(c.message);
  await act(async () => held.get(b.id)?.resolve());
  await shown(c.message);
  expect(
    account.readThreadWindow.mock.calls.filter(([q]) => q.rootId === c.id),
  ).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  await screen.findByRole("main", { name: "General" });
  held.set(c.id, deferred<void>());
  fireEvent.click(threads());
  expect(screen.getByRole("main", { name: "General" })).toBeTruthy();
  expect(screen.queryByText("Loading replies…")).toBeNull();
  fireEvent.click(await screen.findByText(root.message));
  await act(async () => held.get(c.id)?.resolve());
  await shown(c.message);
  expect(
    account.readThreadWindow.mock.calls.filter(([q]) => q.rootId === c.id),
  ).toHaveLength(2);
});

test("returning to the same root from its channel consumes the staged Threads window once", async () => {
  const account = mount(true, true);
  const post = { ...root, rootId: null, messageSource: null };
  const saved = (message: string) => ({
    kind: "ready" as const,
    root: post,
    replies: [{ ...reply, messageSource: null, message }],
    up: { kind: "end" as const },
    down: { kind: "end" as const },
  });
  const slowServer = deferred<never>();
  account.readPostDestination.mockReturnValue(slowServer.promise);
  account.readThreadPage.mockReturnValue(slowServer.promise);
  account.readFollowedThreads.mockResolvedValue({
    items: [{ ...inboxItem(post), unreadReplies: 0 }],
    nextBefore: null,
  });
  account.readThreadWindow.mockResolvedValue(saved("First saved reply"));
  const threads = () => screen.getByRole("button", { name: /^Threads/ });
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Original question/ }),
  );
  await screen.findByText("First saved reply");
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  await screen.findByText("First saved reply");
  const staged = deferred<ReturnType<typeof saved>>();
  account.readThreadWindow.mockClear();
  account.readThreadWindow
    .mockReturnValueOnce(staged.promise)
    .mockReturnValue(slowServer.promise);
  fireEvent.click(threads());
  expect(screen.getByText("First saved reply")).toBeTruthy();
  await act(async () => staged.resolve(saved("Updated saved reply")));
  expect(threads().getAttribute("aria-current")).toBe("page");
  expect(account.readThreadWindow).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Updated saved reply")).toBeTruthy();
});

test("returning to Threads presents the destination before recovering a saved root denial", async () => {
  const account = mount(true);
  const post = unreadInbox(account);
  const threads = () => screen.getByRole("button", { name: /^Threads/ });
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Review this build/ }),
  );
  await screen.findByText("Unread proof");
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  await screen.findByRole("main", { name: "General" });
  account.readThreadWindow.mockResolvedValue({
    kind: "unavailable",
    reason: "root",
  });
  const held = deferred<Awaited<ReturnType<Connection["readPostAnchor"]>>>();
  account.readPostAnchor.mockClear();
  account.readPostAnchor.mockReturnValue(held.promise);
  fireEvent.click(threads());
  await waitFor(() => expect(account.readPostAnchor).toHaveBeenCalled());
  expect(threads().getAttribute("aria-current")).toBe("page");
  expect(screen.queryByText("Unread proof")).toBeNull();
  expect(screen.queryByRole("main", { name: "General" })).toBeNull();
  await act(async () =>
    held.resolve({
      postId: post.id,
      channelId: post.channelId,
      post: null,
    }),
  );
});

test.each([
  "discussion",
  "inline edit",
  "message menu",
  "channel menu",
  "search button",
  "search shortcut",
  "channel info",
] as const)(
  "a newer %s supersedes a staged return to Threads",
  async (entry) => {
    const account = mount(true, true, { directoryPermissions: ownPostRights });
    const inboxPost = unreadInbox(account);
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Review this build/ }),
    );
    await within(
      await screen.findByRole("complementary", { name: "Thread" }),
    ).findByText("Unread proof");
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    const open = await screen.findByRole("button", {
      name: /Open thread, 1 reply/,
    });
    const read = account.readThreadWindow.getMockImplementation();
    if (!read) throw Error("Missing fixture window");
    const held = deferred<void>();
    account.readThreadWindow.mockImplementation(async (q) => {
      if (q.rootId === inboxPost.id) await held.promise;
      return read(q);
    });
    fireEvent.click(screen.getByRole("button", { name: /^Threads/ }));
    if (entry === "channel menu")
      fireEvent.click(
        screen.getByRole("button", {
          name: isMobile ? "Channel actions" : "Channel menu, General",
        }),
      );
    else if (entry === "message menu")
      fireEvent.click(await rowActions(root.message));
    else if (entry === "inline edit") {
      const field = screen.getByRole("textbox", { name: /Message.*General/i });
      field.focus();
      fireEvent.keyDown(field, { key: "ArrowUp" });
      const edit = await screen.findByRole("textbox", { name: "Edit message" });
      fireEvent.change(edit, { target: { value: "Keep my edit" } });
    } else if (entry === "discussion") fireEvent.click(open);
    else if (entry === "channel info")
      fireEvent.click(screen.getByRole("button", { name: "Channel info" }));
    else if (entry === "search button")
      fireEvent.click(
        screen.getByRole("button", { name: "Search in this conversation" }),
      );
    else
      fireEvent.keyDown(document, {
        code: "KeyF",
        key: "F",
        shiftKey: true,
        metaKey: usesMacOSOverlay,
        ctrlKey: !usesMacOSOverlay,
      });
    if (entry.startsWith("search"))
      await screen.findByRole("combobox", { name: "Search messages" });
    const details =
      entry === "channel info"
        ? await screen.findByRole("complementary", {
            name: "About this channel",
          })
        : null;
    const menu =
      entry === "message menu"
        ? await screen.findByRole("dialog", { name: "Message actions" })
        : null;
    const headerMenu =
      entry === "channel menu"
        ? await screen.findByRole(isMobile ? "dialog" : "menu", {
            name: isMobile ? "General" : "Channel menu",
          })
        : null;
    await act(async () => held.resolve());
    if (headerMenu) expect(headerMenu.isConnected).toBe(true);
    if (menu) expect(menu.isConnected).toBe(true);
    if (entry === "inline edit") {
      const edit = screen.getByRole<HTMLTextAreaElement>("textbox", {
        name: "Edit message",
      });
      expect(edit.value).toBe("Keep my edit");
      expect(document.activeElement).toBe(edit);
    }
    if (details) expect(details.isConnected).toBe(true);
    if (entry.startsWith("search")) {
      const query = screen.getByRole("combobox", { name: "Search messages" });
      expect(document.activeElement).toBe(query);
      fireEvent.keyDown(query, { key: "Escape" });
    }
    expect(screen.getByRole("main", { name: "General" })).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: /^Threads/ })
        .hasAttribute("aria-current"),
    ).toBe(false);
    if (entry === "discussion")
      expect(
        screen.getByRole("complementary", { name: "Thread" }),
      ).toBeTruthy();
  },
);

test.runIf(isAndroid)(
  "returning to Threads owns the screen before an earlier retained channel save finishes",
  async () => {
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
    const account = mount(true);
    const post = unreadInbox(account);
    const window = account.readChannelWindow.getMockImplementation();
    if (!window) throw Error("Missing channel timeline fixture");
    account.readChannelWindow.mockImplementation(async (q) =>
      q.channelId === design
        ? {
            posts: [
              {
                ...post,
                rootId: null,
                messageSource: null,
                message: "Saved Design row",
              },
            ],
            older: { kind: "end" },
            newer: { kind: "end" },
            firstInaccessiblePostTime: 0,
          }
        : window(q),
    );
    const select = async (label: string | RegExp) => {
      fireEvent.click(
        await screen.findByRole("button", { name: "Open channels" }),
      );
      fireEvent.click(await screen.findByRole("button", { name: label }));
    };
    await screen.findByText(root.message);
    await select("Design");
    await screen.findByText("Saved Design row");
    await select(/^Threads/);
    fireEvent.click(
      await screen.findByRole("button", { name: /Review this build/ }),
    );
    await screen.findByText("Unread proof");
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    await screen.findByText(root.message);
    const saved = deferred<boolean>();
    const gate = deferred<void>();
    const readThread = account.readThreadWindow.getMockImplementation();
    if (!readThread) throw Error("Missing saved thread fixture");
    account.readThreadWindow.mockImplementation(async (q) => {
      await gate.promise;
      return readThread(q);
    });
    account.selectSidebarChannel.mockClear().mockReturnValueOnce(saved.promise);
    await select("Design");
    await waitFor(() =>
      expect(account.selectSidebarChannel).toHaveBeenCalledOnce(),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Threads/ }));
    await act(async () => saved.resolve(true));
    await act(async () => gate.resolve());
    await screen.findByRole("tab", { name: "Followed threads" });
    expect(screen.queryByRole("main", { name: "Design" })).toBeNull();
  },
);

test("a successful discussion mark preserves the visible error for another row", async () => {
  const account = mount(true, true);
  const a = inboxRow(account);
  const b = { ...a, id: "y".repeat(26), message: "Other discussion" };
  account.readFollowedThreads.mockResolvedValue({
    items: [a, b].map((post) => ({ ...inboxItem(post), unreadReplies: 0 })),
    nextBefore: null,
  });
  account.readThreadPage.mockImplementation(async ({ rootId }) => ({
    ...page,
    root: {
      ...(rootId === a.id ? a : b),
      rootId: "",
      messageSource: undefined,
    },
    replies: [
      {
        ...reply,
        id: rootId === a.id ? reply.id : "q".repeat(26),
        rootId,
        channelId: a.channelId,
      },
    ],
  }));
  const failed = deferred<void>(),
    succeeded = deferred<void>();
  account.markThreadUnreadFromPost.mockImplementation(
    async (_team, post, _signal, send) => {
      send?.();
      if (post.rootId === a.id) {
        await failed.promise;
        throw Error("Lost receipt");
      }
      await succeeded.promise;
      return {
        id: b.id,
        lastViewedAt: 199,
        unreadReplies: 1,
        unreadMentions: 0,
      };
    },
  );
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  for (const name of [/Review this build/, /Other discussion/]) {
    const entry = await screen.findByRole("button", { name });
    const row = entry.closest("li");
    if (!row) throw Error("Missing discussion");
    fireEvent.click(
      within(row).getByRole("button", { name: "Discussion actions" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Mark as unread" }),
    );
  }
  await waitFor(() =>
    expect(account.markThreadUnreadFromPost).toHaveBeenCalledTimes(2),
  );
  await act(async () => failed.resolve());
  const error = await screen.findByText("The server did not confirm the mark.");
  const notice = error.closest(".workspace-feedback");
  expect(notice?.getAttribute("data-shown")).toBe("true");
  await act(async () => succeeded.resolve());
  expect(
    (await screen.findByText("Marked as unread.")).closest(
      ".workspace-announcement",
    ),
  ).toBeTruthy();
  expect(error.isConnected).toBe(true);
  expect(notice?.getAttribute("data-shown")).toBe("true");
});

test.each(["empty", "lost", "lost after leaving Threads"])(
  "a %s last-reply result restores the confirmed list marker without replacing the preview",
  async (outcome) => {
    const account = mount(true, true);
    const other = inboxRow(account, false, "Other discussion");
    const post = { ...other, id: "y".repeat(26), message: "Review this build" };
    account.readFollowedThreads.mockResolvedValue({
      items: [post, other].map((p) => ({ ...inboxItem(p), unreadReplies: 0 })),
      nextBefore: null,
    });
    const latest = deferred<void>();
    account.readThreadPage.mockImplementation(async ({ rootId }) => {
      if (rootId === other.id)
        return {
          ...page,
          root: { ...other, rootId: "", messageSource: undefined },
          replies: [
            {
              ...reply,
              rootId,
              channelId: other.channelId,
              message: "Reply in the other discussion",
            },
          ],
        };
      await latest.promise;
      return {
        ...page,
        root: { ...post, rootId: "", messageSource: undefined },
        replies:
          outcome === "empty"
            ? []
            : [{ ...reply, rootId: post.id, channelId: post.channelId }],
      };
    });
    const receipt = deferred<void>();
    account.markThreadUnreadFromPost.mockImplementationOnce(
      async (_team, _post, _signal, send) => {
        send?.();
        await receipt.promise;
        throw new Error("Lost receipt");
      },
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    const entry = await screen.findByRole("button", {
      name: /Review this build/,
    });
    const row = entry.closest("li");
    if (!row) throw Error("Missing discussion");
    const excerpt = row.querySelector(".inbox-excerpt");
    expect(excerpt).toBeTruthy();
    const opener = within(row).getByRole("button", {
      name: "Discussion actions",
    });
    fireEvent.click(opener);
    fireEvent.click(
      await screen.findByRole("button", { name: "Mark as unread" }),
    );
    expect(row.querySelector(".inbox-unread-dot")).toBeTruthy();
    await act(async () => latest.resolve());
    if (outcome !== "empty") {
      expect(account.markThreadUnreadFromPost).toHaveBeenCalledOnce();
      if (outcome === "lost") {
        fireEvent.click(
          await screen.findByRole("button", { name: /Other discussion/ }),
        );
        await within(
          await screen.findByRole("complementary", { name: "Thread" }),
        ).findByText("Reply in the other discussion");
      } else {
        fireEvent.click(screen.getByRole("button", { name: "General" }));
      }
      await act(async () => receipt.resolve());
      if (outcome !== "lost") {
        expect(
          screen.queryByText("The server did not confirm the mark."),
        ).toBeNull();
        fireEvent.click(
          await screen.findByRole("button", { name: /^Threads/ }),
        );
        await screen.findByRole("button", { name: /Review this build/ });
        expect(
          screen.queryByText("The server did not confirm the mark."),
        ).toBeNull();
        return;
      }
    }
    expect(row.querySelector(".inbox-excerpt")).toBe(excerpt);
    expect(row.querySelector(".inbox-unread-dot")).toBeNull();
    if (outcome === "empty") expect(document.activeElement).toBe(opener);
    expect(account.markThreadUnreadFromPost).toHaveBeenCalledTimes(
      outcome === "empty" ? 0 : 1,
    );
    if (outcome === "lost") {
      const notice = await screen.findByText(
        "The server did not confirm the mark.",
      );
      expect(row.contains(notice)).toBe(false);
      fireEvent.click(opener);
      account.readFollowedThreadState.mockResolvedValueOnce({
        id: post.id,
        lastViewedAt: 200,
        unreadReplies: 0,
        unreadMentions: 0,
        following: true,
      });
      fireEvent.click(
        await screen.findByRole("button", { name: "Check read status" }),
      );
      expect(await screen.findByText("Read status checked.")).toBeTruthy();
      expect(
        account.readFollowedThreadState.mock.calls.filter(
          ([target]) => target.rootId === post.id,
        ),
      ).toHaveLength(1);
      expect(account.markThreadUnreadFromPost).toHaveBeenCalledOnce();
      expect(row.querySelector(".inbox-excerpt")).toBe(excerpt);
    }
  },
);

test("marking B in the thread list leaves A open at its reading position with its draft", async () => {
  const account = mount(true, true);
  const a = inboxRow(account);
  const b = {
    ...a,
    id: "y".repeat(26),
    message: "Second discussion with a long **formatted** preview",
  };
  const last = {
    ...reply,
    rootId: b.id,
    channelId: b.channelId,
    message: "Latest reply to B",
  };
  let marked = false;
  account.readFollowedThreads.mockImplementation(async () => ({
    items: [a, b].map((post) => ({
      ...inboxItem(post),
      unreadReplies: post.id === b.id && marked ? 1 : 0,
    })),
    nextBefore: null,
  }));
  const latest = deferred<void>();
  account.readThreadPage.mockImplementation(async ({ rootId }) => {
    if (rootId === b.id) await latest.promise;
    return {
      ...page,
      root: {
        ...(rootId === a.id ? a : b),
        rootId: "",
        messageSource: undefined,
      },
      replies:
        rootId === a.id
          ? [{ ...reply, rootId: a.id, channelId: a.channelId }]
          : [last],
    };
  });
  const held =
    deferred<Awaited<ReturnType<Connection["markThreadUnreadFromPost"]>>>();
  account.markThreadUnreadFromPost.mockReturnValueOnce(held.promise);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Review this build/ }),
  );
  const panel = await screen.findByRole("complementary", { name: "Thread" });
  const editor = await within(panel).findByRole<HTMLTextAreaElement>(
    "textbox",
    { name: "Reply in thread…" },
  );
  fireEvent.change(editor, { target: { value: "Draft for A" } });
  const feed = within(panel).getByRole("region", { name: "Replies" });
  const visibleReply = await within(feed).findByText(reply.message);
  const article = visibleReply.closest("article");
  if (!article) throw Error("Missing open reply in A");
  Object.defineProperties(feed, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 800 },
  });
  vi.spyOn(feed, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 800, 200),
  );
  vi.spyOn(article, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 120 - feed.scrollTop, 800, 80),
  );
  feed.scrollTop = 73;
  fireEvent.scroll(feed);
  await act(async () => undefined);
  expect(feed.scrollTop).toBe(73);
  const entry = await screen.findByRole("button", {
    name: /Second discussion/,
  });
  const row = entry.closest("li");
  if (!row) throw Error("Missing B");
  const trigger = within(row).getByRole("button", {
    name: "Discussion actions",
  });
  const excerpt = within(row).getByText("formatted").closest(".inbox-excerpt");
  expect(excerpt).toBeTruthy();
  fireEvent.click(trigger);
  fireEvent.click(
    within(
      await screen.findByRole("dialog", { name: "Discussion actions" }),
    ).getByRole("button", { name: "Mark as unread" }),
  );
  expect(entry.dataset.unread).toBe("true");
  expect(row.querySelector(".inbox-unread-dot")).toBeTruthy();
  expect(row.querySelector(".inbox-excerpt")).toBe(excerpt);
  expect(account.markThreadUnreadFromPost).not.toHaveBeenCalled();
  await act(async () => latest.resolve());
  await waitFor(() =>
    expect(account.markThreadUnreadFromPost).toHaveBeenCalledOnce(),
  );
  expect(account.markThreadUnreadFromPost.mock.calls[0].slice(0, 2)).toEqual([
    team.id,
    { id: last.id, rootId: b.id, createAt: last.createAt },
  ]);
  expect(within(row).queryByText("1 new reply")).toBeNull();
  expect(row.querySelector(".inbox-excerpt")).toBe(excerpt);
  marked = true;
  await act(async () =>
    held.resolve({
      id: b.id,
      lastViewedAt: 100,
      unreadReplies: 1,
      unreadMentions: 0,
    }),
  );
  expect(await within(row).findByText("1 new reply")).toBeTruthy();
  expect(row.querySelector(".inbox-excerpt")).toBe(excerpt);
  expect(screen.getByRole("complementary", { name: "Thread" })).toBe(panel);
  expect(within(panel).queryByText(last.message)).toBeNull();
  expect(editor.value).toBe("Draft for A");
  expect(feed.scrollTop).toBe(73);
  expect(
    account.readPostDestination.mock.calls.some(([id]) => id === b.id),
  ).toBe(false);
  expect(document.activeElement).toBe(trigger);
  account.markFollowedThreadRead.mockImplementationOnce(async () => {
    marked = false;
    return {
      id: b.id,
      lastViewedAt: Date.now(),
      unreadReplies: 0,
      unreadMentions: 0,
    };
  });
  fireEvent.click(trigger);
  fireEvent.click(
    within(
      await screen.findByRole("dialog", { name: "Discussion actions" }),
    ).getByRole("button", { name: "Mark as read" }),
  );
  expect(await screen.findByText("Marked as read.")).toBeTruthy();
  expect(row.querySelector(".inbox-excerpt")).toBe(excerpt);
  expect(account.markFollowedThreadRead.mock.lastCall?.slice(0, 2)).toEqual([
    team.id,
    b.id,
  ]);
  expect(within(row).queryByText("1 new reply")).toBeNull();
  expect(editor.value).toBe("Draft for A");
  expect(feed.scrollTop).toBe(73);
  expect(document.activeElement).toBe(trigger);
});

test.each([false, true])(
  "the header marks the last reply and clears the divider, including archived discussions (archived: %s)",
  async (archived) => {
    const account = mount(true, true, { archived });
    account.markThreadUnreadFromPost.mockResolvedValue({
      id: root.id,
      unreadReplies: 1,
      unreadMentions: 0,
      lastViewedAt: reply.createAt - 1,
    });
    account.markFollowedThreadRead.mockResolvedValue({
      id: root.id,
      unreadReplies: 0,
      unreadMentions: 0,
      lastViewedAt: reply.createAt,
    });
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    await pane.findByText(reply.message);
    const editor = archived
      ? null
      : await pane.findByRole<HTMLTextAreaElement>("textbox", {
          name: "Reply in thread…",
        });
    if (editor)
      fireEvent.change(editor, { target: { value: "A draft in the thread" } });
    const header = await pane.findByRole("button", {
      name: "Discussion actions",
    });
    const pages = account.readThreadPage.mock.calls.length;
    for (const name of ["Mark as unread", "Mark as read"]) {
      fireEvent.click(header);
      const menu = within(
        await screen.findByRole("dialog", { name: "Discussion actions" }),
      );
      fireEvent.click(menu.getByRole("button", { name }));
      if (name === "Mark as unread") {
        const divider = await pane.findByRole("separator", {
          name: "Unread replies",
        });
        expect(
          divider
            .closest(".thread-reply")
            ?.querySelector("[data-post-id]")
            ?.getAttribute("data-post-id"),
        ).toBe(reply.id);
        expect(
          account.markThreadUnreadFromPost.mock.lastCall?.[1],
        ).toMatchObject({ id: reply.id, rootId: root.id });
      } else {
        await waitFor(() =>
          expect(
            pane.queryByRole("separator", { name: "Unread replies" }),
          ).toBeNull(),
        );
        expect(
          account.markFollowedThreadRead.mock.lastCall?.slice(0, 2),
        ).toEqual([team.id, root.id]);
      }
      expect(account.readThreadPage.mock.calls.length).toBe(pages);
      expect(document.activeElement).toBe(header);
      if (editor) expect(editor.value).toBe("A draft in the thread");
    }
  },
);

test("the unread command in a flat feed starts at the selected reply", async () => {
  const account = mount(false, true, {
    additionalPosts: [
      {
        ...root,
        id: "x".repeat(26),
        createAt: reply.createAt - 1,
        rootId: null,
        message: "Between root and reply",
        messageSource: null,
      },
    ],
  });
  account.recordChannelUnread.mockResolvedValue({
    channelId: general,
    order: "22",
    counts: {
      lastViewedAt: reply.createAt - 1,
      msgCount: 1,
      msgCountRoot: 0,
      mentionCount: 1,
      mentionCountRoot: 0,
      urgentMentionCount: 0,
    },
  });
  await screen.findByText("Between root and reply");
  fireEvent.click(await rowActions(reply.message));
  fireEvent.click(
    (await savingMenu()).getByRole("button", { name: "Mark as unread" }),
  );
  expect(
    await screen.findByRole("separator", { name: "Unread messages" }),
  ).toBeTruthy();
  expect(account.recordChannelUnread).toHaveBeenCalledExactlyOnceWith(
    team.id,
    general,
    reply.id,
    false,
  );
  const marker = screen.getByRole("separator", { name: "Unread messages" });
  expect(
    marker
      .closest("[data-live-unread]")
      ?.nextElementSibling?.getAttribute("data-post-id"),
  ).toBe(reply.id);
});

test("checking a lost header mark updates the open divider and next command without writing again", async () => {
  const account = mount(true);
  account.markThreadUnreadFromPost.mockImplementationOnce(
    async (_team, _post, _signal, sending) => {
      sending?.();
      throw Error("Lost manual unread response");
    },
  );
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await pane.findByText(reply.message);
  const trigger = await pane.findByRole("button", {
    name: "Discussion actions",
  });
  async function choose(label: string) {
    fireEvent.click(trigger);
    const menu = within(
      await screen.findByRole("dialog", { name: "Discussion actions" }),
    );
    fireEvent.click(await menu.findByRole("button", { name: label }));
  }
  await choose("Mark as unread");
  await waitFor(() =>
    expect(account.markThreadUnreadFromPost).toHaveBeenCalledOnce(),
  );
  account.readFollowedThreadState.mockResolvedValue({
    id: root.id,
    following: true,
    lastViewedAt: reply.createAt - 1,
    unreadReplies: 1,
    unreadMentions: 0,
  });
  await choose("Check read status");
  expect(
    await pane.findByRole("separator", { name: "Unread replies" }),
  ).toBeTruthy();
  fireEvent.click(trigger);
  expect(
    within(
      await screen.findByRole("dialog", { name: "Discussion actions" }),
    ).getByRole("button", { name: "Mark as read" }),
  ).toBeTruthy();
  expect(account.markThreadUnreadFromPost).toHaveBeenCalledOnce();
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
});

test.each(["channel", "thread"])(
  "the %s message menu stays in the phone sheet after rotation",
  async (surface) => {
    const mobile = vi
      .spyOn(buildPlatform, "isMobile", "get")
      .mockReturnValue(true);
    try {
      vi.stubGlobal("innerWidth", 390);
      vi.stubGlobal("innerHeight", 844);
      mount(true);
      let pane: HTMLElement | undefined;
      if (surface === "thread") {
        fireEvent.click(
          await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
        );
        pane = await screen.findByRole("complementary", { name: "Thread" });
      }
      const opener = await rowActions(
        pane ? reply.message : root.message,
        pane,
      );
      fireEvent.click(opener);
      const menu = await savingMenu();
      const box = menu
        .getByRole("button", { name: "Mark as unread" })
        .closest("dialog");
      expect(box?.dataset.presentation).toBe("actions");
      vi.stubGlobal("innerWidth", 844);
      vi.stubGlobal("innerHeight", 390);
      fireEvent(window, new Event("resize"));
      expect(box?.style.top).toBe("");
      expect(box?.style.left).toBe("");
      fireEvent.click(menu.getByRole("button", { name: "Close" }));
      await waitFor(() => expect(document.activeElement).toBe(opener));
    } finally {
      mobile.mockRestore();
    }
  },
);

test.each(["reply", "header", "list"])(
  "a forbidden manual mark from the %s hides the open thread",
  async (source) => {
    const account = mount(true, true);
    let row: HTMLElement | null = null;
    if (source === "list") {
      const post = inboxRow(account);
      account.readFollowedThreads.mockResolvedValue({
        items: [{ ...inboxItem(post), unreadReplies: 0 }],
        nextBefore: null,
      });
      account.readThreadPage.mockResolvedValue({
        ...page,
        root: { ...post, rootId: "", messageSource: undefined },
        replies: [{ ...reply, rootId: post.id, channelId: post.channelId }],
      });
      fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
      const entry = await screen.findByRole("button", {
        name: /Review this build/,
      });
      row = entry.closest("li");
      fireEvent.click(entry);
    } else {
      fireEvent.click(
        await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
      );
    }
    const panel = await screen.findByRole("complementary", { name: "Thread" });
    const pane = within(panel);
    await pane.findByText(reply.message);
    account.markThreadUnreadFromPost.mockImplementationOnce(
      async (_team, _post, _signal, send) => {
        send?.();
        throw new ResponseError(new Response(null, { status: 403 }));
      },
    );
    if (source === "reply") {
      fireEvent.click(await rowActions(reply.message, panel));
      fireEvent.click(
        (await savingMenu()).getByRole("button", { name: "Mark as unread" }),
      );
    } else {
      fireEvent.click(
        (row ? within(row) : pane).getByRole("button", {
          name: "Discussion actions",
        }),
      );
      fireEvent.click(
        within(
          await screen.findByRole("dialog", { name: "Discussion actions" }),
        ).getByRole("button", { name: "Mark as unread" }),
      );
    }
    await waitFor(() =>
      expect(account.markThreadUnreadFromPost).toHaveBeenCalledOnce(),
    );
    await waitFor(() => expect(pane.queryByText(reply.message)).toBeNull());
    expect(
      pane.queryByRole("textbox", { name: "Reply in thread…" }),
    ).toBeNull();
  },
);

test.each([true, false])(
  "a signed missing membership unlocks only an explicit retry (membership: %s)",
  async (missing) => {
    const account = mount(true);
    account.markThreadUnreadFromPost.mockImplementationOnce(
      async (_team, _post, _signal, send) => {
        send?.();
        throw Error("Lost response");
      },
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    await pane.findByText(reply.message);
    const header = await pane.findByRole("button", {
      name: "Discussion actions",
    });
    async function option(name: string) {
      fireEvent.click(header);
      return within(
        await screen.findByRole("dialog", { name: "Discussion actions" }),
      ).getByRole("button", { name });
    }
    fireEvent.click(await option("Mark as unread"));
    await waitFor(() =>
      expect(account.markThreadUnreadFromPost).toHaveBeenCalledOnce(),
    );
    account.readFollowedThreadState.mockRejectedValueOnce(
      new ResponseError(
        Response.json(
          {
            id: missing
              ? "app.user.get_thread_membership_for_user.not_found"
              : "app.user.get_threads_for_user.not_found",
            status_code: 404,
          },
          { status: 404 },
        ),
      ),
    );
    fireEvent.click(await option("Check read status"));
    if (missing)
      await pane.findByText("Checked: you aren’t following this thread");
    else await screen.findByText("Couldn’t update the read status.");
    const again = await option(
      missing ? "Mark as unread" : "Check read status",
    );
    expect(account.markThreadUnreadFromPost).toHaveBeenCalledOnce();
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
    if (missing) {
      account.markThreadUnreadFromPost.mockResolvedValue({
        id: root.id,
        lastViewedAt: reply.createAt - 1,
        unreadReplies: 1,
        unreadMentions: 0,
      });
      fireEvent.click(again);
      await pane.findByRole("separator", { name: "Unread replies" });
      expect(account.markThreadUnreadFromPost).toHaveBeenCalledTimes(2);
    }
  },
);
