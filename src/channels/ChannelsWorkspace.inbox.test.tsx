import {
  type Connection,
  deferred,
  handleEscape,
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
import userEvent from "@testing-library/user-event";
import { expect, onTestFinished, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { isAndroid, isMobile } from "../build-platform.ts";
import { channelPostChange } from "../mattermost/channel-post-records.ts";
import { createThreadReadCoordination } from "../mattermost/thread-read-coordination.ts";
import { testThreadReadRecovery } from "./thread-read-recovery.test-utils.ts";
import * as threadReplies from "./thread-reply-window.ts";
import * as threadSelectionMotion from "./thread-selection-motion.ts";
import {
  design,
  foreign,
  general,
  inboxItem,
  liveReply,
  page,
  reply,
  root,
  secondRoot,
  team,
} from "./workspace-thread.test-utils.ts";
import {
  liveWorkspace,
  mockPointerHit,
} from "./workspace-thread-actions.test-utils.tsx";

test("a read-only member can open a root with no replies through its message menu", async () => {
  const account = mount(true, true, { second: true, writable: false });
  await screen.findByText("This channel is read-only.");
  fireEvent.click(await rowActions(secondRoot.message));
  const menu = within(screen.getByRole("dialog", { name: "Message actions" }));
  expect(menu.queryByRole("button", { name: "Reply in thread" })).toBeNull();
  fireEvent.click(menu.getByRole("button", { name: "Open thread" }));
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  expect(await pane.findByText(secondRoot.message)).toBeTruthy();
  expect(pane.queryByRole("textbox")).toBeNull();
  expect(pane.getByText("This channel is read-only.")).toBeTruthy();
  expect(account.readThreadPage).toHaveBeenCalledTimes(1);
  expect(account.readThreadPage.mock.calls[0]?.[0].rootId).toBe(secondRoot.id);
  expect(account.submitDraft).not.toHaveBeenCalled();
});

test.each([false, true])(
  "the action dialog returns pointer ownership only to its hit-tested source (inside: %s)",
  async (inside) => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("pointer: fine"),
    }));
    mount(true);
    const opener = await rowActions(root.message);
    const row = opener.closest("article");
    const hitTest = vi.fn(() => (inside ? opener : document.body));
    mockPointerHit(hitTest);
    fireEvent.click(opener);
    const dialog = screen.getByRole("dialog", { name: "Message actions" });
    expect(opener.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector("[data-post-tools-open]")).toBe(opener);
    const backdrop = {
      button: 0,
      pointerType: "mouse",
      isPrimary: true,
      clientX: 12,
      clientY: 34,
      detail: 1,
    };
    fireEvent.pointerDown(dialog, backdrop);
    expect(dialog.isConnected).toBe(true);
    fireEvent.pointerUp(dialog, backdrop);
    fireEvent.click(dialog, backdrop);
    await waitFor(() => expect(document.activeElement).toBe(opener));
    expect(dialog.isConnected).toBe(false);
    expect(opener.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector("[data-post-tools-open]")).toBeNull();
    expect(hitTest).toHaveBeenCalledExactlyOnceWith(12, 34);
    expect(row?.hasAttribute("data-post-pointer-return")).toBe(inside);
    fireEvent.pointerMove(document.body);
    expect(row?.hasAttribute("data-post-pointer-return")).toBe(false);
  },
);

test("a removed published row closes its open action", async () => {
  const account = mount(true);
  const origin = await rowActions(root.message);
  const pane = screen.getByRole("region", { name: "Channel messages" });
  Object.defineProperty(pane, "clientHeight", { value: 100 });
  fireEvent.click(origin);
  expect(screen.getByRole("dialog", { name: "Message actions" })).toBeTruthy();
  account.readChannelWindow.mockResolvedValue({
    posts: [],
    older: { kind: "end" },
    newer: { kind: "end" },
    firstInaccessiblePostTime: 0,
  });
  await act(async () => account.notifyChannelHistoryChanged(general));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(origin.isConnected).toBe(false);
  expect(screen.queryByRole("button", { name: "Message actions" })).toBeNull();
});

test("opening an inbox thread on a compact screen suspends the retained list's mentions", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(390);
  const account = mount(true);
  const selected = inboxRow(account);
  account.readFollowedThreads.mockResolvedValue({
    items: [
      inboxItem(selected),
      inboxItem({
        ...selected,
        id: "q".repeat(26),
        message: "Review @inbox_only",
      }),
    ],
    nextBefore: null,
  });
  const lookups = () =>
    account.refreshSavedProfiles.mock.calls.filter(([query]) =>
      query.usernames.includes("inbox_only"),
    ).length;
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  await waitFor(() => expect(lookups()).toBe(1));
  fireEvent.click(
    await screen.findByRole("button", { name: /Review this build/ }),
  );
  await waitFor(() =>
    expect(
      document.querySelector(".channels-panes")?.getAttribute("data-page"),
    ).toBe("thread"),
  );
  await act(async () => account.setOnline(false));
  await act(async () => account.setOnline(true));
  expect(lookups()).toBe(1);
});

test("a retained hidden inbox drops its mention registrations until reopened", async () => {
  const account = mount(true);
  inboxRow(account, false, "Review @inbox_only");
  const lookups = () =>
    account.refreshSavedProfiles.mock.calls.filter(([query]) =>
      query.usernames.includes("inbox_only"),
    ).length;
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  await waitFor(() => expect(lookups()).toBe(1));
  const row = await screen.findByRole("button", { name: /Review @inbox_only/ });
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await waitFor(() => expect(row.closest("[hidden]")).toBeTruthy());
  await act(async () => account.setOnline(false));
  await act(async () => account.setOnline(true));
  expect(lookups()).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: /^Threads/ }));
  await waitFor(() => expect(lookups()).toBe(2));
});

test("the thread heading opens its channel from Channels and Threads", async () => {
  const account = mount(true);
  inboxRow(account);
  const channel = await screen.findByRole("main", { name: "General" });
  await within(channel).findByText(root.message);
  fireEvent.click(within(channel).getByRole("button", { name: /Open thread/ }));
  const shown = await screen.findByRole("complementary", { name: "Thread" });
  const sameChannel = within(shown).getByRole("button", {
    name: /^#\s*General$/,
  });
  sameChannel.focus();
  await userEvent.keyboard("{Enter}");
  await waitFor(() => expect(shown.isConnected).toBe(false));
  expect(await screen.findByRole("main", { name: "General" })).toBe(channel);

  if (isMobile)
    fireEvent.click(screen.getByRole("button", { name: "Open channels" }));
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Review this build/ }),
  );
  const fromInbox = await screen.findByRole("complementary", {
    name: "Thread",
  });
  await userEvent.click(
    within(fromInbox).getByRole("button", { name: /^#\s*Design$/ }),
  );
  await screen.findByRole("main", { name: "Design" });
  expect(fromInbox.isConnected).toBe(false);
  expect(account.selectSidebarChannel).toHaveBeenLastCalledWith(
    team.id,
    design,
  );
});

test("only changed nonblank input signals typing at the address of the visible editor", async () => {
  const account = mount(true, true, { typing: true });
  const outsider = unreadInbox(account);
  const send = account.composerTyping.signal;
  const channelField = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  expect(send).not.toHaveBeenCalled();
  fireEvent.change(channelField, { target: { value: "  " } });
  expect(send).not.toHaveBeenCalled();
  fireEvent.change(channelField, { target: { value: "Channel draft" } });
  fireEvent.change(channelField, { target: { value: "Channel draft" } });
  expect(send.mock.calls).toEqual([[{ channelId: general }, 2, team.id]]);
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const replyField = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  expect(account.readChannelMemberCount.mock.calls.map(([id]) => id)).toEqual([
    general,
  ]);
  fireEvent.change(replyField, { target: { value: "In the same channel" } });
  expect(send).toHaveBeenLastCalledWith(
    { channelId: general, rootId: root.id },
    2,
    team.id,
  );
  handleEscape();
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Review this build/ }),
  );
  const independent = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  await waitFor(() =>
    expect(
      account.readChannelMemberCount.mock.calls.map(([id]) => id),
    ).toContain(design),
  );
  expect(send).toHaveBeenCalledTimes(2);
  fireEvent.change(independent, { target: { value: "In the other channel" } });
  expect(send).toHaveBeenLastCalledWith(
    { channelId: design, rootId: outsider.id },
    2,
    team.id,
  );
  expect(
    account.readChannelMemberCount.mock.calls.filter(([id]) => id === design),
  ).toHaveLength(1);
});

test("thread selection motion belongs to the confirmed new window, with a static retained return", async () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1180);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: no-preference)",
  }));
  const animations = new Map<HTMLElement, ReturnType<typeof deferred<void>>>();
  Object.defineProperty(HTMLElement.prototype, "getAnimations", {
    configurable: true,
    value(this: HTMLElement) {
      const completion = deferred<void>();
      animations.set(this, completion);
      return [
        {
          animationName: this.hasAttribute("data-selection-slide")
            ? "thread-row-glide"
            : "thread-replies-enter",
          finished: completion.promise,
        },
      ];
    },
  });
  onTestFinished(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "getAnimations");
  });
  const account = mount(true);
  const first = inboxRow(account);
  const second = {
    ...first,
    id: "k".repeat(26),
    message: "Another inbox window",
  };
  const listed = await account.readFollowedThreads({
    teamId: team.id,
    unread: false,
  });
  const row = listed.items[0];
  if (!row) throw Error("Missing followed-thread fixture");
  account.readFollowedThreads.mockResolvedValue({
    items: [
      { ...row, unreadReplies: 0 },
      {
        ...row,
        id: second.id,
        post: second,
        lastReplyAt: 201,
        unreadReplies: 0,
      },
    ],
    nextBefore: null,
  });
  account.readPostDestination.mockImplementation(async (id) => ({
    postId: id,
    channel: { id: design, displayName: "Design", kind: "P", joined: true },
    team: {
      id: team.id,
      displayName: team.displayName,
      kind: "O",
      joined: true,
    },
  }));
  const pending = deferred<void>();
  account.readPostAnchor.mockImplementation(async (id) => ({
    postId: id,
    channelId: design,
    rootId: null,
    post: id === first.id ? first : second,
  }));
  account.readThreadPage.mockImplementation(async ({ rootId }) => {
    if (rootId === second.id) await pending.promise;
    const source = rootId === first.id ? first : second;
    return {
      kind: "page",
      root: { ...source, rootId: "", messageSource: undefined },
      replies: [
        {
          ...reply,
          channelId: design,
          rootId,
          message: `Reply to ${source.id}`,
        },
      ],
      next: null,
    };
  });
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  const a = await screen.findByRole("button", { name: /Review this build/ });
  const b = await screen.findByRole("button", { name: /Another inbox window/ });
  vi.spyOn(a, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 100, 400, 60),
  );
  vi.spyOn(b, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 160, 400, 60),
  );
  const feed = () =>
    within(screen.getByRole("complementary", { name: "Thread" })).getByRole(
      "region",
      { name: "Replies" },
    );
  fireEvent.click(a);
  await waitFor(() => expect(feed().dataset.selectionMotion).toBe("neutral"));
  await act(async () => animations.get(feed())?.resolve());
  expect(feed().dataset.selectionMotion).toBeUndefined();
  fireEvent.keyDown(a, { key: "ArrowDown" });
  await waitFor(() => expect(b.getAttribute("aria-current")).toBe("true"));
  expect(
    b.closest("li")?.style.getPropertyValue("--inbox-selection-offset"),
  ).toBe("-60px");
  const slidingRow = b.closest("li");
  if (!slidingRow) throw Error("Missing animated inbox row");
  await act(async () =>
    animations.get(slidingRow)?.reject(new DOMException("", "AbortError")),
  );
  expect(slidingRow.hasAttribute("data-selection-slide")).toBe(false);
  expect(slidingRow.style.getPropertyValue("--inbox-selection-offset")).toBe(
    "",
  );
  expect(feed().dataset.selectionMotion).toBeUndefined();
  await waitFor(() =>
    expect(
      account.readThreadPage.mock.calls.some(
        ([request]) => request.rootId === second.id,
      ),
    ).toBe(true),
  );
  fireEvent.keyDown(b, { key: "ArrowUp" });
  await waitFor(() => expect(a.getAttribute("aria-current")).toBe("true"));
  await act(async () => pending.resolve());
  await within(feed()).findByText(`Reply to ${first.id}`);
  expect(feed().dataset.selectionMotion).toBeUndefined();
  expect(document.activeElement).toBe(a);

  fireEvent.keyDown(a, { key: "ArrowDown" });
  await waitFor(() => expect(feed().dataset.selectionMotion).toBe("down"));
  expect(document.activeElement).toBe(b);
  const secondFeed = feed();
  fireEvent.click(b);
  expect(feed()).toBe(secondFeed);
  fireEvent.keyDown(b, { key: "ArrowUp" });
  await waitFor(() => expect(a.getAttribute("aria-current")).toBe("true"));
  expect(
    a.closest("li")?.style.getPropertyValue("--inbox-selection-offset"),
  ).toBe("60px");
  await within(feed()).findByText(`Reply to ${first.id}`);
  expect(feed().dataset.selectionMotion).toBeUndefined();
});

testThreadReadRecovery((direct, queuedRecovery) => {
  const account = mount(true, true, { queuedRecovery });
  const source = unreadInbox(account, direct);
  return { account, initial: { ...inboxItem(source), following: true } };
}, handleEscape);

test("shows the cold root and returns to retained replies while the inbox revalidates", async () => {
  const { account, deliver } = liveWorkspace();
  const first = inboxRow(account);
  const second = {
    ...first,
    id: "y".repeat(26),
    channelId: general,
    message: "Second inbox discussion",
  };
  const fixture = (
    await account.readFollowedThreads({ teamId: team.id, unread: false })
  ).items[0];
  account.readFollowedThreads.mockClear();
  account.readFollowedThreads.mockResolvedValue({
    items: [first, second].map((post) => ({
      ...fixture,
      id: post.id,
      post,
      unreadReplies: 0,
    })),
    nextBefore: null,
  });
  const access = deferred<void>();
  const warm = deferred<void>();
  const revoked = deferred<void>();
  const newest = deferred<void>();
  const byId = new Map([
    [first.id, first],
    [second.id, second],
  ]);
  const destination = await account.readPostDestination(first.id);
  if (!destination.team) throw Error("Expected a team channel");
  account.readPostDestination.mockClear();
  let selectFirst = 0;
  account.readPostDestination.mockImplementation(async (id) => {
    if (id === first.id) {
      selectFirst++;
      if (selectFirst === 1) await access.promise;
      if (selectFirst === 2) await warm.promise;
      if (selectFirst === 3) {
        await revoked.promise;
        throw new ResponseError(new Response(null, { status: 403 }), "Revoked");
      }
    }
    const post = byId.get(id);
    if (!post) throw Error("Unknown fixture destination");
    return {
      ...destination,
      postId: id,
      channel: { ...destination.channel, id: post.channelId },
    };
  });
  account.readPostAnchor.mockImplementation(async (id) => {
    const post = byId.get(id);
    if (!post) throw Error("Unknown fixture post");
    return { postId: id, channelId: post.channelId, rootId: null, post };
  });
  const originalA = {
    ...reply,
    id: "k".repeat(26),
    rootId: first.id,
    channelId: design,
    message: "Original cached answer",
    userId: foreign,
  };
  const deletedA = {
    ...originalA,
    id: "j".repeat(26),
    message: "Reply awaiting deletion",
    createAt: originalA.createAt - 1,
    updateAt: originalA.updateAt - 1,
  };
  const unobservedA = {
    ...deletedA,
    id: "i".repeat(26),
    message: "Reply outside the partial update",
    createAt: deletedA.createAt - 1,
    updateAt: deletedA.updateAt - 1,
  };
  const archivedA = {
    ...deletedA,
    id: "v".repeat(26),
    message: "Archived while in General",
  };
  const freshA = {
    ...originalA,
    id: "l".repeat(26),
    message: "Late additional answer",
    createAt: 222,
    updateAt: 222,
  };
  account.readThreadPage.mockImplementation(async (query) => {
    const post = byId.get(query.rootId);
    if (!post) throw Error("Unknown fixture root");
    if (query.cursor && query.rootId === first.id) await newest.promise;
    const replies =
      query.rootId === first.id
        ? query.cursor
          ? [editedA, freshA]
          : [originalA, deletedA, unobservedA, archivedA]
        : [
            {
              ...originalA,
              id: "q".repeat(26),
              rootId: second.id,
              channelId: general,
              message: "Answer from second discussion",
            },
          ];
    return {
      kind: "page",
      root: { ...post, rootId: "", messageSource: undefined },
      replies,
      next:
        query.cursor && query.rootId === first.id
          ? { id: freshA.id, createAt: freshA.createAt }
          : null,
    };
  });
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  const select = async (pattern: RegExp) => {
    await userEvent.click(await screen.findByRole("button", { name: pattern }));
    return within(await screen.findByRole("complementary", { name: "Thread" }));
  };
  let pane = await select(/Review this build/);
  expect(await pane.findByText(/Review/)).toBeTruthy();
  const loading = await pane.findByText("Loading messages…");
  expect(loading.getAttribute("role")).toBe("status");
  expect(loading.closest(".reading-pane-loading")).toBeTruthy();
  expect(account.readThreadPage).not.toHaveBeenCalled();
  await act(async () => access.resolve());
  await pane.findByText("Original cached answer");
  const editor = await pane.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  fireEvent.change(editor, { target: { value: "Keep this thread draft" } });
  await waitFor(() => expect(account.saveDraft).toHaveBeenCalled());
  expect(pane.getByText(archivedA.message)).toBeTruthy();
  pane = await select(/Second inbox discussion/);
  await pane.findByText("Answer from second discussion");
  act(() =>
    account.notifyChannelHistoryChanged(
      design,
      undefined,
      [],
      undefined,
      undefined,
      [{ kind: "body", postId: archivedA.id }],
    ),
  );
  const editedA = {
    ...originalA,
    updateAt: originalA.updateAt + 1,
    message: "Confirmed edit while parked",
  };
  act(() =>
    account.notifyChannelHistoryChanged(design, undefined, [
      channelPostChange(design, editedA.id, editedA),
      channelPostChange(design, deletedA.id, { ...deletedA, deleteAt: 221 }),
    ]),
  );
  act(() =>
    account.notifyChannelHistoryChanged(design, undefined, [
      channelPostChange(design, originalA.id, originalA),
      channelPostChange(design, deletedA.id, deletedA),
    ]),
  );

  pane = await select(/Review this build/);
  const originalLine = await pane.findByText("Confirmed edit while parked");
  expect(pane.queryByText("Original cached answer")).toBeNull();
  expect(pane.queryByText("Reply awaiting deletion")).toBeNull();
  expect(pane.queryByText(archivedA.message)).toBeNull();
  expect(pane.getByText("Reply outside the partial update")).toBeTruthy();
  expect(pane.queryByText("Loading messages…")).toBeNull();
  expect(account.readThreadPage).toHaveBeenCalledTimes(2);
  await act(async () => warm.resolve());
  await waitFor(() => expect(account.readThreadPage).toHaveBeenCalledTimes(3));
  expect(account.readThreadPage.mock.lastCall?.[0]).toMatchObject({
    direction: "down",
    cursor: { id: unobservedA.id, createAt: unobservedA.createAt },
  });
  await pane.findByText("Updating…", {}, { timeout: 1800 });
  const viewport = pane.getByRole("region", { name: "Replies" });
  Object.defineProperties(viewport, {
    clientHeight: { value: 160 },
    scrollHeight: { value: 700 },
  });
  // The retained viewport started at its end. jsdom reports no extent at mount.
  viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight;
  await act(async () => newest.resolve());
  const newer = (await pane.findByText("Late additional answer")).closest(
    "article",
  );
  expect(pane.queryByRole("separator", { name: "Unread replies" })).toBeNull();
  vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 390, 160),
  );
  const reading = originalLine.closest("article");
  if (!reading) throw Error("Missing retained reading row");
  vi.spyOn(reading, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 100 - viewport.scrollTop, 390, 70),
  );
  viewport.scrollTop = 42;
  fireEvent.scroll(viewport);
  await deliver({
    ...liveReply,
    channelId: design,
    rootId: first.id,
    postId: freshA.id,
  });
  expect(viewport.querySelector('[data-thread-edge="down"]')).toBeTruthy();
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  const divider = pane.getByRole("separator", { name: "Unread replies" });
  expect(divider.closest("[data-live-unread]")?.nextElementSibling).toBe(newer);
  expect(viewport.scrollTop).toBe(42);
  expect(account.readThreadPage).toHaveBeenCalledTimes(3);
  expect(originalLine.isConnected).toBe(true);
  expect(pane.queryByText("Updating…")).toBeNull();
  expect(
    (
      await pane.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Reply in thread…",
      })
    ).value,
  ).toBe("Keep this thread draft");
  pane = await select(/Second inbox discussion/);
  await pane.findByText("Answer from second discussion");
  pane = await select(/Review this build/);
  await pane.findByText("Late additional answer");
  await userEvent.click(
    await pane.findByRole("textbox", { name: "Reply in thread…" }),
  );
  await act(async () => revoked.resolve());
  await pane.findByText("You don’t have access to this discussion");
  expect(pane.queryByText("Confirmed edit while parked")).toBeNull();
  expect(pane.queryByText("Reply outside the partial update")).toBeNull();
  expect(pane.queryByText("Late additional answer")).toBeNull();
  expect(pane.queryByRole("textbox")).toBeNull();
  expect(document.activeElement).toBe(
    pane.getByRole("heading", { name: "Thread" }),
  );
  expect(
    account.readThreadPage.mock.calls.filter(
      ([query]) => query.rootId === first.id,
    ),
  ).toHaveLength(2);
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
});

test("a replacement RID for the same owner reads disk and discards the old visit’s late reply", async () => {
  const account = mount(true);
  const source = unreadInbox(account);
  const prior = {
    ...reply,
    id: "z".repeat(26),
    message: "Only on the closed RID",
    rootId: source.id,
    channelId: design,
    userId: foreign,
    createAt: 204,
    updateAt: 204,
  };
  const newest = {
    ...prior,
    id: "y".repeat(26),
    message: "Only on the new RID",
    createAt: 206,
    updateAt: 206,
  };
  const delayed = deferred<void>();
  const freshRead = deferred<void>();
  let revisiting = false;
  let replacement = false;
  let oldSignal: AbortSignal | undefined;
  account.readThreadPage.mockImplementation(async (query, signal) => {
    const answer = replacement ? newest : prior;
    if (replacement) await freshRead.promise;
    else if (revisiting) {
      oldSignal = signal;
      await delayed.promise;
    }
    return {
      kind: "page",
      root: { ...source, rootId: "", messageSource: undefined },
      replies: query.direction === "down" ? [answer] : [],
      next: null,
    };
  });
  const list = async () =>
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  const open = async () => {
    fireEvent.click(
      await screen.findByRole("button", { name: /Review this build/ }),
    );
    return within(await screen.findByRole("complementary", { name: "Thread" }));
  };
  await list();
  let pane = await open();
  await pane.findByText("Only on the closed RID");
  handleEscape();
  revisiting = true;
  pane = await open();
  await pane.findByText("Only on the closed RID");
  await waitFor(() => expect(oldSignal).toBeDefined());
  replacement = true;
  account.replaceRid(2);
  expect(oldSignal?.aborted).toBe(true);
  await list();
  pane = await open();
  await pane.findByText("Only on the closed RID");
  expect(pane.queryByText("Loading messages…")).toBeNull();
  await act(async () => delayed.resolve());
  expect(pane.queryByText("Only on the new RID")).toBeNull();
  await act(async () => freshRead.resolve());
  await pane.findByText("Only on the new RID");
});

test("an automatic mark that failed before dispatch can be retried from the pane", async () => {
  const account = mount(true);
  const source = unreadInbox(account);
  const sent = vi.fn();
  account.markFollowedThreadRead.mockRejectedValueOnce(
    new TypeError("Offline before dispatch"),
  );
  account.markFollowedThreadRead.mockImplementation(
    async (_team, _root, lastViewedAt = Date.now(), _signal, onSend) => {
      onSend?.();
      sent();
      return {
        id: source.id,
        lastViewedAt,
        unreadReplies: 0,
        unreadMentions: 0,
      };
    },
  );
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Review this build/ }),
  );
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const retry = await pane.findByRole("button", { name: "Try again" });
  expect(sent).not.toHaveBeenCalled();
  retry.focus();
  await userEvent.keyboard("{Enter}");
  await waitFor(() => expect(retry.isConnected).toBe(false));
  expect(document.activeElement).toBe(
    pane.getByRole("heading", { name: "Thread" }),
  );
  expect(sent).toHaveBeenCalledOnce();
  expect(account.readFollowedThreadState).not.toHaveBeenCalled();
  expect(pane.getByRole("separator", { name: "Unread replies" })).toBeTruthy();
});

test("switching accounts while a check is pending discards its observation and refresh", async () => {
  const coordination = createThreadReadCoordination();
  const old = mount(true, true, { coordination });
  const source = unreadInbox(old);
  old.markFollowedThreadRead.mockImplementation(
    async (_team, _root, _time, _signal, onSend) => {
      onSend?.();
      throw new TypeError("Lost confirmation");
    },
  );
  const result =
    deferred<Awaited<ReturnType<Connection["readFollowedThreadState"]>>>();
  old.readFollowedThreadState.mockReturnValueOnce(result.promise);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Review this build/ }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Check read status" }),
  );
  await screen.findByText("Checking read status…");
  const counts = old.readFollowedThreadTotals.mock.calls.length;
  const signal = old.readFollowedThreadState.mock.lastCall?.[1];
  act(old.closeConnection);
  old.unmount();
  const next = mount(true, true, { coordination, viewer: "v".repeat(26) });
  unreadInbox(next);
  await act(async () =>
    result.resolve({
      id: source.id,
      lastViewedAt: 220,
      unreadReplies: 0,
      unreadMentions: 0,
      following: true,
    }),
  );
  await screen.findByText(root.message);
  expect(signal?.aborted).toBe(true);
  expect(old.readFollowedThreadTotals).toHaveBeenCalledTimes(counts);
  expect(old.markFollowedThreadRead).toHaveBeenCalledOnce();
  expect(next.readFollowedThreadState).not.toHaveBeenCalled();
  expect(next.markFollowedThreadRead).not.toHaveBeenCalled();
  expect(screen.queryByText(/Checked: the thread/)).toBeNull();
});

test.each([false, true])(
  "opens a followed thread with its own channel permissions and preserves both drafts (direct conversation %s)",
  async (direct) => {
    const visibility = vi.spyOn(document, "visibilityState", "get");
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const connection = mount(true, true, { directDesign: direct });
    const channelDraft = await screen.findByRole<HTMLTextAreaElement>(
      "textbox",
      { name: "Message #General…" },
    );
    fireEvent.change(channelDraft, {
      target: { value: "Original channel draft" },
    });
    const source = inboxRow(connection, direct);
    const finishOpening = deferred<void>();
    const openThreadReplyWindow = threadReplies.openThreadReplyWindow;
    vi.spyOn(threadReplies, "openThreadReplyWindow").mockImplementation(
      (...args) => {
        const reader = openThreadReplyWindow(...args);
        if (reader.rootId !== source.id) return reader;
        return {
          ...reader,
          async open(...args) {
            await reader.open(...args);
            await finishOpening.promise;
          },
        };
      },
    );
    const fresh = {
      ...reply,
      channelId: design,
      userId: foreign,
      rootId: source.id,
      message: "Fresh reply",
      createAt: 202,
      updateAt: 202,
    };
    connection.readThreadPage.mockImplementation(async ({ direction }) => ({
      kind: "page",
      root: { ...source, rootId: "", messageSource: undefined },
      replies: direction === "down" ? [fresh] : [],
      next: null,
    }));
    let confirm!: () => void;
    connection.markFollowedThreadRead.mockImplementation(
      (_team, _root, ts = Date.now()) =>
        new Promise((resolve) => {
          confirm = () =>
            resolve({
              id: source.id,
              lastViewedAt: ts,
              unreadReplies: 0,
              unreadMentions: 0,
            });
        }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Threads/ }));
    const unread = await screen.findByRole("tab", { name: /Unread/ });
    fireEvent.click(unread);
    expect(unread.textContent).toBe("Unread1");
    const row = await screen.findByRole("button", {
      name: /Review this build/,
    });
    row.focus();
    fireEvent.click(row);
    const pane = await screen.findByRole("complementary", { name: "Thread" });
    expect(
      await within(pane).findByRole("separator", { name: "Unread replies" }),
    ).toBeTruthy();
    expect(within(pane).getByText("Fresh reply")).toBeTruthy();
    expect(
      connection.readThreadPage.mock.calls.map(([q]) => [
        q.direction,
        q.fromCreateAt,
      ]),
    ).toEqual([
      ["up", 201],
      ["down", 200],
    ]);
    expect(connection.markFollowedThreadRead).not.toHaveBeenCalled();
    visibility.mockReturnValue("hidden");
    await act(async () => finishOpening.resolve());
    expect(connection.markFollowedThreadRead).not.toHaveBeenCalled();
    focused.mockReturnValue(false);
    visibility.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    expect(connection.markFollowedThreadRead).not.toHaveBeenCalled();
    focused.mockReturnValue(true);
    fireEvent(window, new Event("focus"));
    await waitFor(() =>
      expect(connection.markFollowedThreadRead).toHaveBeenCalledOnce(),
    );
    expect(row.textContent).not.toContain("1 new reply");
    expect(row.hasAttribute("data-unread")).toBe(false);
    expect(unread.textContent).toBe("Unread");
    fireEvent.click(
      within(pane).getByRole("button", { name: "Discussion actions" }),
    );
    const actions = await screen.findByRole("dialog", {
      name: "Discussion actions",
    });
    expect(
      within(actions).getByRole("button", { name: "Mark as unread" }),
    ).toBeTruthy();
    fireEvent.click(within(actions).getByRole("button", { name: "Close" }));
    const draft = await within(pane).findByRole<HTMLTextAreaElement>(
      "textbox",
      {
        name: "Reply in thread…",
      },
    );
    fireEvent.change(draft, { target: { value: "Design reply draft" } });
    await waitFor(() =>
      expect(
        connection.saveDraft.mock.calls.some(
          ([saved]) =>
            saved.channelId === design &&
            saved.rootId === source.id &&
            saved.message === "Design reply draft",
        ),
      ).toBe(true),
    );
    await act(async () => confirm());
    await waitFor(() => expect(row.textContent).not.toContain("1 new reply"));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(connection.markFollowedThreadRead).toHaveBeenCalledOnce();
    expect(
      within(pane).getByRole("separator", { name: "Unread replies" }),
    ).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByRole("complementary", { name: "Thread" }),
      ).toBeNull(),
    );
    expect(
      screen.queryByRole("button", { name: /Review this build/ }),
    ).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(unread));
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    expect(screen.getByRole("textbox", { name: "Message #General…" })).toBe(
      channelDraft,
    );
    expect(channelDraft.value).toBe("Original channel draft");
  },
);

test("hides global threads when collapsed threads are disabled and never reads their counters", async () => {
  const connection = mount(false);
  await screen.findAllByRole("button", { name: /Open thread/ });
  expect(screen.queryByRole("button", { name: /^Threads/ })).toBeNull();
  expect(connection.readFollowedThreadTotals).not.toHaveBeenCalled();
});

test("removes a revoked root from both thread lists while keeping Back available", async () => {
  const connection = mount(true);
  inboxRow(connection);
  connection.readPostDestination.mockRejectedValue(
    new ResponseError(new Response(null, { status: 404 })),
  );
  fireEvent.click(await screen.findByRole("button", { name: /Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Review this build/ }),
  );
  expect(
    await screen.findByText("This discussion is no longer available."),
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: /Review this build/ }),
  ).toBeNull();
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() =>
    expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull(),
  );
  fireEvent.click(screen.getByRole("tab", { name: /Unread/ }));
  await screen.findByText("No available discussions on this page.");
  expect(connection.readPostAnchor).not.toHaveBeenCalled();
  expect(connection.markFollowedThreadRead).not.toHaveBeenCalled();
});

test("waits for both sides of the unread window and clears the cached excerpt on a denied reply page", async () => {
  const connection = mount(true);
  const source = inboxRow(connection);
  let reject!: (error: Error) => void;
  connection.readThreadPage.mockImplementation(async ({ direction }) =>
    direction === "up"
      ? {
          kind: "page",
          root: { ...source, rootId: "", messageSource: undefined },
          replies: [],
          next: null,
        }
      : await new Promise((_resolve, fail) => {
          reject = fail;
        }),
  );
  fireEvent.click(await screen.findByRole("button", { name: /Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Review this build/ }),
  );
  await waitFor(() =>
    expect(connection.readThreadPage).toHaveBeenCalledTimes(2),
  );
  expect(connection.markFollowedThreadRead).not.toHaveBeenCalled();
  await act(async () =>
    reject(new ResponseError(new Response(null, { status: 403 }))),
  );
  await screen.findByText("This discussion is no longer available.");
  expect(
    screen.queryByRole("button", { name: /Review this build/ }),
  ).toBeNull();
  expect(connection.markFollowedThreadRead).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("textbox", { name: "Reply in thread…" }),
  ).toBeNull();
});

test("withdraws the open preview when a newer tab reports a null root", async () => {
  const connection = mount(true);
  const source = inboxRow(connection);
  connection.readFollowedThreads.mockImplementation(async ({ unread }) => ({
    items: [
      {
        id: source.id,
        post: unread ? null : source,
        participantIds: [],
        replyCount: 1,
        lastReplyAt: 220,
        lastViewedAt: 220,
        unreadReplies: 0,
        unreadMentions: 0,
        isUrgent: false,
      },
    ],
    nextBefore: null,
  }));
  connection.readThreadPage.mockResolvedValue({
    kind: "page",
    root: { ...source, rootId: "", messageSource: undefined },
    replies: [],
    next: null,
  });
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  const row = await screen.findByRole("button", { name: /Review this build/ });
  fireEvent.click(row);
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  await within(pane).findByRole("textbox", { name: "Reply in thread…" });
  fireEvent.click(screen.getByRole("tab", { name: /Unread/ }));
  await screen.findByText("No available discussions on this page.");
  expect(
    screen.queryByRole("button", { name: /Review this build/ }),
  ).toBeNull();
  expect(within(pane).queryByRole("article")).toBeNull();
  expect(
    within(pane).queryByRole("textbox", { name: "Reply in thread…" }),
  ).toBeNull();
});

test("one inbox controller serves repeated entry and revisits to both ready tabs", async () => {
  const connection = mount(true);
  inboxRow(connection);
  const trigger = await screen.findByRole("button", { name: /^Threads/ });
  fireEvent.click(trigger);
  await screen.findByRole("button", { name: /Review this build/ });
  fireEvent.click(trigger);
  const tabs = screen.getAllByRole("tab");
  expect(tabs).toHaveLength(2);
  for (const tab of [tabs[1], tabs[0], tabs[1]]) {
    fireEvent.click(tab);
    await screen.findByRole("button", { name: /Review this build/ });
  }
  expect(
    connection.readFollowedThreads.mock.calls.map(([q]) => q.unread),
  ).toEqual([false, true]);
  expect(connection.readFollowedThreadTotals).toHaveBeenCalledTimes(1);
  expect(connection.readPostAnchor).not.toHaveBeenCalled();
  expect(connection.readThreadPage).not.toHaveBeenCalled();
});

test.each([0, 1])(
  "keeps confirmed mention counts across a failed refresh (urgent %i)",
  async (urgent) => {
    const { account, teamRead } = liveWorkspace();
    const counts = {
      total: 4,
      totalUnreadThreads: 2,
      totalUnreadMentions: 3,
      totalUnreadUrgentMentions: urgent,
    };
    const retry = deferred<typeof counts>();
    account.readFollowedThreadTotals
      .mockResolvedValueOnce(counts)
      .mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 503 })),
      )
      .mockReturnValueOnce(retry.promise);
    const name =
      "Threads, unread discussions: 2, mentions: 3" +
      (urgent ? ", urgent: 1" : "");
    const trigger = await screen.findByRole("button", { name });
    const badge = trigger.querySelector(".workspace-count");
    expect(badge?.textContent).toBe(urgent ? "!3" : "3");
    fireEvent.click(trigger);
    await screen.findByText("No followed threads yet.");
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    expect(account.readFollowedThreadTotals).toHaveBeenCalledTimes(1);
    fireEvent.click(trigger);
    await teamRead();
    const button = await screen.findByRole("button", {
      name: "Retry loading counts",
    });
    expect(
      screen.getByText(
        "Counts could not be updated. The server rejected the request.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name })).toBe(trigger);
    button.focus();
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() =>
      expect(account.readFollowedThreadTotals).toHaveBeenCalledTimes(3),
    );
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(trigger.contains(badge)).toBe(true);
    await act(async () =>
      retry.resolve({
        ...counts,
        totalUnreadMentions: 0,
        totalUnreadUrgentMentions: 0,
      }),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("tab", { name: "Followed threads" }),
      ),
    );
    expect(trigger.querySelector(".workspace-count")).toBeNull();
    expect(trigger.querySelector(".workspace-unread")).toBeTruthy();
    account.readFollowedThreadTotals.mockResolvedValueOnce({
      ...counts,
      totalUnreadThreads: 0,
      totalUnreadMentions: 0,
      totalUnreadUrgentMentions: 0,
    });
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    await teamRead();
    fireEvent.click(trigger);
    await waitFor(() =>
      expect(trigger.getAttribute("aria-label")).toBe("Threads"),
    );
    expect(trigger.querySelector(".workspace-unread")).toBeNull();
  },
);

test("a late anchor cannot reopen an editor after another tab has revoked its root", async () => {
  const account = mount(true);
  const source = inboxRow(account);
  const anchor = deferred<Awaited<ReturnType<Connection["readPostAnchor"]>>>();
  account.readPostAnchor.mockReturnValueOnce(anchor.promise);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Review this build/ }),
  );
  await waitFor(() => expect(account.readPostAnchor).toHaveBeenCalledTimes(1));
  account.readFollowedThreads.mockResolvedValueOnce({
    items: [
      {
        id: source.id,
        post: null,
        participantIds: [],
        replyCount: 1,
        lastReplyAt: 250,
        lastViewedAt: 0,
        unreadReplies: 1,
        unreadMentions: 0,
        isUrgent: false,
      },
    ],
    nextBefore: null,
  });
  fireEvent.click(screen.getByRole("tab", { name: /Unread/ }));
  await screen.findByText("This discussion is no longer available.");
  await act(async () =>
    anchor.resolve({
      postId: source.id,
      channelId: design,
      post: source,
      rootId: null,
    }),
  );
  expect(
    screen.queryByRole("textbox", { name: "Reply in thread…" }),
  ).toBeNull();
  expect(account.readThreadPage).not.toHaveBeenCalled();
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
});

test.each([
  {
    page: "later on the same day",
    empty: false,
    otherDay: false,
    together: false,
  },
  {
    page: "later on the next day",
    empty: false,
    otherDay: true,
    together: false,
  },
  { page: "first nonempty", empty: true, otherDay: false, together: false },
  {
    page: "both accepted before paint",
    empty: false,
    otherDay: true,
    together: true,
  },
])(
  "an unread thread animates only the first visible replies ($page page)",
  async ({ empty, otherDay, together }) => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1180);
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(prefers-reduced-motion: no-preference)",
    }));
    const finished = deferred<void>();
    Object.defineProperty(HTMLElement.prototype, "getAnimations", {
      configurable: true,
      value: () => [
        { animationName: "thread-replies-enter", finished: finished.promise },
      ],
    });
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLElement.prototype, "getAnimations");
    });
    const connection = mount(true);
    const source = inboxRow(connection);
    const older = {
      ...reply,
      channelId: design,
      rootId: source.id,
      createAt: 199,
      updateAt: 199,
      message: "First confirmed page",
    };
    const newer = {
      ...older,
      id: "y".repeat(26),
      createAt: otherDay ? 86_400_202 : 202,
      updateAt: otherDay ? 86_400_202 : 202,
      message: "Second confirmed page",
    };
    const second = deferred<void>();
    connection.readThreadPage.mockImplementation(async ({ direction }) => {
      if (together || direction === "down") await second.promise;
      return {
        kind: "page",
        root: { ...source, rootId: "", messageSource: undefined },
        replies: direction === "up" ? (empty ? [] : [older]) : [newer],
        next: null,
      };
    });
    const seen: string[] = [];
    const play = threadSelectionMotion.playThreadSelectionMotion;
    vi.spyOn(
      threadSelectionMotion,
      "playThreadSelectionMotion",
    ).mockImplementation((node, motion) => {
      if (motion.kind === "replies") seen.push(node.textContent ?? "");
      return play(node, motion);
    });
    fireEvent.click(await screen.findByRole("button", { name: /Threads/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Review this build/ }),
    );
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    let first: HTMLElement | null = null;
    if (empty || together) {
      await waitFor(() =>
        expect(connection.readThreadPage).toHaveBeenCalledTimes(2),
      );
      expect(seen).toEqual([]);
    } else {
      first = (await pane.findByText(older.message)).closest(".thread-reply");
      expect(first?.hasAttribute("data-selection-enter")).toBe(true);
      expect(pane.queryByText(newer.message)).toBeNull();
      expect(seen).toEqual([expect.stringContaining(older.message)]);
    }
    await act(async () => second.resolve());
    const late = (await pane.findByText(newer.message)).closest(
      ".thread-reply",
    );
    if (together)
      first = (await pane.findByText(older.message)).closest(".thread-reply");
    expect(late?.hasAttribute("data-selection-enter")).toBe(empty);
    if (first) {
      expect(first.hasAttribute("data-selection-enter")).toBe(true);
      expect(
        late?.closest(".timeline-day-group") ===
          first.closest(".timeline-day-group"),
      ).toBe(!otherDay);
    }
    expect(seen).toEqual([
      expect.stringContaining(empty ? newer.message : older.message),
    ]);
    if (together) expect(seen[0]).toContain(newer.message);
    await act(async () => finished.resolve());
    expect((first ?? late)?.hasAttribute("data-selection-enter")).toBe(false);
  },
);

test("a followed thread loaded behind the search dialog stays unread until the reader returns", async () => {
  const connection = mount(true);
  const source = inboxRow(connection);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  connection.readThreadPage.mockImplementation(async ({ direction }) => {
    if (direction === "down") await pending;
    return {
      kind: "page",
      root: { ...source, rootId: "", messageSource: undefined },
      replies:
        direction === "down"
          ? [
              {
                ...reply,
                channelId: design,
                userId: foreign,
                rootId: source.id,
                message: "Reply behind search",
                createAt: 202,
                updateAt: 202,
              },
            ]
          : [],
      next: null,
    };
  });
  connection.markFollowedThreadRead.mockImplementation(
    async (_team, id, ts = Date.now()) => ({
      id,
      lastViewedAt: ts,
      unreadReplies: 0,
      unreadMentions: 0,
    }),
  );
  fireEvent.click(await screen.findByRole("button", { name: /Threads/ }));
  const opener = await screen.findByRole("button", {
    name: /Review this build/,
  });
  opener.focus();
  fireEvent.click(opener);
  await waitFor(() =>
    expect(connection.readThreadPage).toHaveBeenCalledTimes(2),
  );
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  const search = await screen.findByRole("dialog");
  await within(search).findByRole("combobox");
  await act(async () => {
    release();
  });
  await screen.findByText("Reply behind search");
  expect(connection.markFollowedThreadRead).not.toHaveBeenCalled();
  handleEscape();
  await waitFor(() => {
    expect(search.isConnected).toBe(false);
    expect(connection.markFollowedThreadRead).toHaveBeenCalledTimes(1);
  });
});

test("disabling collapsed threads while a root is opening retires the inbox and preserves flat thread navigation", async () => {
  const account = mount(true);
  const source = inboxRow(account);
  const anchor = deferred<Awaited<ReturnType<Connection["readPostAnchor"]>>>();
  account.readPostAnchor.mockReturnValueOnce(anchor.promise);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Review this build/ }),
  );
  await waitFor(() => expect(account.readPostAnchor).toHaveBeenCalledTimes(1));
  account.disableThreads();
  await act(async () =>
    anchor.resolve({
      postId: source.id,
      channelId: design,
      post: source,
      rootId: null,
    }),
  );
  expect(screen.queryByRole("tab", { name: "Followed threads" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Threads/ })).toBeNull();
  expect(account.readThreadPage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  fireEvent.click(
    (await screen.findAllByRole("button", { name: /Open thread/ }))[0],
  );
  await screen.findByRole("complementary", { name: "Thread" });
  expect(account.readFollowedThreadTotals).toHaveBeenCalledTimes(1);
});

test("a rejected view keeps its unread row and retries the same discussion when the window regains focus", async () => {
  const account = mount(true);
  unreadInbox(account);
  account.markFollowedThreadRead
    .mockRejectedValueOnce(Error("request failed"))
    .mockImplementationOnce(async (_team, id, lastViewedAt = Date.now()) => ({
      id,
      lastViewedAt,
      unreadMentions: 0,
      unreadReplies: 0,
    }));
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  const row = await screen.findByRole("button", { name: /Review this build/ });
  row.focus();
  fireEvent.click(row);
  await screen.findByText("Couldn’t mark this discussion as read.");
  expect(row.getAttribute("data-unread")).toBe("true");
  expect(account.readFollowedThreadTotals).toHaveBeenCalledTimes(1);
  fireEvent.focus(window);
  await waitFor(() => expect(row.hasAttribute("data-unread")).toBe(false));
  expect(account.markFollowedThreadRead).toHaveBeenCalledTimes(2);
  expect(account.readFollowedThreadTotals).toHaveBeenCalledTimes(2);
});

test.each([
  ["accepted", true],
  ["accepted", false],
  ["refused", false],
] as const)(
  "a sent reply rereads follow only on confirmation (%s, server follow %s)",
  async (outcome, followsAfterReply) => {
    const connection = mount(true);
    const delivery = deferred<
      | { kind: "accepted"; post: typeof reply; matched: boolean }
      | {
          kind: "refused";
          refusal: { status: number; code: string; message: null };
        }
    >();
    connection.submitDraft.mockResolvedValue({
      kind: "sending",
      draft: { message: "", revision: "sent", clearedBySubmission: true },
      completion: delivery.promise,
    });
    connection.readThreadPage
      .mockResolvedValueOnce({
        ...page,
        root: { ...root, isFollowing: false },
      })
      .mockResolvedValueOnce({
        ...page,
        root: { ...root, isFollowing: followsAfterReply },
      });
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    await pane.findByRole("button", { name: "Follow thread", pressed: false });
    const draft = await pane.findByRole("textbox", {
      name: "Reply in thread…",
    });
    fireEvent.change(draft, { target: { value: "My own answer" } });
    fireEvent.click(pane.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(connection.submitDraft).toHaveBeenCalledOnce());
    expect(connection.readThreadPage).toHaveBeenCalledTimes(1);
    await act(async () => {
      delivery.resolve(
        outcome === "accepted"
          ? { kind: "accepted", post: reply, matched: true }
          : {
              kind: "refused",
              refusal: { status: 403, code: "send.denied", message: null },
            },
      );
    });
    expect(connection.setThreadFollowing).not.toHaveBeenCalled();
    expect(connection.readThreadPage).toHaveBeenCalledTimes(
      outcome === "accepted" ? 2 : 1,
    );
    if (outcome === "accepted")
      expect(connection.readThreadPage).toHaveBeenLastCalledWith(
        {
          channelId: general,
          rootId: root.id,
          collapsedThreads: true,
          direction: "down",
          perPage: 1,
        },
        expect.any(AbortSignal),
      );
    expect(
      pane.getByRole("button", {
        name: "Follow thread",
        pressed: followsAfterReply,
      }),
    ).toBeTruthy();
  },
);

test("the thread header keeps its channel and action while subscription is checked", async () => {
  const account = mount(true);
  const loading = deferred<typeof page>();
  account.readThreadPage
    .mockReturnValueOnce(loading.promise)
    .mockResolvedValueOnce({ ...page, root: { ...root, isFollowing: true } });
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const panel = await screen.findByRole("complementary", { name: "Thread" });
  const pane = within(panel);
  const heading = pane.getByRole("heading", { name: "Thread" });
  const checkLabel = "Check subscription";
  const follow = await pane.findByRole("button", { name: "Follow thread" });
  const channel = document.getElementById(
    heading.getAttribute("aria-describedby") ?? "",
  );
  expect(channel).toBeTruthy();
  expect(follow.getAttribute("aria-busy")).toBe("true");
  expect(follow.hasAttribute("aria-pressed")).toBe(false);
  expect(pane.queryByText("The subscription status is unknown.")).toBeNull();
  expect(pane.queryByRole("button", { name: checkLabel })).toBeNull();

  await act(async () => loading.resolve(page));
  const check = await pane.findByRole("button", { name: checkLabel });
  expect(check).toBe(follow);
  expect(heading.parentElement?.nextElementSibling).toBe(channel);
  const feedback = await pane.findByText("The subscription status is unknown.");
  expect(feedback.getAttribute("role")).toBe("status");
  expect(check.getAttribute("aria-describedby")).toBe(feedback.id);
  check.focus();
  await userEvent.keyboard("{Escape}");
  expect(feedback.getAttribute("data-dismissed")).toBe("true");
  expect(document.activeElement).toBe(check);
  await userEvent.keyboard("{Enter}");
  expect(
    await pane.findByRole("button", { name: "Follow thread", pressed: true }),
  ).toBe(follow);
  expect(heading.parentElement?.nextElementSibling).toBe(channel);
  expect(pane.queryByText("The subscription status is unknown.")).toBeNull();
});

test("a readable direct conversation can follow a root with no replies", async () => {
  const connection = mount(true, true, {
    direct: "D",
    writable: false,
    second: true,
  });
  connection.readThreadPage
    .mockResolvedValueOnce({
      ...page,
      root: { ...secondRoot, isFollowing: false },
      replies: [],
    })
    .mockResolvedValueOnce({
      ...page,
      root: { ...secondRoot, isFollowing: true },
      replies: [],
    });
  const opener = await rowActions(secondRoot.message);
  async function open() {
    fireEvent.click(opener);
    const menu = await savingMenu();
    fireEvent.click(menu.getByRole("button", { name: "Open thread" }));
    return within(await screen.findByRole("complementary", { name: "Thread" }));
  }
  let pane = await open();
  expect(await pane.findByText("No replies yet.")).toBeTruthy();
  expect(pane.queryByRole("textbox")).toBeNull();
  const button = await pane.findByRole("button", {
    name: "Follow thread",
    pressed: false,
  });
  button.focus();
  await userEvent.keyboard("{Enter}");
  expect(
    await pane.findByRole("button", { name: "Follow thread", pressed: true }),
  ).toBe(button);
  expect(document.activeElement).toBe(button);
  expect(connection.setThreadFollowing).toHaveBeenCalledExactlyOnceWith(
    team.id,
    { id: secondRoot.id, rootId: null },
    true,
    expect.any(AbortSignal),
  );
  fireEvent.click(pane.getByRole("button", { name: "Close thread" }));
  pane = await open();
  expect(
    await pane.findByRole("button", { name: "Follow thread", pressed: true }),
  ).toBeTruthy();
  expect(connection.setThreadFollowing).toHaveBeenCalledOnce();
});

test.each(["list_team_channels", "join_public_channels"])(
  "the catalogue alone does not grant writes or public discovery with %s",
  async (permission) => {
    const account = mount(true, true, { directoryPermissions: [permission] });
    await screen.findByText(root.message);
    fireEvent.click(screen.getByRole("button", { name: /^Team menu,/ }));
    fireEvent.click(screen.getByRole("button", { name: "Channel directory" }));
    await screen.findByRole("searchbox", { name: "Find a channel" });
    expect(screen.queryByRole("tab", { name: "Available" })).toBeNull();
    expect(account.readChannelDirectoryPage).not.toHaveBeenCalled();
    expect(account.searchChannelDirectory).not.toHaveBeenCalled();
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
  },
);

test("switching thread mode cannot expose channel history after a known refusal", async () => {
  const account = mount(true);
  const refresh =
    deferred<Awaited<ReturnType<Connection["refreshChannelHistory"]>>>();
  account.refreshChannelHistory
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    )
    .mockReturnValueOnce(refresh.promise);
  await screen.findByRole("heading", {
    name: "This content is no longer available to your account.",
  });
  account.readChannelWindow.mockClear();
  account.disableThreads();
  await waitFor(() =>
    expect(account.refreshChannelHistory).toHaveBeenCalledTimes(2),
  );
  expect(account.refreshChannelHistory.mock.lastCall?.[0]).toMatchObject({
    collapsedThreads: false,
  });
  expect(account.readChannelWindow).not.toHaveBeenCalled();
  expect(screen.queryByText(root.message)).toBeNull();
  await act(async () => refresh.resolve({ kind: "applied" }));
  await screen.findByText(root.message);
  expect(account.readChannelWindow.mock.lastCall?.[0]).toMatchObject({
    collapsedThreads: false,
  });
});

test("a second warm return keeps the confirmed timeline while refresh is still pending", async () => {
  const account = mount(true);
  const retaining =
    deferred<Awaited<ReturnType<Connection["refreshChannelHistory"]>>>();
  const local =
    deferred<Awaited<ReturnType<Connection["readChannelWindow"]>>>();
  const firstFrame = async () => {
    await screen.findByText(root.message);
    const pane = screen.getByRole("region", { name: "Channel messages" });
    Object.defineProperty(pane, "clientHeight", { value: 120 });
  };
  const pick = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));

  await firstFrame();
  await waitFor(() =>
    expect(account.readChannelWindow).toHaveBeenCalledTimes(2),
  );
  const read = account.readChannelWindow.getMockImplementation();
  if (!read) throw Error("The initial history reader is required.");
  pick("Design");
  await screen.findByRole("heading", { name: "Design" });
  await waitFor(() =>
    expect(account.readChannelWindow).toHaveBeenCalledTimes(4),
  );
  account.refreshChannelHistory.mockImplementation(({ channelId }) =>
    channelId === general
      ? retaining.promise
      : Promise.resolve({ kind: "applied" }),
  );
  account.readChannelWindow.mockImplementation((input) =>
    input.channelId === general ? local.promise : read(input),
  );
  pick("General");
  await firstFrame();
  pick("Design");
  await screen.findByRole("heading", { name: "Design" });
  pick("General");
  await screen.findByRole("heading", { name: "General" });
  expect(screen.getByText(root.message)).toBeTruthy();
  expect(
    account.readChannelWindow.mock.calls.filter(
      ([input]) => input.channelId === general,
    ),
  ).toHaveLength(4);
  expect(
    account.refreshChannelHistory.mock.calls.filter(
      ([input]) => input.channelId === general,
    ),
  ).toHaveLength(3);
});

test.each([
  "directory",
  "sidebar",
  "other channel",
  "team picker Back before acknowledgement",
  "search Back before acknowledgement",
  ...(isAndroid ? ["drawer search Back before acknowledgement"] : []),
])(
  "a delayed local selection preserves newer navigation and focus from %s",
  async (source) => {
    const account = mount(true);
    await screen.findByText(root.message);
    await waitFor(() =>
      expect(account.readChannelWindow).toHaveBeenCalledTimes(2),
    );
    const pane = screen.getByRole("region", { name: "Channel messages" });
    Object.defineProperty(pane, "clientHeight", { value: 120 });
    const draft = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #General…",
    });
    const panes = draft.closest(".channels-panes");
    if (!panes) throw Error("Missing workspace panes");
    const text = "Draft stays with the current channel";
    fireEvent.change(draft, { target: { value: text } });
    const switchingChannel = source !== "directory" && source !== "sidebar";
    const backFirst = source.endsWith("before acknowledgement");
    const search = source.includes("search");
    const searchFromConversation = source.startsWith("search");
    if (switchingChannel) {
      fireEvent.click(screen.getByRole("button", { name: "Design" }));
      await screen.findByRole("heading", { name: "Design" });
      await waitFor(() =>
        expect(account.readChannelWindow).toHaveBeenCalledTimes(4),
      );
    }
    const navigate = () =>
      fireEvent.click(screen.getByRole("button", { name: "Channels" }));
    navigate();
    const selected = deferred<boolean>();
    account.selectSidebarChannel.mockReturnValueOnce(selected.promise);
    const readCount = account.readChannelWindow.mock.calls.length;
    if (source === "directory") {
      fireEvent.click(screen.getByRole("button", { name: /^Team menu,/ }));
      fireEvent.click(
        screen.getByRole("button", { name: "Channel directory" }),
      );
      await screen.findByRole("heading", { name: "Directory" });
      fireEvent.click(
        screen.getByRole("button", { name: "General, Public channel" }),
      );
    } else fireEvent.click(screen.getByRole("button", { name: "General" }));
    await waitFor(() =>
      expect(account.selectSidebarChannel).toHaveBeenLastCalledWith(
        team.id,
        general,
      ),
    );
    if (
      searchFromConversation &&
      panes.getAttribute("data-page") === "navigation"
    ) {
      // Start the newer search from the conversation while the selection is pending.
      fireEvent.keyDown(window, { key: "Escape" });
    }
    if (!search && panes.getAttribute("data-page") === "conversation")
      navigate();
    const opener = screen.getByRole("button", {
      name: search ? "Search" : /^Team menu,/,
    });
    const dialog = {
      name: search ? "Search messages" : "Teams and servers",
    };
    fireEvent.click(opener);
    if (!search)
      fireEvent.click(
        screen.getByRole("button", { name: "Teams and servers" }),
      );
    await screen.findByRole("dialog", dialog);
    async function back() {
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() =>
        expect(screen.queryByRole("dialog", dialog)).toBeNull(),
      );
      if (!search) {
        expect(document.activeElement).toBe(
          screen.getByRole("button", { name: "Teams and servers" }),
        );
        fireEvent.keyDown(window, { key: "Escape" });
      }
      expect(document.activeElement).toBe(opener);
    }
    if (backFirst) await back();
    await act(async () => selected.resolve(true));
    expect(panes.getAttribute("data-page")).toBe(
      searchFromConversation ? "conversation" : "navigation",
    );
    if (!backFirst) await back();
    expect(document.activeElement).toBe(opener);
    if (!switchingChannel) {
      expect(draft.isConnected).toBe(true);
      expect(draft.value).toBe(text);
      expect(pane.isConnected).toBe(true);
      expect(account.readChannelWindow).toHaveBeenCalledTimes(readCount);
    }
  },
);

test.each([{ rid: 2 }, { teamId: "n".repeat(26) }])(
  "a new directory scope starts fresh and ignores an old pending answer (%o)",
  async (scope) => {
    const account = mount(true, true, {
      directoryPermissions: ["list_team_channels", "join_public_channels"],
    });
    const old =
      deferred<Awaited<ReturnType<Connection["readChannelDirectoryPage"]>>>();
    account.readChannelDirectoryPage.mockImplementationOnce(() => old.promise);
    await screen.findByText(root.message);
    const trigger = screen.getByRole("button", { name: /^Team menu,/ });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "Channel directory" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Available" }));
    await waitFor(() =>
      expect(account.readChannelDirectoryPage).toHaveBeenCalledTimes(1),
    );
    account.setDirectoryScope(scope);
    await waitFor(() =>
      expect(
        screen
          .getByRole("tab", { name: "My channels" })
          .getAttribute("aria-selected"),
      ).toBe("true"),
    );
    expect(account.readChannelDirectoryPage.mock.calls[0][1]?.aborted).toBe(
      true,
    );
    fireEvent.click(await screen.findByRole("tab", { name: "Available" }));
    await screen.findByText("No available channels");
    expect(account.readChannelDirectoryPage.mock.lastCall?.[0].teamId).toBe(
      scope.teamId ?? team.id,
    );
    await act(async () =>
      old.resolve({
        hasMore: false,
        items: [
          {
            id: "a".repeat(26),
            kind: "O",
            name: "former",
            displayName: "Former scope",
            purpose: "",
            deleteAt: 0,
          },
        ],
      }),
    );
    expect(screen.queryByText("Former scope")).toBeNull();
    expect(screen.getByText("No available channels")).toBeTruthy();
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
  },
);
