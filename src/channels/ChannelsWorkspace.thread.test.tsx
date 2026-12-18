import {
  androidBack,
  type Connection,
  type DraftFileOwner,
  deferred,
  handleEscape,
  inboxRow,
  mount,
  rowActions,
  savingMenu,
  unreadInbox,
} from "./workspace-thread-mount.test-utils.tsx";

// Import the workspace fixture first so its native mocks are installed before Tauri loads.

import { onBackButtonPress } from "@tauri-apps/api/app";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, onTestFinished, test, vi } from "vitest";
import {
  Configuration,
  FetchError,
  type Reaction,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import * as buildPlatform from "../build-platform";
import { isAndroid, isMobile, usesMacOSOverlay } from "../build-platform.ts";
import { measureFeedbackSafeArea } from "../controls/feedback-notice.test-utils.ts";
import { observeTextTooltips } from "../controls/text-tooltip.ts";
import * as clipboardPolicy from "../device/clipboard-policy.ts";
import type { PendingPost } from "../mattermost/account-delivery.ts";
import { accountEventConnections } from "../mattermost/account-event-connections.ts";
import * as historySync from "../mattermost/account-history-sync.ts";
import { accountPresence } from "../mattermost/account-presence.ts";
import { accountProfilesFor } from "../mattermost/account-profile-observations.ts";
import type { RecentEmoji } from "../mattermost/account-recent-emoji.ts";
import type { ChannelPostChange } from "../mattermost/channel-post-event.ts";
import { channelPostChange } from "../mattermost/channel-post-records.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { createEditorTyping } from "../mattermost/editor-typing.ts";
import type {
  LocalChannelWindow,
  LocalPost,
} from "../mattermost/local-history.ts";
import * as accountRest from "../mattermost/native-rest.ts";
import * as navigationData from "../mattermost/navigation-data.ts";
import { outgoingRowState } from "../mattermost/outgoing-row-state.ts";
import { patchOwnProfileFields } from "../mattermost/own-profile-fields.ts";
import { ConfirmedPostHistoryError } from "../mattermost/published-post-mutation.ts";
import { bindAccountDirectoryReads } from "../mattermost/sidebar-read-queue.ts";
import { findStandardEmoji } from "../mattermost/standard-emoji.ts";
import {
  channelReadReceipt,
  personalReadReceipts,
  projectTeamSidebar,
  type TeamSidebar,
} from "../mattermost/team-sidebar.ts";
import { createThreadReadCoordination } from "../mattermost/thread-read-coordination.ts";
import { workspaceServerPolicy } from "../mattermost/workspace-preferences.ts";
import * as updateClient from "../updates/client";
import { compactScreenMotion } from "./android-screen-motion.test-utils.ts";
import * as privateSystem from "./PrivateSystemMessages.tsx";
import * as standardEmojiLookup from "./standard-emoji-lookup.ts";
import {
  deliveredReply,
  holdDeliveredReply,
} from "./thread-history.test-utils.ts";
import * as threadInbox from "./thread-inbox.ts";
import { testThreadReadRecovery } from "./thread-read-recovery.test-utils.ts";
import * as threadReplies from "./thread-reply-window.ts";
import * as threadSelectionMotion from "./thread-selection-motion.ts";
import * as scrollRange from "./timeline-scroll-range.ts";
import {
  observeTimelineOffset,
  setTimelineScrollTop,
} from "./timeline-viewport.ts";
import type {
  NotificationReadingAddress,
  OpenEventTarget,
} from "./use-account-post-observer.ts";
import * as channelHistoryReader from "./use-channel-timeline.ts";
import * as workspaceSearch from "./use-workspace-search.tsx";
import {
  fixtureClipboard,
  observePageMarkers,
  watchEditSizes,
  workspaceCommandModifier,
} from "./workspace-dom.test-utils.ts";
import {
  checkClosedThreadReply,
  checkOutsideMention,
  mentionedPerson,
  secondPerson,
  startPrivateCommand,
} from "./workspace-private-reply.test-utils.ts";
import {
  checkSeenArrival,
  design,
  foreign,
  general,
  inboxItem,
  liveReply,
  liveRoot,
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
  userId,
  visitReadThread,
} from "./workspace-thread.test-utils.ts";

function mockPointerHit(hit: () => Element) {
  const descriptor = Object.getOwnPropertyDescriptor(
    document,
    "elementFromPoint",
  );
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: hit,
  });
  onTestFinished(() => {
    if (descriptor)
      Object.defineProperty(document, "elementFromPoint", descriptor);
    else Reflect.deleteProperty(document, "elementFromPoint");
  });
}

test("updates an addressed reply in place and opens a new window for a different reply", async () => {
  const account = mount(true);
  await screen.findByText(root.message);
  const earlier = {
    ...reply,
    id: "a".repeat(26),
    createAt: 180,
    message: "Earlier reply",
  };
  const later = {
    ...reply,
    id: "b".repeat(26),
    createAt: 220,
    message: "Later reply",
  };
  const open = vi.spyOn(threadReplies, "openThreadReplyWindow");
  account.readThreadPage.mockImplementation(async ({ direction }) => ({
    ...page,
    replies: direction === "up" ? [earlier] : [later],
  }));
  function address(post: typeof reply, requestId: number) {
    account.setPosition({
      request: {
        kind: "focus",
        requestId,
        rid: account.rid,
        teamId: team.id,
        post: { ...post, messageSource: null },
      },
      membership: "",
    });
  }
  address(reply, 1);
  const thread = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const before = await thread.findByText(earlier.message);
  const after = await thread.findByText(later.message);
  expect(open).toHaveBeenCalledTimes(1);
  account.readThreadPage.mockClear();

  await act(async () => account.deliverReaction(reply.id, [], "41"));
  await act(async () =>
    account.deliverReaction(
      reply.id,
      [fixtureReaction(reply.id, "wave", foreign)],
      "42",
    ),
  );
  expect(open).toHaveBeenCalledTimes(1);
  expect(account.readThreadPage).not.toHaveBeenCalled();
  expect(thread.getByRole("img", { name: /^Reaction wave, 1/ })).toBeTruthy();
  expect(thread.getByText(earlier.message)).toBe(before);
  expect(thread.getByText(later.message)).toBe(after);

  address(later, 2);
  await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
  expect(open.mock.lastCall?.[2]).toMatchObject({ id: later.id });
});

test.each([
  "root",
  "reply",
  "opening root",
  "opening reply",
  "opening denied reply",
  "opening historical reply",
  "opening thread cutoff",
  "opening restored cutoff",
  "opening saved restored cutoff",
  "opening denied restored cutoff",
  "opening deleted root cutoff",
  "mounted deleted root cutoff",
  "hidden reply",
] as const)(
  "jumping to latest keeps the linked thread and observes a committed %s removal",
  async (removed) => {
    let reachEarlier: (() => void) | undefined;
    if (
      removed === "opening saved restored cutoff" ||
      removed === "opening denied restored cutoff"
    ) {
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          constructor(private callback: IntersectionObserverCallback) {}
          observe(target: Element) {
            if (target.getAttribute("data-thread-edge") === "up")
              reachEarlier = () =>
                this.callback(
                  [
                    {
                      target,
                      isIntersecting: true,
                    } as IntersectionObserverEntry,
                  ],
                  this as unknown as IntersectionObserver,
                );
          }
          unobserve() {}
          disconnect() {}
        },
      );
    }
    const account = mount(true, true, { rootAuthor: foreign });
    const linked = { ...reply, userId: foreign };
    account.readThreadPage.mockResolvedValue({
      ...page,
      root: { ...root, userId: foreign },
      replies: [linked],
    });
    await screen.findByText(root.message);
    const oldRoot = {
      ...root,
      userId: foreign,
      rootId: null,
      messageSource: null,
    };
    const last = {
      ...oldRoot,
      id: "z".repeat(26),
      message: "Latest channel message",
      createAt: root.createAt + 10000,
    };
    account.readChannelWindow.mockImplementation(async (query) => ({
      posts: query.kind === "latest" ? [last] : [oldRoot],
      older: { kind: "end" },
      newer:
        query.kind === "latest"
          ? { kind: "end" }
          : { kind: "more", postId: last.id },
      firstInaccessiblePostTime: 0,
    }));
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    const opening = deferred<void>();
    if (removed.startsWith("opening")) {
      const read = account.readThreadWindow.getMockImplementation();
      if (!read) throw Error("Missing saved thread");
      account.readThreadWindow.mockImplementationOnce(async (...args) => {
        const result = await read(...args);
        await opening.promise;
        if (removed === "opening denied restored cutoff")
          return { kind: "unavailable", reason: "root" };
        if (removed === "opening saved restored cutoff")
          return {
            kind: "ready",
            root: oldRoot,
            replies: [{ ...linked, messageSource: null }],
            up: { kind: "end" },
            down: { kind: "end" },
          };
        return removed === "opening denied reply"
          ? { kind: "unavailable", reason: "reply" }
          : result;
      });
    }
    account.setPosition({
      request: {
        kind: "focus",
        requestId: 1,
        rid: account.rid,
        teamId: team.id,
        post: { ...linked, messageSource: null },
      },
      membership: "",
    });
    const thread = await screen.findByRole("complementary", { name: "Thread" });
    const addressed = removed.startsWith("opening")
      ? undefined
      : await within(thread).findByText(reply.message);
    if (!addressed)
      await waitFor(() => expect(account.readThreadWindow).toHaveBeenCalled());
    account.readChannelWindow.mockClear();
    fireEvent.click(
      screen.getByRole("button", { name: "Jump to latest message" }),
    );
    await screen.findByText(last.message);
    if (addressed)
      expect(within(thread).getByText(reply.message)).toBe(addressed);
    expect(screen.getByRole("complementary", { name: "Thread" })).toBe(thread);
    expect(account.readChannelWindow.mock.calls.map(([q]) => q.kind)).toEqual([
      "latest",
    ]);
    const channelPane = screen.getByRole("region", {
      name: "Channel messages",
    });
    Object.defineProperty(channelPane, "clientHeight", {
      configurable: true,
      value: removed === "hidden reply" ? 0 : 300,
    });
    if (removed.endsWith("cutoff")) {
      if (removed === "mounted deleted root cutoff") {
        const input = within(thread).getByRole<HTMLTextAreaElement>("textbox", {
          name: "Reply in thread…",
        });
        fireEvent.change(input, {
          target: { value: "Unsent before the cutoff" },
        });
        expect(input.value).toBe("Unsent before the cutoff");
      }
      await act(async () =>
        account.notifyChannelHistoryChanged(
          general,
          undefined,
          [],
          undefined,
          undefined,
          [{ kind: "cutoff", rootId: root.id, time: root.createAt }],
        ),
      );
      if (removed.endsWith("deleted root cutoff")) {
        account.readThreadWindow.mockResolvedValue({
          kind: "unavailable",
          reason: "root",
        });
        await act(async () =>
          account.notifyChannelHistoryChanged(general, undefined, [
            { kind: "remove", channelId: general, id: root.id },
          ]),
        );
        await act(async () => opening.resolve());
        expect(screen.getByText(last.message)).toBeTruthy();
        expect(await within(thread).findByRole("alert")).toBeTruthy();
        expect(within(thread).queryByText("Message deleted")).toBeNull();
        expect(within(thread).queryByRole("textbox")).toBeNull();
        expect(
          within(thread).queryByText("Unsent before the cutoff"),
        ).toBeNull();
        return;
      }
      if (removed.endsWith("restored cutoff")) {
        const savedReply = { ...linked, messageSource: null };
        const olderReply = {
          ...savedReply,
          id: "v".repeat(26),
          createAt: savedReply.createAt - 1,
          message: "Older saved reply",
        };
        if (removed !== "opening restored cutoff") {
          account.readThreadWindow.mockImplementation(async ({ position }) => ({
            kind: "ready",
            root: oldRoot,
            replies: position.kind === "before" ? [olderReply] : [savedReply],
            up:
              position.kind === "before"
                ? { kind: "end" }
                : {
                    kind: "local",
                    cursor: {
                      id: savedReply.id,
                      createAt: savedReply.createAt,
                    },
                  },
            down: { kind: "end" },
          }));
          account.readThreadPage.mockRejectedValue(new Error("Offline"));
          vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
        }
        await act(async () =>
          account.notifyChannelHistoryChanged(general, undefined, [
            { ...oldRoot, kind: "save" },
            { ...linked, kind: "save", messageSource: null },
          ]),
        );
        await act(async () => opening.resolve());
        expect(screen.getByText(last.message)).toBeTruthy();
        expect(await within(thread).findByText(reply.message)).toBeTruthy();
        if (removed !== "opening restored cutoff") {
          expect(within(thread).queryByText(root.message)).toBeNull();
          await waitFor(() => expect(reachEarlier).toBeDefined());
          await act(async () => reachEarlier?.());
          expect(
            await within(thread).findByText(olderReply.message),
          ).toBeTruthy();
          expect(
            account.readThreadWindow.mock.calls.some(
              ([q]) => q.position.kind === "before",
            ),
          ).toBe(true);
        }
        expect(within(thread).getByText(root.message)).toBeTruthy();
        return;
      }
      await act(async () => opening.resolve());
      expect(screen.getByText(last.message)).toBeTruthy();
      expect(within(thread).queryByText(root.message)).toBeNull();
      expect(within(thread).queryByText(reply.message)).toBeNull();
      return;
    }
    const neighbor = {
      ...linked,
      id: "n".repeat(26),
      createAt: linked.createAt + 1,
      message: "Saved historical neighbor",
      messageSource: null,
    };
    if (removed === "opening historical reply") {
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      account.readThreadPage.mockRejectedValue(new Error("Offline"));
      account.readThreadWindow.mockImplementation(async ({ position }) => {
        if (
          position.kind === "aroundCursor" &&
          position.cursor.id === linked.id &&
          position.cursor.createAt === linked.createAt
        )
          return {
            kind: "ready",
            root: oldRoot,
            replies: [neighbor],
            up: { kind: "end" },
            down: { kind: "end" },
          };
        return { kind: "missing" };
      });
    }
    await act(async () =>
      account.notifyChannelHistoryChanged(general, undefined, [
        {
          kind: "remove",
          channelId: general,
          id: removed.endsWith("reply") ? reply.id : root.id,
        },
      ]),
    );
    await act(async () => opening.resolve());
    expect(screen.getByText(last.message)).toBeTruthy();
    expect(screen.getByRole("complementary", { name: "Thread" })).toBe(thread);
    expect(within(thread).queryByText(reply.message)).toBeNull();
    if (removed === "opening historical reply") {
      expect(await within(thread).findByText(neighbor.message)).toBeTruthy();
      expect(
        account.readThreadWindow.mock.calls.some(
          ([q]) => q.position.kind === "latest",
        ),
      ).toBe(false);
    }
    if (removed.endsWith("root")) {
      expect(await within(thread).findByText("Message deleted")).toBeTruthy();
      expect(within(thread).queryByText(root.message)).toBeNull();
    } else expect(within(thread).getByText(root.message)).toBeTruthy();
  },
);

test.each(["before", "at"] as const)(
  "a cutoff %s the saved root governs a draft when the first reply page is pending",
  async (boundary) => {
    const account = mount(true, true, { rootAuthor: foreign });
    await screen.findByText(root.message);
    const parent = {
      ...root,
      userId: foreign,
      rootId: null,
      messageSource: null,
    };
    const last = {
      ...parent,
      id: "z".repeat(26),
      createAt: parent.createAt + 10000,
      message: "Current channel tail",
    };
    account.readChannelWindow.mockImplementation(async ({ kind }) => ({
      posts: kind === "latest" ? [last] : [parent],
      older: { kind: "end" },
      newer:
        kind === "latest" ? { kind: "end" } : { kind: "more", postId: last.id },
      firstInaccessiblePostTime: 0,
    }));
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    account.readSavedPost.mockResolvedValue(parent);
    account.readThreadWindow.mockResolvedValue({ kind: "missing" });
    account.readThreadPage.mockReturnValue(new Promise(() => {}));
    account.setPosition({
      request: {
        kind: "focus",
        requestId: 1,
        rid: account.rid,
        teamId: team.id,
        post: { ...reply, userId: foreign, messageSource: null },
      },
      membership: "",
    });
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    await pane.findByText(parent.message);
    const editor = await pane.findByRole("textbox", {
      name: "Reply in thread…",
    });
    fireEvent.change(editor, { target: { value: "My unsent reply" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Jump to latest message" }),
    );
    await screen.findByText(last.message);
    await act(async () =>
      account.notifyChannelHistoryChanged(
        general,
        undefined,
        [],
        undefined,
        undefined,
        [
          {
            kind: "cutoff",
            rootId: parent.id,
            time: parent.createAt - (boundary === "before" ? 1 : 0),
          },
        ],
      ),
    );
    await act(async () =>
      account.notifyChannelHistoryChanged(general, undefined, [
        { kind: "remove", channelId: general, id: parent.id },
      ]),
    );
    if (boundary === "before") {
      const current = within(
        await screen.findByRole("complementary", { name: "Thread" }),
      );
      const field = await current.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Reply in thread…",
        description: "Message deleted",
      });
      expect(field.readOnly).toBe(true);
      expect(field.value).toBe("My unsent reply");
    } else {
      expect(await pane.findByRole("alert")).toBeTruthy();
      expect(pane.queryByRole("textbox")).toBeNull();
    }
  },
);

test("keeps the Saved reminder while the return bar moves to the thread", async () => {
  const account = mount(true);
  await screen.findByText(root.message);
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const read = account.readChannelWindow.getMockImplementation();
  if (!read) throw Error("The channel window fixture is missing");
  account.readChannelWindow.mockImplementation(async (query) => {
    if (query.kind === "around") await gate;
    return read(query);
  });
  const position = {
    request: {
      kind: "focus" as const,
      requestId: 1,
      rid: account.rid,
      teamId: team.id,
      post: { ...reply, messageSource: null },
    },
    membership: "",
  };
  account.setPosition({
    ...position,
    saved: {
      teamId: "z".repeat(26),
      teamName: "Summer",
      channelId: null,
      index: 0,
      scroll: 0,
      reading: null,
    },
  });
  const back = { name: "Back to saved messages in team “Summer”" };
  const initial = await screen.findByRole("button", back);
  expect(initial.closest(".channels-conversation")).not.toBeNull();
  fireEvent.keyDown(window, {
    code: "KeyG",
    metaKey: usesMacOSOverlay,
    ctrlKey: !usesMacOSOverlay,
  });
  const copy = /The list is in team “Summer”/;
  const reminder = await screen.findByText(copy);
  await act(async () => resume());
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  expect(within(thread).getByRole("button", back)).not.toBe(initial);
  expect(initial.isConnected).toBe(false);
  expect(screen.getByText(copy)).toBe(reminder);

  const panes = thread.closest(".channels-panes");
  const draft = thread.querySelector(".draft-wrap");
  if (!panes || !draft) throw Error("Missing thread composer");
  const suggestions = document.createElement("div");
  suggestions.className = "draft-command-popup";
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
    275,
  );
  vi.spyOn(suggestions, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 79, 390, 127),
  );
  vi.spyOn(draft, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 206, 390, 69),
  );
  panes.append(suggestions);
  const replyBox = within(thread).getByRole("textbox");
  replyBox.focus();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    fireEvent.keyDown(window, {
      code: "KeyG",
      metaKey: usesMacOSOverlay,
      ctrlKey: !usesMacOSOverlay,
    });
    measureFeedbackSafeArea(24);
    const deferredReminder = screen.getByText(copy);
    vi.spyOn(deferredReminder, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 140, 124),
    );
    await act(async () => fireEvent.scroll(draft));
    expect(
      document.documentElement.hasAttribute("data-feedback-obscured"),
    ).toBe(true);
    expect(document.activeElement).toBe(replyBox);
    await act(async () => vi.advanceTimersByTime(2700));
    expect(screen.getByText(copy)).toBe(deferredReminder);

    await act(async () => suggestions.remove());
    expect(
      document.documentElement.hasAttribute("data-feedback-obscured"),
    ).toBe(false);
    await act(async () => vi.advanceTimersByTime(2599));
    expect(screen.getByText(copy)).toBe(deferredReminder);
    await act(async () => vi.advanceTimersByTime(1));
    expect(screen.queryByText(copy)).toBeNull();
  } finally {
    suggestions.remove();
    vi.useRealTimers();
  }
  account.setPosition(position);
  expect(screen.queryByText(copy)).toBeNull();
});

test("choosing the current channel from the quick switcher closes its thread and keeps both drafts", async () => {
  mount(true);
  const main = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  fireEvent.change(main, { target: { value: "Channel draft" } });
  const thread = await screen.findByRole("button", {
    name: /Open thread, 1 reply/,
  });
  fireEvent.click(thread);
  const reply = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  fireEvent.change(reply, { target: { value: "Reply draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Find a channel" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Find a channel" }),
  );
  fireEvent.change(dialog.getByRole("combobox"), {
    target: { value: "General" },
  });
  fireEvent.click(await dialog.findByRole("option", { name: "General" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("textbox", { name: "Reply in thread…" }),
    ).toBeNull(),
  );
  expect(main.value).toBe("Channel draft");
  fireEvent.click(thread);
  expect(
    (
      await screen.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Reply in thread…",
      })
    ).value,
  ).toBe("Reply draft");
});

test("clicking an automatic reply in a flat direct conversation opens its root thread", async () => {
  const post = {
    ...reply,
    id: "y".repeat(26),
    type: "system_auto_responder",
    message: "Automatic reply",
    messageSource: null,
  };
  const connection = mount(false, true, {
    direct: "D",
    additionalPosts: [post],
  });
  fireEvent.click(await screen.findByText(post.message), { detail: 1 });
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  await within(thread).findByText(root.message);
  expect(
    connection.readThreadPage.mock.calls.some(
      ([query]) => query.rootId === root.id,
    ),
  ).toBe(true);
});

test("Back from a thread opened by its message body focuses the originating row", async () => {
  mount(true, true, { second: true });
  for (const message of [secondRoot.message, root.message]) {
    const body = await screen.findByText(message);
    const row = body.closest("article");
    expect(row).toBeTruthy();
    fireEvent.click(body, { detail: 1 });
    const pane = await screen.findByRole("complementary", { name: "Thread" });
    fireEvent.click(within(pane).getByRole("button", { name: "Close thread" }));
    expect(document.activeElement).toBe(row);
  }
});

test("channel and thread composers show typing only in the addressed editor", async () => {
  const lifetime = new AbortController();
  const typing = createEditorTyping(lifetime.signal);
  try {
    const bot = channelProfile({
      id: "z".repeat(26),
      username: "thread-only-bot",
      isBot: true,
    });
    const account = mount(true, true, { incomingTyping: typing.view });
    account.readThreadPage.mockResolvedValue({
      ...page,
      replies: [{ ...reply, userId: bot.id }],
    });
    account.readSavedProfiles.mockImplementation(async ({ ids }) => ({
      profiles: ids.includes(bot.id) ? { [bot.id]: bot } : {},
      usernames: {},
    }));
    await screen.findByRole("textbox", { name: "Message #General…" });
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const pane = await screen.findByRole("complementary", { name: "Thread" });
    await within(pane).findByRole("textbox");
    await within(pane).findByRole("button", { name: /thread-only-bot/i });
    act(() =>
      typing.apply(
        {
          kind: "typing",
          channelId: general,
          rootId: root.id,
          userId: bot.id,
          ageMs: 0,
        },
        "5000",
      ),
    );
    expect(await within(pane).findByText("is working…")).toBeTruthy();
    expect(screen.getAllByText("is working…")).toHaveLength(1);
    act(() => typing.clear());
    expect(screen.queryByText("is working…")).toBeNull();
  } finally {
    lifetime.abort();
  }
});

test("opens a root by its reply count and returns focus to the same message with its channel draft intact", async () => {
  const connection = mount(true);
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  fireEvent.change(draft, { target: { value: "Unsent channel draft" } });
  const open = await screen.findByRole("button", {
    name: /Open thread, 1 reply/,
  });
  open.focus();
  fireEvent.click(open);
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  expect(
    within(pane).getByRole("heading", {
      name: "Thread",
      description: "# General",
    }),
  ).toBeTruthy();
  expect(await within(pane).findByText(reply.message)).toBeTruthy();
  expect(within(pane).getByText(root.message)).toBeTruthy();
  expect(connection.readThreadPage.mock.calls.map(([query]) => query)).toEqual([
    {
      channelId: general,
      rootId: root.id,
      direction: "up",
      collapsedThreads: true,
      cursor: undefined,
    },
  ]);
  fireEvent.click(within(pane).getByRole("button", { name: "Close thread" }));
  expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
  expect(document.activeElement).toBe(open);
  expect(screen.getByRole("textbox", { name: "Message #General…" })).toBe(
    draft,
  );
  expect(draft.value).toBe("Unsent channel draft");
});

test("search results keep the underlying thread selected until the user returns to it", async () => {
  mount(true);
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  expect(await within(pane).findByText(reply.message)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByRole("combobox"), {
    target: { value: "fixture" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Search" }));
  const results = within(
    await screen.findByRole("complementary", { name: "Search results" }),
  );
  expect(await results.findByText("Found in search")).toBeTruthy();
  expect(within(pane).queryByRole("heading", { name: "Thread" })).toBeNull();
  expect(
    within(pane).getByRole("textbox", { name: "Reply in thread…" }),
  ).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  const close = screen.queryByRole("button", { name: "Close search" });
  if (close) fireEvent.click(close);
  const restored = await screen.findByRole("complementary", { name: "Thread" });
  expect(await within(restored).findByText(reply.message)).toBeTruthy();
});

test.each([false, true])(
  "search reports a failed draft clear to its original conversation (thread %s)",
  async (inThread) => {
    const personal = privateSystem.privateMessages();
    const account = mount(true, true, { privateReplies: personal });
    const save = account.saveDraft.getMockImplementation();
    expect.assert(save !== undefined);
    account.saveDraft.mockImplementation((change) =>
      change.message === ""
        ? Promise.reject("history_storage_unavailable")
        : save(change),
    );
    if (inThread)
      fireEvent.click(
        await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
      );
    const field = await screen.findByRole("textbox", {
      name: inThread ? "Reply in thread…" : "Message #General…",
    });
    fireEvent.change(field, { target: { value: "/search test" } });
    const composer = field.closest<HTMLElement>(".draft-box");
    expect.assert(composer !== null);
    fireEvent.click(
      within(composer).getByRole("button", {
        name: "Run command",
      }),
    );
    await waitFor(() =>
      expect(
        personal
          .read({ channelId: general, rootId: inThread ? root.id : undefined })
          .map((n) => n.text),
      ).toContain("Search opened. Couldn’t clear the saved draft."),
    );
  },
);
test.each(["/search", "/search fixture"])(
  "%s keeps its originating reply field and query through delayed draft preparation",
  async (command) => {
    const account = mount(true, true, { fileActions: {} });
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    const reply = await pane.findByRole("textbox", {
      name: "Reply in thread…",
    });
    const write = deferred<void>();
    const zone = deferred<string>();
    const save = account.saveDraft.getMockImplementation();
    expect.assert(save !== undefined);
    account.saveDraft.mockImplementationOnce(async (request) => {
      await write.promise;
      return save(request);
    });
    account.readSearchTimezone.mockReturnValueOnce(zone.promise);
    reply.focus();
    fireEvent.change(reply, { target: { value: command } });
    fireEvent.click(pane.getByRole("button", { name: "Run command" }));
    await waitFor(() =>
      expect(account.saveDraft).toHaveBeenCalledWith(
        expect.objectContaining({ message: command, rootId: root.id }),
      ),
    );
    const header = screen.getByRole("button", { name: "Search" });
    header.focus();
    if (command === "/search") {
      await act(async () => write.resolve());
      const editor = within(await screen.findByRole("dialog"));
      fireEvent.keyDown(editor.getByRole("combobox"), { key: "Escape" });
      expect(document.activeElement).toBe(reply);
      return;
    }
    fireEvent.click(header);
    const previous = within(await screen.findByRole("dialog"));
    fireEvent.click(previous.getByRole("button", { name: "Files" }));
    fireEvent.change(previous.getByRole("combobox"), {
      target: { value: "separate header draft" },
    });
    await act(async () => write.resolve());
    await waitFor(() =>
      expect(account.readSearchTimezone).toHaveBeenCalledOnce(),
    );
    const pending = within(screen.getByRole("dialog"));
    expect(pending.getByRole<HTMLInputElement>("combobox").value).toBe(
      "fixture",
    );
    expect(
      pending.getByRole<HTMLButtonElement>("button", {
        name: "Messages",
        pressed: true,
      }).disabled,
    ).toBe(true);
    await act(async () => zone.resolve("UTC"));
    await screen.findByText("Found in search");
    fireEvent.click(header);
    const restored = within(await screen.findByRole("dialog"));
    expect(restored.getByRole<HTMLInputElement>("combobox").value).toBe(
      "separate header draft",
    );
    expect(
      restored.getByRole("button", { name: "Files", pressed: true }),
    ).toBeTruthy();
  },
);

test("a search accepted from a reply clears only that draft while the results cover the thread feed", async () => {
  // Let React commit the results before the caller awaiting the search resumes.
  let finishSearch!: () => void;
  const accepted = new Promise<void>((resolve) => {
    finishSearch = resolve;
  });
  const useSearch = workspaceSearch.useWorkspaceSearch;
  const search = vi
    .spyOn(workspaceSearch, "useWorkspaceSearch")
    .mockImplementation((...args) => {
      const result = useSearch(...args);
      return {
        ...result,
        async fromCommand(...input) {
          const opened = await result.fromCommand(...input);
          await accepted;
          return opened;
        },
      };
    });
  try {
    const account = mount(true);
    const channel = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #General…",
    });
    fireEvent.change(channel, { target: { value: "Unsent in the channel" } });
    await waitFor(() =>
      expect(account.saveDraft).toHaveBeenCalledWith(
        expect.objectContaining({ message: "Unsent in the channel" }),
      ),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const pane = await screen.findByRole("complementary", { name: "Thread" });
    const replyBox = await within(pane).findByRole("textbox", {
      name: "Reply in thread…",
    });
    fireEvent.change(replyBox, { target: { value: "/search fixture" } });
    fireEvent.click(within(pane).getByRole("button", { name: "Run command" }));
    const results = await screen.findByRole("complementary", {
      name: "Search results",
    });
    expect(await within(results).findByText("Found in search")).toBeTruthy();
    expect(within(pane).queryByRole("heading", { name: "Thread" })).toBeNull();
    expect(
      within(pane).getByRole("textbox", { name: "Reply in thread…" }),
    ).toBeTruthy();
    await act(async () => {
      finishSearch();
    });
    fireEvent.click(screen.getByRole("button", { name: "Close search" }));
    const restored = await screen.findByRole("complementary", {
      name: "Thread",
    });
    expect(
      (
        await within(restored).findByRole<HTMLTextAreaElement>("textbox", {
          name: "Reply in thread…",
        })
      ).value,
    ).toBe("");
    expect(channel.value).toBe("Unsent in the channel");
    expect(account.submitDraft).not.toHaveBeenCalled();
  } finally {
    finishSearch();
    search.mockRestore();
  }
});

test("paging the last replies keeps the reading line at the bottom of a partial thread", async () => {
  const account = mount(false);
  const held = deferred<typeof page>();
  const extra = {
    ...reply,
    id: "k".repeat(26),
    createAt: reply.createAt + 1,
    message: "Newer page reply",
  };
  account.readThreadPage.mockImplementation(async ({ direction }) =>
    direction === "down" ? held.promise : { ...page, replies: [] },
  );
  const source = (await screen.findByText(reply.message)).closest("article");
  if (!source) throw Error("Missing flat channel reply");
  fireEvent.click(within(source).getByRole("button", { name: "Open thread" }));
  const panel = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const row = (await panel.findByText(reply.message)).closest("article");
  const feed = row?.closest<HTMLElement>(".thread-feed");
  if (!row || !feed) throw Error("Missing partial reply feed");
  await waitFor(() => expect(account.readThreadPage).toHaveBeenCalledTimes(2));
  let top = 0;
  Object.defineProperties(feed, {
    clientHeight: { value: 300 },
    scrollHeight: { get: () => (panel.queryByText(extra.message) ? 950 : 700) },
    scrollTop: {
      get: () => top,
      set: (n: number) => {
        top = Math.min(n, feed.scrollHeight - feed.clientHeight);
      },
    },
  });
  vi.spyOn(feed, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 390, 300),
  );
  vi.spyOn(row, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 420 - top, 390, 40),
  );
  fireEvent.wheel(feed, { deltaY: 400 });
  feed.scrollTop = 400;
  fireEvent.scroll(feed);
  expect(feed.hasAttribute("data-reading-end")).toBe(false);
  await act(async () => held.resolve({ ...page, replies: [extra] }));
  await panel.findByText(extra.message);
  expect(feed.hasAttribute("data-reading-end")).toBe(true);
  fireEvent(document, new Event("visibilitychange"));
  expect(top).toBe(400);
  expect(row.getBoundingClientRect().top).toBe(20);
});

test("opens a flat reply around its timestamp and ID, then discards both responses when the channel changes", async () => {
  const connection = mount(false);
  let resolve!: (result: typeof page) => void;
  const late = new Promise<typeof page>((done) => {
    resolve = done;
  });
  connection.readThreadPage.mockReturnValue(late);
  const row = (await screen.findByText(reply.message)).closest("article");
  if (!row) throw new Error("Missing reply in channel history");
  fireEvent.click(within(row).getByRole("button", { name: "Open thread" }));
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  expect(await within(pane).findByText(reply.message)).toBeTruthy();
  await waitFor(() =>
    expect(connection.readThreadPage).toHaveBeenCalledTimes(2),
  );
  expect(connection.readThreadPage.mock.calls.map(([query]) => query)).toEqual(
    ["up", "down"].map((direction) => ({
      direction,
      channelId: general,
      rootId: root.id,
      collapsedThreads: false,
      cursor: { id: reply.id, createAt: reply.createAt },
    })),
  );
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await screen.findByRole("heading", { name: "Design" });
  expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
  expect(
    connection.readThreadPage.mock.calls.every(([, signal]) => signal?.aborted),
  ).toBe(true);
  await act(async () => resolve(page));
  expect(screen.queryByText(root.message)).toBeNull();
  expect(screen.queryByText(reply.message)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  await screen.findByText(reply.message);
  expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
  expect(connection.readThreadPage).toHaveBeenCalledTimes(2);
});

test("removes both cached messages when the server denies access to the thread", async () => {
  const connection = mount(false);
  let reject!: (error: Error) => void;
  const pending = new Promise<typeof page>((_, fail) => {
    reject = fail;
  });
  connection.readThreadPage.mockReturnValue(pending);
  const row = (await screen.findByText(reply.message)).closest("article");
  if (!row) throw new Error("Missing reply in channel history");
  const open = within(row).getByRole("button", { name: "Open thread" });
  fireEvent.click(open);
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  expect(await within(pane).findByText(root.message)).toBeTruthy();
  expect(within(pane).getByText(reply.message)).toBeTruthy();
  expect(
    await within(pane).findByRole("textbox", { name: "Reply in thread…" }),
  ).toBeTruthy();
  await act(async () =>
    reject(new ResponseError(new Response(null, { status: 403 }))),
  );
  expect(within(pane).getByRole("alert").textContent).toMatch(
    /no longer available/i,
  );
  expect(within(pane).queryByText(root.message)).toBeNull();
  expect(within(pane).queryByText(reply.message)).toBeNull();
  expect(within(pane).queryByRole("textbox")).toBeNull();
  expect(
    within(pane).queryByRole("button", { name: /retry|again/i }),
  ).toBeNull();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
  expect(document.activeElement).toBe(open);
});

test("an offline thread preserves the saved root and leaves missing replies open", async () => {
  const connection = mount(true, false);
  const open = await screen.findByRole("button", {
    name: /Open thread, 1 reply/,
  });
  fireEvent.click(open);
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  expect(await within(pane).findByText(root.message)).toBeTruthy();
  expect(
    within(pane).getByText("Earlier replies haven’t been loaded."),
  ).toBeTruthy();
  expect(within(pane).queryByText("No replies yet.")).toBeNull();
  expect(connection.readThreadPage).not.toHaveBeenCalled();
  const draft = await within(pane).findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  expect(document.activeElement).not.toBe(draft);
  fireEvent.change(draft, { target: { value: "Keep while offline" } });
  fireEvent.keyDown(draft, { key: "Enter" });
  expect(
    within(pane).getByRole<HTMLButtonElement>("button", {
      name: "Send message",
    }).disabled,
  ).toBe(true);
  expect(draft.value).toBe("Keep while offline");
  expect(connection.submitDraft).not.toHaveBeenCalled();
  connection.setOnline(true);
  await within(pane).findByText(reply.message);
  expect(
    (await within(pane).findByRole<HTMLTextAreaElement>("textbox")).value,
  ).toBe("Keep while offline");
  expect(connection.submitDraft).not.toHaveBeenCalled();
});

test("withdrawn posting permission unmounts the thread editor and keeps its draft for restored access", async () => {
  const connection = mount(true);
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  const editor = await within(pane).findByRole("textbox");
  fireEvent.change(editor, {
    target: { value: "Keep through permission change" },
  });
  connection.readSavedTeamRoles.mockResolvedValue({
    systemRoles: "",
    definitions: [{ name: "writer", permissions: [] }],
  });
  connection.setOnline(false);
  await within(pane).findByText("This channel is read-only.");
  expect(within(pane).queryByRole("textbox")).toBeNull();
  connection.readSavedTeamRoles.mockResolvedValue({
    systemRoles: "",
    definitions: [{ name: "writer", permissions: ["create_post"] }],
  });
  connection.setOnline(true);
  const restored =
    await within(pane).findByRole<HTMLTextAreaElement>("textbox");
  expect(restored.value).toBe("Keep through permission change");
  expect(connection.submitDraft).not.toHaveBeenCalled();
});

test.each(["system_join_channel", "system_gm_to_channel"])(
  "a system event shares the inline profile control and keeps its time in the sentence (%s)",
  async (type) => {
    const profile = channelProfile({ id: userId, username: "reader" });
    const account = mount(true, true, {
      additionalProfiles: [profile],
      contents: { message: "Hello @reader" },
      additionalPosts: [
        {
          ...root,
          id: "e".repeat(26),
          rootId: null,
          messageSource: null,
          createAt: 300,
          type,
          userId: type === "system_join_channel" ? userId : "v".repeat(26),
          channelEvent:
            type === "system_gm_to_channel"
              ? { kind: "conversion", memberIds: [userId] }
              : {
                  kind: "member",
                  memberId: userId,
                  memberName: "reader",
                  actorName: "reader",
                },
        },
      ],
    });
    const message = await screen.findByText("Hello");
    const mention = within(message).getByRole("button", { name: "@reader" });
    const event = await screen.findByRole("article", { name: "System event" });
    const person = within(event).getByRole("button", { name: "@reader" });
    expect(person.className).toBe(mention.className);
    expect(person.dataset.self).toBe(mention.dataset.self);
    expect(person.dataset.self).toBeDefined();
    expect(person.closest(".system-event__text")?.querySelector("time")).toBe(
      event.querySelector("time"),
    );
    account.refreshVisiblePerson.mockResolvedValue(profile);
    fireEvent.click(person);
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("@reader")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await vi.waitFor(() => expect(document.activeElement).toBe(person));
  },
);

test.each(["first receives a reply", "second disappears"] as const)(
  "a focused join pair updates when the %s",
  async (change) => {
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
    const people = ["amy", "bob", "cam"].map((username, index) =>
      channelProfile({ id: String(index + 1).repeat(26), username }),
    );
    const [first, second, third]: LocalPost[] = people.map(
      (profile, index) => ({
        ...root,
        id: String(index + 4).repeat(26),
        rootId: null,
        userId: profile.id,
        createAt: 300 + index,
        type: "system_join_channel",
        messageSource: null,
        channelEvent: {
          kind: "member",
          memberId: profile.id,
          memberName: profile.username,
          actorName: profile.username,
        },
        threadSummary: { replyCount: 0, lastReplyAt: 0, participantIds: null },
      }),
    );
    const account = mount(true, true, {
      additionalProfiles: people,
      additionalPosts: [second, first],
    });
    const button = await screen.findByRole("button", { name: "@bob" });
    expect(button.closest("article")?.dataset.postId).toBe(first.id);
    await act(async () => button.focus());
    async function refresh(posts: LocalPost[]) {
      account.readChannelWindow.mockResolvedValue({
        posts,
        older: { kind: "end" },
        newer: { kind: "end" },
        firstInaccessiblePostTime: 0,
      });
      await act(async () => account.notifyChannelHistoryChanged(general));
    }
    if (change === "second disappears") {
      await refresh([first]);
      await vi.waitFor(() => expect(button.isConnected).toBe(false));
      expect(document.activeElement).toBe(
        screen.getByRole("article", { name: "System event" }),
      );
      await refresh([third, first]);
      const cam = await screen.findByRole("button", { name: "@cam" });
      expect(cam.closest("article")?.dataset.postId).toBe(first.id);
      return;
    }
    await refresh([
      second,
      {
        ...first,
        threadSummary: {
          replyCount: 1,
          lastReplyAt: 500,
          participantIds: null,
        },
      },
    ]);
    await vi.waitFor(() => expect(button.isConnected).toBe(false));
    const person = screen.getByRole("button", { name: "@bob" });
    expect(person.closest("article")?.dataset.postId).toBe(second.id);
    expect(document.activeElement).toBe(person);
  },
);

test.each(["third addition", "pin", "group split"] as const)(
  "an event profile and keyboard focus survive a %s in the live history",
  async (change) => {
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
    const split = change === "group split";
    const names = split
      ? ["amy", "bob", "cam", "dan", "eve", "fay"]
      : ["amy", "bob", "cam"];
    const people = names.map((username, index) =>
      channelProfile({ id: String(index + 1).repeat(26), username }),
    );
    const profile = people[split ? 4 : 1];
    const events: LocalPost[] = people.map((profile, index) => ({
      ...root,
      id: String(index + 4).repeat(26),
      rootId: null,
      createAt: 300 + index,
      type: "system_add_to_channel",
      messageSource: null,
      channelEvent: {
        kind: "member",
        memberId: profile.id,
        memberName: profile.username,
        actorName: "actor",
      },
      threadSummary: { replyCount: 0, lastReplyAt: 0, participantIds: null },
    }));
    const account = mount(true, true, {
      additionalProfiles: people,
      additionalPosts: (change === "third addition"
        ? events.slice(0, 2)
        : [...events]
      ).reverse(),
    });
    account.refreshVisiblePerson.mockResolvedValue(profile);
    if (change !== "third addition")
      fireEvent.click(
        await screen.findByRole("button", {
          name: `and ${people.length - 1} others`,
        }),
      );
    const name = await screen.findByRole("button", {
      name: `@${profile.username}`,
    });
    fireEvent.click(name);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.hasAttribute("data-profile-anchor")).toBe(!isMobile);
    const close = within(dialog).getByRole("button", { name: "Close" });
    expect(document.activeElement).toBe(close);
    account.readChannelWindow.mockResolvedValue({
      posts: events
        .map((row, i) =>
          change !== "third addition" && i === (split ? 2 : 1)
            ? { ...row, isPinned: true }
            : row,
        )
        .reverse(),
      newer: { kind: "end" },
      older: { kind: "end" },
      firstInaccessiblePostTime: 0,
    });
    await act(async () => account.notifyChannelHistoryChanged(general));
    await vi.waitFor(() =>
      expect(
        document.querySelector(`[data-post-id="${events[2].id}"]`),
      ).toBeTruthy(),
    );
    if (change !== "third addition")
      await vi.waitFor(() => expect(name.isConnected).toBe(false));
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(document.activeElement).toBe(close);
    fireEvent.click(close);
    if (change !== "third addition") {
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: `@${profile.username}` }),
      );
      return;
    }
    expect(document.activeElement).toBe(name);
    await act(async () => name.blur());
    expect(
      await screen.findByRole("button", { name: "and 2 others" }),
    ).toBeTruthy();
  },
);

test("an inaccessible thread leaves the visible channel mention active", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1180);
  const person = channelProfile({
    id: "v".repeat(26),
    username: "visible-user",
  });
  const account = mount(true, true, {
    contents: { message: "Ask @visible-user" },
    additionalProfiles: [person],
  });
  const held = deferred<{
    kind: "inaccessible";
    firstInaccessiblePostTime: number;
  }>();
  account.readThreadPage.mockReturnValue(held.promise);
  const mention = await screen.findByRole("button", { name: "@visible-user" });
  const row = mention.closest("article");
  if (!row) throw Error("Missing channel message");
  fireEvent.click(within(row).getByRole("button", { name: /Open thread/ }));
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  await act(async () =>
    held.resolve({ kind: "inaccessible", firstInaccessiblePostTime: 200 }),
  );
  expect((await within(pane).findByRole("alert")).textContent).toMatch(
    /available history/i,
  );
  expect(
    within(row).getByRole("button", { name: "@visible-user" }),
  ).toBeTruthy();
});

test("a missing root keeps the reply editor closed and a later history limit overrides a local read", async () => {
  const connection = mount(false);
  let finishLocal!: (value: LocalPost | null) => void;
  connection.readSavedPost.mockReturnValue(
    new Promise((done) => {
      finishLocal = done;
    }),
  );
  let limit!: (result: {
    kind: "inaccessible";
    firstInaccessiblePostTime: number;
  }) => void;
  connection.readThreadPage.mockReturnValue(
    new Promise((done) => {
      limit = done;
    }),
  );
  const row = (await screen.findByText(reply.message)).closest("article");
  if (!row) throw new Error("Missing channel reply");
  fireEvent.click(within(row).getByRole("button", { name: "Open thread" }));
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  await within(pane).findByText(reply.message);
  expect(within(pane).queryByRole("textbox")).toBeNull();
  await act(async () =>
    limit({ kind: "inaccessible", firstInaccessiblePostTime: 200 }),
  );
  expect(within(pane).getByRole("alert").textContent).toMatch(
    /available history/i,
  );
  await act(async () =>
    finishLocal({ ...root, rootId: null, messageSource: null }),
  );
  expect(within(pane).queryByRole("textbox")).toBeNull();
  expect(within(pane).queryByText(root.message)).toBeNull();
  expect(
    connection.readDraft.mock.calls.some(
      ([place]) => place.rootId !== undefined,
    ),
  ).toBe(false);
});

test.each([true, false])(
  "restores A immediately on a channel A → B → A switch (collapsed %s)",
  async (collapsed) => {
    const account = mount(collapsed, true, { second: true });
    const main = within(await screen.findByRole("main"));
    async function openPost(message: string) {
      const row = (await main.findByText(message)).closest("article");
      if (!row) throw Error("Missing channel post");
      fireEvent.click(
        within(row).getByRole("button", { name: /^Open thread/ }),
      );
      return within(
        await screen.findByRole("complementary", { name: "Thread" }),
      );
    }
    const first = await openPost(root.message);
    await first.findByText(reply.message);
    const second = await openPost(secondRoot.message);
    await second.findByText(secondRoot.message);
    const refresh = deferred<typeof page>();
    account.readThreadPage.mockReturnValueOnce(refresh.promise);
    const reopened = await openPost(root.message);
    expect(reopened.getByText(reply.message)).toBeTruthy();
    expect(reopened.queryByText("Loading replies…")).toBeNull();
    await waitFor(() =>
      expect(account.readThreadPage.mock.results.at(-1)?.value).toBe(
        refresh.promise,
      ),
    );
    const incoming = {
      ...reply,
      id: "n".repeat(26),
      createAt: 300,
      updateAt: 300,
      message: "New reply during revisit",
    };
    const feed = reopened
      .getByText(reply.message)
      .closest<HTMLElement>(".thread-feed");
    if (!feed) throw Error("Missing reopened thread feed");
    let top = 0;
    Object.defineProperties(feed, {
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          top = Math.min(value, feed.scrollHeight - feed.clientHeight);
        },
      },
      clientHeight: { get: () => 300 },
      scrollHeight: {
        get: () => (reopened.queryByText(incoming.message) ? 1175 : 900),
      },
    });
    feed.scrollTop = 600;
    fireEvent.scroll(feed);
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    try {
      fireEvent(document, new Event("visibilitychange"));
      await act(async () =>
        refresh.resolve({ ...page, replies: [reply, incoming] }),
      );
      visibility.mockReturnValue("visible");
      fireEvent(document, new Event("visibilitychange"));
      const divider = reopened.getByRole("separator", {
        name: "Unread replies",
      });
      expect(
        divider
          .closest(".thread-reply")
          ?.querySelector("[data-post-id]")
          ?.getAttribute("data-post-id"),
      ).toBe(incoming.id);
      expect(feed.scrollTop).toBe(
        buildPlatform.targetPlatform === "darwin" ? 875 : 600,
      );
    } finally {
      visibility.mockRestore();
    }
    expect(await reopened.findByText(incoming.message)).toBeTruthy();
    expect(reopened.getByText(reply.message)).toBeTruthy();

    await openPost(secondRoot.message);
    const denied = deferred<{
      kind: "inaccessible";
      firstInaccessiblePostTime: number;
    }>();
    await act(async () => account.setOnline(false));
    const readsBeforeOfflineReturn = account.readThreadPage.mock.calls.length;
    const last = await openPost(root.message);
    expect(last.getByText(incoming.message)).toBeTruthy();
    expect(account.readThreadPage).toHaveBeenCalledTimes(
      readsBeforeOfflineReturn,
    );
    account.readThreadPage.mockReturnValueOnce(denied.promise);
    await act(async () => account.setOnline(true));
    await waitFor(() =>
      expect(account.readThreadPage.mock.results.at(-1)?.value).toBe(
        denied.promise,
      ),
    );
    await act(async () =>
      denied.resolve({ kind: "inaccessible", firstInaccessiblePostTime: 300 }),
    );
    await waitFor(() => expect(last.queryByText(incoming.message)).toBeNull());
    expect(last.queryByText(reply.message)).toBeNull();
  },
);

test("Threads shows the replies read in the channel while its own root verification is pending", async () => {
  const account = mount(true);
  const post = { ...root, rootId: null, messageSource: null };
  account.readFollowedThreads.mockResolvedValue({
    items: [
      {
        id: post.id,
        post,
        participantIds: [],
        replyCount: 1,
        lastReplyAt: reply.createAt,
        lastViewedAt: 0,
        unreadReplies: 0,
        unreadMentions: 0,
        isUrgent: false,
      },
    ],
    nextBefore: null,
  });
  const main = within(await screen.findByRole("main"));
  const row = (await main.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing channel root");
  fireEvent.click(within(row).getByRole("button", { name: /^Open thread/ }));
  await within(
    await screen.findByRole("complementary", { name: "Thread" }),
  ).findByText(reply.message);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  const verification =
    deferred<Awaited<ReturnType<Connection["readPostDestination"]>>>();
  account.readPostDestination.mockReturnValueOnce(verification.promise);
  fireEvent.click(
    await screen.findByRole("button", { name: /Original question/ }),
  );
  const reopened = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  expect(reopened.getByText(reply.message)).toBeTruthy();
  expect(account.readPostDestination).toHaveBeenCalled();
  account.readPostAnchor.mockResolvedValue({
    postId: root.id,
    channelId: general,
    post,
    rootId: null,
  });
  await act(async () =>
    verification.resolve({
      postId: root.id,
      channel: { id: general, displayName: "General", kind: "O", joined: true },
      team: {
        id: team.id,
        displayName: team.displayName,
        kind: "O",
        joined: true,
      },
    }),
  );
  expect(reopened.getByText(reply.message)).toBeTruthy();
});

test("two thread drafts and the channel stay separate when the platform sends a reply to its root", async () => {
  const connection = mount(false, true, { second: true });
  connection.submitDraft.mockResolvedValue({
    kind: "sending",
    draft: { message: "", revision: "sent", clearedBySubmission: true },
    completion: Promise.resolve({ kind: "confirmed" }),
  });
  const channel = await screen.findByRole("main");
  async function open(message: string) {
    const article = (await within(channel).findByText(message)).closest(
      "article",
    );
    if (!article) throw new Error("Missing channel post");
    fireEvent.click(
      within(article).getByRole("button", { name: "Open thread" }),
    );
    const pane = await screen.findByRole("complementary", { name: "Thread" });
    return within(pane).findByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
  }
  const channelDraft = await within(channel).findByRole<HTMLTextAreaElement>(
    "textbox",
    { name: "Message #General…" },
  );
  fireEvent.change(channelDraft, { target: { value: "Channel draft" } });
  const first = await open(reply.message);
  const pane = screen.getByRole("complementary", { name: "Thread" });
  expect(document.activeElement).toBe(
    within(pane).getByText(reply.message).closest("article"),
  );
  fireEvent.change(first, { target: { value: "First reply" } });
  const second = await open(secondRoot.message);
  fireEvent.change(second, { target: { value: "Second reply" } });
  const reopened = await open(reply.message);
  expect(reopened.value).toBe("First reply");
  reopened.focus();
  const nativeEnter = fireEvent.keyDown(reopened, { key: "Enter" });
  if (["android", "ios"].includes(process.env.TAURI_ENV_PLATFORM ?? "")) {
    expect(nativeEnter).toBe(true);
    expect(connection.submitDraft).not.toHaveBeenCalled();
    const thread = screen.getByRole("complementary", { name: "Thread" });
    fireEvent.click(
      within(thread).getByRole("button", { name: "Send message" }),
    );
  } else {
    expect(nativeEnter).toBe(false);
  }
  await waitFor(() => expect(connection.submitDraft).toHaveBeenCalledOnce());
  expect(connection.submitDraft).toHaveBeenCalledWith({
    channelId: general,
    rootId: root.id,
    revision: expect.any(String),
  });
  await waitFor(() => expect(reopened.value).toBe(""));
  expect(document.activeElement).toBe(reopened);
  expect(channelDraft.value).toBe("Channel draft");
  expect((await open(secondRoot.message)).value).toBe("Second reply");
});

test.each([
  [{ writable: false }, "This channel is read-only."],
  [{ archived: true }, "You’re viewing an archived channel."],
] as const)(
  "shows the channel posting decision inside the open thread: %o",
  async (options, reason) => {
    const connection = mount(true, true, options);
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const pane = await screen.findByRole("complementary", { name: "Thread" });
    expect(await within(pane).findByText(reason)).toBeTruthy();
    expect(within(pane).queryByRole("textbox")).toBeNull();
    expect(connection.submitDraft).not.toHaveBeenCalled();
  },
);

test.each(["burn_on_read", "system_fake_parent_deleted"])(
  "never opens an editor on a restricted %s root",
  async (type) => {
    const connection = mount(true, true, { type });
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const pane = await screen.findByRole("complementary", { name: "Thread" });
    await within(pane).findByText(reply.message);
    expect(within(pane).queryByRole("textbox")).toBeNull();
    expect(
      connection.readDraft.mock.calls.some(
        ([place]) => place.rootId !== undefined,
      ),
    ).toBe(false);
  },
);

test.each([
  { reading: "at the end", before: 400, resized: 520, delivered: 560 },
  { reading: "above the end", before: 160, resized: 160, delivered: 160 },
])(
  "retains the reader’s position $reading when the thread shrinks and a reply arrives",
  async ({ before, resized, delivered }) => {
    type Fit = (
      entries: Pick<ResizeObserverEntry, "target" | "contentRect">[],
    ) => void;
    const fits = new Map<Element, Fit>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly fit: Fit) {}
        observe(target: Element) {
          fits.set(target, this.fit);
        }
        unobserve(target: Element) {
          fits.delete(target);
        }
        disconnect() {}
      },
    );
    const connection = mount(true);
    const pending = deliveredReply(
      {
        ...reply,
        id: "m".repeat(26),
        createAt: 300,
        message: "Delivered while the keyboard is open",
      },
      "local-resized-thread",
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const thread = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    const pane = thread.getByRole("region", { name: "Replies" });
    const row = (await thread.findByText(reply.message)).closest("article");
    if (!row) throw Error("Missing reply row");
    const fit = pane.parentElement && fits.get(pane.parentElement);
    if (!fit) throw Error("The thread viewport should observe its frame");
    let top = before;
    let quoteHeight = 0;
    let replyOffset = 220;
    const scrollHeight = () =>
      700 + quoteHeight + (thread.queryByText(pending.message) ? 40 : 0);
    // jsdom has no layout engine. The fixture controls the native scroll limit.
    let edgeRounding = 0;
    let integerOffsets = false;
    vi.spyOn(scrollRange, "clampedTimelineOffset").mockImplementation(
      (element, requested) =>
        Math.min(
          requested,
          scrollHeight() - element.clientHeight - edgeRounding,
        ),
    );
    Object.defineProperties(pane, {
      clientHeight: { get: () => Number.parseFloat(pane.style.height) || 300 },
      scrollHeight: { get: () => Math.round(scrollHeight()) },
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          top = Math.min(
            integerOffsets ? Math.round(value) : value,
            scrollHeight() - pane.clientHeight,
          );
        },
      },
    });

    vi.spyOn(pane, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, 390, pane.clientHeight),
    );
    vi.spyOn(row, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, replyOffset - pane.scrollTop, 390, 40),
    );

    const frame = pane.parentElement;
    if (!frame) throw Error("Missing frame");
    act(() =>
      fit([{ target: frame, contentRect: new DOMRect(0, 0, 390, 180) }]),
    );
    expect(pane.scrollTop).toBe(resized);

    // The card reflows before React commits the pending reply and before ResizeObserver runs.
    quoteHeight = 137;
    connection.readPendingPosts.mockImplementation(async ({ rootId }) =>
      rootId === root.id ? [pending] : [],
    );
    fireEvent.focus(window);
    await thread.findByText(pending.message);
    expect(pane.scrollTop).toBe(
      before === 400 ? delivered + quoteHeight : delivered,
    );
    const group = row.closest(".timeline-day-group");
    const resizeGroup = group && fits.get(group);
    if (!group || !resizeGroup) throw Error("Missing reply size observer");
    fireEvent.scroll(pane);
    quoteHeight += 37;
    act(() =>
      resizeGroup([
        { target: group, contentRect: new DOMRect(0, 0, 390, 337) },
      ]),
    );
    expect(pane.scrollTop).toBe(
      before === 400 ? delivered + quoteHeight : delivered,
    );
    if (before === 160) {
      // The visible reply moves while two cards in one day exchange height.
      const nested = row.closest(".thread-reply");
      const resizeRow = nested && fits.get(nested);
      if (!nested || !resizeRow)
        throw Error("Missing nested reply size observer");
      replyOffset += 30;
      act(() =>
        resizeRow([
          { target: nested, contentRect: new DOMRect(0, 0, 390, 70) },
        ]),
      );
      expect(row.getBoundingClientRect().top).toBe(60);

      integerOffsets = true;
      quoteHeight = 137;
      replyOffset = 180;
      pane.scrollTop = 140;
      fireEvent.scroll(pane);
      pane.scrollTop = 160;
      fireEvent.scroll(pane);
      replyOffset += 0.375;
      for (let resize = 0; resize < 4; resize++) {
        quoteHeight += 1;
        act(() =>
          resizeRow([
            { target: nested, contentRect: new DOMRect(0, 0, 390, 40) },
          ]),
        );
        expect(pane.scrollTop).toBe(160);
      }
      integerOffsets = false;

      // A card below the reading line can temporarily make that line unreachable.
      for (const [shrunkenEnd, move, restoredTop] of [
        [120, 0, 160],
        [120, 80, 40],
        [120, 30, 90],
        [120, 9, 111],
        [120, 1, 697],
        [120, 0.5, 697],
        [159, 0, 160],
        [165, 0, 160],
      ] as const) {
        quoteHeight = 137;
        replyOffset = 180;
        pane.scrollTop = 160;
        fireEvent.scroll(pane);
        quoteHeight = shrunkenEnd - 560;
        pane.scrollTop = Math.min(pane.scrollTop, shrunkenEnd);
        act(() =>
          resizeRow([
            { target: nested, contentRect: new DOMRect(0, 0, 390, 40) },
          ]),
        );
        expect(pane.scrollTop).toBe(Math.min(160, shrunkenEnd));
        if (move) {
          fireEvent.wheel(pane, { deltaY: -move });
          pane.scrollTop = shrunkenEnd - move;
          fireEvent.scroll(pane);
        }
        quoteHeight = 137;
        act(() =>
          resizeRow([
            { target: nested, contentRect: new DOMRect(0, 0, 390, 40) },
          ]),
        );
        expect(pane.scrollTop).toBe(restoredTop);
      }

      // A smaller range can still contain the old offset. The wheel movement
      // before ResizeObserver belongs to the reader.
      quoteHeight = 137;
      replyOffset = 180;
      pane.scrollTop = 140;
      fireEvent.scroll(pane);
      pane.scrollTop = 160;
      fireEvent.scroll(pane);
      quoteHeight = 160 - 560;
      fireEvent.wheel(pane, { deltaY: -1 });
      pane.scrollTop = 159;
      fireEvent.scroll(pane);
      act(() =>
        resizeRow([
          { target: nested, contentRect: new DOMRect(0, 0, 390, 40) },
        ]),
      );
      quoteHeight = 137;
      act(() =>
        resizeRow([
          { target: nested, contentRect: new DOMRect(0, 0, 390, 40) },
        ]),
      );
      expect(pane.scrollTop).toBe(697);

      // A clamp scroll and a one-pixel user scroll can both arrive before resize.
      for (const rootOnly of [true, false]) {
        quoteHeight = 137;
        replyOffset = rootOnly ? 1200 : 180;
        pane.scrollTop = 140;
        fireEvent.scroll(pane);
        pane.scrollTop = 160;
        fireEvent.scroll(pane);
        quoteHeight = 120 - 560;
        pane.scrollTop = 120;
        fireEvent.scroll(pane);
        if (!rootOnly) {
          fireEvent.wheel(pane, { deltaY: -1 });
          pane.scrollTop = 119;
          fireEvent.scroll(pane);
        }
        const notifyResize = () =>
          act(() =>
            resizeRow([
              { target: nested, contentRect: new DOMRect(0, 0, 390, 40) },
            ]),
          );
        notifyResize();
        quoteHeight = 137;
        notifyResize();
        expect(pane.scrollTop, rootOnly ? "long root" : "second scroll").toBe(
          rootOnly ? 160 : 697,
        );
      }

      // When the root shrinks and the first reply reaches the reading line,
      // later root changes keep that reply at the same offset.
      quoteHeight = 137;
      replyOffset = 1200;
      pane.scrollTop = 140;
      fireEvent.scroll(pane);
      pane.scrollTop = 160;
      fireEvent.scroll(pane);
      const resizeRoot = () =>
        act(() =>
          resizeRow([
            { target: nested, contentRect: new DOMRect(0, 0, 390, 40) },
          ]),
        );
      replyOffset = 180;
      resizeRoot();
      expect(row.getBoundingClientRect().top).toBe(20);
      replyOffset += 137;
      quoteHeight += 137;
      resizeRoot();
      expect(row.getBoundingClientRect().top).toBe(20);
      const startMarker = pane.firstElementChild,
        endMarker = pane.lastElementChild;
      if (!startMarker || !endMarker) throw Error("Missing range markers");
      vi.spyOn(startMarker, "getBoundingClientRect").mockImplementation(
        () => new DOMRect(0, -pane.scrollTop, 0, 0),
      );
      vi.spyOn(endMarker, "getBoundingClientRect").mockImplementation(
        () => new DOMRect(0, scrollHeight() - pane.scrollTop, 0, 0),
      );
      for (const scrollFirst of [true, false]) {
        quoteHeight = 137;
        replyOffset = 180;
        pane.scrollTop = 140;
        fireEvent.scroll(pane);
        pane.scrollTop = 160;
        fireEvent.scroll(pane);
        for (const end of [120, 119.75]) {
          quoteHeight = end - 560;
          pane.scrollTop = end;
          expect(pane.scrollHeight - pane.clientHeight).toBe(120);
          if (scrollFirst) fireEvent.scroll(pane);
          act(() =>
            resizeRow([
              { target: nested, contentRect: new DOMRect(0, 0, 390, 40) },
            ]),
          );
          if (!scrollFirst) fireEvent.scroll(pane);
        }
        quoteHeight = 137;
        act(() =>
          resizeRow([
            { target: nested, contentRect: new DOMRect(0, 0, 390, 40) },
          ]),
        );
        expect(pane.scrollTop).toBe(160);
      }

      // Chromium at device scale 1.1 reports a rounded range of 132 px.
      edgeRounding = 132 - 130.909;
      for (const scrollFirst of [true, false]) {
        quoteHeight = 137;
        replyOffset = 180;
        pane.scrollTop = 140;
        fireEvent.scroll(pane);
        pane.scrollTop = 160;
        fireEvent.scroll(pane);
        quoteHeight = 132 - 560;
        pane.scrollTop = 130.909;
        if (scrollFirst) fireEvent.scroll(pane);
        act(() =>
          resizeRow([
            { target: nested, contentRect: nested.getBoundingClientRect() },
          ]),
        );
        if (!scrollFirst) fireEvent.scroll(pane);
        quoteHeight = 137;
        act(() =>
          resizeRow([
            { target: nested, contentRect: nested.getBoundingClientRect() },
          ]),
        );
        expect(pane.scrollTop).toBe(160);
      }

      // scrollHeight is rounded even when scrollTop clamps between CSS pixels.
      edgeRounding = 0.5;
      for (const scrollFirst of [true, false]) {
        for (const nearEdge of [false, true]) {
          quoteHeight = 137;
          pane.scrollTop = nearEdge
            ? 559.75
            : pane.scrollHeight - pane.clientHeight - 20;
          replyOffset = pane.scrollTop + 20;
          fireEvent.scroll(pane);
          quoteHeight -= 137;
          replyOffset -= nearEdge ? 20 : 137.5;
          pane.scrollTop = pane.scrollHeight - pane.clientHeight - 0.5;
          if (scrollFirst) fireEvent.scroll(pane);
          act(() =>
            resizeRow([
              { target: nested, contentRect: new DOMRect(0, 0, 390, 40) },
            ]),
          );
          if (!scrollFirst) fireEvent.scroll(pane);
          expect(row.getBoundingClientRect().top).toBe(20);
        }
      }
    }
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    try {
      fireEvent(document, new Event("visibilitychange"));
      if (before === 400) {
        quoteHeight -= 100;
        pane.scrollTop = pane.scrollHeight - pane.clientHeight;
        fireEvent.scroll(pane);
        act(() =>
          fit([{ target: frame, contentRect: new DOMRect(0, 0, 390, 180) }]),
        );
      }
      quoteHeight += 277;
      act(() =>
        fit([{ target: frame, contentRect: new DOMRect(0, 0, 390, 230) }]),
      );
      expect(pane.style.height).toBe("230px");
      visibility.mockReturnValue("visible");
      fireEvent(document, new Event("visibilitychange"));
      expect(pane.style.height).toBe("230px");
      if (before === 400)
        expect(pane.scrollTop).toBe(pane.scrollHeight - pane.clientHeight);
    } finally {
      visibility.mockRestore();
    }
  },
);

test.each([
  "live end",
  "root",
  "reply",
  "root during count update",
  "root with visible reply",
  "root before card with visible reply",
] as const)(
  "removing a published image above the reading line preserves the %s",
  async (reading) => {
    const fits = new Map<Element, ResizeObserverCallback>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private callback: ResizeObserverCallback) {}
        observe(node: Element) {
          fits.set(node, this.callback);
        }
        unobserve(node: Element) {
          fits.delete(node);
        }
        disconnect() {}
      },
    );
    const { account, deliver } = liveWorkspace();
    const inRoot = reading.startsWith("root");
    const bytes = deferred<null>();
    const show = new Set<() => void>();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private callback: IntersectionObserverCallback) {}
        observe(target: Element) {
          show.add(() =>
            this.callback(
              [{ target, isIntersecting: true } as IntersectionObserverEntry],
              this as unknown as IntersectionObserver,
            ),
          );
        }
        disconnect() {}
        unobserve() {}
      },
    );
    const readImage = vi.fn(() => bytes.promise);
    account.openCardImageView.mockResolvedValue({
      readImage,
      readFrame: vi.fn(),
      close: vi.fn(),
    });
    const card = {
      cardRevision: { updateAt: reply.updateAt, dispatch: 1 },
      cards: [
        {
          title: "Image under review",
          footer: "Image footer",
          image: { url: "https://example.invalid/thread.png" },
          fields: [],
        },
      ],
    };
    account.readThreadPage.mockResolvedValue({
      ...page,
      root: inRoot
        ? { ...root, ...card, replyCount: 1, lastReplyAt: 200 }
        : root,
      replies: [inRoot ? reply : { ...reply, ...card }],
    });
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const thread = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    await thread.findByText("Image footer");
    const pane = thread.getByRole("region", { name: "Replies" });
    const picture = pane.querySelector<HTMLElement>(".published-card-image");
    if (!picture) throw Error("Missing image placeholder");
    vi.spyOn(picture, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, -340, 640, 320),
    );
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 680, 400),
    );
    let top = reading === "live end" ? 1100 : 600;
    const height = () => (picture.isConnected ? 1500 : 1172);
    Object.defineProperties(pane, {
      clientHeight: { value: 400 },
      scrollHeight: { get: height },
      scrollTop: {
        get: () => (top = Math.min(top, height() - 400)),
        set: (n: number) => {
          top = Math.max(0, Math.min(n, height() - 400));
        },
      },
    });
    const cardElement = picture.closest<HTMLElement>("[data-published-card]");
    const visibleReply = reading.endsWith("with visible reply");
    const caption = pane.querySelector<HTMLElement>(
      visibleReply
        ? '[data-published-card-part="title"]'
        : '[data-published-card-part="footer"]',
    );
    const replyRow = pane.querySelector<HTMLElement>(
      ".thread-reply [data-post-id]",
    );
    if (!cardElement || !caption || !replyRow)
      throw Error("Missing mounted card or reply");
    const captionTop = () =>
      (picture.isConnected || visibleReply ? 620 : 300) - pane.scrollTop;
    if (visibleReply) {
      vi.mocked(picture.getBoundingClientRect).mockImplementation(
        () => new DOMRect(0, 670 - pane.scrollTop, 400, 130),
      );
    }
    vi.spyOn(caption, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, captionTop(), 400, 30),
    );
    const cardHeight = () => {
      if (visibleReply) return picture.isConnected ? 810 : 680;
      return captionTop() + pane.scrollTop + 40;
    };
    const rootRow = pane.querySelector<HTMLElement>(
      ".thread-root [data-post-id]",
    );
    if (inRoot && rootRow) {
      vi.spyOn(rootRow, "getBoundingClientRect").mockImplementation(
        () => new DOMRect(0, -pane.scrollTop, 400, cardHeight() + 10),
      );
    }
    const cardStart =
      reading === "root before card with visible reply" ? 615 : 0;
    vi.spyOn(cardElement, "getBoundingClientRect").mockImplementation(
      () =>
        new DOMRect(
          0,
          cardStart - pane.scrollTop,
          400,
          cardHeight() - cardStart,
        ),
    );
    const replyTop = () => {
      if (visibleReply)
        return (picture.isConnected ? 900 : 770) - pane.scrollTop;
      if (!inRoot) return -pane.scrollTop;
      if (reading === "root during count update" && !picture.isConnected)
        return 800 - pane.scrollTop;
      return 900;
    };
    vi.spyOn(replyRow, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, replyTop(), 400, 1300),
    );
    fireEvent.scroll(pane);
    act(() => {
      for (const observer of show) observer();
    });
    await waitFor(() => expect(readImage).toHaveBeenCalledOnce());
    await act(async () => bytes.resolve(null));
    expect(picture.isConnected).toBe(false);
    if (reading === "root during count update") {
      expect(captionTop()).toBe(-300);
      const next = {
        ...reply,
        id: liveReply.postId,
        createAt: 300,
        updateAt: 300,
        userId: foreign,
        message: "Reply during card resize",
      };
      account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
      account.readThreadPage.mockResolvedValue({
        ...page,
        root: { ...root, ...card, replyCount: 2, lastReplyAt: 300 },
        replies: [reply, next],
      });
      await deliver(liveReply);
      await thread.findByText(next.message);
      expect(pane.querySelector(".thread-count")?.textContent).toBe(
        "2 replies",
      );
    }
    const resized = fits.get(cardElement);
    if (!resized) throw Error("Card should be observed");
    act(() =>
      resized(
        [
          {
            target: cardElement,
            contentRect: cardElement.getBoundingClientRect(),
            borderBoxSize: [],
            contentBoxSize: [],
            devicePixelContentBoxSize: [],
          },
        ],
        {} as ResizeObserver,
      ),
    );
    if (reading === "live end") expect(pane.scrollTop).toBe(772);
    else expect(captionTop()).toBe(20);
  },
);

test.each(["receipt", "outbox"] as const)(
  "brings an accepted reply into view when the %s arrives first",
  async (first) => {
    const connection = mount(true);
    const own = {
      ...reply,
      id: "k".repeat(26),
      userId,
      createAt: reply.createAt + 1,
      message: "Own answer after reading older replies",
    };
    const pending = deliveredReply(own, "local-accepted-thread-reply");
    const completion = deferred<{
      kind: "accepted";
      post: typeof own;
      matched: boolean;
    }>();
    connection.submitDraft.mockResolvedValue({
      kind: "sending",
      post: pending,
      draft: { message: "", revision: "sent", clearedBySubmission: true },
      completion: completion.promise,
    });
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const thread = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    await thread.findByText(reply.message);
    const feed = thread.getByRole("region", { name: "Replies" });
    const editor = await thread.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    Object.defineProperties(feed, {
      clientHeight: { value: 300 },
      scrollHeight: {
        get: () => (within(feed).queryByText(own.message) ? 740 : 700),
      },
      scrollTop: {
        value: 80,
        writable: true,
      },
    });
    fireEvent.wheel(feed, { deltaY: -100 });
    editor.focus();
    fireEvent.change(editor, { target: { value: own.message } });
    fireEvent.click(thread.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(connection.submitDraft).toHaveBeenCalledOnce());
    const acknowledge = () =>
      act(async () => {
        completion.resolve({ kind: "accepted", post: own, matched: true });
      });
    async function showOutgoing() {
      connection.readPendingPosts.mockImplementation(async ({ rootId }) =>
        rootId === root.id ? [pending] : [],
      );
      fireEvent.focus(window);
      await within(feed).findByText(own.message);
    }
    if (first === "receipt") {
      await acknowledge();
      expect(within(feed).queryByText(own.message)).toBeNull();
      expect(feed.scrollTop).toBe(80);
      await showOutgoing();
    } else {
      await showOutgoing();
      expect(feed.scrollTop).toBe(80);
      await acknowledge();
    }
    expect(feed.scrollTop).toBe(feed.scrollHeight);
    expect(document.activeElement).toBe(editor);
  },
);

test.each([
  ["idle", false],
  ["busy", false],
  ["first", false],
  ["channel", false],
  ["threads", false],
  ["channel", true],
  ["threads", true],
] as const)(
  "an outgoing reply stays visible during a silent tail check from %s (earlier empty response %s)",
  async (entry, joinedOlderRead) => {
    const first = entry !== "channel" && entry !== "threads";
    const account = mount(true, true, { second: first });
    const post = first
      ? { ...secondRoot, rootId: null, messageSource: null }
      : entry === "threads"
        ? inboxRow(account)
        : localRoot();

    account.readFollowedThreads.mockResolvedValue({
      items: [{ ...inboxItem(post), unreadReplies: 0 }],
      nextBefore: null,
    });
    const held = deferred<void>();
    const { prior, own, forward } = holdDeliveredReply(
      account,
      post,
      { ...reply, userId, messageSource: null },
      first,
      held.promise,
      joinedOlderRead,
    );
    if (first) {
      fireEvent.click(await rowActions(post.message));
      fireEvent.click(screen.getByRole("button", { name: "Reply in thread" }));
    } else if (entry === "threads") {
      fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
      fireEvent.click(
        await screen.findByRole("button", { name: /Review this build/ }),
      );
    } else
      fireEvent.click(
        await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
      );
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    const ownRow = (await pane.findByText(own.message)).closest("article");
    expect(ownRow).toBeTruthy();
    await waitFor(() => expect(account.readThreadPage).toHaveBeenCalled());
    const feed = pane.getByRole("region", { name: "Replies" });
    const jump = { name: "Jump to latest reply" };
    Object.defineProperties(feed, {
      clientHeight: { value: 300 },
      scrollHeight: { value: 800 },
    });
    if (entry === "idle" || entry === "busy") {
      const latest = deferred<typeof page>();
      account.readThreadPage.mockImplementationOnce(() => latest.promise);
      feed.scrollTop = 320;
      fireEvent.scroll(feed);
      const button = pane.getByRole("button", jump);
      button.focus();
      if (entry === "busy") fireEvent.click(button);
      await act(async () => held.reject(Error("Tail failed")));
      expect(pane.getByRole("button", jump)).toBe(button);
      expect(document.activeElement).toBe(button);
      if (entry === "idle") fireEvent.click(button);
      expect(button.getAttribute("aria-busy")).toBe("true");
      await act(async () => latest.reject(Error("Jump failed")));
      await pane.findByText("Couldn’t load the latest replies.");
      expect(pane.getByRole("button", jump)).toBe(button);
      expect(document.activeElement).toBe(button);
      const reads = account.readThreadPage.mock.calls.length;
      fireEvent.click(button);
      await waitFor(() =>
        expect(account.readThreadPage).toHaveBeenCalledTimes(reads + 1),
      );
      return;
    }
    for (const distance of [0, 180, 179]) {
      feed.scrollTop = 500 - distance;
      fireEvent.scroll(feed);
      expect(!!pane.queryByRole("button", jump)).toBe(distance === 180);
    }
    expect(pane.queryByText("Loading replies…")).toBeNull();
    expect(
      pane.queryByText("Replies between these messages haven’t been loaded."),
    ).toBeNull();
    if (!first) expect(pane.getByText(prior.message)).toBeTruthy();
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
    await act(async () => held.resolve());
    await waitFor(() =>
      expect(account.retireDeliveredPosts).toHaveBeenCalled(),
    );
    if (joinedOlderRead) expect(forward()).toBe(2);
    expect(pane.getAllByText(own.message)).toHaveLength(1);
    expect(pane.getByText(own.message).closest("article")).toBe(ownRow);
  },
);

test.each([0, 86400000])(
  "a confirmed own reply across a gap of %i ms keeps its day, row and focus",
  async (dayOffset) => {
    const connection = mount(false);
    const author = channelProfile({
      id: userId,
      username: "ada",
      firstName: "Ada",
    });
    connection.readSavedProfiles.mockResolvedValue({
      profiles: { [userId]: author },
      usernames: { ada: userId },
    });
    connection.refreshSavedProfiles.mockImplementation(async ({ ids }) =>
      ids.includes(userId) ? [author] : [],
    );
    const canonical = {
      ...reply,
      id: "n".repeat(26),
      createAt: 400 + dayOffset,
      updateAt: 400 + dayOffset,
      message: "Own canonical reply",
    };
    const pending = deliveredReply(
      { ...canonical, createAt: 300 + dayOffset, message: "Own local reply" },
      "local-own-reply",
    );
    connection.readPendingPosts.mockImplementation(async ({ rootId }) =>
      rootId === root.id ? [pending] : [],
    );
    let laterReads = 0;
    connection.readThreadPage.mockImplementation(async ({ direction }) => {
      if (direction === "up") return page;
      if (laterReads++ === 0)
        return {
          ...page,
          replies: [],
          next: { id: reply.id, createAt: reply.createAt },
        };
      return { ...page, replies: [canonical] };
    });
    const flatReply = (await screen.findByText(reply.message)).closest(
      "article",
    );
    if (!flatReply) throw Error("Missing addressed reply in the channel");
    fireEvent.click(
      within(flatReply).getByRole("button", { name: "Open thread" }),
    );
    const pane = await screen.findByRole("complementary", { name: "Thread" });
    const first = await within(pane).findByText(reply.message);
    const own = (await within(pane).findByText(pending.message)).closest(
      "article",
    );
    if (!own) throw new Error("Missing own outgoing row");
    expect(first.closest("article")?.hasAttribute("data-continuation")).toBe(
      false,
    );
    expect(own.hasAttribute("data-continuation")).toBe(false);
    expect(
      within(own).queryByRole("button", { name: "Message actions" }),
    ).toBeNull();
    const boundary = within(pane).getByRole("button", {
      name: /between these messages.*Show replies/,
    });
    expect(
      within(pane).getByRole("button", { name: "Jump to latest reply" }),
    ).toBeTruthy();
    expect(
      first.compareDocumentPosition(boundary) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      boundary.compareDocumentPosition(own) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const before = first.closest(".timeline-day-group");
    const after = own.closest(".timeline-day-group");
    expect(before).toBeTruthy();
    expect(boundary.closest(".timeline-day-group")).toBe(before);
    if (dayOffset === 0) expect(after).toBe(before);
    else {
      expect(after).not.toBe(before);
      const nextLabel = after?.querySelector("time");
      if (!nextLabel) throw Error("Missing date after the history gap");
      expect(
        boundary.compareDocumentPosition(nextLabel) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    own.focus();
    fireEvent.click(boundary);
    const confirmed = await within(pane).findByText(canonical.message);
    expect(confirmed.closest("article")).toBe(own);
    expect(document.activeElement).toBe(own);
    expect(own.dataset.postId).toBe(canonical.id);
    expect(own.dataset.localId).toBe(pending.pendingId);
    expect(own.hasAttribute("data-continuation")).toBe(dayOffset === 0);
    expect(within(pane).queryByText(pending.message)).toBeNull();
    expect(within(pane).queryByText(/between these messages/)).toBeNull();
    expect(connection.retireDeliveredPosts).toHaveBeenCalledWith([
      canonical.id,
    ]);
    expect(
      within(screen.getByRole("main")).queryByText(canonical.message),
    ).toBeNull();
    const write = fixtureClipboard();
    fireEvent.click(
      within(own).getByRole("button", { name: "Message actions" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    await screen.findByText("Message link copied.");
    expect(write.mock.calls).toEqual([
      [`https://chat.example.test/team/chat/winter/pl/${canonical.id}`],
    ]);
  },
);

test.each(["edge", "composer"] as const)(
  "retrying an earlier page respects the current %s focus after the other page arrives",
  async (target) => {
    const connection = mount(false);
    let finishEarlier!: (result: typeof page) => void;
    let finishLater!: (result: typeof page) => void;
    let attempts = 0;
    connection.readThreadPage.mockImplementation(async ({ direction }) => {
      if (direction === "down")
        return new Promise((resolve) => {
          finishLater = resolve;
        });
      if (!attempts++) throw Error("offline");
      return new Promise((resolve) => {
        finishEarlier = resolve;
      });
    });
    const channelRow = (await screen.findByText(reply.message)).closest(
      "article",
    );
    if (!channelRow) throw Error("Missing flat reply");
    fireEvent.click(
      within(channelRow).getByRole("button", { name: "Open thread" }),
    );
    const pane = await screen.findByRole("complementary", { name: "Thread" });
    const retry = await within(pane).findByRole("button", {
      name: /earlier replies.*Try again/,
    });
    expect(document.activeElement).toBe(
      within(pane).getByText(reply.message).closest("article"),
    );
    const feed = within(pane).getByRole("region", { name: "Replies" });
    const visibleReply = within(pane)
      .getByText(reply.message)
      .closest("article");
    if (!visibleReply) throw Error("Missing mounted reply");
    Object.defineProperties(feed, {
      clientHeight: { get: () => 200 },
      scrollHeight: { get: () => 800 },
    });
    vi.spyOn(feed, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 390, 200),
    );
    vi.spyOn(visibleReply, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 20, 390, 40),
    );
    feed.scrollTop = 40;
    fireEvent.scroll(feed);
    retry.focus();
    fireEvent.click(retry, { detail: 0 });
    await waitFor(() => expect(finishEarlier).toBeTypeOf("function"));
    const newer = {
      ...reply,
      id: "n".repeat(26),
      createAt: 300,
      message: "Later reply",
    };
    await act(async () => finishLater({ ...page, replies: [newer] }));
    expect(document.activeElement?.getAttribute("data-thread-edge")).toBe("up");
    const composer = within(pane).getByRole("textbox", {
      name: "Reply in thread…",
    });
    if (target === "composer") composer.focus();
    const older = {
      ...reply,
      id: "o".repeat(26),
      createAt: 150,
      message: "Earlier reply",
    };
    await act(async () => finishEarlier({ ...page, replies: [older] }));
    expect(document.activeElement).toBe(
      target === "composer"
        ? composer
        : within(pane).getByText(older.message).closest("article"),
    );
    expect(
      within(pane)
        .getAllByRole("article")
        .map((row) => row.getAttribute("data-post-id")),
    ).toEqual([root.id, older.id, reply.id, newer.id]);
  },
);

test("archiving one root leaves its readable replies in the flat channel", async () => {
  const account = mount(false);
  await screen.findByText(root.message);
  await screen.findByText(reply.message);
  account.readChannelWindow.mockResolvedValue({
    posts: [{ ...reply, messageSource: null }],
    older: { kind: "end" },
    newer: { kind: "end" },
    firstInaccessiblePostTime: 0,
  });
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
  expect(screen.queryByText(root.message)).toBeNull();
  expect(screen.getByText(reply.message)).toBeTruthy();
});

test.each([false, true])(
  "both cutoff completion orders withhold only the unconfirmed mounted reply (late=%s)",
  async (late) => {
    const other = {
      ...reply,
      id: "l".repeat(26),
      message: "Still readable reply",
      createAt: reply.createAt + 1,
    };
    const account = mount(true);
    account.readThreadPage.mockResolvedValue({
      ...page,
      replies: [reply, other],
    });
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    await pane.findByText(other.message);
    const confirmed = { ...other, messageSource: null, kind: "save" as const };
    const restore = () =>
      act(async () =>
        account.notifyChannelHistoryChanged(general, undefined, [confirmed]),
      );
    if (late) await restore();
    const ids = late ? [reply.id] : [reply.id, other.id];
    await act(async () =>
      account.notifyChannelHistoryChanged(
        general,
        undefined,
        [],
        undefined,
        undefined,
        ids.map((postId) => ({ kind: "body", postId })),
      ),
    );
    if (!late) await restore();
    expect(pane.queryByText(reply.message)).toBeNull();
    expect(pane.getByText(root.message)).toBeTruthy();
    expect(pane.getByText(other.message)).toBeTruthy();
  },
);

test.each([true, false])(
  "the open thread recovers its archived root and only newly confirmed replies (reply first: %s)",
  async (replyFirst) => {
    const account = mount(true);
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const thread = await screen.findByRole("complementary", { name: "Thread" });
    const pane = within(thread);
    await pane.findByText(reply.message);
    const next = deferred<typeof page>();
    account.readThreadPage.mockReturnValue(next.promise);
    const publish = (post: typeof root, cachedProjection?: true) =>
      act(async () =>
        account.notifyChannelHistoryChanged(general, undefined, [
          {
            ...post,
            cachedProjection,
            kind: "save",
            rootId: post.rootId || null,
            messageSource: null,
          },
        ]),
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
    expect(pane.queryByText(root.message)).toBeNull();
    expect(pane.queryByText(reply.message)).toBeNull();
    await publish(secondRoot);
    expect(pane.queryByRole("textbox")).toBeNull();
    const fresh = { ...reply, updateAt: 410, message: "Current signed reply" };
    await publish(root, true);
    expect(pane.queryByText(root.message)).toBeNull();
    await publish(fresh, true);
    if (replyFirst) await publish(fresh);
    expect(pane.queryByText(fresh.message)).toBeNull();
    const revised = { ...root, updateAt: 400, message: "Current signed root" };
    await publish(revised);
    expect(await pane.findByText(revised.message)).toBeTruthy();
    expect(pane.queryByText(reply.message)).toBeNull();
    if (!replyFirst) {
      await publish(fresh, true);
      expect(pane.queryByText(fresh.message)).toBeNull();
      await publish(fresh);
    }
    expect(await pane.findByText(fresh.message)).toBeTruthy();
    await act(async () =>
      next.resolve({ ...page, root: revised, replies: [fresh] }),
    );
    expect(await pane.findByText(fresh.message)).toBeTruthy();
    expect(pane.queryByText(reply.message)).toBeNull();
    expect(pane.getByRole("textbox")).toBeTruthy();
  },
);

test("a committed permalink denial hides its reply in the mounted thread", async () => {
  const account = mount(true, true);
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  await within(pane).findByText(reply.message);
  await act(async () =>
    account.notifyChannelHistoryChanged(
      general,
      undefined,
      undefined,
      undefined,
      undefined,
      [{ kind: "body", postId: reply.id }],
    ),
  );
  expect(within(pane).queryByText(reply.message)).toBeNull();
  expect(within(pane).getByText(root.message)).toBeTruthy();
});

test("the workspace offers an explicit return after the last visible message is removed and preserves the channel draft", async () => {
  let releaseDraft!: () => void;
  const draftRead = new Promise<void>((resolve) => {
    releaseDraft = resolve;
  });
  const account = mount(true, true, { draftRead });
  await account.saveDraft({
    channelId: general,
    message: "Stored before opening",
    expectedRevision: null,
  });
  const open = await screen.findByRole("button", {
    name: /Open thread, 1 reply/,
  });
  const pane = screen.getByRole("region", { name: "Channel messages" });
  const row = open.closest("article");
  if (!row) throw Error("Missing message");
  Object.defineProperties(pane, {
    clientHeight: { value: 100 },
    scrollHeight: { value: 500 },
  });
  pane.scrollTop = 100;
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
  row.getBoundingClientRect = () => new DOMRect(0, -8, 100, 36);
  expect(screen.getByText("Opening draft…").className).toBe(
    "draft-announcement",
  );
  expect(
    document.querySelector(".draft-opening[inert] .draft-box"),
  ).toBeTruthy();
  expect(
    screen.queryByRole("textbox", { name: "Message #General…" }),
  ).toBeNull();
  releaseDraft();
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  expect(draft.value).toBe("Stored before opening");
  fireEvent.change(draft, { target: { value: "Keep my draft" } });
  draft.focus();
  const networkCalls = account.refreshChannelHistory.mock.calls.length;
  account.readChannelWindow.mockResolvedValueOnce(null);
  await act(async () => account.notifyChannelHistoryChanged(general));
  expect(
    await screen.findByText(
      "The messages you were reading are no longer available here.",
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Channel messages" })).toBeNull();
  expect(document.activeElement).toBe(draft);
  expect(draft.value).toBe("Keep my draft");
  expect(account.refreshChannelHistory).toHaveBeenCalledTimes(networkCalls);
  fireEvent.click(
    screen.getByRole("button", { name: "Go to latest messages" }),
  );
  expect(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  ).toBeTruthy();
});

async function enterSearch() {
  const trigger = screen.getByRole("button", { name: "Search" });
  fireEvent.click(trigger);
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByRole("combobox"), {
    target: { value: "winter" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Search" }));
  return {
    trigger,
    panel: await screen.findByRole("complementary", { name: "Search results" }),
  };
}
test("one return at a time preserves search, thread and channel, including each draft", async () => {
  const { readSearchTimezone, unmount } = mount(true);
  const channelDraft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  fireEvent.change(channelDraft, { target: { value: "Unsent channel text" } });
  const opener = await screen.findByRole("button", {
    name: /Open thread, 1 reply/,
  });
  fireEvent.click(opener);
  const before = await screen.findByRole("complementary", { name: "Thread" });
  const replyDraft = await within(before).findByRole("textbox", {
    name: "Reply in thread…",
  });
  fireEvent.change(replyDraft, { target: { value: "Unsent thread reply" } });
  const { trigger, panel } = await enterSearch();
  await within(panel).findByText("Found in search");
  const activeBack = androidBack;
  if (process.env.TAURI_ENV_PLATFORM === "android")
    expect(activeBack).toBeTypeOf("function");
  fireEvent.keyDown(trigger, { key: "Escape", isComposing: true });
  trigger.addEventListener("keydown", (event) => event.preventDefault(), {
    once: true,
  });
  fireEvent.keyDown(trigger, { key: "Escape" });
  expect(panel.isConnected).toBe(true);
  const step = () => (activeBack ? act(() => activeBack()) : handleEscape());
  const editQuery = within(panel).getByRole("button", {
    name: /Edit.*winter/i,
  });
  fireEvent.click(editQuery);
  const form = within(await screen.findByRole("dialog"));
  fireEvent.change(form.getByRole("combobox"), {
    target: { value: "unsubmitted" },
  });
  expect(androidBack).toBe(activeBack);
  step();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("complementary", { name: "Search results" })).toBe(
    panel,
  );
  expect(readSearchTimezone).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(editQuery);
  step();
  const restored = await screen.findByRole("complementary", { name: "Thread" });
  expect(
    (
      await within(restored).findByRole<HTMLTextAreaElement>("textbox", {
        name: "Reply in thread…",
      })
    ).value,
  ).toBe("Unsent thread reply");
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: /^Back to results, winter/i }),
  );
  step();
  expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
  expect(document.activeElement).toBe(opener);
  expect(channelDraft.value).toBe("Unsent channel text");
  fireEvent.click(opener);
  expect(
    (
      await screen.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Reply in thread…",
      })
    ).value,
  ).toBe("Unsent thread reply");
  unmount();
  if (activeBack) {
    mount(true);
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const next = await screen.findByRole("complementary", { name: "Thread" });
    act(() => activeBack());
    expect(next.isConnected).toBe(true);
    expect(androidBack).not.toBe(activeBack);
  }
});

test("canceling a pending search edit and the account dialog leaves the channel search results intact", async () => {
  const { readSearchTimezone } = mount(true);
  await screen.findByRole("textbox", { name: "Message #General…" });
  const { panel } = await enterSearch();
  const step = () =>
    androidBack ? act(() => androidBack?.()) : handleEscape();
  await within(panel).findByText("Found in search");
  fireEvent.click(screen.getByRole("button", { name: /account/i }));
  await screen.findByRole("dialog");
  step();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("complementary", { name: "Search results" })).toBe(
    panel,
  );
  fireEvent.click(within(panel).getByRole("button", { name: /Edit.*winter/i }));
  const form = within(await screen.findByRole("dialog"));
  let finish!: (tz: string) => void;
  readSearchTimezone.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.change(form.getByRole("combobox"), {
    target: { value: "pending" },
  });
  fireEvent.click(form.getByRole("button", { name: "Search" }));
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  step();
  await act(async () => finish("UTC"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(within(panel).getByText("winter")).toBeTruthy();
  step();
  expect(panel.isConnected).toBe(false);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: /^Back to results, winter/i }),
  );
  expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
});

test("the wide workspace owns Back only while its thread is open", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1180);
  const listen = vi.mocked(onBackButtonPress);
  listen.mockClear();
  mount(true);
  const opener = await screen.findByRole("button", {
    name: /Open thread, 1 reply/,
  });
  expect(listen).not.toHaveBeenCalled();
  fireEvent.click(opener);
  const pane = await screen.findByRole("complementary", { name: "Thread" });

  if (process.env.TAURI_ENV_PLATFORM === "android") {
    expect(listen).toHaveBeenCalledOnce();
    const [press] = listen.mock.calls[0];
    const subscription = await listen.mock.results[0].value;
    await act(() => press({ canGoBack: false }));
    await waitFor(() => expect(subscription.unregister).toHaveBeenCalledOnce());

    // A queued event from the old listener must not affect the reopened thread.
    fireEvent.click(opener);
    const reopened = await screen.findByRole("complementary", {
      name: "Thread",
    });
    expect(listen).toHaveBeenCalledTimes(2);
    await act(() => press({ canGoBack: false }));
    expect(reopened.isConnected).toBe(true);
    fireEvent.click(
      within(reopened).getByRole("button", { name: "Close thread" }),
    );
  } else {
    expect(listen).not.toHaveBeenCalled();
    fireEvent.keyDown(pane, { key: "Escape" });
  }
  await waitFor(() =>
    expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull(),
  );
  expect(document.activeElement).toBe(opener);
});

test.each([100, 500])(
  "a private answer remains visible at thread scroll offset %i",
  async (offset) => {
    const personal = privateSystem.privateMessages();
    mount(true, true, { privateReplies: personal });
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const thread = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    await thread.findByText(reply.message);
    const pane = thread.getByRole("region", { name: "Replies" });
    let top = offset;
    const height = () =>
      1000 + (pane.querySelector(".private-system-message") ? 100 : 0);
    Object.defineProperties(pane, {
      clientHeight: { value: 500 },
      scrollHeight: { get: height },
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          top = Math.min(value, height() - 500);
        },
      },
    });
    vi.spyOn(pane, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, 390, 500),
    );
    act(() =>
      personal.add({ channelId: general, rootId: root.id }, "Images expanded"),
    );
    expect(within(pane).getByText("Images expanded")).toBeTruthy();
    expect(pane.scrollTop).toBe(offset === 500 ? 600 : offset);
    expect(thread.getAllByText("Images expanded")).toHaveLength(
      offset === 500 ? 1 : 2,
    );
    if (offset === 100) {
      pane.scrollTop = 600;
      fireEvent.scroll(pane);
      expect(thread.getAllByText("Images expanded")).toHaveLength(1);
    }
  },
);

function outsideMentionWorkspace() {
  return mount(true, true, {
    privateReplies: privateSystem.privateMessages(),
    accountEvents: true,
    directoryPermissions: [
      "read_channel_content",
      "manage_public_channel_members",
    ],
    additionalProfiles: [mentionedPerson, secondPerson],
  });
}

test("an outside mention delivered to the open thread uses its own membership address", () =>
  checkOutsideMention(outsideMentionWorkspace(), true));

test.skipIf(isMobile)(
  "an outside mention refreshes the open roster before its next page",
  () => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1280);
    return checkOutsideMention(outsideMentionWorkspace(), false);
  },
);

test("the composer preview batches names that occur only in a local draft", async () => {
  const people = ["draft-first", "draft-second"].map((username, index) =>
    channelProfile({ id: String(index + 1).repeat(26), username }),
  );
  const account = mount(true, true, { additionalProfiles: people });
  const input = await screen.findByRole("textbox", { name: /Message #/ });
  fireEvent.change(input, {
    target: { value: "@draft-first @draft-second @draft-first `@code`" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  const preview = within(
    await screen.findByRole("region", { name: "Message preview" }),
  );
  expect(
    await preview.findByRole("button", { name: "@draft-second" }),
  ).toBeTruthy();
  expect(preview.getAllByRole("button", { name: "@draft-first" })).toHaveLength(
    2,
  );
  expect(
    account.refreshSavedProfiles.mock.calls
      .map(([q]) => q.usernames)
      .filter((q) => q.length),
  ).toEqual([["draft-first", "draft-second"]]);
});

test("thread-only mentions resolve when the channel author batch fails", async () => {
  const author = "v".repeat(26);
  const target = channelProfile({
    id: "t".repeat(26),
    username: "visible-user",
  });
  const account = mount(true, true, {
    rootAuthor: author,
    threadRootText: "Review @visible-user",
    additionalProfiles: [target],
  });
  account.refreshSavedProfiles.mockImplementation(
    async ({ ids, usernames }) => {
      if (ids.includes(author))
        throw new ResponseError(new Response(null, { status: 503 }));
      return usernames.includes(target.username) ? [target] : [];
    },
  );
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  expect(
    await within(pane).findByRole("button", { name: "@visible-user" }),
  ).toBeTruthy();
  const queries = account.refreshSavedProfiles.mock.calls.map(
    ([query]) => query,
  );
  expect(queries.some(({ ids }) => ids.includes(author))).toBe(true);
  expect(queries).toContainEqual({ ids: [], usernames: ["visible-user"] });
});

test.each(["channel", "inbox"])(
  "narrowing an open team invite over a %s thread keeps the menu reachable",
  async (source) => {
    let width = 1180;
    vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(
      () => width,
    );
    const observers = new Map<Element, () => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private callback: () => void) {}
        observe(element: Element) {
          observers.set(element, this.callback);
        }
        unobserve(element: Element) {
          observers.delete(element);
        }
        disconnect() {}
      },
    );
    const account = mount(true, true, {
      directoryPermissions: ["invite_user"],
    });
    const inviteUrl =
      "https://chat.example.test/signup_user_complete/?id=invite";
    account.readTeamInviteLink.mockResolvedValue(inviteUrl);
    if (source === "inbox") {
      inboxRow(account);
      fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
      fireEvent.click(
        await screen.findByRole("button", { name: /Review this build/ }),
      );
    } else {
      fireEvent.click(
        await screen.findByRole("button", { name: /Open thread/ }),
      );
    }
    const thread = await screen.findByRole("complementary", { name: "Thread" });
    const menu = screen.getByRole("button", { name: /^Team menu,/ });
    const workspace = menu.closest(".workspace-window");
    if (!workspace) throw Error("Missing measured workspace");
    const resize = observers.get(workspace);
    if (!resize) throw Error("Missing workspace resize observer");

    fireEvent.click(menu);
    fireEvent.click(
      await screen.findByRole("button", { name: "Invite people" }),
    );
    const invite = await screen.findByRole("dialog", { name: "Invite people" });
    await within(invite).findByText(inviteUrl);
    width = 700;
    act(resize);
    const navigation = workspace.querySelector("[data-drawer-open]");
    expect(navigation?.getAttribute("data-drawer-open")).toBe("true");
    expect(thread.isConnected).toBe(true);

    fireEvent(invite, new Event("cancel", { cancelable: true }));
    expect(invite.isConnected).toBe(false);
    expect(navigation?.getAttribute("data-drawer-open")).toBe("true");
    expect(document.activeElement).toBe(menu);
    fireEvent.click(screen.getByRole("button", { name: "Close channels" }));
    expect(thread.isConnected).toBe(true);
    expect(workspace.querySelector("[data-drawer-open]")).toBeNull();
  },
);

test("the open team invite follows the confirmed email invitation setting", async () => {
  const account = mount(true, true, {
    directoryPermissions: ["invite_user", "add_user_to_team"],
  });
  account.readTeamInviteLink.mockResolvedValue(
    "https://chat.example.test/join",
  );
  account.setServerPolicy({ status: "loading", value: null });
  fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Invite people" }));
  const invite = await screen.findByRole("dialog", { name: "Invite people" });
  const picker = within(invite);
  const search = picker.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "lin@example.test" } });
  expect(picker.queryByRole("checkbox", { name: /lin@example/ })).toBeNull();

  account.setServerPolicy({
    status: "ready",
    value: workspaceServerPolicy({ EnableEmailInvitations: "true" }, {}),
  });
  const address = await picker.findByRole("checkbox", {
    name: /lin@example.*Email invitation/,
  });
  expect(address).toBeTruthy();
  expect(screen.getByRole("dialog", { name: "Invite people" })).toBe(invite);

  account.setServerPolicy({
    status: "ready",
    value: workspaceServerPolicy({ EnableEmailInvitations: "false" }, {}),
  });
  expect(picker.queryByRole("checkbox", { name: /lin@example/ })).toBeNull();
  expect(
    picker.getByText("Email invitations are turned off on this server."),
  ).toBeTruthy();
});

test("the open team invite follows the confirmed guest invitation setting", async () => {
  const account = mount(true, true, {
    directoryPermissions: ["add_user_to_team", "invite_guest"],
  });
  account.setServerPolicy({ status: "loading", value: null });
  fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Invite people" }));
  const dialog = await screen.findByRole("dialog", { name: "Invite people" });
  const picker = within(dialog);
  expect(picker.queryByRole("tab", { name: "Guests" })).toBeNull();
  const memberSearch = picker.getByRole("searchbox");
  memberSearch.focus();

  account.setServerPolicy({
    status: "ready",
    value: workspaceServerPolicy(
      { EnableEmailInvitations: "true", EnableGuestAccounts: "true" },
      { IsLicensed: "true", GuestAccounts: "true" },
    ),
  });
  const guestTab = await picker.findByRole("tab", { name: "Guests" });
  expect(document.activeElement).toBe(memberSearch);
  fireEvent.click(guestTab);
  const search = picker.getByRole("searchbox", { name: "Guest email address" });
  fireEvent.change(search, { target: { value: "guest@example.test" } });
  fireEvent.keyDown(search, { key: "Enter" });

  account.setServerPolicy({
    status: "ready",
    value: workspaceServerPolicy({ EnableGuestAccounts: "false" }, {}),
  });
  expect(screen.getByRole("dialog", { name: "Invite people" })).toBe(dialog);
  expect(
    picker.getByRole<HTMLInputElement>("checkbox", { name: /guest@example/ })
      .checked,
  ).toBe(true);
  expect(
    picker.getByText("Guest invitations are unavailable for this team."),
  ).toBeTruthy();
  const invite = picker.getByRole("button", { name: "Invite" });
  expect(invite.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(invite);
  expect(account.inviteTeamGuests).not.toHaveBeenCalled();
  guestTab.focus();
  fireEvent.keyDown(guestTab, { key: "ArrowLeft" });
  const memberTab = picker.getByRole("tab", { name: "Members" });
  expect(document.activeElement).toBe(memberTab);
  expect(memberTab.getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(memberTab, { key: "ArrowRight" });
  expect(document.activeElement).toBe(guestTab);
  expect(
    picker.getByRole<HTMLInputElement>("checkbox", { name: /guest@example/ })
      .checked,
  ).toBe(true);
});

test.each(["cold", "cached"] as const)(
  "the team menu picker offers the link and guests without member-add permission (%s)",
  async (start) => {
    const account = mount(true, true, {
      directoryPermissions: ["invite_user", "invite_guest"],
    });
    const link = "https://chat.example.test/join";
    account.readTeamInviteLink.mockResolvedValue(link);
    account.setServerPolicy(
      start === "cold"
        ? { status: "loading", value: null }
        : {
            status: "refreshing",
            value: workspaceServerPolicy(
              { EnableEmailInvitations: "true" },
              {},
            ),
          },
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Invite people" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Invite people" });
    const picker = within(dialog);
    expect(await picker.findByText(link)).toBeTruthy();
    expect(picker.queryByRole("tab", { name: "Guests" })).toBeNull();
    expect(picker.queryByRole("searchbox")).toBeNull();
    expect(picker.queryByRole("button", { name: "Add" })).toBeNull();
    const copy = picker.getByRole("button", { name: "Copy link" });
    copy.focus();
    account.setServerPolicy({
      status: "ready",
      value: workspaceServerPolicy(
        { EnableEmailInvitations: "true", EnableGuestAccounts: "true" },
        { IsLicensed: "true", GuestAccounts: "true" },
      ),
    });
    const guests = await picker.findByRole("tab", { name: "Guests" });
    expect(screen.getByRole("dialog", { name: "Invite people" })).toBe(dialog);
    expect(document.activeElement).toBe(copy);
    fireEvent.click(guests);
    expect(
      picker.getByRole("searchbox", { name: "Guest email address" }),
    ).toBeTruthy();
    expect(picker.queryByText(link)).toBeNull();
  },
);

test("the guest chooser keeps the current default when opened during a policy read", async () => {
  const account = mount(true, true, {
    directoryPermissions: ["invite_guest", "manage_public_channel_members"],
  });
  const policies = deferred<ReadonlyMap<string, boolean>>();
  account.readGuestInviteChannelPolicies.mockReturnValue(policies.promise);
  account.setServerPolicy({
    status: "ready",
    value: workspaceServerPolicy(
      { EnableEmailInvitations: "true", EnableGuestAccounts: "true" },
      { IsLicensed: "true", GuestAccounts: "true" },
    ),
  });
  fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Invite people" }));
  const picker = within(
    await screen.findByRole("dialog", { name: "Invite people" }),
  );
  fireEvent.click(picker.getByRole("button", { name: "Choose" }));
  await picker.findByText("Loading channels…");
  await act(async () => policies.resolve(new Map([[general, false]])));
  const current = await picker.findByRole<HTMLInputElement>("checkbox", {
    name: "General",
  });
  expect(current.checked).toBe(true);
  fireEvent.click(current);
  fireEvent.click(picker.getByRole("button", { name: "Back" }));
  fireEvent.click(picker.getByRole("button", { name: "Choose" }));
  expect(
    (await picker.findByRole<HTMLInputElement>("checkbox", { name: "General" }))
      .checked,
  ).toBe(false);
});

test("the guest chooser adds the current channel after a policy retry without replacing a public selection", async () => {
  const support = "s".repeat(26);
  const account = mount(true, true, {
    directoryPermissions: ["invite_guest", "manage_public_channel_members"],
  });
  let policyAvailable = false;
  account.readGuestInviteChannelPolicies.mockImplementation(async () => {
    if (!policyAvailable) throw new Error("network");
    return new Map([[general, false]]);
  });
  account.searchGuestInviteChannels.mockResolvedValue([
    {
      id: support,
      kind: "O",
      name: "support",
      displayName: "Support",
      purpose: "",
      deleteAt: 0,
      membershipGoverned: false,
    },
  ]);
  account.setServerPolicy({
    status: "ready",
    value: workspaceServerPolicy(
      { EnableEmailInvitations: "true", EnableGuestAccounts: "true" },
      { IsLicensed: "true", GuestAccounts: "true" },
    ),
  });
  fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Invite people" }));
  const picker = within(
    await screen.findByRole("dialog", { name: "Invite people" }),
  );
  fireEvent.click(picker.getByRole("button", { name: "Choose" }));
  const retry = await picker.findByRole("button", { name: "Retry" });
  const search = picker.getByRole("searchbox", { name: "Find a channel" });
  fireEvent.change(search, { target: { value: "Support" } });
  fireEvent.click(await picker.findByRole("checkbox", { name: "Support" }));
  policyAvailable = true;
  fireEvent.click(retry);
  fireEvent.change(search, { target: { value: "" } });
  expect(
    (await picker.findByRole<HTMLInputElement>("checkbox", { name: "General" }))
      .checked,
  ).toBe(true);
  fireEvent.click(picker.getByRole("button", { name: "Back" }));
  await picker.findByText("General, Support", { exact: true });
});

test.each([
  "joined policies",
  "public search",
  "search after joined denial",
  "reconnect after joined denial",
  "joined read started before search denial",
  "search denied after joined read",
  "search started before joined denial",
] as const)(
  "the guest chooser applies a denial for a joined public channel from %s",
  async (deniedBy) => {
    const account = mount(true, true, {
      leaveRule: "town-square",
      directoryPermissions: ["invite_guest", "manage_public_channel_members"],
      serverPolicy: {
        status: "ready",
        value: workspaceServerPolicy(
          { EnableEmailInvitations: "true", EnableGuestAccounts: "true" },
          { IsLicensed: "true", GuestAccounts: "true" },
        ),
      },
    });
    const eligible = new Map([
      [general, false],
      [design, false],
    ]);
    const policies = account.readGuestInviteChannelPolicies;
    policies.mockResolvedValue(eligible);
    const email = "guest@example.test";
    account.inviteTeamGuests.mockResolvedValue({
      kind: "results",
      results: new Map([[email, "accepted"]]),
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Invite people" }),
    );
    const picker = within(
      await screen.findByRole("dialog", { name: "Invite people" }),
    );
    await picker.findByRole("button", { name: "Change" });
    const openChannels = () =>
      fireEvent.click(picker.getByRole("button", { name: "Change" }));
    openChannels();
    fireEvent.click(await picker.findByRole("checkbox", { name: "Design" }));
    fireEvent.click(picker.getByRole("button", { name: "Back" }));
    const address = picker.getByRole("searchbox", {
      name: "Guest email address",
    });
    fireEvent.change(address, { target: { value: email } });
    fireEvent.keyDown(address, { key: "Enter" });
    const invite = picker.getByRole("button", { name: "Invite" });
    await waitFor(() =>
      expect(invite.getAttribute("aria-disabled")).toBe("false"),
    );

    const governed = new Map([
      [general, false],
      [design, true],
    ]);
    const pending = deferred<typeof governed>();
    policies.mockReturnValueOnce(pending.promise).mockResolvedValue(governed);
    const reads = policies.mock.calls.length;
    openChannels();
    await waitFor(() => expect(policies).toHaveBeenCalledTimes(reads + 1));
    const restoredBySearch = deniedBy === "search after joined denial";
    if (
      deniedBy !== "joined policies" &&
      deniedBy !== "reconnect after joined denial"
    ) {
      const governedDesign = {
        id: design,
        kind: "O" as const,
        name: "design",
        displayName: "Design",
        purpose: "",
        deleteAt: 0,
        membershipGoverned: true,
      };
      const eligibleDesign = { ...governedDesign, membershipGoverned: false };
      const searchResult = deferred<(typeof governedDesign)[]>();
      account.searchGuestInviteChannels.mockReturnValueOnce(
        searchResult.promise,
      );
      const search = picker.getByRole("searchbox", { name: "Find a channel" });
      fireEvent.change(search, { target: { value: "Design" } });
      await waitFor(() =>
        expect(
          account.searchGuestInviteChannels,
        ).toHaveBeenCalledExactlyOnceWith(
          team.id,
          "Design",
          expect.any(AbortSignal),
        ),
      );
      if (deniedBy === "search denied after joined read") {
        await act(async () => pending.resolve(eligible));
        await act(async () => searchResult.resolve([governedDesign]));
      } else if (deniedBy === "search started before joined denial") {
        await act(async () => pending.resolve(governed));
        await act(async () => searchResult.resolve([eligibleDesign]));
      } else {
        await act(async () => searchResult.resolve([governedDesign]));
        if (restoredBySearch) await act(async () => pending.resolve(governed));
        else if (deniedBy === "joined read started before search denial")
          await act(async () => pending.resolve(eligible));
        else {
          await act(async () => pending.reject(new Error("network")));
          await picker.findByText("Couldn’t load channels.");
        }
      }
      fireEvent.change(search, { target: { value: "" } });
      expect(picker.queryByRole("checkbox", { name: "Design" })).toBeNull();
      expect(
        picker.getByRole<HTMLInputElement>("checkbox", { name: "General" })
          .checked,
      ).toBe(true);
      account.searchGuestInviteChannels.mockResolvedValueOnce([eligibleDesign]);
      fireEvent.change(search, { target: { value: "design" } });
      const restored = await picker.findByRole<HTMLInputElement>("checkbox", {
        name: "Design",
      });
      expect(restored.checked).toBe(false);
      if (restoredBySearch) {
        fireEvent.click(restored);
        fireEvent.change(search, { target: { value: "" } });
        expect(
          picker.getByRole<HTMLInputElement>("checkbox", { name: "Design" })
            .checked,
        ).toBe(true);
      }
    } else {
      fireEvent.click(picker.getByRole("button", { name: "Back" }));
      expect(invite.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(invite);
      expect(account.inviteTeamGuests).not.toHaveBeenCalled();

      await act(async () => pending.resolve(governed));
      await picker.findByText(
        "A selected channel is no longer available. Review your selection.",
      );
      expect(invite.getAttribute("aria-disabled")).toBe("true");
      const reconnected = deniedBy === "reconnect after joined denial";
      if (reconnected) {
        const recovery = deferred<typeof eligible>();
        policies
          .mockReturnValueOnce(recovery.promise)
          .mockResolvedValue(eligible);
        await act(async () => account.setOnline(false));
        await act(async () => account.setOnline(true));
        await waitFor(() => expect(policies).toHaveBeenCalledTimes(reads + 2));
        await act(async () => recovery.resolve(eligible));
        await picker.findByText(
          "A selected channel is no longer available. Review your selection.",
        );
        expect(invite.getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(invite);
        expect(account.inviteTeamGuests).not.toHaveBeenCalled();
      }
      openChannels();
      expect(
        picker.getByRole<HTMLInputElement>("checkbox", { name: "General" })
          .checked,
      ).toBe(true);
      if (reconnected) {
        const restored = await picker.findByRole<HTMLInputElement>("checkbox", {
          name: "Design",
        });
        expect(restored.checked).toBe(false);
      } else {
        expect(picker.queryByRole("checkbox", { name: "Design" })).toBeNull();
      }
    }
    fireEvent.click(picker.getByRole("button", { name: "Back" }));
    expect(
      picker.getByRole<HTMLInputElement>("checkbox", {
        name: /guest@example.test/,
      }).checked,
    ).toBe(true);
    await waitFor(() =>
      expect(invite.getAttribute("aria-disabled")).toBe("false"),
    );
    fireEvent.click(invite);
    await waitFor(() =>
      expect(account.inviteTeamGuests).toHaveBeenCalledExactlyOnceWith(
        team.id,
        restoredBySearch ? [general, design] : [general],
        [email],
        expect.any(AbortSignal),
      ),
    );
  },
);

test("the guest chooser blocks held Enter between Back and Change", async () => {
  const account = mount(true, true, {
    leaveRule: "town-square",
    directoryPermissions: ["invite_guest", "manage_public_channel_members"],
  });
  account.readGuestInviteChannelPolicies.mockResolvedValue(
    new Map([[general, false]]),
  );
  account.setServerPolicy({
    status: "ready",
    value: workspaceServerPolicy(
      { EnableEmailInvitations: "true", EnableGuestAccounts: "true" },
      { IsLicensed: "true", GuestAccounts: "true" },
    ),
  });
  fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Invite people" }));
  const picker = within(
    await screen.findByRole("dialog", { name: "Invite people" }),
  );
  await picker.findByRole("button", { name: "Change" });
  const openChannels = () =>
    fireEvent.click(picker.getByRole("button", { name: "Change" }));
  openChannels();
  const back = picker.getByRole("button", { name: "Back" });
  back.focus();
  expect(fireEvent.keyDown(back, { key: "Enter", repeat: true })).toBe(false);
  expect(fireEvent.keyDown(back, { key: "Enter" })).toBe(true);
  fireEvent.click(back);
  const change = picker.getByRole("button", { name: "Change" });
  await waitFor(() => expect(document.activeElement).toBe(change));
  expect(fireEvent.keyDown(change, { key: "Enter", repeat: true })).toBe(false);
  expect(fireEvent.keyDown(change, { key: "Enter" })).toBe(true);
  openChannels();
  expect(picker.getByRole("button", { name: "Back" })).toBeTruthy();
});

test("the guest chooser finds joined channels by their Mattermost names", async () => {
  const account = mount(true, true, {
    leaveRule: "town-square",
    directoryPermissions: ["invite_guest", "manage_public_channel_members"],
  });
  account.readGuestInviteChannelPolicies.mockResolvedValue(
    new Map([
      [general, false],
      [design, false],
    ]),
  );
  account.setServerPolicy({
    status: "ready",
    value: workspaceServerPolicy(
      { EnableEmailInvitations: "true", EnableGuestAccounts: "true" },
      { IsLicensed: "true", GuestAccounts: "true" },
    ),
  });
  fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Invite people" }));
  const picker = within(
    await screen.findByRole("dialog", { name: "Invite people" }),
  );
  fireEvent.click(await picker.findByRole("button", { name: "Change" }));
  await picker.findByRole("checkbox", { name: "Design" });
  fireEvent.change(picker.getByRole("searchbox", { name: "Find a channel" }), {
    target: { value: "TOWN-SQUARE" },
  });
  expect(picker.getByRole("checkbox", { name: "General" })).toBeTruthy();
  expect(picker.queryByRole("checkbox", { name: "Design" })).toBeNull();
});

test.each([
  "selected",
  "unavailable",
  "network",
  "removed",
  "reselected",
  "restored",
  "restored-in-chooser",
  "focused",
  "focus-moved",
] as const)(
  "the guest chooser keeps eligible selections after public search (%s)",
  async (publicResult) => {
    const support = "s".repeat(26);
    const account = mount(true, true, {
      directoryPermissions: ["invite_guest", "manage_public_channel_members"],
    });
    account.readGuestInviteChannelPolicies.mockResolvedValue(
      new Map([
        [general, true],
        [design, false],
      ]),
    );
    const foundSupport = [
      {
        id: support,
        kind: "O" as const,
        name: "support",
        displayName: "Support",
        purpose: "",
        deleteAt: 0,
        membershipGoverned: false,
      },
    ];
    const searchPublic = account.searchGuestInviteChannels;
    searchPublic.mockResolvedValueOnce(foundSupport).mockResolvedValueOnce([]);
    account.inviteTeamGuests.mockResolvedValue({
      kind: "results",
      results: new Map([["guest@example.test", "accepted"]]),
    });
    account.setServerPolicy({
      status: "ready",
      value: workspaceServerPolicy(
        { EnableEmailInvitations: "true", EnableGuestAccounts: "true" },
        { IsLicensed: "true", GuestAccounts: "true" },
      ),
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Invite people" }),
    );
    const picker = within(
      await screen.findByRole("dialog", { name: "Invite people" }),
    );
    fireEvent.click(picker.getByRole("button", { name: "Choose" }));
    const joined = await picker.findByRole("checkbox", { name: "Design" });
    expect(picker.queryByRole("checkbox", { name: "General" })).toBeNull();
    expect((joined as HTMLInputElement).checked).toBe(false);
    fireEvent.click(joined);
    fireEvent.change(
      picker.getByRole("searchbox", { name: "Find a channel" }),
      {
        target: { value: "Support" },
      },
    );
    const publicChannel = await picker.findByRole("checkbox", {
      name: "Support",
    });
    expect(account.searchGuestInviteChannels).toHaveBeenCalledExactlyOnceWith(
      team.id,
      "Support",
      expect.any(AbortSignal),
    );
    fireEvent.click(publicChannel);
    fireEvent.change(
      picker.getByRole("searchbox", { name: "Find a channel" }),
      {
        target: { value: "No match" },
      },
    );
    await picker.findByText("No matching channels.");
    fireEvent.click(picker.getByRole("button", { name: "Back" }));
    await Promise.resolve();
    const address = picker.getByRole("searchbox", {
      name: "Guest email address",
    });
    fireEvent.change(address, { target: { value: "guest@example.test" } });
    fireEvent.keyDown(address, { key: "Enter" });
    const invite = picker.getByRole("button", { name: "Invite" });
    if (publicResult !== "selected") {
      const eligibility = deferred<boolean>();
      const recheck = account.readGuestInvitePublicChannelEligibility;
      recheck.mockReturnValueOnce(eligibility.promise);
      fireEvent.click(picker.getByRole("button", { name: "Change" }));
      expect(recheck).toHaveBeenCalledExactlyOnceWith(
        team.id,
        support,
        expect.any(AbortSignal),
      );
      expect(searchPublic).toHaveBeenCalledTimes(2);
      if (publicResult === "reselected") {
        searchPublic.mockResolvedValueOnce(foundSupport);
        fireEvent.change(
          picker.getByRole("searchbox", { name: "Find a channel" }),
          { target: { value: "Support" } },
        );
        await waitFor(() => expect(searchPublic).toHaveBeenCalledTimes(3));
        const selected = await picker.findByRole<HTMLInputElement>("checkbox", {
          name: "Support",
        });
        expect(selected.checked).toBe(true);
        expect(
          picker.getAllByRole("checkbox", { name: "Support" }),
        ).toHaveLength(1);
        fireEvent.click(selected);
        fireEvent.click(selected);
        expect(selected.checked).toBe(true);
      }
      const restoringChannel =
        publicResult === "restored" || publicResult === "restored-in-chooser";
      if (restoringChannel) {
        const channelSearch = picker.getByRole("searchbox", {
          name: "Find a channel",
        });
        const staleSearch = deferred<typeof foundSupport>();
        searchPublic.mockReturnValueOnce(staleSearch.promise);
        fireEvent.change(channelSearch, { target: { value: "Support" } });
        await waitFor(() => expect(searchPublic).toHaveBeenCalledTimes(3));
        const retained = picker.getByRole<HTMLInputElement>("checkbox", {
          name: "Support",
        });
        expect(retained.checked).toBe(true);
        if (publicResult === "restored") fireEvent.click(retained);
        await act(async () => eligibility.resolve(false));
        await act(async () => staleSearch.resolve(foundSupport));
        await picker.findByText("No matching channels.");
        expect(picker.queryByRole("checkbox", { name: "Support" })).toBeNull();

        searchPublic.mockResolvedValueOnce(foundSupport);
        fireEvent.change(channelSearch, { target: { value: "support" } });
        const restored = await picker.findByRole<HTMLInputElement>("checkbox", {
          name: "Support",
        });
        expect(restored.checked).toBe(false);
        fireEvent.click(restored);
        expect(restored.checked).toBe(true);
      }
      if (publicResult === "removed") {
        await act(async () => eligibility.resolve(true));
        searchPublic.mockRejectedValueOnce(new Error("network"));
        fireEvent.change(
          picker.getByRole("searchbox", { name: "Find a channel" }),
          { target: { value: "Renamed" } },
        );
        await picker.findByText("Couldn’t search public channels.");
        const selected = picker.getByRole<HTMLInputElement>("checkbox", {
          name: "Support",
        });
        expect(selected.checked).toBe(true);
        selected.focus();
        fireEvent.click(selected);
        expect(picker.queryByRole("checkbox", { name: "Support" })).toBeNull();
        await waitFor(() =>
          expect(document.activeElement).toBe(
            picker.getByRole("heading", { name: "Channels for the guest" }),
          ),
        );
        const searchRetry = deferred<typeof foundSupport>();
        searchPublic.mockReturnValueOnce(searchRetry.promise);
        const retry = picker.getByRole("button", { name: "Retry" });
        retry.focus();
        fireEvent.click(retry);
        await waitFor(() => expect(retry.isConnected).toBe(false));
        expect(document.activeElement).toBe(
          picker.getByRole("heading", { name: "Channels for the guest" }),
        );
        await act(async () => searchRetry.resolve([]));
      }
      const recheckInChooser =
        publicResult === "focused" || publicResult === "focus-moved";
      if (recheckInChooser) {
        const selected = picker.getByRole("checkbox", { name: "Support" });
        selected.focus();
        expect(document.activeElement).toBe(selected);
        const search = picker.getByRole("searchbox", {
          name: "Find a channel",
        });
        if (publicResult === "focus-moved") {
          search.focus();
          expect(document.activeElement).toBe(search);
        }
        await act(async () => eligibility.resolve(false));
        expect(picker.queryByRole("checkbox", { name: "Support" })).toBeNull();
        await waitFor(() =>
          expect(document.activeElement).toBe(
            publicResult === "focused"
              ? picker.getByRole("heading", { name: "Channels for the guest" })
              : search,
          ),
        );
      }
      fireEvent.click(picker.getByRole("button", { name: "Back" }));
      if (
        publicResult !== "removed" &&
        !restoringChannel &&
        !recheckInChooser
      ) {
        expect(invite.getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(invite);
        expect(account.inviteTeamGuests).not.toHaveBeenCalled();
        fireEvent.click(picker.getByRole("button", { name: "Change" }));
        expect(recheck).toHaveBeenCalledTimes(1);
        fireEvent.click(picker.getByRole("button", { name: "Back" }));
        if (publicResult === "unavailable" || publicResult === "reselected") {
          await act(async () => eligibility.resolve(false));
          await picker.findByText(
            "A selected channel is no longer available. Review your selection.",
            { exact: false },
          );
          expect(invite.getAttribute("aria-disabled")).toBe("true");
          fireEvent.click(picker.getByRole("button", { name: "Change" }));
          const available = picker.getByRole<HTMLInputElement>("checkbox", {
            name: "Design",
          });
          expect(available.checked).toBe(true);
          fireEvent.click(picker.getByRole("button", { name: "Back" }));
        } else {
          await act(async () => eligibility.reject(new Error("network")));
          await picker.findByText("Couldn’t recheck the selected channels.", {
            exact: false,
          });
        }
      }
      expect(
        picker.getByRole<HTMLInputElement>("checkbox", {
          name: /guest@example.test/,
        }).checked,
      ).toBe(true);
      await waitFor(() =>
        expect(invite.getAttribute("aria-disabled")).toBe("false"),
      );
    }
    fireEvent.click(invite);
    await waitFor(() =>
      expect(account.inviteTeamGuests).toHaveBeenCalledExactlyOnceWith(
        team.id,
        [
          "unavailable",
          "reselected",
          "removed",
          "focused",
          "focus-moved",
        ].includes(publicResult)
          ? [design]
          : [design, support],
        ["guest@example.test"],
        expect.any(AbortSignal),
      ),
    );
  },
);

test.each(["open", "reopened"])(
  "the team menu picker receives a fresh confirmation of the same email setting (%s)",
  async (pickerState) => {
    const account = mount(true, true, {
      directoryPermissions: ["invite_user", "add_user_to_team"],
    });
    account.readTeamInviteLink.mockResolvedValue(
      "https://chat.example.test/join",
    );
    account.inviteTeamEmails.mockResolvedValueOnce({ kind: "disabled" });
    const server = {
      status: "ready",
      value: workspaceServerPolicy({ EnableEmailInvitations: "true" }, {}),
    } as const;
    account.setServerPolicy(server, {});
    fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Invite people" }),
    );
    const picker = within(
      await screen.findByRole("dialog", { name: "Invite people" }),
    );
    const search = picker.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "lin@example.test" } });
    fireEvent.keyDown(search, { key: "Enter" });
    fireEvent.click(picker.getByRole("button", { name: "Invite" }));
    await picker.findByText("Couldn’t send");
    const address = picker.getByRole<HTMLInputElement>("checkbox", {
      name: /lin@example/,
    });
    expect(address.disabled).toBe(true);

    const confirmation = {};
    if (pickerState === "open") {
      account.setServerPolicy(server, confirmation);
      expect(address.disabled).toBe(false);
      return;
    }
    fireEvent.click(picker.getByRole("button", { name: "Close" }));
    account.setServerPolicy(server, confirmation);
    account.setServerPolicy({ ...server, status: "refreshing" }, confirmation);
    fireEvent.click(screen.getByRole("button", { name: /^Team menu,/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Invite people" }),
    );
    const reopened = within(
      await screen.findByRole("dialog", { name: "Invite people" }),
    );
    fireEvent.change(reopened.getByRole("searchbox"), {
      target: { value: "new@example.test" },
    });
    expect(
      reopened.getByRole("checkbox", { name: /new@example.*Email invitation/ }),
    ).toBeTruthy();
    expect(
      reopened.queryByText("Email invitations are turned off on this server."),
    ).toBeNull();
  },
);

test("the team menu gives a guest the signed roster and returns focus to the updated profile row", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(914);
  const member = channelProfile({
    id: "v".repeat(26),
    username: "vera",
    updateAt: 100,
  });
  const account = mount(true, true, {
    additionalProfiles: [member],
    leaveRule: "guest",
  });
  account.readTeamMemberDirectory.mockResolvedValue({
    members: [{ profile: member, role: { kind: "hidden" } }],
    nextPage: null,
  });
  account.refreshVisiblePerson.mockResolvedValue({
    ...member,
    username: "vera-updated",
    updateAt: 101,
  });
  const menu = await screen.findByRole("button", { name: /^Team menu,/ });
  fireEvent.click(menu);
  fireEvent.click(await screen.findByRole("button", { name: "Team members" }));
  const dialog = await screen.findByRole("dialog", { name: "Team members" });
  expect(dialog.dataset.presentation).toBe(isMobile ? "screen" : undefined);
  const roster = within(dialog);
  const row = await roster.findByRole("button", { name: /@vera/ });
  row.focus();
  expect(fireEvent.keyDown(row, { key: "Enter", repeat: true })).toBe(false);
  fireEvent.click(row);
  const profile = await screen.findByRole("dialog", { name: "Profile" });
  await within(profile).findByText("@vera-updated");
  const closeProfile = within(profile).getByRole("button", { name: "Close" });
  expect(fireEvent.keyDown(closeProfile, { key: "Enter", repeat: true })).toBe(
    false,
  );
  fireEvent.click(closeProfile);
  await waitFor(() => expect(document.activeElement).toBe(row));
  expect(roster.getByRole("button", { name: /@vera-updated/ })).toBe(row);
  expect(roster.queryByText("@vera")).toBeNull();
  expect(account.readTeamMemberDirectory).toHaveBeenCalledExactlyOnceWith(
    team.id,
    { kind: "page", page: 0 },
    expect.any(AbortSignal),
  );
  fireEvent.click(roster.getByRole("button", { name: "Close" }));
  expect(document.activeElement).toBe(menu);
  expect(fireEvent.keyDown(menu, { key: "Enter", repeat: true })).toBe(false);
  expect(screen.queryByRole("button", { name: "Team members" })).toBeNull();
});

test("sending a message from a team member profile closes the roster and focuses the conversation", async () => {
  const person = channelProfile({
    id: foreign,
    username: "vera",
    firstName: "Vera",
  });
  const account = mount(true, true, {
    directDesign: true,
    directProfile: person,
  });
  account.readTeamMemberDirectory.mockResolvedValue({
    members: [
      {
        profile: person,
        role: { kind: "known", schemeAdmin: false, schemeGuest: false },
      },
    ],
    nextPage: null,
  });
  account.refreshVisiblePerson.mockResolvedValue(person);
  fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Team members" }));
  const roster = within(
    await screen.findByRole("dialog", { name: "Team members" }),
  );
  fireEvent.click(await roster.findByRole("button", { name: /@vera/ }));
  const profile = within(
    await screen.findByRole("dialog", { name: "Profile" }),
  );
  fireEvent.click(await profile.findByRole("button", { name: "Send message" }));
  await waitFor(() => {
    expect(account.selectSidebarChannel).toHaveBeenCalledWith(team.id, design);
    expect(screen.queryByRole("dialog", { name: "Team members" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
    expect(
      document.activeElement?.closest(".channels-conversation"),
    ).toBeTruthy();
  });
  expect(account.openRecipientConversation).not.toHaveBeenCalled();
});

test.each(["profile", "background"] as const)(
  "a confirmed %s refusal clears the team roster row and preserves focus",
  async (source) => {
    const person = channelProfile({
      id: foreign,
      username: "vera",
      firstName: "Vera",
    });
    const account = mount(true, true, { additionalProfiles: [person] });
    account.readTeamMemberDirectory.mockResolvedValue({
      members: [
        {
          profile: person,
          role: { kind: "known", schemeAdmin: true, schemeGuest: false },
        },
      ],
      nextPage: null,
    });
    account.refreshVisiblePerson.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Team members" }),
    );
    const roster = within(
      await screen.findByRole("dialog", { name: "Team members" }),
    );
    const row = await roster.findByRole("button", { name: /@vera/ });
    row.focus();
    if (source === "profile") {
      fireEvent.click(row);
      const profile = within(
        await screen.findByRole("dialog", { name: "Profile" }),
      );
      await profile.findByRole("heading", { name: "Profile unavailable" });
      fireEvent.click(profile.getByRole("button", { name: "Close" }));
    } else {
      const read = accountProfilesFor(account.lifetime).begin([person.id]);
      act(() => read.publish([person.id], () => undefined, "exact"));
      read.stop();
    }
    const unavailable = roster.getByRole("button", {
      name: "Profile unavailable",
    });
    expect(unavailable).toBe(row);
    expect(document.activeElement).toBe(row);
    expect(unavailable.getAttribute("aria-disabled")).toBe("true");
    expect(unavailable.tabIndex).toBe(-1);
    expect(unavailable.querySelector("img")).toBeNull();
    expect(fireEvent.keyDown(unavailable, { key: "Enter" })).toBe(false);
    fireEvent.click(unavailable);
    expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
    expect(account.refreshVisiblePerson).toHaveBeenCalledTimes(
      source === "profile" ? 1 : 0,
    );
  },
);

test("reopening the team roster after a renewed signed grant shows the confirmed profile", async () => {
  const listed = channelProfile({
    id: foreign,
    username: "old-name",
    updateAt: 100,
  });
  const confirmed = {
    ...channelProfile({ id: foreign, username: "new-name", updateAt: 101 }),
    nameObservation: "3",
  };
  const account = mount(true, true, { additionalProfiles: [listed] });
  const authors = accountProfilesFor(account.lifetime);
  const result = {
    members: [{ profile: listed, role: { kind: "hidden" } as const }],
    nextPage: null,
  };
  account.readTeamMemberDirectory.mockResolvedValueOnce(result);
  account.readTeamMemberDirectory.mockImplementationOnce(async () => {
    const read = authors.begin([foreign]);
    read.observeVisibility({
      [foreign]: { deniedThrough: "2", grantedThrough: "3" },
    });
    read.publish([foreign], () => confirmed, "exact");
    read.stop();
    return result;
  });
  account.refreshVisiblePerson.mockResolvedValue(confirmed);
  const menu = await screen.findByRole("button", { name: /^Team menu,/ });
  const open = async () => {
    fireEvent.click(menu);
    fireEvent.click(
      await screen.findByRole("button", { name: "Team members" }),
    );
    return within(await screen.findByRole("dialog", { name: "Team members" }));
  };
  const first = await open();
  const button = await first.findByRole("button", { name: /@old-name/ });
  const refusal = authors.begin([foreign]);
  act(() => {
    refusal.observeVisibility({
      [foreign]: { deniedThrough: "2", grantedThrough: "0" },
    });
    refusal.publish([foreign], () => undefined, "exact");
  });
  refusal.stop();
  expect(first.getByRole("button", { name: "Profile unavailable" })).toBe(
    button,
  );
  fireEvent.click(first.getByRole("button", { name: "Close" }));
  const reopened = await open();
  fireEvent.click(await reopened.findByRole("button", { name: /@new-name/ }));
  expect(reopened.queryByText("@old-name")).toBeNull();
  expect(reopened.queryByText("Profile unavailable")).toBeNull();
  expect(
    within(await screen.findByRole("dialog", { name: "Profile" })).getByText(
      "@new-name",
    ),
  ).toBeTruthy();
});

test("published mentions batch signed identities before looking up a group and open the same profile in channel and thread", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1180);
  const vera = channelProfile({ id: "v".repeat(26), username: "vera" });
  const message =
    '**@vera**, @ops.team. @vera! @ops.team @here `@code` [@label](https://example.test) name@example.test "first :wave: a@b.test @hidden"@example.test';
  const pendingProfiles = deferred<ReturnType<typeof channelProfile>[]>();
  const account = mount(true, true, {
    contents: { message },
    threadRootText: message,
    additionalProfiles: [vera],
    directoryPermissions: ["use_group_mentions"],
    mentionGroups: ["ops.team"],
  });
  account.refreshSavedProfiles.mockImplementation(async ({ usernames }) =>
    usernames.length ? pendingProfiles.promise : [],
  );
  account.refreshVisiblePerson.mockResolvedValue(vera);
  const opener = await screen.findByRole("button", {
    name: /Open thread, 1 reply/,
  });
  const row = opener.closest("article");
  if (!row) throw Error("Missing published row");
  await waitFor(() => {
    expect(
      account.refreshSavedProfiles.mock.calls
        .map(([query]) => query.usernames)
        .filter((names) => names.length),
    ).toEqual([["ops.team", "ops.team.", "vera"]]);
  });
  expect(within(row).queryByRole("button", { name: "@vera" })).toBeNull();
  expect(account.searchMentionGroups).not.toHaveBeenCalled();

  await act(async () => pendingProfiles.resolve([vera]));
  const [mention] = await within(row).findAllByRole("button", {
    name: "@vera",
  });
  await waitFor(() =>
    expect(row.querySelectorAll('[data-kind="group"]')).toHaveLength(2),
  );
  for (const group of row.querySelectorAll('[data-kind="group"]')) {
    expect(group.tagName).toBe("SPAN");
    expect(group.hasAttribute("tabindex")).toBe(false);
    expect(group.closest("button, a, [role=button]")).toBeNull();
    fireEvent.click(group);
  }
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(row.querySelector('[data-kind="special"]')?.textContent).toBe("@here");
  expect(account.searchMentionGroups.mock.calls.map(([name]) => name)).toEqual([
    "ops.team",
  ]);
  expect(account.readMentionGroupCounts).not.toHaveBeenCalled();
  expect(row.querySelector("a button, button button")).toBeNull();

  mockPointerHit(() => mention);
  const finger = { pointerType: "touch", isPrimary: true };
  fireEvent.pointerDown(mention, finger);
  expect(mention.hasAttribute("data-touch-pressed")).toBe(true);
  fireEvent.pointerCancel(mention, finger);
  expect(mention.hasAttribute("data-touch-pressed")).toBe(false);
  expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
  fireEvent.pointerDown(mention, finger);
  fireEvent.pointerUp(mention, finger);
  expect(mention.hasAttribute("data-touch-pressed")).toBe(false);
  fireEvent.click(mention);
  const card = await screen.findByRole("dialog", { name: "Profile" });
  await within(card).findByRole("heading", { level: 3, name: "vera" });
  expect(account.refreshVisiblePerson).toHaveBeenCalledExactlyOnceWith(
    vera.id,
    expect.any(AbortSignal),
  );
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(mention);

  fireEvent.click(opener);
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  await waitFor(() =>
    expect(
      within(thread).getAllByRole("button", { name: "@vera" }),
    ).toHaveLength(4),
  );
  const threadMentions = within(thread).getAllByRole("button", {
    name: "@vera",
  });
  expect(
    account.refreshSavedProfiles.mock.calls
      .map(([query]) => query.usernames)
      .filter((names) => names.length),
  ).toHaveLength(1);
  expect(account.searchMentionGroups).toHaveBeenCalledTimes(1);
  fireEvent.click(threadMentions.at(-1) as HTMLButtonElement);
  expect(await screen.findByRole("dialog", { name: "Profile" })).toBeTruthy();
  expect(account.refreshVisiblePerson.mock.calls.map(([id]) => id)).toEqual([
    vera.id,
    vera.id,
  ]);
  await act(() => account.retire());
  expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
});

test("a mention and the published author show the same literal bot description and local time", async () => {
  const bot = channelProfile({
    id: foreign,
    username: "release-helper",
    botDescription: "Build ready\n**Published** to staging",
    isBot: true,
    timezone: {
      useAutomaticTimezone: "false",
      manualTimezone: "Asia/Kathmandu",
    },
    updateAt: 10,
  });
  const own = channelProfile({
    id: userId,
    username: "reader",
    timezone: {
      useAutomaticTimezone: "false",
      manualTimezone: "Europe/Moscow",
    },
  });
  const account = mount(true, true, {
    contents: { message: "Review @release-helper." },
    rootAuthor: foreign,
    directProfile: bot,
    additionalProfiles: [own],
  });
  account.refreshVisiblePerson.mockResolvedValue(bot);
  const row = (await screen.findByText(/Review/u)).closest("article");
  expect(row).not.toBeNull();
  const post = within(row as HTMLElement);
  const author = await post.findByRole("button", { name: "release-helper" });
  const mention = await post.findByRole("button", { name: "@release-helper" });
  for (const source of [mention, author]) {
    fireEvent.click(source);
    const dialog = await screen.findByRole("dialog", { name: "Profile" });
    const content = within(dialog);
    await content.findByRole("heading", {
      level: 3,
      name: "release-helper Bot",
    });
    const description = dialog.querySelector(".profile-card-description");
    expect(description?.textContent).toBe(
      "Build ready\n**Published** to staging",
    );
    expect(description?.children).toHaveLength(0);
    expect(
      content.getByText("Difference from your time +2 h 45 min").textContent,
    ).toBe("Difference from your time +2 h 45 min");
    expect(dialog.hasAttribute("data-profile-anchor")).toBe(!isMobile);
    expect(content.getByRole("button", { name: "Send message" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
    expect(document.activeElement).toBe(source);
  }
  expect(account.refreshVisiblePerson.mock.calls.map(([id]) => id)).toEqual([
    foreign,
    foreign,
  ]);
});

test("a profile stays open when a resize folds its source and returns focus to the disclosure", async () => {
  vi.stubGlobal("innerHeight", 1332);
  vi.stubGlobal("innerWidth", 1500);
  let height = 500;
  const observed = new Map<Element, () => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: () => void) {}
      observe(element: Element) {
        observed.set(element, this.callback);
      }
      unobserve(element: Element) {
        observed.delete(element);
      }
      disconnect() {}
    },
  );
  const original = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.classList.contains("post-body-disclosure-content"))
        return new DOMRect(0, 0, 500, height);
      if (this.classList.contains("post-body-disclosure-viewport"))
        return new DOMRect(0, 0, 500, Math.min(720, height));
      if (this.closest("[data-disclosure-mention]"))
        return new DOMRect(1160, height - 25, 100, 18);
      return original.call(this);
    },
  );
  const bot = channelProfile({
    id: foreign,
    username: "release-helper",
    isBot: true,
  });
  const account = mount(true, true, {
    contents: { message: "Review @release-helper." },
    rootAuthor: foreign,
    directProfile: bot,
  });
  account.refreshVisiblePerson.mockResolvedValue(bot);
  const mention = await screen.findByRole("button", {
    name: "@release-helper",
  });
  const section = mention.closest<HTMLElement>(".post-body-disclosure");
  const content = section?.querySelector(".post-body-disclosure-content");
  if (!section || !content || !observed.has(content))
    throw Error("Missing measured message");
  fireEvent.click(mention);
  const dialog = await screen.findByRole("dialog", { name: "Profile" });
  expect(dialog.contains(document.activeElement)).toBe(true);
  height = 1200;
  act(() => observed.get(content)?.());
  const action = within(section).getByRole("button", {
    name: "Show full message",
  });
  action.scrollIntoView = vi.fn();
  expect(section.querySelector("[data-mention-clipped]")).toBeTruthy();
  expect(dialog.contains(document.activeElement)).toBe(true);
  if (!isMobile) {
    expect(parseFloat(dialog.style.left)).toBeGreaterThan(800);
    vi.stubGlobal("innerWidth", 800);
    fireEvent.resize(window);
    expect(
      parseFloat(dialog.style.left) + parseFloat(dialog.style.width),
    ).toBeLessThanOrEqual(800);
  }
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(dialog.isConnected).toBe(false);
  expect(document.activeElement).toBe(action);
});

test.each(["dismiss", "change RID"] as const)(
  "a published mention clears a warm card after a confirmed denial, then %s",
  async (next) => {
    const bot = channelProfile({
      id: foreign,
      username: "release-helper",
      botDescription: "Build ready\nPublished to staging",
      isBot: true,
    });
    const account = mount(true, true, {
      contents: { message: "Review @release-helper." },
      rootAuthor: foreign,
      directProfile: bot,
    });
    const olderRead = deferred<typeof bot>();
    account.refreshVisiblePerson.mockReturnValueOnce(olderRead.promise);
    const mention = await screen.findByRole("button", {
      name: "@release-helper",
    });
    const row = mention.closest("article");
    if (!row) throw Error("Missing published row");
    fireEvent.click(mention);
    const dialog = await screen.findByRole("dialog", { name: "Profile" });
    const card = within(dialog);
    const message = card.getByRole("button", { name: "Send message" });
    expect(dialog.querySelector(".profile-card-description")?.textContent).toBe(
      bot.botDescription,
    );
    message.focus();

    const confirmation = accountProfilesFor(account.lifetime).begin([foreign]);
    act(() => confirmation.publish([foreign], () => undefined, "exact"));
    confirmation.stop();
    expect(dialog.isConnected).toBe(true);
    const unavailable = card.getByRole("heading", {
      name: "Profile unavailable",
    });
    expect(document.activeElement).toBe(unavailable);
    expect(dialog.querySelector(".profile-card-description")).toBeNull();
    expect(card.queryByRole("button", { name: "Send message" })).toBeNull();
    await act(async () => olderRead.resolve(bot));
    expect(card.getByRole("heading", { name: "Profile unavailable" })).toBe(
      unavailable,
    );
    expect(account.openRecipientConversation).not.toHaveBeenCalled();

    if (next === "dismiss") {
      const literal = within(row).getByText("@release-helper.", {
        exact: true,
      });
      expect(
        within(row).queryByRole("button", { name: "@release-helper" }),
      ).toBeNull();
      fireEvent.keyDown(window, { key: "Escape" });
      expect(document.activeElement).toBe(literal);
      act(() => account.setOnline(false));
      fireEvent.click(literal);
    } else {
      act(() => account.setDirectoryScope({ rid: account.rid + 1 }));
    }
    expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
    expect(account.refreshVisiblePerson).toHaveBeenCalledOnce();
  },
);

test("a denied author card stays open and Escape focuses the anonymous author", async () => {
  const author = channelProfile({
    id: foreign,
    username: "warm-author",
    firstName: "Visible Author",
    position: "Confirmed author description",
    updateAt: 100,
  });
  const account = mount(true, true, {
    rootAuthor: foreign,
    directProfile: author,
  });
  const held = deferred<typeof author>();
  account.refreshVisiblePerson.mockReturnValueOnce(held.promise);
  const source = await screen.findByRole("button", { name: "Visible Author" });
  const row = source.closest("article");
  if (!row) throw Error("Missing author row");
  fireEvent.click(source);
  const dialog = await screen.findByRole("dialog", { name: "Profile" });
  const card = within(dialog);
  await card.findByText(author.position);
  card.getByRole("button", { name: "Send message" }).focus();
  const denied = accountProfilesFor(account.lifetime).begin([author.id]);
  act(() => denied.publish([author.id], () => undefined, "exact"));
  denied.stop();
  expect(dialog.isConnected).toBe(true);
  const unavailable = card.getByRole("heading", {
    name: "Profile unavailable",
  });
  expect(document.activeElement).toBe(unavailable);
  expect(card.queryByText(author.position)).toBeNull();
  expect(card.queryByRole("button", { name: "Send message" })).toBeNull();
  await act(async () => held.resolve(author));
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(within(row).getByText("Unknown user"));
  expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
});

test("a denied visit remains open when its confirmed account uses a different username", async () => {
  const person = channelProfile({
    id: foreign,
    username: "release-helper",
    position: "Original profile",
    updateAt: 100,
  });
  const account = mount(true, true, {
    rootAuthor: foreign,
    contents: { message: "Review @release-helper." },
    directProfile: person,
  });
  const held = deferred<typeof person>();
  account.refreshVisiblePerson.mockReturnValueOnce(held.promise);
  const source = await screen.findByRole("button", { name: "@release-helper" });
  const row = source.closest("article");
  if (!row) throw Error("Missing published mention row");
  fireEvent.click(source);
  const dialog = await screen.findByRole("dialog", { name: "Profile" });
  const card = within(dialog);
  card.getByRole("button", { name: "Send message" }).focus();
  const authors = accountProfilesFor(account.lifetime);
  const denied = authors.begin([person.id]);
  act(() => denied.publish([person.id], () => undefined, "exact"));
  denied.stop();
  const unavailable = await card.findByRole("heading", {
    name: "Profile unavailable",
  });
  const confirmed = authors.begin([person.id]);
  act(() =>
    confirmed.publish(
      [person.id],
      () => ({ ...person, username: "pipeline-builder", updateAt: 200 }),
      "exact",
    ),
  );
  confirmed.stop();
  expect(dialog.isConnected).toBe(true);
  expect(document.activeElement).toBe(unavailable);
  expect(card.queryByRole("button", { name: "Send message" })).toBeNull();
  await act(async () => held.resolve(person));
  fireEvent.keyDown(window, { key: "Escape" });
  const literal = within(row).getByText("@release-helper.", { exact: true });
  expect(document.activeElement).toBe(literal);
  expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
  expect(
    within(row).queryByRole("button", { name: "@release-helper" }),
  ).toBeNull();
});

test("losing profile access while copying email keeps focus on the unavailable card", async () => {
  const person = {
    ...channelProfile({ id: foreign, username: "vera", firstName: "Vera" }),
    cardDetails: {
      email: "vera@example.org",
      systemAdmin: false,
      showLastActive: false,
    },
  };
  const account = mount(true, true, {
    contents: { message: "Review @vera." },
    additionalProfiles: [person],
  });
  account.refreshVisiblePerson.mockResolvedValue(person);
  fireEvent.click(await screen.findByRole("button", { name: "@vera" }));
  const card = within(await screen.findByRole("dialog", { name: "Profile" }));
  (await card.findByRole("button", { name: "Copy email address" })).focus();
  const read = accountProfilesFor(account.lifetime).begin([person.id]);
  act(() => read.publish([person.id], () => undefined, "exact"));
  read.stop();
  expect(document.activeElement).toBe(
    await card.findByRole("heading", { name: "Profile unavailable" }),
  );
});
test("denying a confirmed mention cannot open a shorter username", async () => {
  const exact = channelProfile({
    id: foreign,
    username: "vera-",
    position: "Only the exact member",
  });
  const shorter = channelProfile({ id: "v".repeat(26), username: "vera" });
  const previous = deferred<typeof exact>();
  const account = mount(true, true, {
    contents: { message: "Review @vera-!" },
    additionalProfiles: [exact, shorter],
  });
  account.refreshVisiblePerson.mockReturnValueOnce(previous.promise);
  const source = await screen.findByRole("button", { name: "@vera-" });
  const row = source.closest("article");
  if (!row) throw Error("Missing published row");
  fireEvent.click(source);
  const dialog = await screen.findByRole("dialog", { name: "Profile" });
  const card = within(dialog);
  await card.findByText("Only the exact member");
  card.getByRole("button", { name: "Send message" }).focus();
  const confirmation = accountProfilesFor(account.lifetime).begin([exact.id]);
  act(() => confirmation.publish([exact.id], () => undefined, "exact"));
  confirmation.stop();

  expect(dialog.isConnected).toBe(true);
  const unavailable = card.getByRole("heading", {
    name: "Profile unavailable",
  });
  expect(document.activeElement).toBe(unavailable);
  expect(card.queryByRole("button", { name: "Send message" })).toBeNull();
  expect(card.queryByText("Only the exact member")).toBeNull();
  await act(async () => previous.resolve(exact));
  expect(card.getByRole("heading", { name: "Profile unavailable" })).toBe(
    unavailable,
  );
  fireEvent.keyDown(window, { key: "Escape" });
  const literal = within(row).getByText("@vera-", { exact: true });
  expect(row.textContent).toContain("@vera-!");
  expect(document.activeElement).toBe(literal);
  expect(within(row).queryByRole("button", { name: /@vera/u })).toBeNull();
  fireEvent.click(literal);
  expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
  expect(account.refreshVisiblePerson).toHaveBeenCalledExactlyOnceWith(
    exact.id,
    expect.any(AbortSignal),
  );
});

test("the self mention uses the existing editor and Back returns to the invoking action", async () => {
  const own = channelProfile({
    id: userId,
    username: "reader",
    firstName: "Morgan",
  });
  const account = mount(true, true, {
    contents: { message: "A note from @reader." },
    additionalProfiles: [own],
  });
  account.refreshVisiblePerson.mockResolvedValue(own);
  account.readOwnProfileEditability.mockResolvedValue({
    id: own.id,
    authService: null,
    username: own.username,
    values: {
      firstName: own.firstName,
      lastName: "",
      nickname: "",
      position: "",
    },
    editability: {
      firstName: "editable",
      lastName: "editable",
      nickname: "editable",
      position: "editable",
    },
  });
  const mention = await screen.findByRole("button", { name: "@reader" });
  fireEvent.click(mention);
  const profile = await screen.findByRole("dialog", { name: "Profile" });
  const edit = within(profile).getByRole("button", { name: "Edit profile" });
  expect(
    within(profile).queryByRole("button", { name: "Send message" }),
  ).toBeNull();
  expect(edit.getAttribute("aria-disabled")).toBeNull();
  fireEvent.click(edit);
  const editor = await screen.findByRole("dialog", { name: "Edit profile" });
  const first = within(editor).getByRole("textbox", { name: "First name" });
  await waitFor(() => expect(first).toHaveProperty("value", "Morgan"));
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Edit profile" })).toBeNull();
  expect(document.activeElement).toBe(edit);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(mention);
  expect(account.openRecipientConversation).not.toHaveBeenCalled();
});

test.each(["write", "check"] as const)(
  "a self-mention's confirmed %s replaces the old fields before returning from the editor",
  async (confirmation) => {
    const own = channelProfile({
      id: userId,
      username: "reader",
      firstName: "Morgan",
      updateAt: 100,
    });
    const account = mount(true, true, {
      contents: { message: "A note from @reader." },
      directProfile: own,
    });
    const held = deferred<typeof own>();
    account.refreshVisiblePerson.mockReturnValueOnce(held.promise);
    const editable = {
      id: own.id,
      updateAt: 100,
      authService: null,
      username: own.username,
      values: {
        firstName: own.firstName,
        lastName: "",
        nickname: "",
        position: "",
      },
      editability: {
        firstName: "editable",
        lastName: "editable",
        nickname: "editable",
        position: "editable",
      },
    } as const;
    account.readOwnProfileEditability
      .mockResolvedValueOnce(editable)
      .mockResolvedValue({
        ...editable,
        updateAt: 200,
        values: { ...editable.values, firstName: "Taylor" },
      });
    if (confirmation === "check")
      account.patchOwnProfileFields.mockRejectedValueOnce(
        new TypeError("Lost the write reply"),
      );
    else
      account.patchOwnProfileFields.mockResolvedValue({
        id: own.id,
        username: own.username,
        values: { ...editable.values, firstName: "Taylor" },
        updateAt: 200,
      });
    fireEvent.click(
      await screen.findByRole("button", { name: /^@(Morgan|Taylor)$/u }),
    );
    const card = within(await screen.findByRole("dialog", { name: "Profile" }));
    const edit = card.getByRole("button", { name: "Edit profile" });
    await card.findByRole("heading", { name: "Morgan" });
    fireEvent.click(edit);
    const editor = within(
      await screen.findByRole("dialog", { name: "Edit profile" }),
    );
    const first = editor.getByRole("textbox", { name: "First name" });
    await waitFor(() => expect(first).toHaveProperty("value", "Morgan"));
    fireEvent.change(first, { target: { value: "Taylor" } });
    await act(async () =>
      fireEvent.click(editor.getByRole("button", { name: "Save" })),
    );
    if (confirmation === "check")
      await act(async () =>
        fireEvent.click(await editor.findByRole("button", { name: "Check" })),
      );
    expect(screen.queryByRole("dialog", { name: "Edit profile" })).toBeNull();
    expect(card.getByRole("heading", { name: "Taylor" })).toBeTruthy();
    expect(document.activeElement).toBe(edit);
    await act(async () => held.resolve(own));
    expect(card.getByRole("heading", { name: "Taylor" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
    const reopen = deferred<typeof own>();
    account.refreshVisiblePerson.mockReturnValueOnce(reopen.promise);
    fireEvent.click(
      await screen.findByRole("button", { name: /^@(Morgan|Taylor)$/u }),
    );
    const reopened = within(
      await screen.findByRole("dialog", { name: "Profile" }),
    );
    expect(reopened.getByRole("heading", { name: "Taylor" })).toBeTruthy();
    await act(async () =>
      reopen.resolve({ ...own, firstName: "Robin", updateAt: 150 }),
    );
    expect(reopened.getByRole("heading", { name: "Robin" })).toBeTruthy();
    const newer = accountProfilesFor(account.lifetime).begin([own.id]);
    act(() =>
      newer.publish(
        [own.id],
        () => ({ ...own, firstName: "Casey", updateAt: 300 }),
        "exact",
      ),
    );
    newer.stop();
    expect(reopened.getByRole("heading", { name: "Casey" })).toBeTruthy();
    expect(account.refreshVisiblePerson).toHaveBeenCalledTimes(2);
    expect(account.readOwnProfileEditability).toHaveBeenCalledTimes(
      confirmation === "check" ? 2 : 1,
    );
    expect(account.patchOwnProfileFields).toHaveBeenCalledExactlyOnceWith(
      { firstName: "Taylor" },
      expect.any(AbortSignal),
    );
  },
);

test("a partial own edit receipt preserves omitted fields and clears an explicit empty field", async () => {
  const own = channelProfile({
    id: userId,
    username: "reader",
    firstName: "Morgan",
    lastName: "Reed",
    nickname: "Mori",
    position: "Engineer",
    updateAt: 100,
  });
  const account = mount(true, true, {
    contents: { message: "A note from @reader." },
    directProfile: own,
  });
  const held = deferred<typeof own>();
  account.refreshVisiblePerson.mockReturnValueOnce(held.promise);
  account.readOwnProfileEditability.mockResolvedValue({
    id: own.id,
    updateAt: 100,
    authService: null,
    username: own.username,
    values: {
      firstName: own.firstName,
      lastName: own.lastName,
      nickname: own.nickname,
      position: own.position,
    },
    editability: {
      firstName: "editable",
      lastName: "editable",
      nickname: "editable",
      position: "editable",
    },
  });
  const wire = vi.fn(async () =>
    Response.json({
      id: own.id,
      username: own.username,
      first_name: "Taylor",
      nickname: "",
      update_at: 200,
    }),
  );
  const config = new Configuration({
    basePath: "https://example.test/api/v4",
    fetchApi: wire,
  });
  account.patchOwnProfileFields.mockImplementation((changes, signal) =>
    patchOwnProfileFields(config, own.id, changes, signal),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: /^@Morgan Reed$/u }),
  );
  const card = within(await screen.findByRole("dialog", { name: "Profile" }));
  fireEvent.click(card.getByRole("button", { name: "Edit profile" }));
  const editor = within(
    await screen.findByRole("dialog", { name: "Edit profile" }),
  );
  const first = editor.getByRole("textbox", { name: "First name" });
  await waitFor(() => expect(first).toHaveProperty("value", "Morgan"));
  fireEvent.change(first, { target: { value: "Taylor" } });
  fireEvent.change(editor.getByRole("textbox", { name: "Nickname" }), {
    target: { value: "" },
  });
  await act(async () =>
    fireEvent.click(editor.getByRole("button", { name: "Save" })),
  );
  await act(async () => held.resolve(own));
  expect(card.getByRole("heading", { name: "Taylor Reed" })).toBeTruthy();
  expect(
    accountProfilesFor(account.lifetime).select([own.id])().get(own.id),
  ).toMatchObject({
    firstName: "Taylor",
    lastName: "Reed",
    nickname: "",
    position: "Engineer",
    updateAt: 200,
  });
  expect(account.patchOwnProfileFields).toHaveBeenCalledExactlyOnceWith(
    { firstName: "Taylor", nickname: "" },
    expect.any(AbortSignal),
  );
  expect(account.readOwnProfileEditability).toHaveBeenCalledOnce();
  expect(wire).toHaveBeenCalledOnce();
});

test.each([false, true])(
  "a denied mention keeps only its existing card unavailable with a held send=%s",
  async (heldSend) => {
    const person = channelProfile({
      id: "y".repeat(26),
      username: "release-helper",
      position: "Confirmed participant",
      updateAt: 100,
    });
    const fresh = {
      ...person,
      position: "Freshly confirmed participant",
      updateAt: 200,
    };
    const account = mount(true, true, {
      contents: { message: "Review @release-helper." },
      additionalProfiles: [person],
    });
    const older = deferred<typeof person>();
    account.refreshVisiblePerson
      .mockReturnValueOnce(older.promise)
      .mockResolvedValue(fresh);
    const sent =
      deferred<Awaited<ReturnType<Connection["openRecipientConversation"]>>>();
    account.openRecipientConversation
      .mockReturnValueOnce(sent.promise)
      .mockResolvedValue({ kind: "unconfirmed" });
    const source = await screen.findByRole("button", {
      name: "@release-helper",
    });
    source.focus();
    fireEvent.click(source);
    const dialog = await screen.findByRole("dialog", { name: "Profile" });
    const card = within(dialog);
    const action = await card.findByRole("button", { name: "Send message" });
    if (heldSend) {
      fireEvent.click(action);
      expect(account.openRecipientConversation).toHaveBeenCalledOnce();
    }
    const store = accountProfilesFor(account.lifetime);
    const removal = store.begin([person.id]);
    act(() => removal.publish([person.id], () => undefined, "exact"));
    removal.stop();
    const unavailable = await card.findByRole("heading", {
      name: "Profile unavailable",
    });
    expect(card.queryByRole("button", { name: "Send message" })).toBeNull();
    if (heldSend)
      expect(
        account.openRecipientConversation.mock.calls[0]?.[1]?.aborted,
      ).toBe(true);

    const confirmation = store.begin([person.id]);
    act(() => confirmation.publish([person.id], () => fresh, "exact"));
    confirmation.stop();
    const currentSource = await screen.findByRole("button", {
      name: "@release-helper",
    });
    expect(currentSource).not.toBe(source);
    expect(source.isConnected).toBe(false);
    expect(card.getByRole("heading", { name: "Profile unavailable" })).toBe(
      unavailable,
    );
    expect(card.queryByText(fresh.position)).toBeNull();
    expect(card.queryByRole("button", { name: "Send message" })).toBeNull();
    await act(async () => {
      older.resolve(person);
      sent.resolve({ kind: "unconfirmed" });
    });
    expect(account.openRecipientConversation).toHaveBeenCalledTimes(
      heldSend ? 1 : 0,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
    expect(document.activeElement).toBe(currentSource);

    fireEvent.click(currentSource);
    const reopened = within(
      await screen.findByRole("dialog", { name: "Profile" }),
    );
    await reopened.findByText(fresh.position);
    const next = reopened.getByRole("button", { name: "Send message" });
    expect(next.hasAttribute("disabled")).toBe(false);
    if (!heldSend) {
      fireEvent.click(next);
      expect(account.openRecipientConversation).toHaveBeenCalledExactlyOnceWith(
        [person.id],
        expect.any(AbortSignal),
      );
    }
  },
);

test.each(["refusal first", "restoration first"] as const)(
  "an open mention retires its pending send after a committed refusal (%s)",
  async (order) => {
    const person = channelProfile({
      id: "y".repeat(26),
      username: "release-helper",
      position: "Confirmed participant",
      updateAt: 100,
    });
    const fresh = {
      ...person,
      position: "Restored participant",
      updateAt: 200,
      nameObservation: "3",
    };
    const account = mount(true, true, {
      contents: { message: "Review @release-helper." },
      additionalProfiles: [person],
    });
    account.refreshVisiblePerson.mockResolvedValue(person);
    const write =
      deferred<Awaited<ReturnType<Connection["openRecipientConversation"]>>>();
    account.openRecipientConversation.mockReturnValueOnce(write.promise);
    const source = await screen.findByRole("button", {
      name: "@release-helper",
    });
    fireEvent.click(source);
    const card = within(await screen.findByRole("dialog", { name: "Profile" }));
    await card.findByText(person.position);
    const action = card.getByRole("button", { name: "Send message" });
    action.focus();
    fireEvent.click(action);
    expect(account.openRecipientConversation).toHaveBeenCalledOnce();
    const signal = account.openRecipientConversation.mock.calls[0][1];
    const store = accountProfilesFor(account.lifetime);
    await act(async () => {
      const denied = store.begin([person.id]);
      const restored = store.begin([person.id]);
      const publishDenial = () => {
        denied.observeVisibility({
          [person.id]: { deniedThrough: "2", grantedThrough: "1" },
        });
        denied.publish([person.id], () => undefined, "exact");
      };
      if (order === "refusal first") publishDenial();
      restored.observeVisibility({
        [person.id]: { deniedThrough: "2", grantedThrough: "3" },
      });
      restored.publish([person.id], () => fresh, "exact");
      if (order === "restoration first") publishDenial();
      restored.stop();
      denied.stop();
    });
    expect(store.confirmed(person.id)).toBe(fresh);
    expect(signal?.aborted).toBe(true);
    const unavailable = card.getByRole("heading", {
      name: "Profile unavailable",
    });
    expect(document.activeElement).toBe(unavailable);
    expect(card.queryByRole("button", { name: "Send message" })).toBeNull();
    await act(async () => write.resolve({ kind: "unconfirmed" }));
    fireEvent.keyDown(window, { key: "Escape" });
    const restored = screen.getByRole("button", { name: "@release-helper" });
    expect(document.activeElement).toBe(restored);
    account.refreshVisiblePerson.mockResolvedValue(fresh);
    fireEvent.click(restored);
    const newCard = within(
      await screen.findByRole("dialog", { name: "Profile" }),
    );
    await newCard.findByText(fresh.position);
    expect(newCard.getByRole("button", { name: "Send message" })).toBeTruthy();
    expect(account.openRecipientConversation).toHaveBeenCalledTimes(1);
  },
);

test("channel and thread wait for a punctuated username before treating it as a special mention", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1180);
  const person = channelProfile({ id: "h".repeat(26), username: "here-" });
  const message = 'Ask @here- or @all_. Email "first last"@example.test';
  const pending = deferred<ReturnType<typeof channelProfile>[]>();
  const account = mount(true, true, {
    contents: { message },
    threadRootText: message,
    additionalProfiles: [person],
  });
  account.refreshSavedProfiles.mockImplementation(({ usernames }) =>
    usernames.length ? pending.promise : Promise.resolve([]),
  );
  const opener = await screen.findByRole("button", {
    name: /Open thread, 1 reply/,
  });
  const row = opener.closest("article");
  if (!row) throw Error("Missing published row");
  const usernameQueries = () =>
    account.refreshSavedProfiles.mock.calls
      .map(([{ usernames }]) => usernames)
      .filter((names) => names.length);
  await waitFor(() =>
    expect(usernameQueries()).toEqual([["all_", "all_.", "here-"]]),
  );
  expect(row.querySelector("[data-kind=special]")).toBeNull();
  expect(within(row).queryByRole("button", { name: "@here-" })).toBeNull();

  await act(async () => pending.resolve([person]));
  expect(
    await within(row).findByRole("button", { name: "@here-" }),
  ).toBeTruthy();
  expect(row.querySelector("[data-kind=special]")?.textContent).toBe("@all");
  fireEvent.click(opener);
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  expect(
    (await within(thread).findAllByRole("button", { name: "@here-" })).length,
  ).toBeGreaterThan(0);
  expect(thread.querySelector("[data-kind=special]")?.textContent).toBe("@all");
  expect(usernameQueries()).toHaveLength(1);
});

test("a reopened mention uses its signed current owner despite duplicate usernames in history", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1180);
  const first = channelProfile({ id: "v".repeat(26), username: "vera" });
  const second = channelProfile({
    id: "w".repeat(26),
    username: "vera",
    firstName: "New Vera",
  });
  const pending = deferred<ReturnType<typeof channelProfile>[]>();
  const account = mount(true, true, {
    contents: { message: "Ask @vera" },
    threadRootText: "Ask @vera",
    additionalProfiles: [first],
  });
  account.refreshSavedProfiles.mockImplementation(({ usernames }) => {
    if (!usernames.includes("vera")) return Promise.resolve([]);
    const requests = account.refreshSavedProfiles.mock.calls.filter(([query]) =>
      query.usernames.includes("vera"),
    );
    return requests.length === 1 ? Promise.resolve([first]) : pending.promise;
  });
  await screen.findByRole("button", { name: "@vera" });
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "@vera" })).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  await waitFor(() =>
    expect(
      account.refreshSavedProfiles.mock.calls.filter(([query]) =>
        query.usernames.includes("vera"),
      ),
    ).toHaveLength(2),
  );
  expect(screen.getByRole("button", { name: "@vera" })).toBeTruthy();
  // Both bodies survive; the alias belongs to the confirmed replacement.
  account.readSavedProfiles.mockImplementation(async ({ ids, usernames }) => ({
    profiles: Object.fromEntries(
      [first, second]
        .filter(
          ({ id }) =>
            ids.includes(id) ||
            (usernames.includes("vera") && id === second.id),
        )
        .map((profile) => [profile.id, profile]),
    ),
    usernames: usernames.includes("vera") ? { vera: second.id } : {},
  }));
  account.refreshVisiblePerson.mockResolvedValue(second);
  await act(async () => pending.resolve([second]));
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  const replyRow = await waitFor(() => {
    const row = thread.querySelector(`article[data-post-id="${reply.id}"]`);
    if (!(row instanceof HTMLElement)) throw Error("Missing thread reply");
    return row;
  });
  fireEvent.click(
    await within(replyRow).findByRole("button", { name: "@vera" }),
  );
  await waitFor(() =>
    expect(account.refreshVisiblePerson).toHaveBeenCalledExactlyOnceWith(
      second.id,
      expect.any(AbortSignal),
    ),
  );
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(
    within(replyRow).getByRole("button", { name: "@vera" }),
  );
  expect(
    account.refreshSavedProfiles.mock.calls
      .map(([query]) => query.usernames)
      .filter((names) => names.length),
  ).toEqual([["vera"], ["vera"]]);
});

test("an omitted username rechecks the signed owner by ID when two saved rows share its name", async () => {
  const old = channelProfile({ id: "v".repeat(26), username: "vera" });
  const current = channelProfile({ id: "w".repeat(26), username: "vera" });
  const omission = deferred<ReturnType<typeof channelProfile>[]>();
  const account = mount(true, true, {
    contents: { message: "Ask @vera" },
    threadRootText: "Ask @vera",
    additionalProfiles: [old, current],
  });
  account.readSavedProfiles.mockImplementation(async ({ ids, usernames }) => ({
    profiles: Object.fromEntries(
      [old, current]
        .filter(
          ({ id }) =>
            ids.includes(id) ||
            (usernames.includes("vera") && id === current.id),
        )
        .map((profile) => [profile.id, profile]),
    ),
    usernames: usernames.includes("vera") ? { vera: current.id } : {},
  }));
  const usernameReads = () =>
    account.refreshSavedProfiles.mock.calls.filter(([{ usernames }]) =>
      usernames.includes("vera"),
    );
  account.refreshSavedProfiles.mockImplementation(({ usernames }) => {
    if (!usernames.includes("vera")) return Promise.resolve([]);
    return usernameReads().length === 1
      ? Promise.resolve([current])
      : omission.promise;
  });
  account.refreshVisiblePerson.mockResolvedValue(current);
  await screen.findByRole("button", { name: "@vera" });
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "@vera" })).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  await waitFor(() => expect(usernameReads()).toHaveLength(2));
  expect(screen.getByRole("button", { name: "@vera" })).toBeTruthy();
  const preReadCount = account.readSavedProfiles.mock.calls.length;
  await act(async () => omission.resolve([]));
  expect(
    account.readSavedProfiles.mock.calls.slice(preReadCount),
  ).toContainEqual([
    expect.objectContaining({ usernames: expect.arrayContaining(["vera"]) }),
  ]);
  fireEvent.click(await screen.findByRole("button", { name: "@vera" }));
  await screen.findByRole("dialog", { name: "Profile" });
  expect(account.refreshVisiblePerson).toHaveBeenCalledExactlyOnceWith(
    current.id,
    expect.any(AbortSignal),
  );
  expect(usernameReads()).toHaveLength(2);
});

test("a thread's longer mention does not open the already known shorter owner while checking", async () => {
  const vera = channelProfile({ id: "v".repeat(26), username: "vera" });
  const exact = channelProfile({ id: "w".repeat(26), username: "vera-" });
  const pending = deferred<ReturnType<typeof channelProfile>[]>();
  const account = mount(true, true, {
    contents: { message: "Ask @vera" },
    threadRootText: "Exact @vera-",
    additionalProfiles: [vera, exact],
  });
  account.refreshSavedProfiles.mockImplementation(async ({ usernames }) =>
    usernames.includes("vera-") ? pending.promise : [vera],
  );
  await screen.findByRole("button", { name: "@vera" });
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  await waitFor(() =>
    expect(
      account.refreshSavedProfiles.mock.calls.some(([query]) =>
        query.usernames.includes("vera-"),
      ),
    ).toBe(true),
  );
  const rootRow = thread.querySelector(`[data-post-id="${root.id}"]`);
  if (!(rootRow instanceof HTMLElement)) throw Error("Missing thread root");
  expect(within(rootRow).queryByRole("button", { name: "@vera" })).toBeNull();
  expect(rootRow.textContent).toContain("Exact @vera-");
  account.refreshVisiblePerson.mockResolvedValue(exact);
  await act(async () => pending.resolve([exact]));
  fireEvent.click(
    await within(rootRow).findByRole("button", { name: "@vera-" }),
  );
  await waitFor(() =>
    expect(account.refreshVisiblePerson).toHaveBeenCalledExactlyOnceWith(
      exact.id,
      expect.any(AbortSignal),
    ),
  );
});

test.each(["denied", "refused"] as const)(
  "retains plain group text when the published group lookup is %s",
  async (status) => {
    const account = mount(true, true, {
      contents: { message: "Ask @ops." },
      mentionGroups: ["ops"],
      directoryPermissions: status === "refused" ? ["use_group_mentions"] : [],
    });
    account.searchMentionGroups.mockRejectedValue(
      new ResponseError(new Response(null, { status: 403 })),
    );
    const row = await screen.findByText(
      (_, el) => el?.tagName === "P" && el.textContent === "Ask @ops.",
    );
    await waitFor(() =>
      expect(
        account.refreshSavedProfiles.mock.calls.some(([query]) =>
          query.usernames.includes("ops"),
        ),
      ).toBe(true),
    );
    if (status === "refused")
      await waitFor(() =>
        expect(account.searchMentionGroups).toHaveBeenCalledOnce(),
      );
    else expect(account.searchMentionGroups).not.toHaveBeenCalled();
    expect(row.querySelector("button, [data-kind=group]")).toBeNull();
    expect(account.readMentionGroupCounts).not.toHaveBeenCalled();
  },
);

test("a direct search suggestion uses the known partner name before searching", async () => {
  const partner = channelProfile({
    id: "v".repeat(26),
    username: "vera",
    firstName: "Vera Visible",
  });
  const account = mount(true, true, {
    directProfile: partner,
    contents: { message: "Ask @vera" },
  });
  await screen.findByRole("button", { name: "@Vera Visible" });
  const id = "d".repeat(26);
  account.readSearchChannels.mockResolvedValue([
    {
      id,
      teamId: "",
      kind: "D",
      name: userId + "__" + partner.id,
      displayName: "vera",
      deleteAt: 0,
    },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  const dialog = within(await screen.findByRole("dialog"));
  const input = dialog.getByRole<HTMLInputElement>("combobox");
  fireEvent.change(input, { target: { value: "in:v" } });
  fireEvent.click(await dialog.findByRole("option", { name: "Vera Visible" }));
  expect(input.value).toBe("in:" + id + " ");
  expect(account.readPostSearchPage).not.toHaveBeenCalled();
});

test("the search result keeps one action with the confirmed display name, and highlights the authored login", async () => {
  const vera = channelProfile({
    id: "v".repeat(26),
    username: "vera",
    firstName: "Vera Visible",
  });
  const message = "**@vera**, @unknown: winter release";
  const account = mount(true, true, {
    contents: { message },
    directProfile: vera,
  });
  account.readPostSearchPage.mockResolvedValue({
    items: [{ id: root.id, channelId: general, userId, message, cards: [] }],
    isEnd: true,
    firstInaccessiblePostTime: 0,
    matches: { [root.id]: ["vera"] },
  });
  expect(
    await screen.findByRole("button", { name: "@Vera Visible" }),
  ).toBeTruthy();
  const { panel } = await enterSearch();
  const result = await within(panel).findByRole("button", {
    name: /@Vera Visible, @unknown: winter release/,
  });
  const row = result.closest("li");
  if (!row) throw Error("Missing message result row");
  expect([...row.querySelectorAll("button, a, [tabindex]")]).toEqual([result]);
  expect(row.querySelector("mark")?.textContent).toBe("@Vera Visible");
  expect(
    account.refreshSavedProfiles.mock.calls
      .map(([query]) => query.usernames)
      .filter((names) => names.length),
  ).toEqual([["unknown", "vera"]]);
});

test("a published mention opens only the account confirmed after reconnect", async () => {
  const previous = channelProfile({
    id: "v".repeat(26),
    username: "vera",
    firstName: "Previous Vera",
  });
  const current = channelProfile({
    id: "n".repeat(26),
    username: "vera",
    firstName: "Current Vera",
  });
  const pending = deferred<ReturnType<typeof channelProfile>[]>();
  let matches = 0;
  const account = mount(true, true, {
    contents: { message: "Ask **@vera**." },
    directProfile: previous,
  });
  account.refreshSavedProfiles.mockImplementation(async ({ usernames }) => {
    if (!usernames.includes("vera")) return [];
    return ++matches === 1 ? [previous] : pending.promise;
  });
  expect(
    await screen.findByRole("button", { name: "@Previous Vera" }),
  ).toBeTruthy();
  await act(() => account.setOnline(false));
  expect(screen.getByText("@Previous Vera")).toBeTruthy();
  const offlineButton = screen.queryByRole("button", {
    name: "@Previous Vera",
  });
  await act(() => account.setOnline(true));
  await waitFor(() => expect(matches).toBe(2));
  expect(screen.queryByRole("button", { name: /Vera/ })).toBeNull();
  expect(offlineButton).toBeNull();
  expect(screen.getByText("@vera")).toBeTruthy();
  expect(account.refreshVisiblePerson).not.toHaveBeenCalled();

  account.readSavedProfiles.mockResolvedValue({
    profiles: { [current.id]: current },
    usernames: { vera: current.id },
  });
  account.refreshVisiblePerson.mockResolvedValue(current);
  await act(async () => pending.resolve([current]));
  fireEvent.click(await screen.findByRole("button", { name: "@Current Vera" }));
  expect(await screen.findByRole("dialog", { name: "Profile" })).toBeTruthy();
  expect(account.refreshVisiblePerson).toHaveBeenCalledExactlyOnceWith(
    current.id,
    expect.any(AbortSignal),
  );
});

test("an omitted shared-DM profile stays linked in the channel and thread until exact refusal", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1180);
  const bot = channelProfile({
    id: "v".repeat(26),
    username: "fixture-bot",
    firstName: "Fixture Bot",
    isBot: true,
  });
  const message = "Ask @fixture-bot and @unknown";
  const account = mount(true, true, {
    contents: { message },
    threadRootText: message,
    additionalProfiles: [bot],
  });
  account.refreshSavedProfiles.mockResolvedValue([]);
  account.refreshVisiblePerson.mockResolvedValue(null);
  const opener = await screen.findByRole("button", {
    name: /Open thread, 1 reply/,
  });
  const row = opener.closest("article");
  if (!row) throw Error("Missing published row");
  await within(row).findByRole("button", { name: "@fixture-bot" });
  expect(within(row).queryByRole("button", { name: "@unknown" })).toBeNull();
  fireEvent.click(opener);
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  const mentions = await waitFor(() => {
    const buttons = within(thread).getAllByRole("button", {
      name: "@fixture-bot",
    });
    expect(buttons.length).toBeGreaterThan(1);
    return buttons;
  });
  expect(within(thread).queryByRole("button", { name: "@unknown" })).toBeNull();
  expect(account.refreshVisiblePerson).not.toHaveBeenCalled();
  expect(account.searchMentionGroups).not.toHaveBeenCalled();
  expect(
    account.refreshSavedProfiles.mock.calls
      .map(([query]) => query.usernames)
      .filter((names) => names.length),
  ).toEqual([[bot.username, "unknown"]]);

  fireEvent.click(mentions[0]);
  await waitFor(() => {
    expect(account.refreshVisiblePerson).toHaveBeenCalledExactlyOnceWith(
      bot.id,
      expect.any(AbortSignal),
    );
    expect(screen.queryAllByRole("button", { name: "@fixture-bot" })).toEqual(
      [],
    );
  });
  account.unmount();
  const next = mount(true, true, {
    contents: { message },
    viewer: "w".repeat(26),
  });
  await screen.findByText(
    (_, el) => el?.tagName === "P" && el.textContent === message,
  );
  expect(screen.queryByRole("button", { name: "@fixture-bot" })).toBeNull();
  expect(next.refreshVisiblePerson).not.toHaveBeenCalled();
});

test("a cold direct message keeps its initial empty until the profile is available", async () => {
  const account = mount(true, false, { direct: "D" });
  const sidebar = within(
    await screen.findByRole("region", { name: "Channel categories" }),
  );
  const cold = sidebar.getByRole("button", {
    name: "Direct message",
    current: "page",
  });
  const initial = cold.querySelector(".sidebar-conversation-row__initial");
  expect(initial?.textContent).toBe("");
  expect(account.refreshSavedProfiles).not.toHaveBeenCalled();

  const peer = "v".repeat(26);
  const profile = channelProfile({ id: peer, username: "vera" });
  account.readSavedProfiles.mockResolvedValue({
    profiles: { [peer]: profile },
    usernames: { vera: peer },
  });
  account.refreshSavedProfiles.mockImplementation(async ({ ids }) =>
    ids.includes(peer) ? [profile] : [],
  );
  account.setOnline(true);
  expect(
    await sidebar.findByRole("button", { name: "vera", current: "page" }),
  ).toBe(cold);
  expect(initial?.textContent).toBe("V");
});

test.each([
  ["alice", "Smith", "A"],
  ["🚀", "Smith", "🚀"],
  ["👩🏽‍💻", "Smith", "👩🏽‍💻"],
  ["🇪🇪", "Brown", "🇪🇪"],
  ["ßeta", "", "S"],
  ["e\u0301", "Smith", "E\u0301"],
])(
  "the sidebar shows one complete initial from %s %s",
  async (firstName, lastName, initial) => {
    mount(true, false, {
      direct: "D",
      directProfile: channelProfile({
        id: "v".repeat(26),
        username: "person",
        firstName,
        lastName,
      }),
    });
    const sidebar = within(
      await screen.findByRole("region", { name: "Channel categories" }),
    );
    const row = await sidebar.findByRole("button", {
      name: [firstName, lastName].filter(Boolean).join(" "),
      current: "page",
    });
    expect(
      row.querySelector(".sidebar-conversation-row__initial")?.textContent,
    ).toBe(initial);
  },
);

test("the directory opens from the sidebar, restores the draft on Back and selects the chosen membership", async () => {
  const account = mount(true);
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  fireEvent.change(draft, { target: { value: "Keep my work" } });
  const trigger = screen.getByRole("button", { name: /^Team menu,/ });
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("button", { name: "Channel directory" }));
  const directory = await screen.findByRole("main", { name: "Directory" });
  expect(
    within(directory).getByRole("region", { name: "My channels" }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("textbox", { name: "Message #General…" }),
  ).toBeNull();
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(
    (
      await screen.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Message #General…",
      })
    ).value,
  ).toBe("Keep my work");
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("button", { name: "Channel directory" }));
  const list = within(await screen.findByRole("list", { name: "My channels" }));
  fireEvent.click(list.getByRole("button", { name: /Design/ }));
  await screen.findByRole("main", { name: "Design" });
  expect(account.selectSidebarChannel).toHaveBeenCalledExactlyOnceWith(
    team.id,
    design,
  );
});

test("global search returns to the same directory filter before leaving the catalog", async () => {
  mount(true);
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  fireEvent.change(draft, { target: { value: "My pending message" } });
  fireEvent.click(screen.getByRole("button", { name: /^Team menu,/ }));
  fireEvent.click(screen.getByRole("button", { name: "Channel directory" }));
  const field = await screen.findByRole<HTMLInputElement>("searchbox", {
    name: "Find a channel",
  });
  fireEvent.change(field, { target: { value: "Des" } });
  field.focus();
  fireEvent.keyDown(field, {
    code: "KeyF",
    key: "F",
    shiftKey: true,
    metaKey: usesMacOSOverlay,
    ctrlKey: !usesMacOSOverlay,
  });
  const global = await screen.findByRole<HTMLInputElement>("combobox", {
    name: "Search messages",
  });
  expect(global.value).toBe("");
  fireEvent.keyDown(global, { key: "Escape" });
  expect(document.activeElement).toBe(field);
  const search = screen.getByRole("button", { name: "Search" });
  fireEvent.click(search);
  const form = await screen.findByRole("dialog");
  fireEvent(form, new Event("cancel", { cancelable: true }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByRole("searchbox", { name: "Find a channel" })).toBe(field);
  const { panel } = await enterSearch();
  await within(panel).findByText("Found in search");
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(panel.isConnected).toBe(false));
  expect(screen.getByRole("searchbox", { name: "Find a channel" })).toBe(field);
  expect(field.value).toBe("Des");
  expect(
    screen.getByRole("button", { name: "Design, Public channel" }),
  ).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.getByRole("textbox", { name: "Message #General…" })).toBe(
    draft,
  );
  expect(draft.value).toBe("My pending message");
});

test.each([
  ["mount", "history"],
  ["mount", "workspace"],
  ["refocus", "history"],
] as const)(
  "a team's sidebar takes priority across account handles on %s when %s starts first",
  async (entry, first) => {
    const server = "https://sidebar-order.example.test";
    const view = mount(false, false);
    bindAccountDirectoryReads(server, userId, view.lifetime);
    const held = deferred<void>();
    const started = deferred<void>();
    const visible = deferred<boolean>();
    const createSync = vi.spyOn(historySync, "accountHistorySync");
    mockIPC(async (op) => {
      switch (op) {
        case "open_rest_connection":
        case "begin_sidebar_load":
          return 17;
        case "read_joined_teams":
          return { teams: [team] };
        case "read_workspace_settings":
          return { preferences: {}, server: { collapsedThreads: "disabled" } };
        case "read_team_sidebar":
          return { data: { channels: [], categories: [] } };
        case "store_team_sidebar":
          return true;
      }
    });
    onTestFinished(clearMocks);
    const observer = await accountRest.openAccountRestConnection(
      server,
      userId,
    );
    vi.spyOn(observer, "refreshJoinedTeams").mockResolvedValue(true);
    const load = vi.spyOn(navigationData, "loadTeamDirectory");
    let backgroundSignal: AbortSignal | undefined;
    load.mockImplementation(async (_config, _user, teamId, signal) => {
      if (!backgroundSignal) {
        backgroundSignal = signal;
        started.resolve();
        await held.promise;
      }
      return { teamId, channels: [], categories: [] };
    });
    const catalog = () =>
      createSync.mock.calls[0][1].catalog(observer.lifetime);
    if (entry === "refocus") {
      view.refreshTeamSidebar.mockResolvedValueOnce(true);
      await act(async () => view.setOnline(true));
      await waitFor(() =>
        expect(view.refreshTeamSidebar).toHaveBeenCalledOnce(),
      );
      view.refreshTeamSidebar.mockClear();
    }
    view.refreshTeamSidebar.mockReturnValueOnce(visible.promise);
    let sweep: ReturnType<typeof catalog> | undefined;
    try {
      if (first === "history") {
        sweep = catalog();
        await started.promise;
      }
      if (entry === "mount") await act(async () => view.setOnline(true));
      else {
        const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
        fireEvent(window, new Event("blur"));
        focus.mockReturnValue(true);
        await act(async () => fireEvent(window, new Event("focus")));
      }
      await waitFor(() =>
        expect(view.refreshTeamSidebar).toHaveBeenCalledOnce(),
      );
      if (first === "history") {
        expect(backgroundSignal?.aborted).toBe(true);
      } else {
        sweep = catalog();
        await vi.waitFor(() =>
          expect(observer.refreshJoinedTeams).toHaveBeenCalled(),
        );
      }
      held.resolve();
      await act(async () => {});
      expect(load).toHaveBeenCalledTimes(first === "history" ? 1 : 0);
      await act(async () => visible.resolve(true));
      await sweep;
      expect(observer.refreshJoinedTeams).toHaveBeenCalledWith(
        observer.lifetime,
        "background",
      );
      expect(load).toHaveBeenCalledTimes(first === "history" ? 2 : 1);
    } finally {
      visible.resolve(true);
      held.resolve();
      await observer.close();
      await sweep?.catch(() => {});
      view.retire();
    }
  },
);

const knownAttachment = {
  id: "f".repeat(26),
  name: "draft_*_v2.txt",
};
const observedAttachments = {
  fileIds: [knownAttachment.id, "m".repeat(26)],
  files: [knownAttachment],
};

test.each([
  [
    "named and ID-only attachments",
    "",
    observedAttachments,
    "draft_*_v2.txt, Attachment 2",
  ],
  [
    "redacted attachments",
    "",
    { ...observedAttachments, redactedFileCount: 2 },
    null,
  ],
  ["an empty post", "", undefined, null],
  ["text before attachments", "**Comment**", observedAttachments, "Comment"],
] satisfies [string, string, LocalPost["attachments"], string | null][])(
  "uses the touch sheet excerpt for %s in the channel and the thread",
  async (_, message, attachments, expected) => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("pointer: coarse"),
    }));
    const account = mount(true, true, { contents: { message, attachments } });
    const triggerName = /^Message actions ·/;
    async function checkExcerpt(trigger: HTMLElement) {
      fireEvent.click(trigger);
      const sheet = await screen.findByRole("dialog", {
        name: "Message actions",
      });
      const excerpt = sheet.querySelector(".post-actions-excerpt");
      expect(excerpt?.textContent ?? null).toBe(expected);
      fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
      await waitFor(() => expect(document.activeElement).toBe(trigger));
    }
    await checkExcerpt(
      await screen.findByRole("button", { name: triggerName }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const thread = await screen.findByRole("complementary", { name: "Thread" });
    const trigger = await waitFor(() => {
      const row = thread.querySelector<HTMLElement>(
        `article[data-post-id="${reply.id}"]`,
      );
      if (!row) throw Error("Missing thread reply");
      return within(row).getByRole("button", { name: triggerName });
    });
    await checkExcerpt(trigger);
    expect(account.readPostFiles).not.toHaveBeenCalled();
  },
);

function holdSave(account: ReturnType<typeof mount>) {
  let finish!: () => void;
  account.writeSavedPost.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  return finish;
}

test("the saved item keeps keyboard focus while the first account answer arrives", async () => {
  const measure = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (!this.classList.contains("post-actions-save"))
        return measure.call(this);
      const detail = this.querySelector("small")?.textContent;
      const height = detail?.includes("refused") ? 70 : detail ? 58 : 35;
      return new DOMRect(100, 100, 260, height);
    },
  );
  const account = mount(true, true, { savedReading: true });
  const opener = await rowActions(root.message);
  fireEvent.click(opener);
  const menu = await savingMenu();
  const button = menu.getByRole("button", { name: "Save" });
  button.focus();
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.style.minBlockSize).toBe("58px");
  expect(menu.getByText("Loading saved messages…")).toBeTruthy();
  expect(fireEvent.keyDown(button, { key: "Enter" })).toBe(false);
  act(() => {
    account.saved.finishRead(
      account.saved.beginRead(),
      new ResponseError(new Response(null, { status: 403 })),
    );
  });
  expect(
    menu.getByText("The server refused to load saved messages."),
  ).toBeTruthy();
  act(() => {
    account.saved.publish(account.saved.beginRead(), {
      ids: new Set([root.id]),
      upperBound: 1,
    });
  });
  expect(menu.getByRole("button", { name: "Remove from Saved" })).toBe(button);
  expect(button.style.minBlockSize).toBe("70px");
  expect(button.hasAttribute("aria-describedby")).toBe(false);
  expect(button.hasAttribute("aria-disabled")).toBe(false);
  expect(document.activeElement).toBe(button);
  expect(menu.getByRole("status").textContent).toBe("Remove from Saved");
  expect(fireEvent.keyDown(button, { key: "Enter", repeat: true })).toBe(false);
  expect(account.writeSavedPost).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(opener));
  fireEvent.click(opener);
  const reopened = (await savingMenu()).getByRole("button", {
    name: "Remove from Saved",
  });
  expect(reopened).not.toBe(button);
  expect(reopened.style.minBlockSize).toBe("");
});

test("holding Enter on Save leaves the restored menu opener idle until release", async () => {
  const account = mount(true);
  const settle = holdSave(account);
  const opener = await rowActions(root.message);
  fireEvent.click(opener);
  (await savingMenu()).getByRole("button", { name: "Save" }).focus();

  const keyboardState = await userEvent.keyboard("{Enter>3}");
  expect(document.activeElement).toBe(opener);
  expect(screen.queryByRole("dialog", { name: "Message actions" })).toBeNull();
  expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
  expect(account.writeSavedPost).toHaveBeenCalledExactlyOnceWith(root.id, true);

  await userEvent.keyboard("{/Enter}{Enter>2/}", { keyboardState });
  const menu = await savingMenu();
  expect(menu.getByRole("button", { name: "Saving…" })).toBeTruthy();
  expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
  await act(async () => settle());
  menu.getByRole("button", { name: "Remove from Saved" }).focus();
  await userEvent.keyboard("[Space]", { keyboardState });
  await screen.findByText("Removed from Saved.");
  expect(account.writeSavedPost).toHaveBeenCalledTimes(2);
  expect(account.writeSavedPost).toHaveBeenLastCalledWith(root.id, false);
});

test("saves a published reply with clipboard denied in a read-only thread, with one confirmed write", async () => {
  vi.mocked(clipboardPolicy.observeClipboardAllowed).mockImplementation(
    (report) => {
      report(false);
      return () => {};
    },
  );
  const account = mount(true, true, { writable: false });
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  const opener = await rowActions(reply.message, thread);
  const wrote = holdSave(account);
  fireEvent.click(opener);
  let menu = await savingMenu();
  expect(menu.queryByRole("button", { name: "Copy link" })).toBeNull();
  fireEvent.click(menu.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(document.activeElement).toBe(opener));
  fireEvent.click(opener);
  menu = await savingMenu();
  const pending = menu.getByRole("button", { name: "Saving…" });
  expect(pending.getAttribute("aria-disabled")).toBe("true");
  expect(pending.getAttribute("aria-busy")).toBe("true");
  fireEvent.click(pending);
  await act(async () => wrote());
  expect(account.writeSavedPost).toHaveBeenCalledExactlyOnceWith(
    reply.id,
    true,
  );
  expect(account.getSavedPostState(root.id)).toBe(false);
  expect(menu.getByRole("button", { name: "Remove from Saved" })).toBe(pending);
  await screen.findByText("Saved. Only you can see your saved messages.");
});

test("a refusal keeps the saved state, an uncertain write waits for a read, and known offline does not send", async () => {
  const account = mount(true);
  const opener = await rowActions(root.message);
  account.writeSavedPost.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  fireEvent.click(opener);
  fireEvent.click((await savingMenu()).getByRole("button", { name: "Save" }));
  await screen.findByText(
    "Couldn’t save the message. The server refused the request.",
  );
  expect(account.getSavedPostState(root.id)).toBe(false);
  account.writeSavedPost.mockImplementationOnce(async () => {
    account.saved.record(root.id, undefined);
    throw Error("The response was lost.");
  });
  fireEvent.click(opener);
  fireEvent.click((await savingMenu()).getByRole("button", { name: "Save" }));
  await screen.findByText("Couldn’t confirm whether the message was saved.");
  fireEvent.click(opener);
  const menu = await savingMenu();
  expect(
    menu.getByText("Couldn’t confirm whether the message was saved."),
  ).toBeTruthy();
  expect(
    menu.getByRole("button", { name: "Save" }).getAttribute("aria-disabled"),
  ).toBe("true");
  account.setOnline(false);
  expect(
    menu.getByText("Couldn’t confirm whether the message was saved."),
  ).toBeTruthy();
  act(() =>
    account.saved.publish(account.saved.beginRead(), {
      ids: new Set([root.id]),
      upperBound: 1,
    }),
  );
  fireEvent.click(menu.getByRole("button", { name: "Remove from Saved" }));
  await screen.findByText("Couldn’t remove it from Saved. You’re offline.");
  expect(account.writeSavedPost).toHaveBeenCalledTimes(2);
  expect(account.getSavedPostState(root.id)).toBe(true);
});

test("a pending bookmark result belongs to its workspace after navigation and disappears with the old account", async () => {
  const original = mount(true);
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  fireEvent.change(draft, { target: { value: "Keep my draft" } });
  const first = holdSave(original);
  fireEvent.click(await rowActions(root.message));
  fireEvent.click((await savingMenu()).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(original.writeSavedPost).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await screen.findByRole("textbox", { name: "Message #Design…" });
  await act(async () => first());
  await screen.findByText("Saved. Only you can see your saved messages.");
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  expect(
    (
      await screen.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Message #General…",
      })
    ).value,
  ).toBe("Keep my draft");
  const second = holdSave(original);
  fireEvent.click(await rowActions(root.message));
  fireEvent.click(
    (await savingMenu()).getByRole("button", { name: "Remove from Saved" }),
  );
  await waitFor(() => expect(original.writeSavedPost).toHaveBeenCalledTimes(2));
  original.unmount();
  mount(true);
  await act(async () => second());
  expect(screen.queryByText("Removed from Saved.")).toBeNull();
});

test.each([
  [true, root.message, root.id],
  [false, reply.message, root.id],
])(
  "opens the selected channel row's root through its message menu",
  async (collapsed, message, rootId) => {
    const account = mount(collapsed);
    const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #General…",
    });
    fireEvent.change(draft, { target: { value: "Keep this draft" } });
    const opener = await rowActions(message);
    const back = () =>
      androidBack ? act(() => androidBack?.()) : handleEscape();
    fireEvent.click(opener);
    back();
    await waitFor(() => expect(document.activeElement).toBe(opener));
    expect(account.readThreadPage).not.toHaveBeenCalled();

    fireEvent.click(opener);
    const menu = screen.getByRole("dialog", { name: "Message actions" });
    const open = within(menu).getByRole("button", { name: "Reply in thread" });
    expect(document.activeElement).toBe(open);
    act(() => {
      open.click();
      open.click();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    const pane = await screen.findByRole("complementary", { name: "Thread" });
    const displayedReply = await within(pane).findByText(reply.message);
    expect(document.activeElement).toBe(
      collapsed
        ? within(pane).getByRole("heading")
        : displayedReply.closest("article"),
    );
    expect(
      account.readThreadPage.mock.calls.map(([query]) => query.rootId),
    ).toEqual(collapsed ? [rootId] : [rootId, rootId]);

    fireEvent.click(await rowActions(reply.message, pane));
    const actions = within(
      screen.getByRole("dialog", { name: "Message actions" }),
    );
    expect(actions.getByRole("button", { name: "Reply" })).toBe(
      document.activeElement,
    );
    expect(actions.queryByRole("button", { name: /thread/i })).toBeNull();
    back();
    expect(pane.isConnected).toBe(true);
    const restoreFocus = vi.spyOn(opener, "focus");
    back();
    expect(pane.isConnected).toBe(false);
    expect(document.activeElement).toBe(opener);
    expect(restoreFocus).toHaveBeenLastCalledWith({ preventScroll: true });
    expect(draft.value).toBe("Keep this draft");
  },
);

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
test.each(["thread", "channel", "parked", "background", "activity", "local"])(
  "access loss in the %s case retires the in-flight personal command even after reopening",
  async (scope) => {
    const thread = scope !== "channel";
    const rootId = thread ? root.id : null;
    const personal = privateSystem.privateMessages();
    const account = mount(true, true, {
      second: true,
      accountEvents: true,
      privateReplies: personal,
    });
    await screen.findByRole("textbox", { name: "Message #General…" });
    if (thread) {
      fireEvent.click(
        await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
      );
      await screen.findByRole("textbox", { name: "Reply in thread…" });
    }
    const pending =
      deferred<Awaited<ReturnType<Connection["executeCardAction"]>>>();
    const { commands, send } = await startPrivateCommand(
      account.accountConnection,
      personal,
      rootId,
      pending.promise,
    );
    if (scope === "background" || scope === "activity") {
      fireEvent.click(screen.getByRole("button", { name: "Design" }));
      await screen.findByRole("heading", { name: "Design" });
      await act(async () =>
        account.deliverAccountNotice(
          scope === "activity"
            ? {
                kind: "postActivity",
                channelIds: [],
                deletedReply: false,
                post: removedOpenRoot,
              }
            : { kind: "posts", changes: [removedOpenRoot] },
        ),
      );
      expect(
        personal.read({ channelId: general, rootId: root.id }),
      ).toHaveLength(0);
    } else if (scope === "parked" || scope === "local") {
      fireEvent.click(screen.getByRole("button", { name: "Close thread" }));
      act(() => {
        if (scope === "local")
          account.notifyChannelHistoryChanged(general, undefined, [
            { kind: "remove", id: root.id, channelId: general },
          ]);
        else
          account.notifySourceChanged(general, {
            kind: "deleted",
            postId: root.id,
            rootId: null,
          });
      });
      expect(screen.getByText("Other receipt")).toBeTruthy();
      expect(
        personal.read({ channelId: general, rootId: root.id }),
      ).toHaveLength(0);
    } else {
      if (thread) {
        account.readThreadPage.mockRejectedValueOnce(
          new ResponseError(new Response(null, { status: 404 })),
        );
        account.refreshChannelHistory
          .mockRejectedValueOnce(
            new ResponseError(new Response(null, { status: 404 })),
          )
          .mockResolvedValue({ kind: "applied" });
      } else
        account.refreshChannelHistory.mockRejectedValueOnce(
          new ResponseError(new Response(null, { status: 403 })),
        );
      await act(async () =>
        account.deliverAccountNotice({
          kind: "posts",
          changes: [
            {
              kind: "created",
              audience: { mentioned: false, following: false },
              notification: { image: false, otherFile: false },
              channelId: general,
              postId: "j".repeat(26),
              rootId,
            },
          ],
        }),
      );
      if (thread) {
        await screen.findByText("This thread is no longer available.");
        expect(screen.getByText("Other receipt")).toBeTruthy();
        expect(
          screen.getByRole("textbox", { name: "Message #General…" }),
        ).toBeTruthy();
      } else
        await screen.findByRole("heading", {
          name: "This content is no longer available to your account.",
        });
    }
    await act(async () =>
      pending.resolve({
        kind: "accepted",
        triggerId: "t".repeat(26),
        gotoLocation: "https://example.test/obsolete",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    await screen.findByRole("heading", { name: "Design" });
    if (!thread) await screen.findByText("Other receipt");
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    await screen.findByRole("textbox", { name: "Message #General…" });
    expect(screen.queryByRole("button", { name: "Ship" })).toBeNull();
    expect(screen.queryByText(/obsolete/)).toBeNull();
    await commands?.send(account.accountConnection, "ship");
    expect(send).toHaveBeenCalledOnce();
  },
);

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

function liveWorkspace(collapsed = true, second = false, viewer?: string) {
  const slot: { current: OpenEventTarget | null } = { current: null };
  const deletedRoots = new Map<string, string>();
  const account = mount(collapsed, true, {
    eventSlot: slot,
    second,
    viewer,
    deletedRoots,
  });
  const target = () => {
    if (!slot.current) throw Error("No current channel event consumer");
    return slot.current;
  };
  return {
    account,
    target,
    async teamRead() {
      const current = target();
      await act(() =>
        current.apply(
          {
            kind: "ownReadChange",
            scope: "teamThreads",
            teamId: team.id,
            timestamp: null,
          },
          current.signal,
        ),
      );
    },
    async deliver(
      ...changes: Extract<
        Parameters<OpenEventTarget["apply"]>[0],
        { kind: "posts" }
      >["changes"]
    ) {
      const current = target();
      // The native event receiver commits the signed deletion before notifying a view.
      for (const change of changes)
        if (change.kind === "deleted" && change.rootId === null)
          deletedRoots.set(change.postId, change.channelId);
      await act(async () =>
        current.apply({ kind: "posts", changes }, current.signal),
      );
    },
    async openThread() {
      const row = (await screen.findByText(root.message)).closest("article");
      if (!row) throw Error("Missing original channel row");
      fireEvent.click(within(row).getByRole("button", { name: /Open thread/ }));
      const pane = await screen.findByRole("complementary", { name: "Thread" });
      await within(pane).findByRole("textbox", { name: "Reply in thread…" });
      return pane;
    },
  };
}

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
  for (const row of pane.querySelectorAll("article"))
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(
      new DOMRect(
        0,
        row.dataset.postId === replies[2].id ? 100 : -100,
        390,
        40,
      ),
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

function fixtureReaction(
  postId: string,
  emojiName: string,
  owner = userId,
): Reaction {
  return {
    postId,
    emojiName,
    userId: owner,
    channelId: general,
    createAt: 100,
    updateAt: 100,
    deleteAt: 0,
    remoteId: "",
  };
}

function openReactionHint(badge: HTMLElement, input = "mouse") {
  const bounds = new DOMRect(100, 100, 24, 24);
  vi.spyOn(badge, "getClientRects").mockReturnValue(
    Object.assign([bounds], {
      item: (index: number) => (index === 0 ? bounds : null),
    }),
  );
  onTestFinished(observeTextTooltips(window));
  if (input === "keyboard") {
    document.documentElement.setAttribute("data-keyboard-navigation", "");
    onTestFinished(() =>
      document.documentElement.removeAttribute("data-keyboard-navigation"),
    );
    act(() => badge.focus());
  } else fireEvent.pointerOver(badge, { pointerType: "mouse" });
}

test.each([
  { total: 32, known: 32, duplicate: true, more: 0 },
  { total: 33, known: 33, duplicate: false, more: 1 },
  { total: 33, known: 31, duplicate: true, more: 2 },
])(
  "the reaction hint shows up to 32 names out of $total unique participants",
  async ({ total, known, duplicate, more }) => {
    const people = Array.from({ length: total }, (_, index) =>
      channelProfile({
        id: `participant${index}`.padEnd(26, "a"),
        username: `actor-${index + 1}`,
        firstName: index < 2 ? "Shared name" : `Participant ${index + 1}`,
      }),
    );
    const rows = people.map((person) =>
      fixtureReaction(root.id, "wave", person.id),
    );
    if (duplicate) rows.unshift(rows[0]);
    mount(true, true, {
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: rows,
      directProfile: people[0],
      additionalProfiles: people.slice(1, known),
      additionalPosts: people.map((person, index) => ({
        ...root,
        id: `participantpost${index}`.padEnd(26, "a"),
        userId: person.id,
        createAt: root.createAt - index - 1,
        message: `Cached author ${index + 1}`,
        messageSource: null,
        rootId: null,
      })),
    });
    const badge = await screen.findByRole("button", {
      name: /^Reaction wave,/,
    });
    openReactionHint(badge);
    const visible = people
      .slice(0, Math.min(known, 32))
      .map((person) => person.firstName);
    const expected = more
      ? `${visible.join(", ")} and ${more} more`
      : new Intl.ListFormat("en").format(visible);
    await waitFor(() =>
      expect(badge.getAttribute("data-tooltip")).toBe(expected),
    );
  },
);

test("a sole optimistic removal moves focus to an available action and keeps exact names", async () => {
  const eyes = fixtureReaction(root.id, "eyes");
  const alias = fixtureReaction(root.id, "thumbsup", foreign);
  const canonical = fixtureReaction(root.id, "+1", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [eyes, alias, canonical],
  });
  account.readRecentEmoji.mockResolvedValue([
    { kind: "standard", name: "eyes" },
  ]);
  account.readPostReactions.mockResolvedValue([eyes, alias, canonical]);
  const receipt = deferred<void>();
  const reconciled = deferred<void>();
  account.removeOwnReaction.mockReturnValue(receipt.promise);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) => {
    void reconciled.promise.then(() => done?.(true));
  });
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing channel message");
  const shown = within(row);
  const viewport = row.closest(".timeline-scroll");
  if (!viewport) throw Error("Missing channel viewport");
  Object.defineProperty(viewport, "clientHeight", { value: 480 });
  const badge = await shown.findByRole("button", {
    name: /^Reaction eyes, 1: You/,
  });
  await shown.findByRole("button", { name: "Remove reaction :eyes:" });
  const palette = row.querySelector<HTMLButtonElement>(
    ".post-reaction-palette",
  );
  if (!palette) throw Error("Missing channel palette action");
  vi.spyOn(palette, "getClientRects").mockReturnValue([
    new DOMRect(0, 0, 28, 28),
  ] as unknown as DOMRectList);
  expect(
    shown.getByRole("button", { name: /^Reaction thumbsup, 1/ }),
  ).toBeTruthy();
  expect(shown.getByRole("button", { name: /^Reaction \+1, 1/ })).toBeTruthy();

  badge.focus();
  fireEvent.click(badge);
  await waitFor(() =>
    expect(account.removeOwnReaction).toHaveBeenCalledTimes(1),
  );
  expect(shown.queryByRole("button", { name: /^Reaction eyes,/ })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(palette));
  expect(account.removeOwnReaction).toHaveBeenCalledTimes(1);
  await act(async () => receipt.resolve());
  expect(
    account.refreshAcknowledgedPostReactions,
  ).toHaveBeenCalledExactlyOnceWith(
    { channelId: general, postId: root.id },
    expect.any(Function),
  );
  expect(account.rememberRecentEmoji).not.toHaveBeenCalled();

  await act(async () => {
    account.publishReaction(root.id, [alias, canonical]);
    reconciled.resolve();
  });
  await waitFor(() =>
    expect(shown.queryByRole("button", { name: /^Reaction eyes,/ })).toBeNull(),
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(
      row.querySelector(".post-reaction-palette"),
    ),
  );
});

test("the message picker keeps common groups and at-limit existing choices", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const mine = fixtureReaction(root.id, "thumbsup");
  const peer = fixtureReaction(root.id, "qa_unlisted", foreign);
  const added = fixtureReaction(root.id, peer.emojiName);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactionLimit: "2",
    reactions: [mine, peer],
  });
  account.readPostReactions.mockResolvedValue([mine, peer]);
  account.readCustomEmoji.mockImplementation(async (name) =>
    name === peer.emojiName
      ? {
          kind: "found",
          emoji: {
            id: "e".repeat(26),
            name,
            creatorId: foreign,
            createAt: 1,
            updateAt: 1,
            deleteAt: 0,
          },
        }
      : { kind: "missing" },
  );
  account.addOwnReaction.mockResolvedValue(added);
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const opener = row.querySelector<HTMLButtonElement>(".post-reaction-palette");
  if (!opener) throw Error("Missing reaction palette action");
  const open = () => {
    fireEvent.click(opener);
    return within(screen.getByRole("dialog", { name: "Add reaction" }));
  };
  const palette = open();
  expect(palette.queryByRole("button", { name: "On this message" })).toBeNull();
  expect(
    palette.queryByRole("rowgroup", { name: "On this message" }),
  ).toBeNull();
  expect(palette.getByText("Emoji you use will appear here.")).toBeTruthy();
  expect(
    palette
      .getAllByRole("rowgroup")
      .slice(0, 2)
      .map((group) => group.getAttribute("aria-label")),
  ).toEqual(["Recent", "Custom"]);
  const search = palette.getByRole("combobox");
  expect(palette.getByRole("note").id).toBe(
    search.getAttribute("aria-describedby"),
  );
  fireEvent.change(search, { target: { value: "eyes" } });
  const newName = await palette.findByRole("gridcell", { name: "eyes" });
  expect(newName.getAttribute("aria-disabled")).toBe("true");
  expect(newName.getAttribute("aria-description")).toMatch(/reaction limit/);
  fireEvent.click(newName);
  expect(account.addOwnReaction).not.toHaveBeenCalled();

  fireEvent.change(search, { target: { value: "+1" } });
  const selected = await palette.findByRole("gridcell", { name: "+1" });
  expect(selected.hasAttribute("data-own")).toBe(true);
  expect(selected.getAttribute("aria-disabled")).toBeNull();
  // The exact server name remains visible in the post and canonical selection does not create a second name.
  expect(
    within(row).getByRole("button", { name: /Reaction thumbsup, 1/ }),
  ).toBeTruthy();

  fireEvent.change(search, { target: { value: peer.emojiName } });
  const existing = await palette.findByRole("gridcell", {
    name: peer.emojiName,
  });
  expect(existing.getAttribute("aria-disabled")).toBeNull();
  expect(existing.getAttribute("aria-description")).toBe("On message · 1");
  fireEvent.click(existing);
  await waitFor(() =>
    expect(account.addOwnReaction).toHaveBeenCalledExactlyOnceWith(
      root.id,
      peer.emojiName,
      expect.any(AbortSignal),
    ),
  );
  expect(account.searchCustomEmoji).toHaveBeenCalledWith(
    peer.emojiName,
    expect.any(AbortSignal),
  );
  expect(account.removeOwnReaction).not.toHaveBeenCalled();
});

test.each([true, false])(
  "one-click actions honor the signed preference and emoji picker policy %s in the channel and thread",
  async (emojiPickerEnabled) => {
    const recorded = fixtureReaction(root.id, "thumbsup");
    const account = mount(true, true, {
      quickReactions: null,
      emojiPickerEnabled,
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [recorded],
    });
    account.readRecentEmoji.mockResolvedValue([
      { kind: "standard", name: "+1" },
    ]);
    const row = (await screen.findByText(root.message)).closest("article");
    if (!row) throw Error("Missing ordinary channel message");
    const shown = within(row);

    fireEvent.click(shown.getByRole("button", { name: /Open thread/ }));
    const thread = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    const threadRow = (await thread.findByText(root.message)).closest(
      "article",
    );
    if (!threadRow) throw Error("Missing thread root");
    const posts = [row, threadRow];
    await waitFor(() => expect(account.readRecentEmoji).toHaveBeenCalled());

    async function checkControls(enabled: boolean) {
      for (const post of posts) {
        const controls = within(post);
        await controls.findByRole("button", { name: /^Reaction thumbsup, 1/ });
        expect(post.querySelector(".post-reaction-palette")).toBeTruthy();
        if (enabled) {
          const quick = await controls.findByRole("button", {
            name: "Remove reaction :+1:",
          });
          expect(quick.getAttribute("aria-pressed")).toBe("true");
        } else {
          expect(post.querySelector(".post-reaction-quick")).toBeNull();
        }
      }
    }

    await checkControls(false);
    account.confirmQuickReactions(false);
    await checkControls(false);
    account.confirmQuickReactions(true);
    await checkControls(emojiPickerEnabled);
    account.confirmQuickReactions(false);
    await checkControls(false);
    account.confirmQuickReactions();
    await checkControls(emojiPickerEnabled);

    expect(account.readPostReactions).not.toHaveBeenCalled();
    expect(account.addOwnReaction).not.toHaveBeenCalled();
    expect(account.removeOwnReaction).not.toHaveBeenCalled();
  },
);

test("the reaction palette marks only its actual source when both panes show the same post", async ({
  onTestFinished,
}) => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [fixtureReaction(root.id, "eyes", foreign)],
  });
  const channel = (await screen.findByText(root.message)).closest("article");
  if (!channel) throw Error("Missing channel root");
  fireEvent.click(within(channel).getByRole("button", { name: /Open thread/ }));
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  const thread = (await within(pane).findByText(root.message)).closest(
    "article",
  );
  if (!thread) throw Error("Missing thread root");

  for (const [row, selector] of [
    [channel, ".post-reaction-add"],
    [thread, ".post-reaction-palette"],
    [thread, ".timeline-post-actions"],
  ] as const) {
    const opener = row.querySelector<HTMLButtonElement>(selector);
    if (!opener) throw Error("Missing reaction picker action");
    vi.spyOn(opener, "getClientRects").mockReturnValue([
      new DOMRect(0, 0, 28, 28),
    ] as unknown as DOMRectList);
    fireEvent.click(opener);
    const fromMenu = selector === ".timeline-post-actions";
    if (fromMenu) {
      const menu = await screen.findByRole("dialog", {
        name: "Message actions",
      });
      fireEvent.click(
        within(menu).getByRole("button", { name: "Add reaction" }),
      );
    }
    const palette = await screen.findByRole("dialog", { name: "Add reaction" });
    expect(opener.getAttribute("aria-expanded")).toBe(String(!fromMenu));
    expect(
      Array.from(document.querySelectorAll("[data-post-tools-open]")),
    ).toEqual([opener]);
    fireEvent(palette, new Event("cancel", { cancelable: true }));
    await waitFor(() =>
      expect(document.querySelector("[data-post-tools-open]")).toBeNull(),
    );
  }
});

test.each([
  ["+1", "thumbsup"],
  ["thumbsup", "+1"],
])(
  "quick :%s: removes exactly the owned wire name :%s:",
  async (recentName, wireName) => {
    const recorded = fixtureReaction(root.id, wireName);
    const account = mount(true, true, {
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [recorded],
    });
    account.readRecentEmoji.mockResolvedValue([
      { kind: "standard", name: recentName },
    ]);
    account.readPostReactions.mockResolvedValue([recorded]);
    account.removeOwnReaction.mockResolvedValue(undefined);
    const row = (await screen.findByText(root.message)).closest("article");
    if (!row) throw Error("Missing original post");
    const control = await within(row).findByRole("button", {
      name: `Remove reaction :${recentName}:`,
    });
    expect(control.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(control);
    await waitFor(() =>
      expect(account.removeOwnReaction).toHaveBeenCalledExactlyOnceWith(
        root.id,
        wireName,
        expect.any(AbortSignal),
      ),
    );
    expect(account.addOwnReaction).not.toHaveBeenCalled();
  },
);

test.each(["notification", "Threads"] as const)(
  "a quick reaction on a reply opened from %s shows after the write, ahead of the list",
  async (entry) => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const previous =
      entry === "Threads" ? [fixtureReaction(reply.id, "wave", foreign)] : [];
    const account = mount(true, true, {
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactionLimit: String(previous.length + 1),
    });
    const post = localRoot();
    const target = {
      ...reply,
      createAt: 202,
      updateAt: 202,
      userId: foreign,
      reactions: previous,
    };
    const mine = fixtureReaction(target.id, "+1");
    account.readRecentEmoji.mockResolvedValue([
      { kind: "standard", name: "+1" },
    ]);
    account.readPostReactions.mockResolvedValue(previous);
    account.addOwnReaction.mockResolvedValue(mine);
    account.readThreadPage.mockImplementation(async (request) => ({
      ...page,
      replies:
        request.direction === "up" && request.fromCreateAt ? [] : [target],
    }));
    const settled = deferred<boolean>();
    account.refreshAcknowledgedPostReactions.mockImplementation((_, done) => {
      void settled.promise.then((published) => done?.(published));
    });

    if (entry === "notification") {
      account.setPosition(replyNotification(account.rid, target));
    } else {
      account.readFollowedThreads.mockResolvedValue({
        items: [inboxItem(post)],
        nextBefore: null,
      });
      account.readPostDestination.mockResolvedValue({
        postId: post.id,
        channel: {
          id: general,
          displayName: "General",
          kind: "O",
          joined: true,
        },
        team: {
          id: team.id,
          displayName: team.displayName,
          kind: "O",
          joined: true,
        },
      });
      account.readPostAnchor.mockResolvedValue({
        postId: post.id,
        channelId: general,
        rootId: null,
        post,
      });
      fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
      fireEvent.click(
        await screen.findByRole("button", { name: /Original question/ }),
      );
    }

    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    const row = (await pane.findByText(target.message)).closest("article");
    if (!row) throw Error("Missing thread reply");
    const shown = within(row);
    const quick = await shown.findByRole("button", {
      name: "Add reaction :+1:",
    });
    fireEvent.click(quick);
    await waitFor(() =>
      expect(account.addOwnReaction).toHaveBeenCalledExactlyOnceWith(
        target.id,
        "+1",
        expect.any(AbortSignal),
      ),
    );
    const badge = await shown.findByRole("button", {
      name: /^Reaction \+1, 1\b/,
    });
    expect(badge.getAttribute("aria-pressed")).toBe("true");
    expect(quick.getAttribute("aria-pressed")).toBe("true");
    const opener = row.querySelector<HTMLButtonElement>(
      ".post-reaction-palette",
    );
    if (!opener) throw Error("Missing reaction palette action");
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "Add reaction" });
    const palette = within(dialog);
    const search = palette.getByRole("combobox");
    fireEvent.change(search, { target: { value: "+1" } });
    const selected = await palette.findByRole("gridcell", { name: "+1" });
    expect(selected.getAttribute("aria-description")).toBe("Yours");
    fireEvent.change(search, { target: { value: "eyes" } });
    const other = await palette.findByRole("gridcell", { name: "eyes" });
    expect(other.getAttribute("aria-disabled")).toBe("true");
    fireEvent(dialog, new Event("cancel", { cancelable: true }));

    if (entry === "notification") fireEvent.contextMenu(badge);
    else fireEvent.keyDown(badge, { key: "F10", shiftKey: true });
    const participants = await screen.findByRole("dialog", {
      name: "Reaction participants",
    });
    const roster = within(participants);
    expect(
      roster.getByRole("tab", { name: ":+1: (1)", selected: true }),
    ).toBeTruthy();
    expect(roster.getByRole("button", { name: "You" })).toBeTruthy();
    fireEvent.click(roster.getByRole("button", { name: "Close" }));

    await act(async () => settled.resolve(false));
    const check = await shown.findByRole("button", { name: "Check" });
    expect(badge.getAttribute("aria-pressed")).toBe("true");
    account.verifySelectedPostReactions.mockImplementationOnce(async () => {
      const current = [...previous, mine];
      account.publishReaction(target.id, current);
      return current;
    });
    fireEvent.click(check);
    await waitFor(() =>
      expect(shown.queryByRole("button", { name: "Check" })).toBeNull(),
    );
    expect(badge.getAttribute("aria-pressed")).toBe("true");
    expect(account.verifySelectedPostReactions).toHaveBeenCalledExactlyOnceWith(
      { channelId: general, postId: target.id },
      expect.any(AbortSignal),
    );
    expect(account.addOwnReaction).toHaveBeenCalledOnce();
  },
);

test("a queued counter click shares the acknowledged removal and retains Check", async () => {
  const mine = fixtureReaction(root.id, "+1");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [mine],
  });
  const removal = deferred<void>();
  account.readRecentEmoji.mockResolvedValue([{ kind: "standard", name: "+1" }]);
  account.readPostReactions.mockResolvedValue([mine]);
  account.removeOwnReaction.mockReturnValue(removal.promise);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );

  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  const quick = await shown.findByRole("button", {
    name: "Remove reaction :+1:",
  });
  const badge = shown.getByRole("button", { name: /^Reaction \+1, 1\b/ });
  fireEvent.click(quick);
  await waitFor(() => expect(account.removeOwnReaction).toHaveBeenCalledOnce());
  fireEvent.click(badge);

  account.readPostReactions.mockResolvedValue([]);
  await act(async () => removal.resolve());
  await shown.findByRole("button", { name: "Check" });
  expect(
    shown.queryByRole("button", { name: /^Reaction \+1, 1\b/ }),
  ).toBeNull();
  expect(quick.getAttribute("aria-pressed")).toBe("false");
  expect(account.readPostReactions).toHaveBeenCalledOnce();
  expect(account.removeOwnReaction).toHaveBeenCalledOnce();
  expect(account.addOwnReaction).not.toHaveBeenCalled();
});

test("a counter can queue an opposite action after a live update while the quick removal is still pending", async () => {
  const mine = fixtureReaction(root.id, "+1");
  const peer = fixtureReaction(root.id, "+1", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [mine, peer],
  });
  const removal = deferred<void>();
  const firstProjection = deferred<boolean>();
  account.readRecentEmoji.mockResolvedValue([{ kind: "standard", name: "+1" }]);
  account.readPostReactions.mockResolvedValue([mine, peer]);
  account.removeOwnReaction.mockReturnValue(removal.promise);
  account.addOwnReaction.mockResolvedValue(mine);
  account.refreshAcknowledgedPostReactions
    .mockImplementationOnce(
      (_, done) =>
        void firstProjection.promise.then((published) => done?.(published)),
    )
    .mockImplementationOnce((_, done) => done?.(false));

  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  fireEvent.click(
    await shown.findByRole("button", { name: "Remove reaction :+1:" }),
  );
  await waitFor(() => expect(account.removeOwnReaction).toHaveBeenCalledOnce());
  await act(async () => account.publishReaction(root.id, [peer]));
  fireEvent.click(
    await shown.findByRole("button", { name: /^Reaction \+1, 1\b/ }),
  );
  expect(account.addOwnReaction).not.toHaveBeenCalled();

  account.readPostReactions.mockResolvedValue([peer]);
  await act(async () => removal.resolve());
  await shown.findByRole("button", { name: "Check" });
  await act(async () => firstProjection.resolve(false));
  expect(
    shown
      .getByRole("button", { name: /^Reaction \+1, 2\b/ })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(account.addOwnReaction).toHaveBeenCalledOnce();
  expect(account.removeOwnReaction).toHaveBeenCalledOnce();
});

test("an add followed by a remove keeps Check when a read from before the writes publishes an empty list", async () => {
  const mine = fixtureReaction(root.id, "+1");
  const peer = fixtureReaction(root.id, "+1", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [],
  });
  const addProjection = deferred<boolean>();
  const removeProjection = deferred<boolean>();
  const removal = deferred<void>();
  account.readRecentEmoji.mockResolvedValue([{ kind: "standard", name: "+1" }]);
  account.addOwnReaction.mockResolvedValue(mine);
  account.removeOwnReaction.mockReturnValue(removal.promise);
  account.refreshAcknowledgedPostReactions
    .mockImplementationOnce(
      (_, done) =>
        void addProjection.promise.then((published) => done?.(published)),
    )
    .mockImplementationOnce(
      (_, done) =>
        void removeProjection.promise.then((published) => done?.(published)),
    );

  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const startedBeforeWrite = performance.now();
  await act(async () =>
    account.deliverReaction(root.id, [], "20", startedBeforeWrite),
  );
  const shown = within(row);
  fireEvent.click(
    await shown.findByRole("button", { name: "Add reaction :+1:" }),
  );
  const remove = await shown.findByRole("button", {
    name: "Remove reaction :+1:",
  });
  account.readPostReactions.mockResolvedValue([mine]);
  fireEvent.click(remove);
  await waitFor(() => expect(account.removeOwnReaction).toHaveBeenCalledOnce());
  // This read has a higher observation than the cached list but started before either write.
  await act(async () =>
    account.deliverReaction(root.id, [], "21", startedBeforeWrite),
  );
  await act(async () => removal.resolve());
  await shown.findByRole("button", { name: "Add reaction :+1:" });
  await act(async () => {
    addProjection.resolve(false);
    removeProjection.resolve(false);
  });
  const check = await shown.findByRole("button", { name: "Check" });
  await act(async () =>
    account.deliverReaction(root.id, [], "22", startedBeforeWrite),
  );
  expect(shown.getByRole("button", { name: "Check" })).toBe(check);
  account.verifySelectedPostReactions.mockImplementationOnce(async () => {
    account.publishReaction(root.id, [peer]);
    return [peer];
  });
  fireEvent.click(check);
  const badge = await shown.findByRole("button", {
    name: /^Reaction \+1, 1\b/,
  });
  expect(badge.getAttribute("aria-pressed")).toBe("false");
  await waitFor(() =>
    expect(shown.queryByRole("button", { name: "Check" })).toBeNull(),
  );
  expect(account.addOwnReaction).toHaveBeenCalledOnce();
  expect(account.removeOwnReaction).toHaveBeenCalledOnce();
});

test("a later signed thread page reconciles a quick reaction after its exact refresh failed", async () => {
  const mine = fixtureReaction(root.id, "+1");
  const peer = fixtureReaction(root.id, "wave", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [mine],
  });
  account.readRecentEmoji.mockResolvedValue([{ kind: "standard", name: "+1" }]);
  account.readPostReactions.mockResolvedValue([mine]);
  account.removeOwnReaction.mockResolvedValue();
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  fireEvent.click(
    await shown.findByRole("button", { name: "Remove reaction :+1:" }),
  );
  await shown.findByRole("button", { name: "Check" });
  expect(shown.getByRole("button", { name: "Add reaction :+1:" })).toBeTruthy();

  account.readThreadPage.mockImplementation(async () => {
    const signedReadStartedAt = performance.now();
    account.deliverReaction(root.id, [peer], "1020", signedReadStartedAt);
    return {
      ...page,
      root: {
        ...root,
        reactions: [peer],
        reactionObservation: "1020",
      },
    };
  });
  fireEvent.click(shown.getByRole("button", { name: /Open thread/ }));
  const thread = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await thread.findByRole("button", { name: /^Reaction wave, 1\b/ });
  await waitFor(() => {
    expect(thread.queryByRole("button", { name: "Check" })).toBeNull();
    expect(thread.queryByRole("button", { name: /^Reaction \+1,/ })).toBeNull();
    expect(shown.queryByRole("button", { name: "Check" })).toBeNull();
    expect(shown.queryByRole("button", { name: /^Reaction \+1,/ })).toBeNull();
    expect(
      shown.getByRole("button", { name: /^Reaction wave, 1\b/ }),
    ).toBeTruthy();
  });
  expect(account.removeOwnReaction).toHaveBeenCalledOnce();
  expect(account.verifySelectedPostReactions).not.toHaveBeenCalled();
});

test("a signed reaction list still reconciles the receipt when an overlapping Check fails", async () => {
  const mine = fixtureReaction(root.id, "+1");
  const peer = fixtureReaction(root.id, "wave", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [],
  });
  const checking = deferred<Reaction[]>();
  account.readRecentEmoji.mockResolvedValue([{ kind: "standard", name: "+1" }]);
  account.addOwnReaction.mockResolvedValue(mine);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );
  account.verifySelectedPostReactions.mockReturnValue(checking.promise);
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  fireEvent.click(
    await shown.findByRole("button", { name: "Add reaction :+1:" }),
  );
  const check = await shown.findByRole("button", { name: "Check" });
  fireEvent.click(check);
  expect(check.getAttribute("aria-busy")).toBe("true");
  await act(async () => account.publishReaction(root.id, [peer]));
  await shown.findByRole("button", { name: /^Reaction wave, 1\b/ });

  await act(async () => checking.reject(new TypeError("lost read")));
  await waitFor(() =>
    expect(shown.queryByRole("button", { name: "Check" })).toBeNull(),
  );
  expect(shown.queryByRole("button", { name: /^Reaction \+1,/ })).toBeNull();
  expect(account.addOwnReaction).toHaveBeenCalledOnce();
  expect(account.verifySelectedPostReactions).toHaveBeenCalledOnce();
});

test("a signed reaction list reconciles the receipt while its channel row is unmounted", async () => {
  const mine = fixtureReaction(root.id, "+1");
  const peer = fixtureReaction(root.id, "wave", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [],
  });
  account.readRecentEmoji.mockResolvedValue([{ kind: "standard", name: "+1" }]);
  account.addOwnReaction.mockResolvedValue(mine);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  fireEvent.click(
    await shown.findByRole("button", { name: "Add reaction :+1:" }),
  );
  await shown.findByRole("button", { name: "Check" });

  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await screen.findByRole("main", { name: "Design" });
  await waitFor(() => expect(row.isConnected).toBe(false));
  await act(async () => account.publishReaction(root.id, [peer]));

  fireEvent.click(screen.getByRole("button", { name: "General" }));
  const reopened = (await screen.findByText(root.message)).closest("article");
  if (!reopened) throw Error("Missing reopened message");
  const current = within(reopened);
  await current.findByRole("button", { name: /^Reaction wave, 1\b/ });
  expect(current.queryByRole("button", { name: /^Reaction \+1,/ })).toBeNull();
  expect(current.queryByRole("button", { name: "Check" })).toBeNull();
  expect(account.addOwnReaction).toHaveBeenCalledOnce();
  expect(account.verifySelectedPostReactions).not.toHaveBeenCalled();
});

function retainedMessageWithLink() {
  return {
    message: root.message,
    cards: [
      {
        fields: [],
        linkPreview: {
          kind: "permalink" as const,
          postId: reply.id,
          channelId: general,
          channelName: "General",
          channelType: "O",
          team: team.id,
        },
      },
    ],
  };
}

test.runIf(isAndroid)(
  "a new Android inline edit cancels the deferred channel quote lookup",
  async () => {
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
    const account = mount(true, true, { directoryPermissions: ownPostRights });
    const read = account.readChannelWindow.getMockImplementation();
    if (!read) throw Error("Missing local reader");
    account.readChannelWindow.mockImplementation(async (q) =>
      q.channelId === design
        ? {
            posts: [
              {
                ...root,
                ...retainedMessageWithLink(),
                channelId: design,
                rootId: null,
                messageSource: null,
                message: "Saved Design row",
              },
            ],
            older: { kind: "end" },
            newer: { kind: "end" },
            firstInaccessiblePostTime: 0,
          }
        : read(q),
    );
    const select = async (label: string) => {
      fireEvent.click(
        await screen.findByRole("button", { name: "Open channels" }),
      );
      fireEvent.click(await screen.findByRole("button", { name: label }));
    };
    await screen.findByText(root.message);
    await select("Design");
    await screen.findByText("Saved Design row");
    await select("General");
    await screen.findByText(root.message);
    const held = deferred<void>();
    const authors = vi.fn();
    account.prepareOpeningPosts
      .mockClear()
      .mockImplementationOnce(async (posts, signal) => {
        await held.promise;
        signal?.throwIfAborted();
        authors();
        return posts;
      });
    account.selectSidebarChannel.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Find a channel" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Find a channel" }),
    );
    fireEvent.change(dialog.getByRole("combobox"), {
      target: { value: "Design" },
    });
    fireEvent.click(await dialog.findByRole("option", { name: "Design" }));
    await waitFor(() =>
      expect(account.prepareOpeningPosts).toHaveBeenCalledOnce(),
    );
    const field = screen.getByRole("textbox", { name: /Message.*General/i });
    field.focus();
    fireEvent.keyDown(field, { key: "ArrowUp" });
    const editor = await screen.findByRole("textbox", { name: "Edit message" });
    await act(async () => held.resolve());
    expect(editor.isConnected).toBe(true);
    expect(authors).not.toHaveBeenCalled();
    expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  },
);

test("switching again during a retained quote read cancels the author lookup", async () => {
  const account = mount(true, true, {
    contents: retainedMessageWithLink(),
  });
  const row = await screen.findByText(root.message);
  const viewport = row.closest(".timeline-scroll");
  if (!viewport) throw Error("Missing channel timeline");
  Object.defineProperty(viewport, "clientHeight", { value: 480 });
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await screen.findByRole("main", { name: "Design" });
  await waitFor(() => expect(row.isConnected).toBe(false));
  const held = deferred<void>();
  const authors = vi.fn();
  account.prepareOpeningPosts
    .mockClear()
    .mockImplementationOnce(async (posts, signal) => {
      await held.promise;
      signal?.throwIfAborted();
      authors();
      return posts;
    });
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  await waitFor(() =>
    expect(account.prepareOpeningPosts).toHaveBeenCalledOnce(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await act(async () => held.resolve());
  expect(account.prepareOpeningPosts.mock.calls[0][1]?.aborted).toBe(true);
  expect(authors).not.toHaveBeenCalled();
  expect(screen.getByRole("main", { name: "Design" })).toBeTruthy();
});

test("the retained channel uses the signed reaction list before its background read returns", async () => {
  const mine = fixtureReaction(root.id, "+1");
  const peer = fixtureReaction(root.id, "wave", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [mine],
    contents: retainedMessageWithLink(),
  });
  account.readRecentEmoji.mockResolvedValue([{ kind: "standard", name: "+1" }]);
  account.readPostReactions.mockResolvedValue([mine]);
  account.removeOwnReaction.mockResolvedValue();
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );
  const row = (await screen.findByText(root.message)).closest("article");
  const viewport = row?.closest(".timeline-scroll");
  if (!row || !viewport) throw Error("Missing channel timeline");
  Object.defineProperty(viewport, "clientHeight", { value: 480 });
  const shown = within(row);
  fireEvent.click(
    await shown.findByRole("button", { name: "Remove reaction :+1:" }),
  );
  await shown.findByRole("button", { name: "Check" });
  expect(shown.queryByRole("button", { name: /^Reaction \+1,/ })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await screen.findByRole("main", { name: "Design" });
  await waitFor(() => expect(row.isConnected).toBe(false));
  const prepare = deferred<void>();
  account.prepareOpeningPosts.mockClear().mockImplementation(async (posts) => {
    await prepare.promise;
    return posts;
  });
  const held = deferred<Awaited<ReturnType<Connection["readChannelWindow"]>>>();
  account.readChannelWindow.mockClear().mockReturnValue(held.promise);
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  await waitFor(() =>
    expect(account.prepareOpeningPosts).toHaveBeenCalledOnce(),
  );
  await act(async () => {
    account.deliverReaction(root.id, [peer], "32");
    account.deliverReaction(root.id, [mine], "31");
    prepare.resolve();
  });
  const reopened = (await screen.findByText(root.message)).closest("article");
  if (!reopened) throw Error("Missing retained message");
  const current = within(reopened);
  expect(
    current.getByRole("button", { name: /^Reaction wave, 1\b/ }),
  ).toBeTruthy();
  expect(current.queryByRole("button", { name: /^Reaction \+1,/ })).toBeNull();
  expect(current.queryByRole("button", { name: "Check" })).toBeNull();
  expect(account.removeOwnReaction).toHaveBeenCalledOnce();
  expect(account.verifySelectedPostReactions).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(account.readChannelWindow.mock.lastCall?.[0].channelId).toBe(
      general,
    ),
  );
});

test("a signed reaction list replaces the old reply reactions in a parked Threads pane", async () => {
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
  });
  const source = inboxRow(account);
  const mine = { ...fixtureReaction(reply.id, "+1"), channelId: design };
  const peer = {
    ...fixtureReaction(reply.id, "wave", foreign),
    channelId: design,
  };
  const answer = {
    ...reply,
    channelId: design,
    rootId: source.id,
    reactions: [mine],
    reactionObservation: "30",
  };
  const threadPage = {
    kind: "page" as const,
    root: { ...source, rootId: "", messageSource: undefined },
    replies: [answer],
    next: null,
  };
  account.readThreadPage.mockImplementation(async ({ cursor }) =>
    cursor ? { ...threadPage, replies: [] } : threadPage,
  );
  account.readRecentEmoji.mockResolvedValue([{ kind: "standard", name: "+1" }]);
  account.readPostReactions.mockResolvedValue([mine]);
  account.removeOwnReaction.mockResolvedValue();
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  async function openReply() {
    fireEvent.click(
      await screen.findByRole("button", { name: /Review this build/ }),
    );
    const pane = await screen.findByRole("complementary", { name: "Thread" });
    const row = (await within(pane).findByText(answer.message)).closest(
      "article",
    );
    if (!row) throw Error("Missing thread reply");
    return { pane, shown: within(row) };
  }
  const { pane, shown } = await openReply();
  fireEvent.click(
    await shown.findByRole("button", { name: "Remove reaction :+1:" }),
  );
  await shown.findByRole("button", { name: "Check" });
  expect(shown.queryByRole("button", { name: /^Reaction \+1,/ })).toBeNull();
  fireEvent.click(within(pane).getByRole("button", { name: "Close thread" }));
  await waitFor(() => expect(pane.isConnected).toBe(false));

  await act(async () => {
    account.deliverReaction(reply.id, [peer], "32", performance.now(), design);
    account.notifyChannelHistoryChanged(design, undefined, [
      channelPostChange(design, answer.id, {
        ...answer,
        updateAt: answer.updateAt + 1,
      }),
    ]);
    account.deliverReaction(reply.id, [mine], "31", performance.now(), design);
  });
  const reopened = (await openReply()).shown;
  await reopened.findByRole("button", { name: /^Reaction wave, 1\b/ });
  expect(reopened.queryByRole("button", { name: /^Reaction \+1,/ })).toBeNull();
  expect(reopened.queryByRole("button", { name: "Check" })).toBeNull();
  expect(account.removeOwnReaction).toHaveBeenCalledOnce();
  expect(account.verifySelectedPostReactions).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(account.readThreadPage.mock.lastCall?.[0]).toMatchObject({
      cursor: undefined,
      direction: "down",
    }),
  );
});

test("a cold standard catalog cannot offer an Add shortcut for an owned alias", async () => {
  const lookup = vi
    .spyOn(standardEmojiLookup, "useStandardEmojiLookup")
    .mockReturnValue(undefined);
  const recorded = fixtureReaction(root.id, "thumbsup");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [recorded],
  });
  account.readRecentEmoji.mockResolvedValue([
    { kind: "standard", name: "+1" },
    { kind: "custom", name: "fixture_custom", id: "e".repeat(26) },
  ]);
  account.readPostReactions.mockResolvedValue([recorded]);
  account.removeOwnReaction.mockResolvedValue(undefined);
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing original post");
  const shown = within(row);
  await shown.findByRole("button", { name: "Add reaction :fixture_custom:" });
  expect(shown.queryByRole("button", { name: /reaction :\+1:/ })).toBeNull();
  expect(
    shown.getAllByRole("button", { name: "Add reaction" }).length,
  ).toBeGreaterThan(0);
  expect(account.readPostReactions).not.toHaveBeenCalled();
  expect(account.addOwnReaction).not.toHaveBeenCalled();

  lookup.mockReturnValue(findStandardEmoji);
  account.confirmQuickReactions();
  const ready = await shown.findByRole("button", {
    name: "Remove reaction :+1:",
  });
  fireEvent.click(ready);
  await waitFor(() =>
    expect(account.removeOwnReaction).toHaveBeenCalledExactlyOnceWith(
      root.id,
      "thumbsup",
      expect.any(AbortSignal),
    ),
  );
  expect(account.addOwnReaction).not.toHaveBeenCalled();
});

test("a lost reply reaction keeps its original thread and retries only the read", async () => {
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    second: true,
    quickReactions: false,
    reactions: [fixtureReaction(reply.id, "wave", foreign)],
  });
  account.readRecentEmoji.mockResolvedValue([
    { kind: "standard", name: "tada" },
  ]);
  const pending = deferred<Reaction>();
  account.addOwnReaction.mockReturnValue(pending.promise);
  const channelOriginal = (await screen.findByText(root.message)).closest(
    "article",
  );
  if (!channelOriginal) throw Error("Missing original root");
  fireEvent.click(
    within(channelOriginal).getByRole("button", { name: /Open thread/ }),
  );
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  const thread = within(pane);
  const field = await thread.findByRole("textbox", {
    name: "Reply in thread…",
  });
  fireEvent.change(field, { target: { value: "parked copy" } });
  const replyRow = (await thread.findByText(reply.message)).closest("article");
  if (!replyRow) throw Error("Missing original reply");
  const wave = within(replyRow).getByRole("button", {
    name: /^Reaction wave,/,
  });
  expect(replyRow.querySelector(".post-reaction-quick")).toBeNull();
  expect(replyRow.querySelector(".post-reaction-palette")).toBeTruthy();
  fireEvent.click(wave);
  await waitFor(() =>
    expect(account.addOwnReaction).toHaveBeenCalledExactlyOnceWith(
      reply.id,
      "wave",
      expect.any(AbortSignal),
    ),
  );

  const elsewhere = (await screen.findByText(secondRoot.message)).closest(
    "article",
  );
  if (!elsewhere) throw Error("Missing other thread");
  fireEvent.click(
    within(elsewhere).getByRole("button", { name: "Open thread" }),
  );
  await thread.findByText(secondRoot.message);
  await act(async () =>
    pending.reject(new FetchError(new TypeError("response dropped"))),
  );
  expect(thread.queryByRole("button", { name: "Check" })).toBeNull();
  fireEvent.click(
    within(channelOriginal).getByRole("button", { name: /Open thread/ }),
  );
  const check = await thread.findByRole("button", {
    name: "Check",
  });
  expect(
    await thread.findByRole("textbox", { name: "Reply in thread…" }),
  ).toHaveProperty("value", "parked copy");
  check.focus();
  account.verifySelectedPostReactions.mockRejectedValueOnce(
    new TypeError("lost read"),
  );
  fireEvent.click(check);
  await thread.findByText("Couldn’t check. The reaction is still unconfirmed.");
  expect(document.activeElement).toBe(check);
  const now = [
    fixtureReaction(reply.id, "wave", foreign),
    fixtureReaction(reply.id, "wave"),
  ];
  account.verifySelectedPostReactions.mockImplementationOnce(async () => {
    account.publishReaction(reply.id, now);
    return now;
  });
  fireEvent.click(check);
  const confirmed = await thread.findByRole("button", {
    name: /^Reaction wave, 2:/,
  });
  expect(confirmed.getAttribute("aria-pressed")).toBe("true");
  await waitFor(() => expect(document.activeElement).toBe(confirmed));
  expect(account.verifySelectedPostReactions).toHaveBeenCalledTimes(2);
  expect(account.addOwnReaction).toHaveBeenCalledTimes(1);
  expect(account.rememberRecentEmoji).not.toHaveBeenCalled();
});

test("hover and the participant list share one lookup for an uncached reactor", async () => {
  const person = channelProfile({
    id: foreign,
    username: "reactor",
    firstName: "Hidden reactor",
  });
  const pending = deferred<(typeof person)[]>();
  const account = mount(true, true, {
    directProfile: channelProfile({ id: "n".repeat(26), username: "neighbor" }),
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [
      fixtureReaction(root.id, "heart"),
      fixtureReaction(root.id, "heart", foreign),
    ],
  });
  account.refreshSavedProfiles.mockImplementation(({ ids }) =>
    ids.includes(foreign) ? pending.promise : Promise.resolve([]),
  );
  const counter = await screen.findByRole("button", {
    name: "Reaction heart, 2: You",
  });
  const requests = () =>
    account.refreshSavedProfiles.mock.calls.filter(([{ ids }]) =>
      ids.includes(foreign),
    );
  expect(requests()).toHaveLength(0);
  openReactionHint(counter);
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0][0]).toEqual({ ids: [foreign], usernames: [] });
  fireEvent.contextMenu(counter);
  const roster = within(
    await screen.findByRole("dialog", { name: "Reaction participants" }),
  );
  expect(roster.getByText("You")).toBeTruthy();
  expect(roster.queryByText("1 more")).toBeNull();
  expect(counter.dataset.tooltip).toBe("You");
  const tab = roster.getByRole("tab");
  expect(document.activeElement).toBe(tab);
  await act(async () => pending.resolve([person]));
  expect(
    roster.getByRole("button", { name: "Hidden reactor @reactor" }),
  ).toBeTruthy();
  expect(counter.dataset.tooltip).toBe("You and Hidden reactor");
  expect(requests()).toHaveLength(1);
  expect(document.activeElement).toBe(tab);
});

test.each(["before", "after"] as const)(
  "a new channel can request a participant %s network dispatch",
  async (join) => {
    const person = channelProfile({ id: foreign, username: "shared-reactor" });
    const other = channelProfile({
      id: "n".repeat(26),
      username: "wave-reactor",
    });
    const designPostId = "v".repeat(26);
    const pending =
      deferred<Awaited<ReturnType<Connection["readSavedProfiles"]>>>();
    const heart = deferred<(typeof person)[]>();
    const wave = deferred<(typeof person)[]>();
    const account = mount(true, true, {
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [
        fixtureReaction(root.id, "heart", person.id),
        fixtureReaction(root.id, "heart", other.id),
      ],
    });
    const read = account.readChannelWindow.getMockImplementation();
    if (!read) throw Error("Missing channel timeline fixture");
    account.readChannelWindow.mockImplementation(async (query) =>
      query.channelId === design
        ? {
            posts: [
              {
                ...root,
                id: designPostId,
                channelId: design,
                rootId: null,
                messageSource: null,
                message: "Design reaction",
                reactions: [
                  {
                    ...fixtureReaction(designPostId, "heart", person.id),
                    channelId: design,
                  },
                  {
                    ...fixtureReaction(designPostId, "wave", other.id),
                    channelId: design,
                  },
                ],
              },
            ],
            older: { kind: "end" },
            newer: { kind: "end" },
            firstInaccessiblePostTime: 0,
          }
        : read(query),
    );
    account.readSavedProfiles.mockImplementation(({ ids }) =>
      ids.includes(person.id)
        ? pending.promise
        : Promise.resolve({ profiles: {}, usernames: {} }),
    );
    account.refreshSavedProfiles.mockImplementation(({ ids }) => {
      if (ids.includes(person.id)) return heart.promise;
      if (ids.includes(other.id)) return wave.promise;
      return Promise.resolve([]);
    });
    const requests = () =>
      account.refreshSavedProfiles.mock.calls
        .map(([query]) => query.ids)
        .filter((ids) => ids.includes(person.id) || ids.includes(other.id));
    const generalBadge = await screen.findByRole("button", {
      name: "Reaction heart, 2",
    });
    openReactionHint(generalBadge);
    const localReads = () =>
      account.readSavedProfiles.mock.calls.filter(([{ ids }]) =>
        ids.includes(person.id),
      );
    await waitFor(() => expect(localReads()).toHaveLength(1));
    expect(localReads()[0][0].ids).toEqual(
      expect.arrayContaining([person.id, other.id]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    const panel = within(await screen.findByRole("main", { name: "Design" }));
    fireEvent.contextMenu(
      await panel.findByRole("button", { name: "Reaction heart, 1" }),
    );
    const roster = () =>
      within(screen.getByRole("dialog", { name: "Reaction participants" }));
    expect(
      roster().getByRole("tab", { name: ":heart: (1)" }).ariaSelected,
    ).toBe("true");
    expect(localReads()).toHaveLength(1);
    await act(async () => pending.resolve({ profiles: {}, usernames: {} }));
    await waitFor(() => expect(requests()).toEqual([[person.id]]));
    if (join === "before") {
      await act(async () => heart.resolve([person]));
      expect(
        await roster().findByRole("button", {
          name: "shared-reactor @shared-reactor",
        }),
      ).toBeTruthy();
      expect(requests()).toEqual([[person.id]]);
    } else {
      fireEvent.click(roster().getByRole("tab", { name: ":wave: (1)" }));
      await waitFor(() =>
        expect(requests()).toEqual([[person.id], [other.id]]),
      );
      await act(async () => heart.resolve([person]));
      fireEvent.click(roster().getByRole("button", { name: "Close" }));
      fireEvent.contextMenu(
        panel.getByRole("button", { name: "Reaction wave, 1" }),
      );
      await act(async () => wave.resolve([other]));
      expect(
        await roster().findByRole("button", {
          name: "wave-reactor @wave-reactor",
        }),
      ).toBeTruthy();
      expect(requests()).toEqual([[person.id], [other.id]]);
    }
    expect(localReads()).toHaveLength(1);
  },
);

test("an unrelated live reaction preserves a failed profile lookup in the open hint", async () => {
  const heart = fixtureReaction(root.id, "heart", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [heart],
  });
  const counter = await screen.findByRole("button", {
    name: "Reaction heart, 1",
  });
  openReactionHint(counter);
  await waitFor(() => expect(counter.dataset.tooltip).toBe("Participants: 1"));
  const requests = () =>
    account.refreshSavedProfiles.mock.calls.filter(([{ ids }]) =>
      ids.includes(foreign),
    );
  expect(requests()).toHaveLength(1);
  await act(async () =>
    account.publishReaction(root.id, [heart, fixtureReaction(root.id, "wave")]),
  );
  expect(
    screen.getByRole("button", { name: /^Reaction wave, 1\b/ }),
  ).toBeTruthy();
  expect(counter.dataset.tooltip).toBe("Participants: 1");
  expect(requests()).toHaveLength(1);
});

test.each(["mouse", "keyboard"] as const)(
  "the open %s hint loads a new reactor until dismissed",
  async (input) => {
    const heart = fixtureReaction(root.id, "heart", foreign);
    const person = channelProfile({
      id: "n".repeat(26),
      username: "new-reactor",
    });
    const pending = deferred<(typeof person)[]>();
    const later = fixtureReaction(root.id, "heart", "l".repeat(26));
    const account = mount(true, true, {
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [heart],
    });
    account.refreshSavedProfiles.mockImplementation(({ ids }) =>
      ids.includes(person.id) ? pending.promise : Promise.resolve([]),
    );
    const counter = await screen.findByRole("button", {
      name: "Reaction heart, 1",
    });
    openReactionHint(counter, input);
    const tooltip = document.querySelector<HTMLElement>(".text-tooltip");
    await waitFor(() => {
      expect(tooltip?.hidden).toBe(false);
      expect(tooltip?.textContent).toBe("Participants: 1");
    });
    const added = fixtureReaction(root.id, "heart", person.id);
    await act(async () => account.publishReaction(root.id, [heart, added]));
    expect(tooltip?.hidden).toBe(false);
    expect(tooltip?.textContent).toBe("Participants: 1");
    await act(async () => pending.resolve([person]));
    await waitFor(() => {
      expect(tooltip?.hidden).toBe(false);
      expect(tooltip?.textContent).toBe("new-reactor and 1 more");
    });
    fireEvent.keyDown(counter, { key: "Escape" });
    expect(tooltip?.hidden).toBe(true);
    await act(async () =>
      account.publishReaction(root.id, [heart, added, later]),
    );
    expect(
      account.refreshSavedProfiles.mock.calls.some(([{ ids }]) =>
        ids.includes(later.userId),
      ),
    ).toBe(false);
  },
);

test("the roster keeps the anonymous row while checking a new reactor", async () => {
  const person = channelProfile({
    id: "n".repeat(26),
    username: "new-reactor",
  });
  const pending = deferred<(typeof person)[]>();
  const heart = fixtureReaction(root.id, "heart", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [heart],
  });
  account.refreshSavedProfiles.mockImplementation(({ ids }) =>
    ids.includes(person.id) ? pending.promise : Promise.resolve([]),
  );
  const counter = await screen.findByRole("button", {
    name: "Reaction heart, 1",
  });
  fireEvent.contextMenu(counter);
  const roster = within(
    await screen.findByRole("dialog", { name: "Reaction participants" }),
  );
  expect(await roster.findByText("1 more")).toBeTruthy();
  await act(async () =>
    account.publishReaction(root.id, [
      heart,
      fixtureReaction(root.id, "heart", person.id),
    ]),
  );
  expect(roster.getByText("1 more")).toBeTruthy();
  expect(roster.queryByText("2 more")).toBeNull();
  await act(async () => pending.resolve([person]));
  expect(
    roster.getByRole("button", { name: "new-reactor @new-reactor" }),
  ).toBeTruthy();
  expect(roster.getByText("1 more")).toBeTruthy();
});

test.each(["before", "after"] as const)(
  "returning to an emoji tab counts failures received %s leaving it",
  async (finish) => {
    const first = channelProfile({ id: foreign, username: "heart-reactor" });
    const second = channelProfile({
      id: "n".repeat(26),
      username: "wave-reactor",
    });
    const initial = deferred<(typeof first)[]>();
    const retry = deferred<(typeof first)[]>();
    const account = mount(true, true, {
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [
        fixtureReaction(root.id, "heart", first.id),
        fixtureReaction(root.id, "wave", second.id),
      ],
    });
    let heartReads = 0;
    account.refreshSavedProfiles.mockImplementation(({ ids }) => {
      if (ids.includes(second.id)) return Promise.resolve([second]);
      if (ids.includes(first.id))
        return ++heartReads === 1 ? initial.promise : retry.promise;
      return Promise.resolve([]);
    });
    const counter = await screen.findByRole("button", {
      name: "Reaction heart, 1",
    });
    fireEvent.contextMenu(counter);
    const roster = within(
      await screen.findByRole("dialog", { name: "Reaction participants" }),
    );
    await waitFor(() => expect(heartReads).toBe(1));
    if (finish === "before") {
      await act(async () => initial.resolve([]));
      expect(roster.getByText("1 more")).toBeTruthy();
    }
    fireEvent.click(roster.getByRole("tab", { name: ":wave: (1)" }));
    expect(
      await roster.findByRole("button", { name: "wave-reactor @wave-reactor" }),
    ).toBeTruthy();
    if (finish === "after") await act(async () => initial.resolve([]));
    fireEvent.click(roster.getByRole("tab", { name: ":heart: (1)" }));
    await waitFor(() => expect(heartReads).toBe(2));
    expect(roster.getByText("1 more")).toBeTruthy();
    await act(async () => retry.resolve([first]));
    expect(roster.queryByText("1 more")).toBeNull();
    expect(
      roster.getByRole("button", { name: "heart-reactor @heart-reactor" }),
    ).toBeTruthy();
  },
);

test("the roster counts completed lookups while a different request is still pending", async () => {
  const person = channelProfile({
    id: "n".repeat(26),
    username: "new-reactor",
  });
  const pending = deferred<(typeof person)[]>();
  const heart = fixtureReaction(root.id, "heart", foreign);
  const added = fixtureReaction(root.id, "heart", person.id);
  const later = fixtureReaction(root.id, "heart", "l".repeat(26));
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [heart],
  });
  account.refreshSavedProfiles.mockImplementation(({ ids }) =>
    ids.includes(person.id) ? pending.promise : Promise.resolve([]),
  );
  const counter = await screen.findByRole("button", {
    name: "Reaction heart, 1",
  });
  fireEvent.contextMenu(counter);
  const roster = within(
    await screen.findByRole("dialog", { name: "Reaction participants" }),
  );
  expect(await roster.findByText("1 more")).toBeTruthy();
  await act(async () => account.publishReaction(root.id, [heart, added]));
  await act(async () =>
    account.publishReaction(root.id, [heart, added, later]),
  );
  const laterReads = account.refreshSavedProfiles.mock.calls.filter(
    ([{ ids }]) => ids.includes(later.userId),
  );
  expect(laterReads).toHaveLength(1);
  expect(laterReads[0][0].ids).toEqual([later.userId]);
  expect(
    account.refreshSavedProfiles.mock.calls.filter(([{ ids }]) =>
      ids.includes(foreign),
    ),
  ).toHaveLength(1);
  expect(await roster.findByText("2 more")).toBeTruthy();
  await act(async () => pending.resolve([person]));
  expect(
    roster.getByRole("button", { name: "new-reactor @new-reactor" }),
  ).toBeTruthy();
  expect(roster.getByText("2 more")).toBeTruthy();
});

test.each(["omission", "error"] as const)(
  "later profile batches still complete after a first-batch %s",
  async (result) => {
    const ids = Array.from({ length: 101 }, (_, index) =>
      `batchreactor${String(index).padStart(3, "0")}`.padEnd(26, "a"),
    );
    const last = channelProfile({ id: ids[100], username: "last-reactor" });
    const pending = deferred<(typeof last)[]>();
    const account = mount(true, true, {
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: ids.map((id) => fixtureReaction(root.id, "heart", id)),
    });
    account.refreshSavedProfiles.mockImplementation(async ({ ids }) => {
      if (ids.length === 1 && ids[0] === last.id) return pending.promise;
      if (ids.length > 1 && result === "error")
        throw new ResponseError(new Response(null, { status: 500 }));
      return [];
    });
    const counter = await screen.findByRole("button", {
      name: "Reaction heart, 101",
    });
    fireEvent.contextMenu(counter);
    const roster = within(
      await screen.findByRole("dialog", { name: "Reaction participants" }),
    );
    expect(await roster.findByText("100 more")).toBeTruthy();
    const reads = account.refreshSavedProfiles.mock.calls
      .map(([query]) => query.ids)
      .filter((requested) => requested.some((id) => ids.includes(id)));
    expect(reads).toHaveLength(2);
    expect(reads).toContainEqual(ids.slice(0, 100));
    expect(reads).toContainEqual([last.id]);
    await act(async () => pending.resolve([last]));
    expect(
      roster.getByRole("button", { name: "last-reactor @last-reactor" }),
    ).toBeTruthy();
    expect(roster.getByText("100 more")).toBeTruthy();
  },
);

test("the open reaction hint retains its first names above the profile cache limit", async () => {
  const people = Array.from({ length: 420 }, (_, index) =>
    channelProfile({
      id: `reactor${index}`.padEnd(26, "a"),
      username: `reactor-${index}`,
    }),
  );
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: people.map(({ id }) => fixtureReaction(root.id, "heart", id)),
  });
  account.refreshSavedProfiles.mockImplementation(async ({ ids }) =>
    people.filter(({ id }) => ids.includes(id)),
  );
  const counter = await screen.findByRole("button", {
    name: "Reaction heart, 420",
  });
  openReactionHint(counter);
  const tooltip = document.querySelector<HTMLElement>(".text-tooltip");
  await waitFor(() => {
    expect(tooltip?.hidden).toBe(false);
    expect(tooltip?.textContent).toMatch(/^reactor-0, reactor-1, /);
    expect(tooltip?.textContent).toMatch(/reactor-31 and 388 more$/);
  });
  const names = people.map(({ username }) => username).join(", ");
  expect(counter.getAttribute("aria-label")).toBe(
    `Reaction heart, 420: ${names}`,
  );
  const cached = accountProfilesFor(account.lifetime).select(
    people.map(({ id }) => id),
  );
  expect(cached().size).toBe(420);
  fireEvent.keyDown(counter, { key: "Escape" });
  expect(cached().size).toBeLessThan(420);
});

test("an offline reaction keeps its anonymous count while the saved profile is read", async () => {
  const person = channelProfile({ id: foreign, username: "saved-reactor" });
  const pending =
    deferred<Awaited<ReturnType<Connection["readSavedProfiles"]>>>();
  const account = mount(true, false, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [fixtureReaction(root.id, "heart", foreign)],
  });
  account.readSavedProfiles.mockImplementation(({ ids }) =>
    ids.includes(foreign)
      ? pending.promise
      : Promise.resolve({ profiles: {}, usernames: {} }),
  );
  const counter = await screen.findByLabelText("Reaction heart, 1: 1 more");
  openReactionHint(counter);
  const tooltip = document.querySelector<HTMLElement>(".text-tooltip");
  await waitFor(() => {
    expect(tooltip?.hidden).toBe(false);
    expect(tooltip?.textContent).toBe("Participants: 1");
  });
  fireEvent.contextMenu(counter);
  const roster = within(
    await screen.findByRole("dialog", { name: "Reaction participants" }),
  );
  expect(roster.getByText("1 more")).toBeTruthy();
  await act(async () =>
    pending.resolve({
      profiles: { [foreign]: person },
      usernames: { [person.username]: foreign },
    }),
  );
  expect(
    roster.getByRole("button", { name: "saved-reactor @saved-reactor" }),
  ).toBeTruthy();
  expect(account.refreshSavedProfiles).not.toHaveBeenCalled();
});

test.each([
  { finish: "before", found: true, reopen: false },
  { finish: "after", found: true, reopen: false },
  { finish: "after", found: false, reopen: false },
  { finish: "after", found: true, reopen: true },
] as const)(
  "a roster retries once when the old profile lookup finishes $finish reconnect (profile found: $found, reopened: $reopen)",
  async ({ finish, found, reopen }) => {
    const person = channelProfile({
      id: foreign,
      username: "returning-reactor",
    });
    const pending = deferred<(typeof person)[]>();
    const account = mount(true, true, {
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [fixtureReaction(root.id, "heart", foreign)],
    });
    let requests = 0;
    account.refreshSavedProfiles.mockImplementation(({ ids }) => {
      if (!ids.includes(foreign)) return Promise.resolve([]);
      return ++requests === 1
        ? pending.promise
        : Promise.resolve(found ? [person] : []);
    });
    const counter = await screen.findByRole("button", {
      name: "Reaction heart, 1",
    });
    fireEvent.contextMenu(counter);
    const roster = () =>
      within(screen.getByRole("dialog", { name: "Reaction participants" }));
    await waitFor(() => expect(requests).toBe(1));
    if (reopen)
      fireEvent.click(roster().getByRole("button", { name: "Close" }));
    await act(async () => account.setOnline(false));
    const fail = () =>
      act(async () => pending.reject(new TypeError("Network unavailable")));
    if (finish === "before") await fail();
    await act(async () => account.setOnline(true));
    if (reopen)
      fireEvent.contextMenu(
        await screen.findByRole("button", { name: "Reaction heart, 1" }),
      );
    if (finish === "after") {
      expect(requests).toBe(1);
      await fail();
    }

    await waitFor(() => expect(requests).toBe(2));
    if (found) {
      expect(
        await roster().findByRole("button", {
          name: "returning-reactor @returning-reactor",
        }),
      ).toBeTruthy();
    } else {
      expect(await roster().findByText("1 more")).toBeTruthy();
      expect(requests).toBe(2);
    }
  },
);

test("switching reaction tabs retries a failed lookup for the same participant", async () => {
  const person = channelProfile({ id: foreign, username: "reactor" });
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [
      fixtureReaction(root.id, "heart", foreign),
      fixtureReaction(root.id, "wave", foreign),
    ],
  });
  let requests = 0;
  account.refreshSavedProfiles.mockImplementation(async ({ ids }) => {
    if (!ids.includes(foreign)) return [];
    if (++requests === 1) throw new TypeError("Network unavailable");
    return [person];
  });
  const counter = await screen.findByRole("button", {
    name: "Reaction heart, 1",
  });
  fireEvent.contextMenu(counter);
  const roster = within(
    await screen.findByRole("dialog", { name: "Reaction participants" }),
  );
  expect(await roster.findByText("1 more")).toBeTruthy();
  fireEvent.click(roster.getByRole("tab", { name: ":wave: (1)" }));
  expect(
    await roster.findByRole("button", { name: "reactor @reactor" }),
  ).toBeTruthy();
  expect(requests).toBe(2);
});

test("a failed thread participant lookup counts the missing profile and retries on reopen", async () => {
  const person = channelProfile({
    id: foreign,
    username: "thread-reactor",
    firstName: "Thread reactor",
  });
  const pending = deferred<(typeof person)[]>();
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [fixtureReaction(reply.id, "heart", foreign)],
  });
  let requests = 0;
  account.refreshSavedProfiles.mockImplementation(({ ids }) => {
    if (!ids.includes(foreign)) return Promise.resolve([]);
    return ++requests === 1 ? pending.promise : Promise.resolve([person]);
  });
  fireEvent.click(await screen.findByRole("button", { name: /1 reply/ }));
  const counter = await screen.findByRole("button", {
    name: "Reaction heart, 1",
  });
  fireEvent.keyDown(counter, { key: "F10", shiftKey: true });
  const roster = () =>
    within(screen.getByRole("dialog", { name: "Reaction participants" }));
  await waitFor(() => expect(requests).toBe(1));
  expect(roster().queryByText("1 more")).toBeNull();
  await act(async () => pending.reject(new TypeError("Network unavailable")));
  expect(roster().getByText("1 more")).toBeTruthy();
  fireEvent.click(roster().getByRole("button", { name: "Close" }));
  fireEvent.keyDown(counter, { key: "F10", shiftKey: true });
  expect(
    await roster().findByRole("button", {
      name: "thread-reactor @thread-reactor",
    }),
  ).toBeTruthy();
  expect(roster().queryByText("1 more")).toBeNull();
  expect(requests).toBe(2);
});

test("a visible archived counter opens the list without making a write", async () => {
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    archived: true,
    reactions: [
      fixtureReaction(root.id, "heart"),
      fixtureReaction(root.id, "heart", foreign),
      fixtureReaction(root.id, "wave", foreign),
    ],
  });
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing archived message");
  expect(
    within(row).getByRole("img", { name: "Reaction heart, 2: You" }),
  ).toBeTruthy();
  expect(row.querySelector(".post-reaction-palette")).toBeNull();
  fireEvent.click(
    within(row).getByRole("button", { name: /^Message actions/ }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Reaction participants" }),
  );
  const people = within(
    await screen.findByRole("dialog", { name: "Reaction participants" }),
  );
  expect(people.getByText("You")).toBeTruthy();
  fireEvent.click(people.getByRole("tab", { name: ":wave: (1)" }));
  expect(await people.findByText("1 more")).toBeTruthy();
  expect(people.queryByText("You")).toBeNull();
  expect(account.readPostReactions).not.toHaveBeenCalled();
  expect(account.addOwnReaction).not.toHaveBeenCalled();
});

test("holding a channel message opens its actions while scroll pagination is enabled", async () => {
  mount(true, true);
  const body = await screen.findByText(root.message);
  mockPointerHit(() => body);
  const touch = { pointerType: "touch", pointerId: 7, isPrimary: true };
  fireEvent.pointerDown(body, touch);
  expect(
    await screen.findByRole("dialog", { name: "Message actions" }),
  ).toBeTruthy();
  fireEvent.pointerUp(body, touch);
});

test("releasing the long press cannot select the person underneath it", async () => {
  const first = channelProfile({
    id: foreign,
    username: "first",
    firstName: "First name",
  });
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    directProfile: first,
    rootAuthor: foreign,
    reactions: [fixtureReaction(root.id, "heart", foreign)],
  });
  const badge = await screen.findByRole("button", { name: /^Reaction heart,/ });
  const touch = { pointerType: "touch", pointerId: 7, isPrimary: true };
  mockPointerHit(() => badge);
  fireEvent.pointerDown(badge, touch);
  const dialog = await screen.findByRole("dialog", {
    name: "Reaction participants",
  });
  fireEvent.pointerUp(badge, touch);
  const participant = within(dialog).getByRole("button", {
    name: /First name/,
  });
  fireEvent.click(participant, { detail: 1 });
  expect(dialog.getAttribute("aria-label")).toBe("Reaction participants");
  expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
  expect(account.addOwnReaction).not.toHaveBeenCalled();
  expect(account.removeOwnReaction).not.toHaveBeenCalled();

  fireEvent.pointerDown(participant, { ...touch, pointerId: 8 });
  fireEvent.pointerUp(participant, { ...touch, pointerId: 8 });
  fireEvent.click(participant, { detail: 1 });
  expect(await screen.findByRole("dialog", { name: "Profile" })).toBeTruthy();
});

test("the participant card selects an exact ID, returns to a neighbor, and opens that person's conversation", async () => {
  const neighbor = "n".repeat(26);
  const person = (id: string, username: string) =>
    channelProfile({ id, username, firstName: "Same name" });
  const first = person(foreign, "first");
  const other = person(neighbor, "second");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    directDesign: true,
    directProfile: first,
    additionalProfiles: [other],
    rootAuthor: foreign,
    second: true,
    secondAuthor: neighbor,
    reactions: [
      fixtureReaction(root.id, "heart", foreign),
      fixtureReaction(root.id, "heart", neighbor),
    ],
  });
  const held = deferred<typeof first>();
  account.refreshVisiblePerson
    .mockImplementationOnce(() => held.promise)
    .mockResolvedValueOnce(other)
    .mockResolvedValueOnce(first);
  const body = await screen.findByText(root.message);
  const row = body.closest("article");
  if (!row) throw Error("Missing reaction source");
  const viewport = row.closest(".timeline-scroll");
  if (!viewport) throw Error("Missing reaction viewport");
  Object.defineProperty(viewport, "clientHeight", { value: 480 });
  const draft = await screen.findByRole("textbox", { name: /Message/ });
  fireEvent.change(draft, { target: { value: "Keep typing here" } });
  const counter = () => screen.getByRole("button", { name: /^Reaction heart/ });
  const list = () =>
    within(screen.getByRole("dialog", { name: "Reaction participants" }));
  fireEvent.keyDown(counter(), { key: "F10", shiftKey: true });
  const opened = await screen.findByRole("button", {
    name: "Same name @first",
  });
  fireEvent.click(opened);
  expect(
    screen
      .getByRole("dialog", { name: "Profile" })
      .hasAttribute("data-profile-anchor"),
  ).toBe(!isMobile);
  const profile = () => within(screen.getByRole("dialog", { name: "Profile" }));
  expect(profile().getByText("@first")).toBeTruthy();
  expect(
    profile()
      .getByRole("button", { name: "Send message" })
      .getAttribute("aria-disabled"),
  ).toBeNull();
  expect(account.refreshVisiblePerson).toHaveBeenCalledWith(
    foreign,
    expect.any(AbortSignal),
  );

  await act(async () =>
    account.publishReaction(root.id, [
      fixtureReaction(root.id, "heart", neighbor),
    ]),
  );
  expect(profile().getByText("@first")).toBeTruthy();
  await waitFor(() =>
    expect(counter().getAttribute("aria-label")).toMatch(/^Reaction heart, 1/),
  );
  fireEvent.keyDown(window, { key: "Escape" });
  const next = list().getByRole("button", { name: "Same name @second" });
  expect(document.activeElement).toBe(next);
  expect(account.refreshVisiblePerson.mock.calls[0][1]?.aborted).toBe(true);
  fireEvent.click(next);
  expect(profile().getByText("@second")).toBeTruthy();
  await act(async () => held.resolve(first));
  expect(profile().queryByText("@first")).toBeNull();
  expect(account.refreshVisiblePerson).toHaveBeenLastCalledWith(
    neighbor,
    expect.any(AbortSignal),
  );
  fireEvent.click(profile().getByRole("button", { name: "Back" }));
  expect(document.activeElement).toBe(
    list().getByRole("button", { name: "Same name @second" }),
  );
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(counter());
  expect(draft).toHaveProperty("value", "Keep typing here");

  await act(async () =>
    account.publishReaction(root.id, [
      fixtureReaction(root.id, "heart", foreign),
      fixtureReaction(root.id, "heart", neighbor),
    ]),
  );
  fireEvent.keyDown(counter(), { key: "F10", shiftKey: true });
  fireEvent.click(list().getByRole("button", { name: "Same name @first" }));
  fireEvent.click(profile().getByRole("button", { name: "Send message" }));
  await waitFor(() =>
    expect(account.selectSidebarChannel).toHaveBeenCalledWith(team.id, design),
  );
  expect(account.openRecipientConversation).not.toHaveBeenCalled();
});

test("an emptied emoji tab returns to the first available tab after the profile closes", async () => {
  const person = channelProfile({
    id: foreign,
    username: "known",
    firstName: "Known person",
  });
  const remaining = fixtureReaction(root.id, "wave");
  const account = mount(true, true, {
    rootAuthor: foreign,
    directProfile: person,
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [fixtureReaction(root.id, "heart", foreign), remaining],
  });
  account.refreshVisiblePerson.mockResolvedValue(person);
  const heart = await screen.findByRole("button", { name: /^Reaction heart/ });
  const viewport = heart.closest(".timeline-scroll");
  if (!viewport) throw Error("Missing reaction viewport");
  Object.defineProperty(viewport, "clientHeight", { value: 480 });
  fireEvent.keyDown(heart, { key: "F10", shiftKey: true });
  fireEvent.click(
    await screen.findByRole("button", { name: "Known person @known" }),
  );
  await act(async () => account.publishReaction(root.id, [remaining]));
  await waitFor(() => expect(heart.isConnected).toBe(false));
  expect(screen.getByRole("heading", { name: "Known person" })).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  const dialog = within(
    screen.getByRole("dialog", { name: "Reaction participants" }),
  );
  const wave = dialog.getByRole("tab", { name: ":wave: (1)" });
  expect(wave.getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(wave);
});

test.each([403, 404])(
  "the participant card clears an exact %s without enabling a conversation",
  async (status) => {
    const person = channelProfile({
      id: foreign,
      username: "known",
      firstName: "Cached name",
    });
    const account = mount(true, true, {
      rootAuthor: foreign,
      directProfile: person,
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [fixtureReaction(root.id, "heart", foreign)],
    });
    const pending = deferred<typeof person>();
    account.refreshVisiblePerson.mockImplementationOnce(() => pending.promise);
    const counter = await screen.findByRole("button", {
      name: /^Reaction heart, 1/,
    });
    fireEvent.keyDown(counter, { key: "F10", shiftKey: true });
    const roster = () =>
      within(screen.getByRole("dialog", { name: "Reaction participants" }));
    roster().getByRole("tabpanel").scrollTop = 117;
    fireEvent.click(
      await screen.findByRole("button", { name: "Cached name @known" }),
    );
    const profile = within(screen.getByRole("dialog", { name: "Profile" }));
    expect(profile.getByText("@known")).toBeTruthy();
    profile.getByRole("button", { name: "Send message" }).focus();
    await act(async () =>
      pending.reject(new ResponseError(new Response(null, { status }))),
    );
    expect(document.activeElement).toBe(
      profile.getByRole("heading", { name: "Profile unavailable" }),
    );
    expect(profile.queryByText("@known")).toBeNull();
    expect(profile.queryByRole("button", { name: "Send message" })).toBeNull();
    expect(account.openRecipientConversation).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    const retained = roster().getByText("Profile unavailable").closest("li");
    if (!retained) throw Error("Missing retained participant row");
    expect(document.activeElement).toBe(retained);
    expect(retained.tabIndex).toBe(-1);
    expect(retained.querySelector("button, img")).toBeNull();
    expect(roster().queryByText("@known")).toBeNull();
    expect(roster().queryByText("Cached name")).toBeNull();
    expect(roster().getByRole("tabpanel").scrollTop).toBe(117);
    expect(
      roster().getByRole("tab", { name: ":heart: (1)" }).ariaSelected,
    ).toBe("true");
    fireEvent.keyDown(retained, { key: "Enter" });
    fireEvent.click(retained);
    expect(account.refreshVisiblePerson).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.activeElement).toBe(counter);
  },
);

test.each([403, 404])(
  "profile retry remains focused until a confirmed %s transfers focus to the status",
  async (status) => {
    const person = channelProfile({
      id: foreign,
      username: "known",
      firstName: "Known person",
    });
    const account = mount(true, true, {
      rootAuthor: foreign,
      directProfile: person,
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [fixtureReaction(root.id, "heart", foreign)],
    });
    const pending = deferred<typeof person>();
    account.refreshVisiblePerson
      .mockRejectedValueOnce(
        new FetchError(new TypeError("fixture connection interrupted")),
      )
      .mockReturnValueOnce(pending.promise);
    fireEvent.keyDown(
      await screen.findByRole("button", { name: /^Reaction heart/ }),
      { key: "F10", shiftKey: true },
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Known person @known" }),
    );
    const profile = within(screen.getByRole("dialog", { name: "Profile" }));
    const retry = await profile.findByRole("button", {
      name: "Retry",
    });
    retry.focus();
    fireEvent.click(retry);
    expect(profile.getByRole("button", { name: "Retry" })).toBe(retry);
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(retry);
    expect(account.refreshVisiblePerson).toHaveBeenCalledTimes(2);
    await act(async () =>
      pending.reject(new ResponseError(new Response(null, { status }))),
    );
    expect(profile.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(document.activeElement).toBe(
      profile.getByRole("heading", { name: "Profile unavailable" }),
    );
    expect(profile.queryByText("@known")).toBeNull();
  },
);

test.each(["author", "mention", "reaction"] as const)(
  "a confirmed cross-source refusal prevents the held %s trigger from reopening the profile",
  async (source) => {
    const person = channelProfile({
      id: foreign,
      username: "known",
      firstName: "Known person",
      updateAt: 100,
    });
    const account = mount(true, true, {
      rootAuthor: foreign,
      directProfile: person,
      contents: { message: "Ask @known." },
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [fixtureReaction(root.id, "heart", foreign)],
    });
    if (source === "reaction") {
      fireEvent.keyDown(
        await screen.findByRole("button", { name: /^Reaction heart/ }),
        { key: "F10", shiftKey: true },
      );
    }
    const name =
      source === "author"
        ? "Known person"
        : source === "mention"
          ? "@Known person"
          : "Known person @known";
    const trigger = await screen.findByRole("button", { name });
    const denial = accountProfilesFor(account.lifetime).begin([person.id]);
    act(() => {
      denial.publish([person.id], () => undefined, "exact");
      fireEvent.click(trigger);
    });
    denial.stop();
    expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
    expect(screen.queryByRole("button", { name })).toBeNull();
    expect(account.refreshVisiblePerson).not.toHaveBeenCalled();
  },
);

test("the cold own row keeps the profile empty offline and retiring the account closes the stack", async () => {
  const account = mount(true, false, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [fixtureReaction(root.id, "heart")],
  });
  const counter = await screen.findByRole("button", {
    name: /^Reaction heart, 1/,
  });
  fireEvent.keyDown(counter, { key: "F10", shiftKey: true });
  fireEvent.click(await screen.findByRole("button", { name: "You" }));
  const profile = within(screen.getByRole("dialog", { name: "Profile" }));
  await profile.findByText("The profile will load when you reconnect");
  const edit = profile.getByRole("button", { name: "Edit profile" });
  expect(edit.getAttribute("aria-disabled")).toBe("true");
  expect(profile.queryByRole("button", { name: "Send message" })).toBeNull();
  fireEvent.click(edit);
  expect(screen.queryByRole("dialog", { name: "Edit profile" })).toBeNull();
  expect(account.openRecipientConversation).not.toHaveBeenCalled();
  expect(account.refreshVisiblePerson).not.toHaveBeenCalled();
  const pending =
    deferred<Awaited<ReturnType<Connection["refreshVisiblePerson"]>>>();
  account.refreshVisiblePerson.mockImplementationOnce(() => pending.promise);
  account.setOnline(true);
  await waitFor(() =>
    expect(account.refreshVisiblePerson).toHaveBeenCalledWith(
      userId,
      expect.any(AbortSignal),
    ),
  );
  await act(async () => account.retire());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(account.refreshVisiblePerson.mock.calls[0][1]?.aborted).toBe(true);
  await act(async () =>
    pending.resolve(channelProfile({ id: userId, username: "own" })),
  );
  expect(screen.queryByText("@own")).toBeNull();
});

test("private channel membership loss closes a pending reaction profile without reopening it", async () => {
  const person = channelProfile({
    id: foreign,
    username: "private-person",
    firstName: "Private name",
  });
  const account = mount(true, true, {
    privateChannel: true,
    rootAuthor: foreign,
    directProfile: person,
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [fixtureReaction(root.id, "heart", foreign)],
  });
  const held = deferred<typeof person>();
  account.refreshVisiblePerson.mockReturnValueOnce(held.promise);
  const counter = await screen.findByRole("button", {
    name: /^Reaction heart/,
  });
  fireEvent.keyDown(counter, { key: "F10", shiftKey: true });
  fireEvent.click(
    await screen.findByRole("button", { name: "Private name @private-person" }),
  );
  expect(
    within(screen.getByRole("dialog", { name: "Profile" })).getByText(
      "@private-person",
    ),
  ).toBeTruthy();
  const directory = await account.readTeamSidebar();
  account.readTeamSidebar.mockResolvedValue({
    selectedChannel: design,
    data: {
      ...directory.data,
      channels: directory.data.channels.filter(
        (room: ReturnType<typeof projectTeamSidebar>["channels"][number]) =>
          room.id !== general,
      ),
    },
  });
  await act(async () => account.setOnline(false));
  await act(async () => account.setOnline(true));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(account.refreshVisiblePerson.mock.calls[0][1]?.aborted).toBe(true);
  await act(async () => held.resolve(person));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("@private-person")).toBeNull();
});

test("the participant card opens a newly confirmed direct conversation with a read-only retry", async () => {
  const person = channelProfile({
    id: foreign,
    username: "direct-peer",
    firstName: "Direct peer",
  });
  const account = mount(true, true, {
    rootAuthor: foreign,
    directProfile: person,
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [fixtureReaction(root.id, "heart", foreign)],
  });
  account.refreshVisiblePerson.mockResolvedValueOnce(person);
  const counter = await screen.findByRole("button", {
    name: /^Reaction heart/,
  });
  fireEvent.keyDown(counter, { key: "F10", shiftKey: true });
  fireEvent.click(
    await screen.findByRole("button", { name: "Direct peer @direct-peer" }),
  );
  const profile = within(screen.getByRole("dialog", { name: "Profile" }));
  account.openRecipientConversation.mockResolvedValueOnce({
    kind: "applied",
    channelId: design,
    channelKind: "D",
  });
  account.refreshTeamSidebar.mockRejectedValueOnce(
    new TypeError("Fixture lost the sidebar read"),
  );
  fireEvent.click(profile.getByRole("button", { name: "Send message" }));
  const retry = await profile.findByRole("button", { name: "Retry opening" });
  expect(account.openRecipientConversation).toHaveBeenCalledWith(
    [foreign],
    expect.any(AbortSignal),
  );
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  const directory = await account.readTeamSidebar();
  account.readTeamSidebar.mockResolvedValue({
    selectedChannel: general,
    data: {
      ...directory.data,
      channels: directory.data.channels.map(
        (room: ReturnType<typeof projectTeamSidebar>["channels"][number]) =>
          room.id === design
            ? { ...room, kind: "D", name: [userId, foreign].sort().join("__") }
            : room,
      ),
    },
  });
  account.refreshTeamSidebar.mockResolvedValueOnce(true);
  fireEvent.click(retry);
  await waitFor(() =>
    expect(account.selectSidebarChannel).toHaveBeenCalledWith(team.id, design),
  );
  expect(account.openRecipientConversation).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
});

test.each(["received", "disconnected", "absent", "cancelled"])(
  "a lost direct message receipt can only read the exact recipient (%s)",
  async (outcome) => {
    const person = channelProfile({
      id: foreign,
      username: "chosen-peer",
      firstName: "Same Reader",
    });
    const account = mount(true, true, {
      rootAuthor: foreign,
      directProfile: person,
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [fixtureReaction(root.id, "heart", foreign)],
    });
    account.refreshVisiblePerson.mockResolvedValue(person);
    fireEvent.keyDown(
      await screen.findByRole("button", { name: /^Reaction heart/ }),
      {
        key: "F10",
        shiftKey: true,
      },
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Same Reader @chosen-peer" }),
    );
    const profile = within(screen.getByRole("dialog", { name: "Profile" }));
    const local = await account.readTeamSidebar();
    const row = local.data.channels.find(
      (room: ReturnType<typeof projectTeamSidebar>["channels"][number]) =>
        room.id === design,
    );
    const otherRoom = {
      ...row,
      id: "w".repeat(26),
      kind: "D",
      displayName: "Same Reader",
      name: ["n".repeat(26), userId].sort().join("__"),
    };
    const exactRoomId = "e".repeat(26);
    const correctRoom = {
      ...row,
      id: exactRoomId,
      kind: "D",
      displayName: "Same Reader",
      name: [userId, foreign].sort().join("__"),
    };
    let appliedOnServer = false;
    account.openRecipientConversation.mockImplementation(async () => {
      appliedOnServer = outcome !== "absent";
      if (outcome === "disconnected")
        throw new FetchError(new TypeError("server response lost"));
      return { kind: "unconfirmed" };
    });
    fireEvent.click(profile.getByRole("button", { name: "Send message" }));
    const check = await profile.findByRole("button", { name: "Check" });
    expect(account.openRecipientConversation).toHaveBeenCalledWith(
      [foreign],
      expect.any(AbortSignal),
    );
    expect(
      profile.getByText("Couldn’t confirm that the conversation was created."),
    ).toBeTruthy();
    expect(account.selectSidebarChannel).not.toHaveBeenCalled();
    account.refreshTeamSidebar.mockClear();
    const publish = deferred<void>();
    if (outcome !== "cancelled") publish.resolve();
    account.refreshTeamSidebar.mockImplementation(async () => {
      await publish.promise;
      account.readTeamSidebar.mockResolvedValue({
        ...local,
        data: {
          ...local.data,
          channels: [
            ...local.data.channels,
            otherRoom,
            ...(appliedOnServer ? [correctRoom] : []),
          ],
        },
      });
      return true;
    });
    fireEvent.click(check);
    await waitFor(() =>
      expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(1),
    );
    if (outcome === "absent") {
      await profile.findByText("The conversation isn’t in the updated list.");
      expect(account.selectSidebarChannel).not.toHaveBeenCalled();
      fireEvent.click(profile.getByRole("button", { name: "Check" }));
      await waitFor(() =>
        expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(2),
      );
      await profile.findByText("The conversation isn’t in the updated list.");
      expect(account.selectSidebarChannel).not.toHaveBeenCalled();
    } else if (outcome === "cancelled") {
      fireEvent.keyDown(window, { key: "Escape" });
      expect(
        screen.getByRole("dialog", { name: "Reaction participants" }),
      ).toBeTruthy();
      await act(async () => publish.resolve());
      expect(account.selectSidebarChannel).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
    } else {
      await waitFor(() =>
        expect(account.selectSidebarChannel).toHaveBeenCalledWith(
          team.id,
          exactRoomId,
        ),
      );
      expect(account.selectSidebarChannel).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
    }
    expect(account.openRecipientConversation).toHaveBeenCalledTimes(1);
  },
);

test("offline reactions retain the stored count without issuing a request", async () => {
  fixtureClipboard();
  const account = mount(true, false, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [fixtureReaction(root.id, "heart")],
  });
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing offline message");
  const heart = within(row).getByRole("button", { name: /^Reaction heart, 1/ });
  const warning = "Offline. The reaction won’t change.";
  fireEvent.click(heart);
  const first = await screen.findByText(warning);
  expect(first.hasAttribute("data-feedback-covered")).toBe(false);
  fireEvent.click(await rowActions(root.message));
  fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  await screen.findByText("Message link copied.");
  await waitFor(() =>
    expect(first.hasAttribute("data-feedback-covered")).toBe(true),
  );
  fireEvent.click(heart);
  await waitFor(() =>
    expect(
      screen.getByText(warning).hasAttribute("data-feedback-covered"),
    ).toBe(false),
  );
  expect(heart.getAttribute("aria-pressed")).toBe("true");
  expect(account.readPostReactions).not.toHaveBeenCalled();
  expect(account.removeOwnReaction).not.toHaveBeenCalled();
});

test("reaction notices schedule exact visible rows across both panes and leave the rest for opening", async () => {
  const live = liveWorkspace(true, true);
  await live.openThread();
  const main = document.querySelector<HTMLElement>(
    ".channels-conversation .timeline-scroll",
  );
  const thread = document.querySelector<HTMLElement>(".thread-feed");
  if (!main || !thread) throw Error("Missing open history");
  let secondVisible = false;
  Object.defineProperty(main, "clientHeight", { value: 120 });
  Object.defineProperty(thread, "clientHeight", { value: 120 });
  for (const pane of [main, thread]) {
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 390, 120),
    );
    for (const row of pane.querySelectorAll<HTMLElement>("[data-post-id]"))
      vi.spyOn(row, "getBoundingClientRect").mockImplementation(
        () =>
          new DOMRect(
            0,
            row.dataset.postId === secondRoot.id && !secondVisible ? 200 : 10,
            390,
            30,
          ),
      );
  }
  const rootAddress = { channelId: general, postId: root.id };
  const replyAddress = { channelId: general, postId: reply.id };
  const hiddenAddress = { channelId: general, postId: secondRoot.id };
  const otherChannel = { ...rootAddress, channelId: "z".repeat(26) };
  const target = live.target();
  await act(async () =>
    target.apply(
      {
        kind: "reactions",
        addresses: [rootAddress, replyAddress, hiddenAddress, otherChannel],
      },
      target.signal,
    ),
  );
  expect(live.account.refreshLivePostReactions).toHaveBeenCalledWith(
    [rootAddress, replyAddress],
    target.signal,
  );
  live.account.refreshLivePostReactions.mockClear();
  secondVisible = true;
  fireEvent.scroll(main);
  await waitFor(() =>
    expect(live.account.refreshLivePostReactions).toHaveBeenCalled(),
  );
  const opened = live.account.refreshLivePostReactions.mock.lastCall?.[0];
  expect(opened).toContainEqual(hiddenAddress);
  expect(opened).not.toContainEqual(otherChannel);
  live.account.refreshLivePostReactions.mockClear();
  live.account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  await act(async () => target.apply({ kind: "reconcile" }, target.signal));
  await waitFor(() =>
    expect(live.account.refreshLivePostReactions).toHaveBeenCalledWith(
      expect.arrayContaining([rootAddress, replyAddress]),
      target.signal,
    ),
  );
});

test("changing the open root inside one channel cancels the previous focused event read", async () => {
  const live = liveWorkspace(true, true);
  await live.openThread();
  const first = live.target();
  const response = deferred<{ kind: "applied" }>();
  live.account.refreshChannelHistory.mockReturnValueOnce(response.promise);
  const receiving = first.apply(
    { kind: "posts", changes: [liveReply] },
    first.signal,
  );
  const done = expect(receiving).rejects.toMatchObject({ name: "AbortError" });
  await waitFor(() =>
    expect(live.account.refreshChannelHistory).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "focused", postId: root.id }),
      first.signal,
    ),
  );
  const other = (await screen.findByText(secondRoot.message)).closest(
    "article",
  );
  if (!other) throw Error("Missing second root");
  fireEvent.click(within(other).getByRole("button", { name: "Open thread" }));
  await waitFor(() => expect(first.signal.aborted).toBe(true));
  expect(live.target()).not.toBe(first);
  await act(async () => response.resolve({ kind: "applied" }));
  await done;
  expect(
    within(screen.getByRole("complementary", { name: "Thread" })).queryByText(
      root.message,
    ),
  ).toBeNull();
});

const removedOpenRoot = {
  kind: "deleted" as const,
  channelId: general,
  postId: root.id,
  rootId: null,
};

test("a signed deletion locks the open draft while history reconciliation is still blocked", async () => {
  const { account, openThread, target } = liveWorkspace();
  const pane = within(await openThread());
  const field = pane.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  const text = "Keep the last line to copy";
  fireEvent.change(field, { target: { value: text } });
  const entered = deferred<void>(),
    release = deferred<void>();
  account.refreshChannelHistory.mockImplementation(async () => {
    entered.resolve();
    await release.promise;
    throw Error("offline");
  });
  const mounted = target();
  const snapshot = mounted
    .apply({ kind: "reconcile" }, mounted.signal)
    .catch(() => {});
  try {
    await entered.promise;
    act(() =>
      account.notifySourceChanged(general, {
        kind: "deleted",
        postId: root.id,
        rootId: null,
      }),
    );
    const locked = pane.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
      description: "Message deleted",
    });
    expect(locked).toBe(field);
    expect(locked.readOnly).toBe(true);
    locked.select();
    expect(locked.value.slice(locked.selectionStart, locked.selectionEnd)).toBe(
      text,
    );
    expect(
      pane.getByRole<HTMLButtonElement>("button", { name: "Send message" })
        .disabled,
    ).toBe(true);
    fireEvent.keyDown(locked, { key: "Enter" });
    expect(account.submitDraft).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    await act(async () => snapshot);
  }
});

test("the current unsaved reply stays selectable after the signed root deletion", async () => {
  const { account, openThread, deliver } = liveWorkspace();
  const pane = within(await openThread());
  const field = pane.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  const original = account.saveDraft.getMockImplementation();
  if (!original) throw Error("Missing draft storage");
  const write = deferred<void>();
  account.saveDraft.mockImplementationOnce(async (request) => {
    await write.promise;
    return original(request);
  });
  const message = "  What is left 🐻\n  ";
  fireEvent.change(field, { target: { value: message } });
  fireEvent.blur(field);
  await waitFor(() =>
    expect(account.saveDraft).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: general, rootId: root.id, message }),
    ),
  );
  account.applyChannelPostEvents.mockResolvedValue({
    result: { kind: "applied" },
    changes: [{ kind: "remove", id: root.id, channelId: general }],
  });
  const close = pane.getByRole("button", { name: "Close thread" });
  close.focus();
  try {
    await deliver(removedOpenRoot);
    const locked = pane.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
      description: "Message deleted",
    });
    expect(locked === field).toBe(true);
    expect(locked.readOnly).toBe(true);
    expect(locked.disabled).toBe(false);
    expect(document.activeElement).toBe(close);
    locked.focus();
    locked.select();
    expect(locked.value.slice(locked.selectionStart, locked.selectionEnd)).toBe(
      message,
    );
    expect(pane.queryByText(root.message)).toBeNull();
    expect(pane.queryByText(reply.message)).toBeNull();
    const send = pane.getByRole<HTMLButtonElement>("button", {
      name: "Send message",
    });
    expect(send.disabled).toBe(true);
    fireEvent.keyDown(locked, { key: "Enter" });
    fireEvent.keyDown(locked, { key: "Enter", metaKey: true });
    fireEvent.keyDown(locked, { key: "Enter", ctrlKey: true });
    send.click();
    expect(account.submitDraft).not.toHaveBeenCalled();
    await act(async () => write.resolve());
    expect(locked.value).toBe(message);
    fireEvent.click(close);
    expect(locked.isConnected).toBe(false);
    expect(screen.queryByDisplayValue(message)).toBeNull();
  } finally {
    write.resolve();
  }
});

test.each([false, true])(
  "the active reply keeps its DOM and backward selection when the signed root is deleted (CRT %s)",
  async (collapsed) => {
    const { account, openThread, deliver } = liveWorkspace(collapsed);
    const pane = within(await openThread());
    const field = pane.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    const message = " Keep this thread draft 🐻\nLast typed line  ";
    fireEvent.change(field, { target: { value: message } });
    field.focus();
    field.setSelectionRange(6, 11, "backward");
    const focusLost = vi.fn();
    field.addEventListener("focusout", focusLost);
    account.applyChannelPostEvents.mockResolvedValue({
      result: { kind: "applied" },
      changes: [{ kind: "remove", id: root.id, channelId: general }],
    });

    await deliver(removedOpenRoot);

    const locked = pane.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
      description: "Message deleted",
    });
    expect(locked === field).toBe(true);
    expect(focusLost).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(locked);
    expect([
      locked.selectionStart,
      locked.selectionEnd,
      locked.selectionDirection,
    ]).toEqual([6, 11, "backward"]);
    expect(locked.value).toBe(message);
    expect(locked.readOnly).toBe(true);
  },
);

test.each([
  { status: 404, restricted: false, keepsDraft: true },
  { status: 403, restricted: false, keepsDraft: false },
  { status: 404, restricted: true, keepsDraft: false },
])(
  "a signed deletion after an exact $status with history cutoff $restricted retains the open draft only while authorized",
  async ({ status, restricted, keepsDraft }) => {
    const { account, openThread, deliver } = liveWorkspace(false);
    const pending =
      deferred<Awaited<ReturnType<Connection["readThreadPage"]>>>();
    account.readThreadPage.mockReturnValueOnce(pending.promise);
    const pane = within(await openThread());
    const draft = "  Keep this reply 🐻\n";
    const editor = pane.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    editor.focus();
    fireEvent.change(editor, { target: { value: draft } });
    await act(async () => {
      pending.reject(new ResponseError(new Response(null, { status })));
    });
    await pane.findByText("This thread is no longer available.");
    expect(editor.isConnected).toBe(false);
    expect(pane.queryByText("Message deleted")).toBeNull();
    expect(pane.queryByText(root.message)).toBeNull();
    expect(pane.queryByDisplayValue(draft)).toBeNull();
    account.applyChannelPostEvents.mockImplementation(async (_, changes) => ({
      result: { kind: "applied" },
      changes: changes.map(({ channelId, postId }) => ({
        kind: "remove",
        id: postId,
        channelId,
      })),
    }));
    await deliver({ ...removedOpenRoot, postId: "m".repeat(26) });
    expect(pane.queryByDisplayValue(draft)).toBeNull();
    await deliver({ ...removedOpenRoot, channelId: design });
    expect(pane.queryByDisplayValue(draft)).toBeNull();
    if (restricted) {
      account.refreshChannelHistory.mockResolvedValue({
        kind: "applied",
        firstInaccessiblePostTime: root.createAt + 1,
      });
      await deliver(liveRoot);
    }
    await deliver(removedOpenRoot);
    if (keepsDraft) {
      const locked = await pane.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Reply in thread…",
        description: "Message deleted",
      });
      expect(locked === editor).toBe(false);
      expect(locked.readOnly).toBe(true);
      expect(locked.disabled).toBe(false);
      expect(document.activeElement).not.toBe(locked);
      expect(pane.queryByText(root.message)).toBeNull();
      expect(pane.queryByText(reply.message)).toBeNull();
      locked.focus();
      locked.select();
      expect(document.activeElement).toBe(locked);
      expect(
        locked.value.slice(locked.selectionStart, locked.selectionEnd),
      ).toBe(draft);
      const send = pane.getByRole<HTMLButtonElement>("button", {
        name: "Send message",
      });
      expect(send.disabled).toBe(true);
      for (const modifiers of [{}, { ctrlKey: true }, { metaKey: true }])
        fireEvent.keyDown(locked, { key: "Enter", ...modifiers });
      send.click();
    } else {
      expect(pane.queryByDisplayValue(draft)).toBeNull();
      expect(pane.queryByText("Message deleted")).toBeNull();
    }
    expect(account.submitDraft).not.toHaveBeenCalled();
  },
);

test("a signed removal of another channel or an individual reply keeps the active reply editor writable", async () => {
  const { account, openThread, deliver } = liveWorkspace();
  const pane = within(await openThread());
  const field = pane.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  const message = "This reply still belongs here";
  fireEvent.change(field, { target: { value: message } });
  await deliver({ ...removedOpenRoot, channelId: design });
  expect(account.applyChannelPostEvents).not.toHaveBeenCalled();
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  account.applyChannelPostEvents.mockResolvedValue({
    result: { kind: "applied" },
    changes: [{ kind: "remove", id: reply.id, channelId: general }],
  });
  await deliver({ ...removedOpenRoot, postId: reply.id, rootId: root.id });
  expect(field.isConnected).toBe(true);
  expect(field.readOnly).toBe(false);
  expect(field.value).toBe(message);
  expect(pane.queryByText("Message deleted")).toBeNull();
  expect(pane.queryByText(reply.message)).toBeNull();
});

test("closing a deleted flat thread hides the signed removal before SQLite finishes", async () => {
  const { account, openThread, target } = liveWorkspace(false);
  const pane = within(await openThread());
  const gate =
    deferred<Awaited<ReturnType<Connection["applyChannelPostEvents"]>>>();
  account.applyChannelPostEvents.mockReturnValue(gate.promise);
  const owner = target();
  let completion: Promise<unknown> | undefined;
  await act(async () => {
    completion = owner
      .apply({ kind: "posts", changes: [removedOpenRoot] }, owner.signal)
      .catch((error: unknown) => error);
  });
  try {
    await pane.findByText("Message deleted");
    fireEvent.click(pane.getByRole("button", { name: "Close thread" }));
    const channel = within(
      screen.getByRole("region", { name: "Channel messages" }),
    );
    expect(channel.queryByText(root.message)).toBeNull();
    expect(channel.queryByText(reply.message)).toBeNull();
  } finally {
    await act(async () => {
      gate.resolve({ result: { kind: "applied" }, changes: [] });
      await completion;
    });
  }
});

test("a different account opening the same IDs gets no deleted draft or late event from the old owner", async () => {
  const old = liveWorkspace();
  const oldPane = within(await old.openThread());
  const privateMessage = "Only the previous account wrote this";
  fireEvent.change(oldPane.getByRole("textbox", { name: "Reply in thread…" }), {
    target: { value: privateMessage },
  });
  old.account.applyChannelPostEvents.mockResolvedValue({
    result: { kind: "applied" },
    changes: [{ kind: "remove", id: root.id, channelId: general }],
  });
  await old.deliver(removedOpenRoot);
  expect(oldPane.getByDisplayValue(privateMessage)).toBeTruthy();
  const owner = old.target();
  old.account.unmount();
  expect(owner.signal.aborted).toBe(true);
  const next = liveWorkspace(true, false, foreign);
  const pane = within(await next.openThread());
  const field = pane.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  await expect(
    owner.apply({ kind: "posts", changes: [removedOpenRoot] }, owner.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(field.readOnly).toBe(false);
  expect(field.value).toBe("");
  expect(screen.queryByDisplayValue(privateMessage)).toBeNull();
  expect(pane.queryByText("Message deleted")).toBeNull();
  expect(next.account.applyChannelPostEvents).not.toHaveBeenCalled();
});

test.each([
  ["channel", "403", "open"],
  ["channel", "cutoff", "open"],
  ["inbox", "403", "open"],
  ["inbox", "cutoff", "open"],
  ["inbox", "403", "reopen"],
  ["inbox", "cutoff", "reopen"],
] as const)(
  "an open deleted draft in %s disappears on the %s proof while %s",
  async (surface, access, visit) => {
    const live = liveWorkspace();
    const { account, deliver, target } = live;
    const source = surface === "inbox" ? inboxRow(account) : root;
    if (surface === "inbox") {
      account.readThreadPage.mockResolvedValue({
        kind: "page",
        root: { ...source, rootId: "", messageSource: undefined },
        replies: [],
        next: null,
      });
      await screen.findByText(root.message);
      fireEvent.click(screen.getByRole("button", { name: /^Threads/ }));
      fireEvent.click(
        await screen.findByRole("button", { name: /Review this build/ }),
      );
    } else await live.openThread();
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    const field = await pane.findByRole("textbox", {
      name: "Reply in thread…",
    });
    const message = "My unsaved answer, only in this authorized view";
    fireEvent.change(field, { target: { value: message } });
    account.applyChannelPostEvents.mockResolvedValue({
      result: { kind: "applied" },
      changes: [{ kind: "remove", id: source.id, channelId: source.channelId }],
    });
    await deliver({
      kind: "deleted",
      channelId: source.channelId,
      postId: source.id,
      rootId: null,
    });
    const locked = pane.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
      description: "Message deleted",
    });
    expect(locked.readOnly).toBe(true);
    expect(locked.value).toBe(message);
    if (surface === "inbox")
      expect(
        screen.queryByRole("button", { name: /Review this build/ }),
      ).toBeNull();
    account.readThreadPage.mockClear();
    account.refreshChannelHistory.mockClear();
    if (access === "403")
      account.refreshChannelHistory.mockRejectedValue(
        new ResponseError(new Response(null, { status: 403 })),
      );
    else
      account.refreshChannelHistory.mockResolvedValue({
        kind: "applied",
        firstInaccessiblePostTime: source.createAt + 1,
      });
    if (visit === "reopen") {
      fireEvent.click(pane.getByRole("button", { name: "Close thread" }));
      fireEvent.click(screen.getByRole("button", { name: "Message deleted" }));
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "Message deleted" }),
        ).toBeNull(),
      );
    } else {
      const owner = target();
      await act(async () => {
        try {
          await owner.apply({ kind: "reconcile" }, owner.signal);
        } catch (error) {
          expect(owner.signal.aborted).toBe(true);
          expect(error).toMatchObject({ name: "AbortError" });
        }
      });
    }
    expect(account.refreshChannelHistory).toHaveBeenCalledExactlyOnceWith(
      { kind: "latest", channelId: source.channelId, collapsedThreads: true },
      expect.any(AbortSignal),
    );
    if (surface === "inbox")
      expect(
        screen.queryByRole("button", { name: "Message deleted" }),
      ).toBeNull();
    expect(account.readThreadPage).not.toHaveBeenCalled();
    expect(screen.queryByDisplayValue(message)).toBeNull();
    expect(locked.isConnected).toBe(false);
  },
);

test("a deleted Inbox row stays redacted across selection and reentry and reopens after an access proof", async () => {
  const { account, deliver } = liveWorkspace();
  const first = inboxRow(account);
  const listed = (
    await account.readFollowedThreads({ teamId: team.id, unread: false })
  ).items[0];
  const next = {
    ...first,
    id: "y".repeat(26),
    message: "A second open thread",
  };
  account.readFollowedThreads.mockResolvedValue({
    items: [listed, { ...listed, id: next.id, post: next }],
    nextBefore: null,
  });
  const destination = await account.readPostDestination(first.id);
  const byId = new Map([
    [first.id, first],
    [next.id, next],
  ]);
  account.readPostDestination.mockImplementation(async (id) => ({
    ...destination,
    postId: id,
  }));
  account.readPostAnchor.mockImplementation(async (id) => {
    const post = byId.get(id);
    if (!post) throw Error("Missing inbox fixture");
    return { postId: id, channelId: post.channelId, rootId: null, post };
  });
  account.readThreadPage.mockImplementation(async ({ rootId }) => {
    const post = byId.get(rootId);
    if (!post) throw Error("Missing inbox fixture root");
    return {
      kind: "page",
      root: { ...post, rootId: "", messageSource: undefined },
      replies: [],
      next: null,
    };
  });
  await screen.findByText(root.message);
  fireEvent.click(screen.getByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Review this build/ }),
  );
  const oldPane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const oldField = await oldPane.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  const message = "The draft belongs to the removed Inbox root";
  fireEvent.change(oldField, { target: { value: message } });
  oldField.focus();
  oldField.setSelectionRange(4, 15, "backward");
  account.applyChannelPostEvents.mockResolvedValue({
    result: { kind: "applied" },
    changes: [{ kind: "remove", id: first.id, channelId: first.channelId }],
  });
  await deliver({
    kind: "deleted",
    channelId: first.channelId,
    postId: first.id,
    rootId: null,
  });
  const kept = oldPane.getByDisplayValue<HTMLTextAreaElement>(message);
  expect(document.activeElement).toBe(kept);
  expect([kept.selectionStart, kept.selectionEnd]).toEqual([4, 15]);
  expect(
    screen.queryByRole("button", { name: /Review this build/ }),
  ).toBeNull();
  const reads = account.readFollowedThreads.mock.calls.length;
  fireEvent.click(screen.getByRole("tab", { name: /Unread/ }));
  await waitFor(() =>
    expect(account.readFollowedThreads.mock.calls.length).toBeGreaterThan(
      reads,
    ),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: /A second open thread/ }),
  );
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  expect(await pane.findByText(next.message)).toBeTruthy();
  expect(screen.queryByDisplayValue(message)).toBeNull();
  expect(
    screen.queryByRole("button", { name: /Review this build/ }),
  ).toBeNull();
  const access =
    deferred<Awaited<ReturnType<Connection["refreshChannelHistory"]>>>();
  account.refreshChannelHistory.mockReturnValueOnce(access.promise);
  const placeholder = screen.getByRole("button", { name: "Message deleted" });
  fireEvent.click(placeholder);
  const opening = await pane.findByText("Opening discussion…");
  expect(opening.getAttribute("role")).toBe("status");
  expect(
    opening.closest(".channels-pane-body > .reading-pane-loading"),
  ).toBeTruthy();
  await waitFor(() =>
    expect(account.refreshChannelHistory.mock.lastCall?.[0]).toMatchObject({
      channelId: first.channelId,
      kind: "latest",
    }),
  );
  expect(screen.queryByDisplayValue(message)).toBeNull();
  await act(async () => access.resolve({ kind: "applied" }));
  const reopened = await within(
    await screen.findByRole("complementary", { name: "Thread" }),
  ).findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
    description: "Message deleted",
  });
  expect(reopened.value).toBe(message);
  expect(reopened.readOnly).toBe(true);
  expect(
    screen.queryByRole("button", { name: /Review this build/ }),
  ).toBeNull();
  account.readFollowedThreads.mockResolvedValue({
    items: [{ ...listed, id: next.id, post: next }],
    nextBefore: null,
  });
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  fireEvent.click(screen.getByRole("tab", { name: "Followed threads" }));
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await waitFor(() => expect(screen.queryByDisplayValue(message)).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: /^Threads/ }));
  expect(
    await screen.findByRole("button", { name: "Message deleted" }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: /Review this build/ }),
  ).toBeNull();
});

test.each(["earlier", "later"] as const)(
  "two deleted Inbox rows keep their places and own drafts when the %s row was removed first",
  async (firstRemoved) => {
    const { account, deliver } = liveWorkspace();
    const sample = inboxRow(account);
    const initial = await account.readFollowedThreads({
      teamId: team.id,
      unread: false,
    });
    const [listed] = initial.items;
    const posts = [
      { ...sample, message: "Inbox root A" },
      { ...sample, id: "y".repeat(26), message: "Inbox root B" },
      { ...sample, id: "n".repeat(26), message: "Inbox root C" },
    ];
    const page = posts.map((post) => ({ ...listed, id: post.id, post }));
    account.readFollowedThreads.mockResolvedValue({ ...initial, items: page });
    const destination = await account.readPostDestination(sample.id);
    account.readPostDestination.mockImplementation(async (id) => ({
      ...destination,
      postId: id,
    }));
    account.readPostAnchor.mockImplementation(async (id) => {
      const post = posts.find((candidate) => candidate.id === id);
      if (!post) throw Error("Missing Inbox fixture");
      return { postId: id, channelId: post.channelId, rootId: null, post };
    });
    account.readThreadPage.mockImplementation(async ({ rootId }) => {
      const post = posts.find((candidate) => candidate.id === rootId);
      if (!post) throw Error("Missing Inbox fixture");
      return {
        kind: "page",
        root: { ...post, rootId: "", messageSource: undefined },
        replies: [],
        next: null,
      };
    });
    const thread = () =>
      within(screen.getByRole("complementary", { name: "Thread" }));
    const label = "Reply in thread…";
    const openInbox = () =>
      fireEvent.click(screen.getByRole("button", { name: /^Threads/ }));
    const rowOrder = () =>
      Array.from(
        screen
          .getByRole("tabpanel")
          .querySelectorAll<HTMLElement>("[data-inbox-id]"),
      ).map((row) => row.dataset.inboxId);
    const expected = posts.map(({ id }) => id);
    const messages = ["  Reply to A 🐻\n", "Reply to B"];
    const order = firstRemoved === "earlier" ? [0, 1] : [1, 0];
    await screen.findByText(root.message);
    openInbox();
    await screen.findByRole("button", { name: /Inbox root C/ });
    expect(rowOrder()).toEqual(expected);
    for (const index of order) {
      const post = posts[index];
      fireEvent.click(
        screen.getByRole("button", { name: new RegExp(post.message) }),
      );
      await thread().findByText(post.message);
      fireEvent.change(await thread().findByRole("textbox", { name: label }), {
        target: { value: messages[index] },
      });
      account.applyChannelPostEvents.mockResolvedValue({
        result: { kind: "applied" },
        changes: [{ kind: "remove", id: post.id, channelId: post.channelId }],
      });
      await deliver({
        kind: "deleted",
        postId: post.id,
        channelId: post.channelId,
        rootId: null,
      });
      const field = await thread().findByRole<HTMLTextAreaElement>("textbox", {
        name: label,
        description: "Message deleted",
      });
      expect(field.readOnly).toBe(true);
      expect(field.value).toBe(messages[index]);
      expect(rowOrder()).toEqual(expected);
    }
    account.readFollowedThreads.mockResolvedValue({
      ...initial,
      items: [page[2]],
    });
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    await waitFor(() =>
      expect(screen.queryByRole("tablist", { name: "Threads" })).toBeNull(),
    );
    openInbox();
    await screen.findByRole("button", { name: /Inbox root C/ });
    expect(rowOrder()).toEqual(expected);
    const removed = screen.getAllByRole("button", { name: "Message deleted" });
    expect(removed).toHaveLength(2);
    for (const [index, placeholder] of removed.entries()) {
      fireEvent.click(placeholder);
      const field = await thread().findByRole<HTMLTextAreaElement>("textbox", {
        name: label,
        description: "Message deleted",
      });
      expect(field.value).toBe(messages[index]);
      expect(field.readOnly).toBe(true);
    }
    expect(account.submitDraft).not.toHaveBeenCalled();
  },
);

const ownPostRights = ["edit_post", "delete_post"];

test.skipIf(!isAndroid)(
  "the bear drawer preserves an inline edit through native Back",
  async () => {
    const account = mount(true, true, { directoryPermissions: ownPostRights });
    await invokeOwnAction(root.message, "Edit");
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Edit message",
    });
    fireEvent.change(field, {
      target: { value: "Still editing this message" },
    });
    const bear = screen.getByRole("button", { name: "Open channels" });
    fireEvent.click(bear);
    expect(bear.getAttribute("aria-expanded")).toBe("true");
    expect(field.isConnected).toBe(true);
    expect(androidBack).toBeTypeOf("function");
    await act(async () => androidBack?.());
    expect(bear.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(bear);
    expect(screen.getByRole("textbox", { name: "Edit message" })).toBe(field);
    expect(field.value).toBe("Still editing this message");
    expect(account.editPublishedPostMessage).not.toHaveBeenCalled();
  },
);

async function invokeOwnAction(
  text: string,
  name: "Edit" | "Delete" | "Edit history",
  pane: Pick<typeof screen, "findByText"> = screen,
) {
  const row = (await pane.findByText(text)).closest("article");
  if (!row) throw Error("Missing published post");
  const opener = within(row).getByRole("button", { name: /Message actions/ });
  fireEvent.click(opener);
  const menu = await screen.findByRole("dialog", { name: "Message actions" });
  fireEvent.click(within(menu).getByRole("button", { name }));
  return opener;
}

function mockNativeFilePicker() {
  const platform = vi
    .spyOn(buildPlatform, "targetPlatform", "get")
    .mockReturnValue(isAndroid ? "android" : "darwin");
  const picker = vi
    .spyOn(buildPlatform, "hasDocumentPicker", "get")
    .mockReturnValue(true);
  onTestFinished(() => {
    platform.mockRestore();
    picker.mockRestore();
  });
}

function readyEditFiles(
  retainedFileIds: string[] = [],
  pickerResult?: Promise<void>,
) {
  const close = vi.fn(async () => {});
  const file = {
    id: "local-id",
    document: { name: "notes.txt", size: "16", mimeType: "text/plain" },
    upload: {
      kind: "ready",
      id: "a".repeat(26),
      name: "notes.txt",
      size: "16",
    },
  } as const;
  const openEdit = vi.fn<DraftFileOwner["openEdit"]>(async () => {
    let attached = false;
    let retained = [...retainedFileIds];
    return {
      choose: async () => {
        await pickerResult;
        attached = true;
        return [{ kind: "added" as const, file }];
      },
      read: async () => ({
        files: attached ? [file] : [],
        retainedFileIds: retained,
        channelDenial: null,
      }),
      startUpload: async () => file,
      remove: async (id) => {
        if (id === file.id) attached = false;
        retained = retained.filter((old) => old !== id);
      },
      confirmUploadPolicy: async () => true,
      close,
    };
  });
  return { openEdit, close };
}

test.runIf(buildPlatform.isAndroid)(
  "Android edit skips the busy paperclip during keyboard navigation",
  async () => {
    const picker = deferred<void>();
    const { openEdit } = readyEditFiles([], picker.promise);
    mount(true, true, {
      directoryPermissions: [...ownPostRights, "upload_file"],
      fileActions: { openEdit },
    });
    await invokeOwnAction(root.message, "Edit");
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Edit message",
    });
    if (!field.form) throw Error("Missing edit form");
    const form = within(field.form);
    const clip = form.getByRole<HTMLButtonElement>("button", {
      name: "Attach a file",
    });
    fireEvent.click(clip);
    const format = form.getByRole("button", { name: "Formatting" });
    format.focus();
    await userEvent.setup().tab();
    expect(document.activeElement).not.toBe(clip);
    expect(clip.disabled).toBe(true);
    await act(async () => picker.resolve());
    await form.findByRole("button", { name: "Remove notes.txt" });
    expect(clip.disabled).toBe(false);
  },
);

test.each(["retained", "added"] as const)(
  "Escape from a %s attachment returns to the unsaved message edit",
  async (kind) => {
    mockNativeFilePicker();
    const retained = kind === "retained" ? ["a".repeat(26)] : [];
    const { openEdit } = readyEditFiles(retained);
    const account = mount(true, true, {
      contents: { message: root.message, attachments: { fileIds: retained } },
      directoryPermissions: [...ownPostRights, "upload_file"],
      fileActions: { openEdit },
    });
    Object.assign(account.accountConnection, { saveMessageFile: vi.fn() });
    const pending =
      deferred<Awaited<ReturnType<Connection["readPostFiles"]>>>();
    account.readPostFiles.mockReturnValue(pending.promise);
    await invokeOwnAction(root.message, "Edit");
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Edit message",
    });
    fireEvent.change(field, { target: { value: "Unfinished edit" } });
    const form = field.form;
    if (!form) throw Error("Missing message editor");
    if (kind === "added")
      fireEvent.click(
        await within(form).findByRole("button", { name: "Attach a file" }),
      );
    const tile = await waitFor(() => {
      const button = form.querySelector<HTMLButtonElement>(
        ".draft-attachment__name",
      );
      if (!button) throw Error("Missing attachment tile");
      return button;
    });
    vi.spyOn(tile, "getClientRects").mockReturnValue([
      new DOMRect(0, 0, 80, 32),
    ] as unknown as DOMRectList);
    tile.focus();
    fireEvent.click(tile);
    const close = await within(form).findByRole("button", { name: "Close" });
    close.focus();
    fireEvent.keyDown(close, { key: "Escape" });
    expect(screen.getByRole("textbox", { name: "Edit message" })).toBe(field);
    expect(field.value).toBe("Unfinished edit");
    expect(close.isConnected).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(tile));
    fireEvent.keyDown(tile, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Edit message" })).toBeNull();
  },
);

test("an unsaved post edit keeps its attached file while channel pages replace its row", async () => {
  mockNativeFilePicker();
  const { openEdit, close } = readyEditFiles();
  const account = mount(true, true, {
    directoryPermissions: [...ownPostRights, "upload_file"],
    fileActions: { openEdit },
  });
  const edited = localRoot();
  const pivot = {
    ...edited,
    id: "p".repeat(26),
    message: "Overlap",
    createAt: 50,
  };
  const old = {
    ...pivot,
    id: "v".repeat(26),
    message: "Earlier part",
    createAt: 20,
  };
  const latest = {
    posts: [edited, pivot],
    older: { kind: "more" as const, postId: pivot.id },
    newer: { kind: "end" as const },
    firstInaccessiblePostTime: 0,
  };
  const previous = {
    ...latest,
    posts: [pivot, old],
    newer: { kind: "more" as const, postId: pivot.id },
    older: { kind: "end" as const },
  };
  let moved = false;
  account.readChannelWindow.mockImplementation(async (q) => {
    if (q.kind === "around" && (q.older === 60 || q.newer === 60))
      moved = q.older === 60;
    return moved ? previous : latest;
  });
  await screen.findByText(edited.message);
  await act(async () => account.notifyChannelHistoryChanged(general));
  await screen.findByText(pivot.message);
  await invokeOwnAction(edited.message, "Edit");
  const input = await screen.findByRole("textbox", { name: "Edit message" });
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "Unfinished edit" } });
  const form = input.closest("form");
  const pane = input.closest<HTMLElement>(".timeline-scroll");
  const overlap = screen.getByText(pivot.message).closest("article");
  if (!form || !pane || !overlap)
    throw Error("Missing editor or reading position");
  fireEvent.click(within(form).getByRole("button", { name: "Attach a file" }));
  await within(form).findByRole("button", { name: "Remove notes.txt" });
  Object.defineProperties(pane, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 800 },
  });
  vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 390, 200),
  );
  vi.spyOn(overlap, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 10, 390, 40),
  );
  setTimelineScrollTop(pane, 0);
  fireEvent.wheel(pane, { deltaY: -72 });
  await screen.findByText(old.message);
  expect(screen.queryByRole("textbox", { name: "Edit message" })).toBeNull();
  expect(close).not.toHaveBeenCalled();
  const composer = screen.getByRole("textbox", { name: "Message #General…" });
  composer.focus();
  expect(document.activeElement).toBe(composer);
  setTimelineScrollTop(pane, 600);
  fireEvent.wheel(pane, { deltaY: 72 });
  const restored = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Edit message",
  });
  expect(document.activeElement).toBe(composer);
  expect(restored.value).toBe("Unfinished edit");
  const restoredForm = restored.closest("form");
  if (!restoredForm) throw Error("Missing reopened editor");
  await within(restoredForm).findByRole("button", {
    name: "Remove notes.txt",
  });
  expect(openEdit).toHaveBeenCalledTimes(1);
  fireEvent.click(within(restoredForm).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  await invokeOwnAction(edited.message, "Edit");
  expect(
    (
      await screen.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Edit message",
      })
    ).value,
  ).toBe(edited.message);
  expect(screen.queryByRole("button", { name: "Remove notes.txt" })).toBeNull();
});

test("a profile opened from own edit history works without the posting permission", async () => {
  const own = channelProfile({
    id: userId,
    username: "reader",
    firstName: "Morgan",
  });
  const edited = {
    ...localRoot(),
    id: secondRoot.id,
    message: "An edited note",
    editAt: 300,
    updateAt: 300,
  };
  const account = mount(true, true, {
    directoryPermissions: ownPostRights,
    additionalProfiles: [own],
    additionalPosts: [edited],
    serverVersion: "12.1.0",
    writable: false,
  });
  account.refreshVisiblePerson.mockResolvedValue(own);
  account.readOwnProfileEditability.mockReturnValue(
    deferred<Awaited<ReturnType<Connection["readOwnProfileEditability"]>>>()
      .promise,
  );
  account.readPostEditHistory.mockResolvedValue([
    {
      id: "1",
      message: "Earlier note from @reader.",
      timestamp: 100,
      fileIds: [],
    },
  ]);
  await invokeOwnAction(edited.message, "Edit history");
  const history = await screen.findByRole("dialog", { name: "Edit history" });
  fireEvent.click(
    await within(history).findByRole("button", { name: "@reader" }),
  );
  const card = await screen.findByRole("dialog", { name: "Profile" });
  const edit = within(card).getByRole("button", { name: "Edit profile" });
  await waitFor(() => expect(edit.getAttribute("aria-disabled")).toBeNull());
  fireEvent.click(edit);
  expect(
    await screen.findByRole("dialog", { name: "Edit profile" }),
  ).toBeTruthy();
});

test("moderation edits only the text of a foreign post and keeps its files and author", async () => {
  const attachmentId = "f".repeat(26);
  const original = {
    ...localRoot(),
    userId: foreign,
    attachments: {
      fileIds: [attachmentId],
      files: [{ id: attachmentId, name: "review.txt", size: 1480 }],
      redactedFileCount: 0,
    },
  };
  const upload = vi.fn<DraftFileOwner["openEdit"]>();
  const account = mount(true, true, {
    rootAuthor: foreign,
    contents: original,
    directoryPermissions: ["edit_others_posts", "upload_file"],
    fileActions: { openEdit: upload },
    serverVersion: "10.10.1",
    writable: false,
  });
  const result = {
    ...original,
    kind: "save" as const,
    message: "Moderated text",
    updateAt: 300,
    editAt: 300,
  };
  account.editPublishedPostMessage.mockResolvedValue(result);
  await invokeOwnAction(original.message, "Edit");
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Edit message",
  });
  expect(upload).not.toHaveBeenCalled();
  if (!field.form) throw Error("Missing inline editor");
  const editor = within(field.form);
  expect(
    editor.getByRole("button", { name: "review.txt", description: "1 KB" }),
  ).toBeTruthy();
  expect(
    editor.queryByRole("button", { name: "Remove review.txt" }),
  ).toBeNull();
  fireEvent.change(field, { target: { value: result.message } });
  fireEvent.submit(field.form);
  expect(account.editPublishedPostMessage).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: original.id, userId: foreign }),
    result.message,
    expect.any(AbortSignal),
  );
  await waitFor(() => expect(field.isConnected).toBe(false));
  const row = (await screen.findByText(result.message)).closest("article");
  if (!row) throw Error("Missing the edited post");
  fireEvent.click(within(row).getByRole("button", { name: /Message actions/ }));
  const menu = within(
    await screen.findByRole("dialog", { name: "Message actions" }),
  );
  expect(menu.queryByRole("button", { name: "Delete" })).toBeNull();
  expect(menu.queryByRole("button", { name: "Edit history" })).toBeNull();
});

test.each([
  { channel: "public", privateChannel: false, publicPost: false, edit: false },
  { channel: "public", privateChannel: false, publicPost: true, edit: true },
  { channel: "private", privateChannel: true, publicPost: true, edit: false },
])(
  "moderation on Mattermost 12.1.0 in a $channel channel with public posting $publicPost offers editing $edit",
  async ({ privateChannel, publicPost, edit }) => {
    const account = mount(true, true, {
      rootAuthor: foreign,
      directoryPermissions: [
        "edit_others_posts",
        "delete_others_posts",
        ...(publicPost ? ["create_post_public"] : []),
      ],
      privateChannel,
      serverVersion: "12.1.0",
      writable: false,
    });
    const row = (await screen.findByText(root.message)).closest("article");
    if (!row) throw Error("Missing published post");
    fireEvent.click(
      within(row).getByRole("button", { name: /Message actions/ }),
    );
    const menu = within(
      await screen.findByRole("dialog", { name: "Message actions" }),
    );
    expect(menu.getByRole("button", { name: "Delete" })).toBeTruthy();
    const editAction = menu.queryByRole("button", { name: "Edit" });
    expect(Boolean(editAction)).toBe(edit);
    if (!editAction) return;
    const message = "Moderated using the team's public posting permission";
    account.editPublishedPostMessage.mockResolvedValue({
      ...localRoot(),
      kind: "save",
      userId: foreign,
      message,
      updateAt: 300,
      editAt: 300,
    });
    fireEvent.click(editAction);
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Edit message",
    });
    if (!field.form) throw Error("Missing inline editor");
    fireEvent.change(field, { target: { value: message } });
    fireEvent.submit(field.form);
    expect(account.editPublishedPostMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: root.id, userId: foreign }),
      message,
      expect.any(AbortSignal),
    );
    await waitFor(() => expect(field.isConnected).toBe(false));
  },
);

test.each(["D", "G"] as const)(
  "moderation in a team-restricted %s conversation shows the server's refusal without losing the text",
  async (direct) => {
    const account = mount(true, true, {
      direct,
      directProfile: channelProfile({ id: "v".repeat(26), username: "vera" }),
      rootAuthor: foreign,
      directoryPermissions: ["edit_others_posts", "delete_others_posts"],
      serverVersion: "12.1.0",
      restrictDirectMessage: "team",
    });
    const refused = () =>
      new ResponseError(
        Response.json(
          { id: "restricted_direct", status_code: 400 },
          { status: 400 },
        ),
      );
    account.editPublishedPostMessage.mockRejectedValueOnce(refused());
    account.deletePublishedPost.mockRejectedValueOnce(refused());

    await invokeOwnAction(root.message, "Edit");
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Edit message",
    });
    const message = "Text after a refused edit";
    fireEvent.change(field, { target: { value: message } });
    if (!field.form) throw Error("Missing inline editor");
    fireEvent.submit(field.form);
    await screen.findByText(/The server refused the edit/);
    expect(field.value).toBe(message);
    expect(account.editPublishedPostMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: root.id, userId: foreign }),
      message,
      expect.any(AbortSignal),
    );
    fireEvent.click(within(field.form).getByRole("button", { name: "Cancel" }));

    await invokeOwnAction(root.message, "Delete");
    const confirmation = within(
      await screen.findByRole("dialog", { name: "Delete message?" }),
    );
    fireEvent.click(confirmation.getByRole("button", { name: "Delete" }));
    await confirmation.findByText(/The server refused the request/);
    expect(account.deletePublishedPost).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: root.id, userId: foreign }),
      expect.any(AbortSignal),
    );
    expect(account.readPostAnchor).not.toHaveBeenCalled();
    fireEvent.click(confirmation.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText(root.message)).toBeTruthy();
  },
);

test.each([false, true])(
  "moderation updates the foreign root deletion warning when its reply count changes (content change: %s)",
  async (contentChanged) => {
    const account = mount(true, true, {
      rootAuthor: foreign,
      directoryPermissions: ["delete_others_posts"],
    });
    account.deletePublishedPost.mockResolvedValue(undefined);
    await invokeOwnAction(root.message, "Delete");
    const dialog = within(
      await screen.findByRole("dialog", { name: "Delete message?" }),
    );
    expect(
      dialog.getByText(/1 reply in the thread will be deleted/),
    ).toBeTruthy();
    const change = {
      ...localRoot(),
      kind: "save" as const,
      userId: foreign,
      ...(contentChanged
        ? { message: "Updated root", editAt: 300, updateAt: 300 }
        : {}),
      threadSummary: { replyCount: 2, lastReplyAt: 400, participantIds: null },
    };
    const confirm = dialog.getByRole("button", { name: "Delete" });
    act(() => {
      account.notifyChannelHistoryChanged(
        general,
        new AbortController().signal,
        [change],
      );
      fireEvent.click(confirm);
    });
    expect(account.deletePublishedPost).not.toHaveBeenCalled();
    await dialog.findByText(/2 replies in the thread will be deleted/);
    expect(
      dialog.queryByText(/1 reply in the thread will be deleted/),
    ).toBeNull();
    if (contentChanged) {
      expect(dialog.getByText(/Updated root/)).toBeTruthy();
      act(() =>
        account.notifyChannelHistoryChanged(
          general,
          new AbortController().signal,
          [
            {
              ...change,
              message: "Updated again without a thread summary",
              editAt: 500,
              updateAt: 500,
              threadSummary: undefined,
            },
          ],
        ),
      );
      expect(
        dialog.getByText(/Updated again without a thread summary.*2 replies/),
      ).toBeTruthy();
    }
    fireEvent.click(confirm);
    expect(account.deletePublishedPost).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: root.id, userId: foreign }),
      expect.any(AbortSignal),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Delete message?" }),
      ).toBeNull(),
    );
  },
);

test("the channel updates its reply button while an inline edit keeps the unsaved body", async () => {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  const account = mount(true, true, { directoryPermissions: ownPostRights });
  await invokeOwnAction(root.message, "Edit");
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Edit message",
  });
  fireEvent.change(field, { target: { value: "Keep this unsaved edit" } });
  act(() => account.commitRootSummary(2, 400, [foreign]));
  const button = await screen.findByRole("button", {
    name: /Open thread, 2 replies/,
  });
  expect(button.querySelector("time")?.dateTime).toBe(
    new Date(400).toISOString(),
  );
  expect(screen.getByRole("textbox", { name: "Edit message" })).toBe(field);
  expect(field.value).toBe("Keep this unsaved edit");
  expect(account.editPublishedPostMessage).not.toHaveBeenCalled();
});

test("the mounted channel retains committed participant and last reply changes while a delete dialog is open", async () => {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  const account = mount(true, true, {
    rootAuthor: foreign,
    directoryPermissions: ["delete_others_posts"],
  });
  await invokeOwnAction(root.message, "Delete");
  const dialog = within(
    await screen.findByRole("dialog", { name: "Delete message?" }),
  );
  act(() => account.commitRootSummary(2, 400, []));
  await dialog.findByText(/2 replies in the thread will be deleted/);
  act(() => account.commitRootSummary(2, 3600400, [foreign]));
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  const summary = await screen.findByRole("button", {
    name: /Open thread, 2 replies/,
  });
  await waitFor(() =>
    expect(summary.querySelector("time")?.dateTime).toBe(
      new Date(3600400).toISOString(),
    ),
  );
});

test.each([true, false])(
  "reopening Delete keeps the committed count while the timeline reread is pending (saved summary: %s)",
  async (hasSummary) => {
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
    const account = mount(hasSummary, true, {
      rootAuthor: foreign,
      directoryPermissions: ["delete_others_posts"],
    });
    await invokeOwnAction(root.message, "Delete");
    const dialog = () =>
      within(screen.getByRole("dialog", { name: "Delete message?" }));
    if (hasSummary) {
      act(() => account.commitRootSummary(2, 400, []));
      await screen.findByRole("button", { name: /Open thread, 2 replies/ });
    }
    const read = account.readChannelWindow.getMockImplementation();
    if (!read) throw Error("Missing local window fixture");
    const gate = deferred<void>();
    account.readChannelWindow.mockImplementation(async (...args) => {
      await gate.promise;
      return read(...args);
    });
    act(() => account.commitRootSummary(3, 500, [foreign]));
    await dialog().findByText(/3 replies in the thread will be deleted/);
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    await invokeOwnAction(root.message, "Delete");
    await dialog().findByText(/3 replies in the thread will be deleted/);
    await act(async () => gate.resolve());
    if (hasSummary)
      await screen.findByRole("button", { name: /Open thread, 3 replies/ });
    expect(
      dialog().getByText(/3 replies in the thread will be deleted/),
    ).toBeTruthy();
  },
);

test.each([true, false])(
  "Delete opened before a timeline reread shows the committed count (previously opened: %s)",
  async (previouslyOpened) => {
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
    const account = mount(true, true, {
      rootAuthor: foreign,
      directoryPermissions: ["delete_others_posts"],
    });
    const dialog = () =>
      within(screen.getByRole("dialog", { name: "Delete message?" }));
    await screen.findByText(root.message);
    if (previouslyOpened) {
      await invokeOwnAction(root.message, "Delete");
      await dialog().findByText(/1 reply in the thread will be deleted/);
      fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    }
    const read = account.readChannelWindow.getMockImplementation();
    if (!read) throw Error("Missing local window fixture");
    const gate = deferred<void>();
    account.readChannelWindow.mockImplementation(async (...args) => {
      await gate.promise;
      return read(...args);
    });
    act(() => account.commitRootSummary(3, 500, [foreign]));
    await invokeOwnAction(root.message, "Delete");
    await act(async () => gate.resolve());
    await screen.findByRole("button", { name: /Open thread, 3 replies/ });
    await dialog().findByText(/3 replies in the thread will be deleted/);
  },
);

test("an open thread root action uses the committed summary when only its reply reader publishes", async () => {
  const opening = vi.spyOn(threadReplies, "openThreadReplyWindow");
  const account = mount(true, true, {
    rootAuthor: foreign,
    directoryPermissions: ["delete_others_posts"],
  });
  account.readThreadPage.mockResolvedValue({
    ...page,
    root: { ...page.root, userId: foreign },
  });
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await pane.findByText(reply.message);
  const reader = opening.mock.results.at(-1)?.value;
  const prior = reader?.getSnapshot().root;
  if (!reader || !prior) throw Error("Missing open reply reader");
  const updated = {
    ...prior,
    threadSummaryObservation: "2",
    threadSummary: {
      replyCount: 3,
      lastReplyAt: 500,
      participantIds: [foreign],
    },
  };
  await invokeOwnAction(root.message, "Delete", pane);
  const dialog = within(
    await screen.findByRole("dialog", { name: "Delete message?" }),
  );
  act(() => reader.confirmRoot(updated));
  expect(reader.getSnapshot().root?.threadSummary?.replyCount).toBe(3);
  await dialog.findByText(/3 replies in the thread will be deleted/);
});

test("a background summary is visible in the mounted thread before the first Delete opens", async () => {
  const opening = vi.spyOn(threadReplies, "openThreadReplyWindow");
  const account = mount(true, true, {
    rootAuthor: foreign,
    directoryPermissions: ["delete_others_posts"],
  });
  account.readThreadPage.mockResolvedValue({
    ...page,
    root: { ...page.root, userId: foreign },
  });
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await pane.findByText(reply.message);
  const reader = opening.mock.results.at(-1)?.value;
  act(() => account.commitRootSummary(3, 500, [foreign]));
  expect(reader?.getSnapshot().root?.threadSummary?.replyCount).toBe(3);
  await invokeOwnAction(root.message, "Delete", pane);
  await within(
    await screen.findByRole("dialog", { name: "Delete message?" }),
  ).findByText(/3 replies in the thread will be deleted/);
});

test("returning to a moderated channel root uses its latest committed summary at the same post version", async () => {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  const account = mount(true, true, {
    rootAuthor: foreign,
    directoryPermissions: ["delete_others_posts"],
  });
  await invokeOwnAction(root.message, "Delete");
  const dialog = within(
    await screen.findByRole("dialog", { name: "Delete message?" }),
  );
  act(() => account.commitRootSummary(2, 400, []));
  await dialog.findByText(/2 replies in the thread will be deleted/);
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await screen.findByRole("button", { name: /Open thread, 2 replies/ });
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await screen.findByRole("heading", { name: "Design" });
  act(() => account.commitRootSummary(3, 500, [foreign]));
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  await screen.findByRole("button", { name: /Open thread, 3 replies/ });
  await invokeOwnAction(root.message, "Delete");
  await within(
    await screen.findByRole("dialog", { name: "Delete message?" }),
  ).findByText(/3 replies in the thread will be deleted/);
});

function flatModerationAnchor(replyCount: number) {
  return {
    postId: root.id,
    channelId: general,
    rootId: null,
    replyCount,
    post: { ...localRoot(), userId: foreign, threadSummary: undefined },
  };
}

test.each([1, 0])(
  "moderation checks the signed reply count %s before deleting a root in the flat timeline",
  async (replyCount) => {
    const account = mount(false, true, {
      rootAuthor: foreign,
      directoryPermissions: ["delete_others_posts"],
    });
    const pending =
      deferred<Awaited<ReturnType<Connection["readPostAnchor"]>>>();
    if (replyCount)
      account.readPostAnchor.mockRejectedValueOnce(new TypeError("Offline"));
    account.readPostAnchor.mockReturnValueOnce(pending.promise);
    account.deletePublishedPost.mockResolvedValue(undefined);
    await screen.findByText(reply.message);
    await invokeOwnAction(root.message, "Delete");
    const dialog = within(
      await screen.findByRole("dialog", { name: "Delete message?" }),
    );
    const confirm = dialog.getByRole("button", { name: "Delete" });
    if (replyCount) {
      await dialog.findByText(/Couldn’t confirm how many replies/);
      fireEvent.click(dialog.getByRole("button", { name: "Retry" }));
    }
    await dialog.findByText(/Checking how many replies/);
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(confirm);
    expect(account.deletePublishedPost).not.toHaveBeenCalled();
    await act(async () => pending.resolve(flatModerationAnchor(replyCount)));
    if (replyCount)
      await dialog.findByText(/1 reply in the thread will be deleted/);
    else
      expect(
        dialog.queryByText(/replies? in the thread will be deleted/),
      ).toBeNull();
    expect(confirm.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(confirm);
    expect(account.deletePublishedPost).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: root.id, userId: foreign }),
      expect.any(AbortSignal),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Delete message?" }),
      ).toBeNull(),
    );
  },
);

test("moderation refreshes a flat reply count after live additions and deletions", async () => {
  const account = mount(false, true, {
    rootAuthor: foreign,
    directoryPermissions: ["delete_others_posts"],
  });
  const afterAdd = deferred<ReturnType<typeof flatModerationAnchor>>();
  const afterRemoval = deferred<ReturnType<typeof flatModerationAnchor>>();
  account.readPostAnchor
    .mockResolvedValueOnce(flatModerationAnchor(1))
    .mockReturnValueOnce(afterAdd.promise)
    .mockReturnValueOnce(afterRemoval.promise);
  account.deletePublishedPost.mockResolvedValue(undefined);
  await screen.findByText(reply.message);
  await invokeOwnAction(root.message, "Delete");
  const dialog = within(
    await screen.findByRole("dialog", { name: "Delete message?" }),
  );
  const confirm = dialog.getByRole("button", { name: "Delete" });
  await dialog.findByText(/1 reply in the thread will be deleted/);
  const addedId = "n".repeat(26);
  act(() => {
    account.notifyChannelHistoryChanged(general, undefined, [
      {
        ...localRoot(),
        kind: "save",
        id: addedId,
        rootId: root.id,
        message: "A reply arrived while the confirmation was open",
        threadSummary: undefined,
      },
    ]);
    fireEvent.click(confirm);
  });
  expect(account.deletePublishedPost).not.toHaveBeenCalled();
  await waitFor(() => expect(account.readPostAnchor).toHaveBeenCalledTimes(2));
  act(() =>
    account.notifySourceChanged(general, {
      kind: "deleted",
      postId: reply.id,
      rootId: root.id,
    }),
  );
  await waitFor(() => expect(account.readPostAnchor).toHaveBeenCalledTimes(3));
  await act(async () => afterAdd.resolve(flatModerationAnchor(2)));
  expect(confirm.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(confirm);
  expect(account.deletePublishedPost).not.toHaveBeenCalled();
  await act(async () => afterRemoval.resolve(flatModerationAnchor(1)));
  await dialog.findByText(/1 reply in the thread will be deleted/);
  expect(confirm.getAttribute("aria-disabled")).toBeNull();
  fireEvent.click(confirm);
  expect(account.deletePublishedPost).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: root.id, userId: foreign }),
    expect.any(AbortSignal),
  );
});

test("moderation holds flat deletion as soon as the reply notice arrives, before history refresh", async () => {
  const slot: { current: OpenEventTarget | null } = { current: null };
  const account = mount(false, true, {
    rootAuthor: foreign,
    directoryPermissions: ["delete_others_posts"],
    eventSlot: slot,
  });
  const count = deferred<ReturnType<typeof flatModerationAnchor>>();
  const history = deferred<{ kind: "applied" }>();
  account.readPostAnchor
    .mockResolvedValueOnce(flatModerationAnchor(1))
    .mockReturnValueOnce(count.promise);
  account.deletePublishedPost.mockResolvedValue(undefined);
  await invokeOwnAction(root.message, "Delete");
  const dialog = within(
    await screen.findByRole("dialog", { name: "Delete message?" }),
  );
  await dialog.findByText(/1 reply in the thread will be deleted/);
  const confirm = dialog.getByRole("button", { name: "Delete" });
  const target = slot.current;
  if (!target) throw Error("No current channel event consumer");
  account.refreshChannelHistory.mockClear();
  account.refreshChannelHistory.mockReturnValueOnce(history.promise);
  let received: ReturnType<OpenEventTarget["apply"]> | undefined;
  act(() => {
    account.notifySourceChanged(general, {
      kind: "created",
      postId: liveReply.postId,
      rootId: root.id,
    });
    received = target.apply(
      { kind: "posts", changes: [liveReply] },
      target.signal,
    );
    fireEvent.click(confirm);
  });
  await waitFor(() => expect(account.refreshChannelHistory).toHaveBeenCalled());
  expect(confirm.getAttribute("aria-disabled")).toBe("true");
  expect(account.deletePublishedPost).not.toHaveBeenCalled();
  await act(async () => count.resolve(flatModerationAnchor(2)));
  await dialog.findByText(/2 replies in the thread will be deleted/);
  await act(async () => {
    account.notifyChannelHistoryChanged(general, undefined, [
      {
        ...localRoot(),
        kind: "save",
        id: liveReply.postId,
        rootId: root.id,
        message: "The new reply is now in the timeline",
        threadSummary: undefined,
      },
    ]);
    history.resolve({ kind: "applied" });
    await received;
  });
  expect(account.readPostAnchor).toHaveBeenCalledTimes(2);
  fireEvent.click(confirm);
  expect(account.deletePublishedPost).toHaveBeenCalledOnce();
});

test("moderation refreshes the flat warning after a reply arrives during a refused deletion", async () => {
  const account = mount(false, true, {
    rootAuthor: foreign,
    directoryPermissions: ["delete_others_posts"],
  });
  const deletion = deferred<void>();
  const count = deferred<ReturnType<typeof flatModerationAnchor>>();
  account.readPostAnchor
    .mockResolvedValueOnce(flatModerationAnchor(1))
    .mockReturnValueOnce(count.promise);
  account.deletePublishedPost
    .mockReturnValueOnce(deletion.promise)
    .mockResolvedValueOnce(undefined);
  await invokeOwnAction(root.message, "Delete");
  const dialog = within(
    await screen.findByRole("dialog", { name: "Delete message?" }),
  );
  await dialog.findByText(/1 reply in the thread will be deleted/);
  const confirm = dialog.getByRole("button", { name: "Delete" });
  fireEvent.click(confirm);
  act(() =>
    account.notifyChannelHistoryChanged(general, undefined, [
      {
        ...localRoot(),
        kind: "save",
        id: "k".repeat(26),
        rootId: root.id,
        message: "A reply arrived while the deletion was pending",
        threadSummary: undefined,
      },
    ]),
  );
  expect(account.readPostAnchor).toHaveBeenCalledTimes(1);
  await act(async () =>
    deletion.reject(
      new ResponseError(
        Response.json(
          {
            id: "permission",
            status_code: 403,
          },
          { status: 403 },
        ),
      ),
    ),
  );
  await dialog.findByText(/Checking how many replies/);
  fireEvent.click(confirm);
  expect(account.deletePublishedPost).toHaveBeenCalledTimes(1);
  await act(async () => count.resolve(flatModerationAnchor(2)));
  await dialog.findByText(/2 replies in the thread will be deleted/);
  fireEvent.click(confirm);
  expect(account.deletePublishedPost).toHaveBeenCalledTimes(2);
});

test.each([false, true])(
  "moderation uses the current signed count after checking an unconfirmed flat deletion (interrupted: %s)",
  async (interrupted) => {
    const account = mount(false, true, {
      rootAuthor: foreign,
      directoryPermissions: ["delete_others_posts"],
    });
    const checked = deferred<ReturnType<typeof flatModerationAnchor>>();
    const newer = deferred<ReturnType<typeof flatModerationAnchor>>();
    account.readPostAnchor
      .mockResolvedValueOnce(flatModerationAnchor(1))
      .mockReturnValueOnce(checked.promise)
      .mockReturnValueOnce(newer.promise);
    account.deletePublishedPost
      .mockRejectedValueOnce(new TypeError("Lost response"))
      .mockResolvedValueOnce(undefined);
    await invokeOwnAction(root.message, "Delete");
    const dialog = within(
      await screen.findByRole("dialog", { name: "Delete message?" }),
    );
    await dialog.findByText(/1 reply in the thread will be deleted/);
    fireEvent.click(dialog.getByRole("button", { name: "Delete" }));
    fireEvent.click(await dialog.findByRole("button", { name: "Check" }));
    if (interrupted)
      act(() =>
        account.notifySourceChanged(general, {
          kind: "deleted",
          postId: reply.id,
          rootId: root.id,
        }),
      );
    await act(async () => checked.resolve(flatModerationAnchor(2)));
    if (interrupted) {
      await dialog.findByText(/Checking how many replies/);
      expect(
        dialog.queryByText(/2 replies in the thread will be deleted/),
      ).toBeNull();
      fireEvent.click(dialog.getByRole("button", { name: "Delete" }));
      expect(account.deletePublishedPost).toHaveBeenCalledTimes(1);
      await act(async () => newer.resolve(flatModerationAnchor(1)));
    }
    await dialog.findByText(
      interrupted
        ? /1 reply in the thread will be deleted/
        : /2 replies in the thread will be deleted/,
    );
    expect(account.readPostAnchor).toHaveBeenCalledTimes(interrupted ? 3 : 2);
    fireEvent.click(dialog.getByRole("button", { name: "Delete" }));
    expect(account.deletePublishedPost).toHaveBeenCalledTimes(2);
  },
);

test("moderation preserves an attachment observed by the flat deletion confirmation", async () => {
  const account = mount(false, true, {
    rootAuthor: foreign,
    directoryPermissions: ["edit_others_posts", "delete_others_posts"],
  });
  const file = "f".repeat(26);
  const revision = {
    ...localRoot(),
    userId: foreign,
    updateAt: 500,
    threadSummary: undefined,
    attachments: { fileIds: [file], files: [{ id: file, name: "new.txt" }] },
  };
  const pending = deferred<Awaited<ReturnType<Connection["readPostAnchor"]>>>();
  account.readPostAnchor.mockReturnValueOnce(pending.promise);
  Object.assign(account.accountConnection, { saveMessageFile: vi.fn() });
  await invokeOwnAction(root.message, "Edit");
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Edit message",
  });
  fireEvent.change(field, { target: { value: "" } });
  if (!field.form) throw Error("Missing inline editor");
  fireEvent.submit(field.form);
  const confirmation = await screen.findByRole("dialog", {
    name: "Delete message?",
  });
  fireEvent.click(within(confirmation).getByRole("button", { name: "Delete" }));
  await act(async () =>
    pending.resolve({
      postId: root.id,
      channelId: general,
      rootId: null,
      replyCount: 1,
      post: revision,
    }),
  );
  expect(confirmation.isConnected).toBe(false);
  const edit = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Edit message",
  });
  expect(edit.value).toBe("");
  expect(document.activeElement).toBe(edit);
  if (!edit.form) throw Error("Missing inline editor");
  const editor = within(edit.form);
  const attachment = editor.getByRole<HTMLButtonElement>("button", {
    name: "new.txt",
  });
  expect(attachment.disabled).toBe(false);
  expect(editor.queryByRole("button", { name: "Remove new.txt" })).toBeNull();
  fireEvent.click(attachment);
  fireEvent.click(await editor.findByRole("button", { name: "Close" }));
  account.editPublishedPostMessage.mockResolvedValue({
    ...revision,
    kind: "save",
    message: "",
    updateAt: 600,
    editAt: 600,
  });
  fireEvent.submit(edit.form);
  expect(account.editPublishedPostMessage).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: root.id, userId: foreign }),
    "",
    expect.any(AbortSignal),
  );
  expect(account.deletePublishedPost).not.toHaveBeenCalled();
  await waitFor(() => expect(edit.isConnected).toBe(false));
});

test("moderation cannot turn an empty edit into a deletion without the separate right", async () => {
  const account = mount(true, true, {
    rootAuthor: foreign,
    directoryPermissions: ["edit_others_posts"],
  });
  await invokeOwnAction(root.message, "Edit");
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Edit message",
  });
  fireEvent.change(field, { target: { value: "" } });
  if (!field.form) throw Error("Missing inline editor");
  fireEvent.submit(field.form);
  await screen.findByText(
    "An empty message can only be saved if you have permission to delete it.",
  );
  expect(account.editPublishedPostMessage).not.toHaveBeenCalled();
  expect(account.deletePublishedPost).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(field);
});

test.each(["before save", "after delete confirmation"] as const)(
  "moderation preserves an attachment added %s while clearing the text",
  async (timing) => {
    const account = mount(true, true, {
      rootAuthor: foreign,
      directoryPermissions: ["edit_others_posts", "delete_others_posts"],
    });
    await invokeOwnAction(root.message, "Edit");
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Edit message",
    });
    if (!field.form) throw Error("Missing inline editor");
    fireEvent.change(field, { target: { value: "" } });
    let confirmation: HTMLElement | null = null;
    if (timing === "after delete confirmation") {
      fireEvent.submit(field.form);
      confirmation = screen.getByRole("dialog", { name: "Delete message?" });
    }
    const file = "f".repeat(26);
    const revision = {
      ...localRoot(),
      kind: "save" as const,
      userId: foreign,
      updateAt: 500,
      attachments: confirmation
        ? { fileIds: [], files: [], redactedFileCount: 1 }
        : { fileIds: [file], files: [{ id: file, name: "new.txt" }] },
    };
    act(() =>
      account.notifyChannelHistoryChanged(
        general,
        new AbortController().signal,
        [revision],
      ),
    );
    if (confirmation) {
      fireEvent.click(
        within(confirmation).getByRole("button", { name: "Delete" }),
      );
      await waitFor(() => expect(confirmation.isConnected).toBe(false));
    }
    await screen.findByText(/The message was edited in another window/);
    const edit = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Edit message",
    });
    expect(edit.value).toBe("");
    if (!edit.form) throw Error("Missing inline editor");
    account.editPublishedPostMessage.mockResolvedValue({
      ...revision,
      message: "",
      updateAt: 600,
      editAt: 600,
    });
    fireEvent.submit(edit.form);
    expect(
      screen.queryByRole("dialog", { name: "Delete message?" }),
    ).toBeNull();
    expect(account.deletePublishedPost).not.toHaveBeenCalled();
    expect(account.editPublishedPostMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: root.id, userId: foreign }),
      "",
      expect.any(AbortSignal),
    );
    await waitFor(() => expect(edit.isConnected).toBe(false));
  },
);

test.each([reply.message, ""])(
  "moderation can delete a thread-only author's reply with text %j and only the delete right",
  async (message) => {
    const account = mount(true, true, {
      directoryPermissions: ["delete_others_posts"],
    });
    const person = channelProfile({
      id: foreign,
      username: "moderation-author",
    });
    account.readSavedProfiles.mockImplementation(async ({ ids }) => ({
      profiles: ids.includes(foreign) ? { [foreign]: person } : {},
      usernames: {},
    }));
    account.readThreadPage.mockResolvedValue({
      ...page,
      replies: [
        {
          ...reply,
          userId: foreign,
          message,
          ...(!message && {
            fileIds: [],
            metadata: { files: [], redactedFileCount: 1 },
          }),
        },
      ],
    });
    account.deletePublishedPost.mockResolvedValue(undefined);
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const thread = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    const author = await thread.findByRole("button", { name: person.username });
    const row = author.closest("article");
    if (!row) throw Error("Missing published reply");
    const opener = within(row).getByRole("button", { name: /Message actions/ });
    fireEvent.click(opener);
    const menu = within(
      await screen.findByRole("dialog", { name: "Message actions" }),
    );
    expect(menu.queryByRole("button", { name: "Edit" })).toBeNull();
    const remove = menu.getByRole("button", { name: "Delete" });
    const originalList = remove.closest<HTMLElement>(".modal-scroll");
    if (!originalList) throw Error("Missing scrollable message actions");
    originalList.scrollTop = 145;
    fireEvent.click(remove);
    const confirmation = await screen.findByRole("dialog", {
      name: "Delete reply?",
    });
    const dialog = within(confirmation);
    expect(dialog.getByText(person.username).parentElement?.textContent).toBe(
      message ? `${person.username} · ${message}` : person.username,
    );
    expect(fireEvent.keyDown(window, { key: "Escape" })).toBe(false);
    const restored = await screen.findByRole("dialog", {
      name: "Message actions",
    });
    expect(opener.getAttribute("aria-controls")).toBe(restored.id);
    const restoredRemove = within(restored).getByRole("button", {
      name: "Delete",
    });
    expect(document.activeElement).toBe(restoredRemove);
    expect(restoredRemove.closest(".modal-scroll")?.scrollTop).toBe(145);
    expect(screen.queryByRole("dialog", { name: "Delete reply?" })).toBeNull();
    expect(account.deletePublishedPost).not.toHaveBeenCalled();
    fireEvent.click(restoredRemove);
    const final = within(
      await screen.findByRole("dialog", { name: "Delete reply?" }),
    );
    fireEvent.click(final.getByRole("button", { name: "Delete" }));
    expect(account.deletePublishedPost).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        id: reply.id,
        rootId: root.id,
        userId: foreign,
      }),
      expect.any(AbortSignal),
    );
    await waitFor(() => expect(row.isConnected).toBe(false));
  },
);

test("own post mutation follows its menu, accepts a single save and opens signed edit history", async () => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly visible: IntersectionObserverCallback) {}
      observe(target: HTMLElement) {
        if (target.closest(".own-post-dialog"))
          this.visible(
            [{ isIntersecting: true } as IntersectionObserverEntry],
            {} as IntersectionObserver,
          );
      }
      disconnect() {}
    },
  );
  const account = mount(true, true, { directoryPermissions: ownPostRights });
  const hold =
    deferred<Awaited<ReturnType<Connection["editPublishedPostMessage"]>>>();
  account.editPublishedPostMessage.mockReturnValue(hold.promise);
  const draft = await screen.findByRole("textbox", {
    name: "Message #General…",
  });
  fireEvent.change(draft, { target: { value: "Ordinary draft" } });
  const origin = await invokeOwnAction(root.message, "Edit");
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Edit message",
  });
  expect(field.value).toBe(root.message);
  expect(document.activeElement).toBe(field);
  fireEvent.change(field, { target: { value: "Updated in this window" } });
  const form = field.closest("form");
  if (!form) throw Error("Missing inline editor");
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(account.editPublishedPostMessage).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: root.id, rootId: null }),
    "Updated in this window",
    expect.any(AbortSignal),
  );
  expect(field.readOnly).toBe(true);
  await act(async () =>
    hold.resolve({
      ...localRoot(),
      kind: "save",
      message: field.value,
      updateAt: 300,
      editAt: 300,
    }),
  );
  await screen.findByText("Updated in this window");
  await waitFor(() =>
    expect(document.activeElement).toBe(origin.closest("article")),
  );
  expect((draft as HTMLTextAreaElement).value).toBe("Ordinary draft");
  const revisions =
    deferred<Awaited<ReturnType<Connection["readPostEditHistory"]>>>();
  account.readPostEditHistory.mockReturnValue(revisions.promise);
  await invokeOwnAction("Updated in this window", "Edit history");
  const history = within(
    await screen.findByRole("dialog", { name: "Edit history" }),
  );
  expect(history.getByText("Loading edit history…")).toBeTruthy();
  await act(async () =>
    revisions.resolve([
      { id: "1", message: "First revision", timestamp: 100, fileIds: [] },
      {
        id: "2",
        message: "Second revision :aurora_trial:",
        timestamp: 200,
        fileIds: [],
      },
    ]),
  );
  expect(
    history
      .getAllByRole("listitem")
      .map((item) => item.querySelector(".published-post")?.textContent),
  ).toEqual([
    "Updated in this window",
    "Second revision :aurora_trial:",
    "First revision",
  ]);
  await waitFor(() => {
    expect(account.readPublishedCustomEmojiId).toHaveBeenCalledExactlyOnceWith(
      "aurora_trial",
      expect.any(AbortSignal),
    );
  });
  expect(account.readPostEditHistory).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: root.id }),
    expect.any(AbortSignal),
  );
});

test.skipIf(!isAndroid).each(["channel", "thread"])(
  "a new keyboard edit keeps the %s and its unsaved text through a pending channel choice",
  async (surface) => {
    const account = mount(true, true, { directoryPermissions: ownPostRights });
    const read = account.readChannelWindow.getMockImplementation();
    if (!read) throw Error("Missing channel timeline fixture");
    account.readChannelWindow.mockImplementation(async (query) =>
      query.channelId === design
        ? {
            posts: [
              {
                ...root,
                channelId: design,
                rootId: null,
                messageSource: null,
                message: "Design retained post",
              },
            ],
            older: { kind: "end" },
            newer: { kind: "end" },
            firstInaccessiblePostTime: 0,
          }
        : read(query),
    );
    const height = vi
      .spyOn(Element.prototype, "clientHeight", "get")
      .mockImplementation(function (this: Element) {
        return this.classList.contains("timeline-scroll") ? 600 : 0;
      });
    try {
      await screen.findByText(root.message);
      for (const [channel, message] of [
        ["Design", "Design retained post"],
        ["General", root.message],
      ]) {
        fireEvent.click(screen.getByRole("button", { name: "Open channels" }));
        fireEvent.click(screen.getByRole("button", { name: channel }));
        await screen.findByText(message);
      }
      if (surface === "thread") {
        fireEvent.click(
          screen.getByRole("button", { name: /Open thread, 1 reply/ }),
        );
        await screen.findByText(reply.message);
      }
      const composer = screen.getByRole("textbox", {
        name: surface === "thread" ? "Reply in thread…" : "Message #General…",
      });
      fireEvent.keyDown(document, { code: "KeyK", key: "k", ctrlKey: true });
      const picker = within(
        await screen.findByRole("dialog", { name: "Find a channel" }),
      );
      fireEvent.change(picker.getByRole("combobox"), {
        target: { value: "Design" },
      });
      const pending = deferred<boolean>();
      account.selectSidebarChannel
        .mockClear()
        .mockReturnValueOnce(pending.promise);
      fireEvent.click(await picker.findByRole("option", { name: /Design/ }));
      await waitFor(() =>
        expect(account.selectSidebarChannel).toHaveBeenCalledTimes(1),
      );
      expect(composer.isConnected).toBe(true);
      composer.focus();
      fireEvent.keyDown(composer, { key: "ArrowUp" });
      const edit = await screen.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Edit message",
      });
      fireEvent.change(edit, { target: { value: "A newer unsaved edit" } });
      await act(async () => pending.resolve(true));
      expect(screen.getByRole("textbox", { name: "Edit message" })).toBe(edit);
      expect(edit.value).toBe("A newer unsaved edit");
      expect(composer.isConnected).toBe(true);
      expect(account.editPublishedPostMessage).not.toHaveBeenCalled();
      // A new explicit choice from the already-open editor can still leave this channel.
      fireEvent.keyDown(document, { code: "KeyK", key: "k", ctrlKey: true });
      const next = within(
        await screen.findByRole("dialog", { name: "Find a channel" }),
      );
      fireEvent.change(next.getByRole("combobox"), {
        target: { value: "Design" },
      });
      fireEvent.click(await next.findByRole("option", { name: /Design/ }));
      await screen.findByRole("main", { name: "Design" });
      expect(edit.isConnected).toBe(false);
    } finally {
      height.mockRestore();
    }
  },
);

test("the update waits for an inline ArrowUp edit and protects both composers throughout installation", async () => {
  mockNativeFilePicker();
  const tearDown = [
    vi.spyOn(buildPlatform, "updatesFromGitHub", "get").mockReturnValue(true),
    vi
      .spyOn(buildPlatform, "usesMacOSOverlay", "get")
      .mockReturnValue(!buildPlatform.isAndroid),
    vi.spyOn(updateClient, "nativeUpdateMenu").mockReturnValue(() => {}),
    vi
      .spyOn(updateClient, "checkUpdate")
      .mockResolvedValue({ version: "0.1.6", downloaded: true }),
  ];
  const handoff = deferred<"installer" | "restarting">();
  const installer = vi
    .spyOn(updateClient, "installUpdate")
    .mockReturnValue(handoff.promise);
  onTestFinished(() => {
    for (const stub of tearDown) stub.mockRestore();
    installer.mockRestore();
  });
  const file = {
    id: "selected-id",
    document: { name: "notes.txt", size: "16", mimeType: "text/plain" },
    upload: {
      kind: "ready",
      id: "server-file-id",
      name: "notes.txt",
      size: "16",
    },
  } as const;
  let attached = false;
  const fileActions = {
    choose: vi.fn<DraftFileOwner["choose"]>().mockImplementation(async () => {
      attached = true;
      return [{ kind: "added", file }];
    }),
    startUpload: vi.fn<DraftFileOwner["startUpload"]>().mockResolvedValue(file),
    read: vi.fn<DraftFileOwner["read"]>().mockImplementation(async () => ({
      files: attached ? [file] : [],
      channelDenial: null,
    })),
    remove: vi.fn<DraftFileOwner["remove"]>().mockImplementation(async () => {
      attached = false;
    }),
  };
  mount(true, true, {
    directoryPermissions: [
      ...ownPostRights,
      "upload_file",
      "add_reaction",
      "remove_reaction",
    ],
    updateReady: true,
    reactions: [fixtureReaction(root.id, "heart", foreign)],
    fileActions,
  });
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing root row");
  fireEvent.click(within(row).getByRole("button", { name: /Open thread/ }));
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await pane.findByText(reply.message);
  const draft = await pane.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  draft.focus();
  fireEvent.keyDown(draft, { key: "ArrowUp" });
  const edit = await pane.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Edit message",
  });
  fireEvent.change(edit, { target: { value: "Unfinished inline edit" } });
  fireEvent.click(
    screen.getByRole("button", {
      name: buildPlatform.isAndroid ? "Install" : "Restart",
    }),
  );
  await screen.findByText("Finish editing the message");
  expect(edit.value).toBe("Unfinished inline edit");
  expect(installer).not.toHaveBeenCalled();
  const form = edit.closest("form");
  if (!form) throw Error("Missing edit form");
  fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
  const channelDraft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  const replyDraft = await pane.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  fireEvent.change(channelDraft, { target: { value: "Keep this draft" } });
  fireEvent.click(pane.getByRole("button", { name: "Attach a file" }));
  const remove = await pane.findByRole("button", { name: "Remove notes.txt" });
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("Send or remove the attachments in your drafts");
  expect(installer).not.toHaveBeenCalled();
  expect(attached).toBe(true);
  fireEvent.click(remove);
  await waitFor(() =>
    expect(pane.queryByRole("button", { name: "Remove notes.txt" })).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() =>
    expect(installer).toHaveBeenCalledExactlyOnceWith("0.1.6"),
  );
  const badge = within(row).getByRole("button", { name: /^Reaction heart,/ });
  expect(
    fireEvent.pointerDown(badge, { pointerType: "touch", isPrimary: true }),
  ).toBe(false);
  expect(fireEvent.contextMenu(badge)).toBe(false);
  expect(
    screen.queryByRole("dialog", { name: "Reaction participants" }),
  ).toBeNull();
  const shortcut = {
    key: "k",
    code: "KeyK",
    ...workspaceCommandModifier(),
  };
  fireEvent.keyDown(document, shortcut);
  expect(document.querySelector(".quick-switch-dialog[open]")).toBeNull();
  const updateAction = screen.getByRole("button", {
    name: buildPlatform.isAndroid ? "Install" : "Restart",
  });
  updateAction.focus();
  expect(fireEvent.keyDown(updateAction, { key: "Escape" })).toBe(false);
  expect(replyDraft.isConnected).toBe(true);
  if (buildPlatform.isAndroid) {
    expect(androidBack).toBeTypeOf("function");
    await act(async () => androidBack?.());
    expect(replyDraft.isConnected).toBe(true);
  }
  const user = userEvent.setup();
  channelDraft.focus();
  await user.tab();
  expect(document.activeElement).not.toBe(channelDraft);
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(channelDraft);
  expect(channelDraft.readOnly).toBe(true);
  expect(replyDraft.readOnly).toBe(true);
  fireEvent.change(channelDraft, { target: { value: "Too late" } });
  fireEvent.change(replyDraft, { target: { value: "Too late" } });
  expect(channelDraft.value).toBe("Keep this draft");
  expect(replyDraft.value).toBe("");
  await act(async () =>
    handoff.resolve(buildPlatform.isAndroid ? "installer" : "restarting"),
  );
});

test.each([
  { position: "below the feed", top: 530, height: 180, shift: 310 },
  { position: "already visible", top: 160, height: 180, shift: 0 },
  { position: "taller than the feed", top: 530, height: 500, shift: 250 },
])(
  "ArrowUp reveals an editor $position before typing and respects later scrolling",
  async ({ top, height, shift }) => {
    mount(true, true, { directoryPermissions: ownPostRights });
    const draft = await screen.findByRole("textbox", {
      name: "Message #General…",
    });
    const feed = (await screen.findByText(root.message)).closest<HTMLElement>(
      ".timeline-scroll",
    );
    if (!feed) throw Error("Missing channel timeline");
    vi.spyOn(feed, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 100, 400, 300),
    );
    vi.spyOn(
      HTMLFormElement.prototype,
      "getBoundingClientRect",
    ).mockImplementation(
      () => new DOMRect(0, top - feed.scrollTop, 400, height),
    );
    vi.spyOn(
      HTMLTextAreaElement.prototype,
      "getBoundingClientRect",
    ).mockImplementation(
      () => new DOMRect(0, top + 60 - feed.scrollTop, 400, 60),
    );
    draft.focus();
    fireEvent.keyDown(draft, { key: "ArrowUp" });
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Edit message",
    });
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(field.value.length);
    expect(feed.scrollTop).toBe(shift);
    feed.scrollTop = 40;
    fireEvent.change(field, { target: { value: "Keep reading" } });
    expect(feed.scrollTop).toBe(40);
  },
);

test.each(["channel resize", "thread sample", "live post"])(
  "opening the keyboard reveals the edit caret until a %s detects scrolling",
  async (path) => {
    const fits = watchEditSizes();
    const slot: { current: OpenEventTarget | null } = { current: null };
    const rootStyle = document.documentElement.style;
    const original = rootStyle.fontSize;
    rootStyle.fontSize = "10px";
    onTestFinished(() => {
      rootStyle.fontSize = original;
    });
    const account = mount(true, true, {
      directoryPermissions: ownPostRights,
      eventSlot: slot,
    });
    const feed = (await screen.findByText(root.message)).closest<HTMLElement>(
      ".timeline-scroll",
    );
    if (!feed?.parentElement) throw Error("Missing channel timeline");
    let height = 300;
    vi.spyOn(feed, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 100, 400, height),
    );
    const day = feed.querySelector<HTMLElement>(".timeline-day");
    if (!day) throw Error("Missing sticky date");
    vi.spyOn(day, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 100, 400, 30),
    );
    const jump = feed.parentElement.querySelector(".timeline-unread-jump");
    if (!jump) throw Error("Missing jump to latest");
    let jumpVisible = false;
    vi.spyOn(jump, "getClientRects").mockImplementation(
      () =>
        (jumpVisible
          ? [new DOMRect(320, 100 + height - 50, 44, 44)]
          : []) as unknown as DOMRectList,
    );
    vi.spyOn(
      HTMLTextAreaElement.prototype,
      "scrollHeight",
      "get",
    ).mockReturnValue(480);
    vi.spyOn(
      HTMLFormElement.prototype,
      "getBoundingClientRect",
    ).mockImplementation(() => new DOMRect(0, 180 - feed.scrollTop, 400, 200));
    vi.spyOn(
      HTMLTextAreaElement.prototype,
      "getBoundingClientRect",
    ).mockImplementation(() => new DOMRect(0, 220 - feed.scrollTop, 400, 100));
    await invokeOwnAction(root.message, "Edit");
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Edit message",
    });
    expect(document.activeElement).toBe(field);
    expect(field.scrollTop).toBe(480);
    expect(feed.scrollTop).toBe(0);
    jumpVisible = true;
    fits.get(jump)?.();
    expect(feed.scrollTop).toBe(30);
    height = 160;
    // The timeline followed the end while fitting the smaller viewport.
    setTimelineScrollTop(feed, 170);
    fireEvent.scroll(feed);
    fits.get(feed)?.();
    expect(field.getBoundingClientRect().bottom).toBe(210);
    // Android Back hides the keyboard without blurring the textarea.
    height = 300;
    fits.get(feed)?.();
    Object.defineProperty(feed, "scrollHeight", {
      configurable: true,
      value: 1000,
    });
    feed.scrollTop = 20;
    if (path !== "channel resize") fireEvent.scroll(feed);
    expect(document.activeElement).toBe(field);
    const selection = field.selectionStart;
    fireEvent.pointerDown(field, { pointerType: "touch", clientY: 240 });
    fireEvent.pointerUp(field, { pointerType: "touch", clientY: 240 });
    expect(feed.scrollTop).toBe(20);
    expect(field.selectionStart).toBe(selection);
    if (path === "channel resize") fireEvent.scroll(feed);
    height = 160;
    fits.get(feed)?.();
    expect(field.getBoundingClientRect().bottom).toBe(210);
    // The reader moved to the first line before the keyboard finished opening.
    field.setSelectionRange(0, 0);
    field.scrollTop = 0;
    vi.spyOn(HTMLSpanElement.prototype, "getClientRects").mockReturnValue([
      new DOMRect(12, 10, 90, 21),
    ] as unknown as DOMRectList);
    height = 130;
    fits.get(feed)?.();
    expect(field.getBoundingClientRect().top + 10).toBe(130);
    // End leaves the caret before a soft wrap at the same offset as the next line.
    fireEvent.keyDown(field, { key: "End" });
    field.setSelectionRange(3, 3);
    fireEvent.keyDown(field, { key: "Shift" });
    fireEvent.keyUp(field, { key: "Shift" });
    vi.mocked(HTMLSpanElement.prototype.getClientRects).mockImplementation(
      function (this: HTMLSpanElement) {
        return [
          new DOMRect(12, this.previousSibling ? 31 : 10, 90, 21),
        ] as unknown as DOMRectList;
      },
    );
    setTimelineScrollTop(feed, 110);
    height = 105;
    fits.get(feed)?.();
    expect(field.getBoundingClientRect().top + 10).toBe(130);

    fireEvent.pointerDown(field, { clientY: 140 });
    setTimelineScrollTop(feed, 110);
    height = 104;
    fits.get(feed)?.();
    expect(field.getBoundingClientRect().top + 10).toBe(130);

    // In a short timeline the date scrolls away and the jump is hidden.
    height = 80;
    jumpVisible = false;
    field.setSelectionRange(field.value.length, field.value.length);
    fits.get(feed)?.();
    expect(field.getBoundingClientRect().bottom).toBe(180);
    expect(feed.parentElement.hasAttribute("data-short-edit")).toBe(true);

    Object.defineProperty(feed, "scrollHeight", {
      configurable: true,
      value: 1000,
    });
    if (path !== "thread sample") {
      // The channel follows the end before the browser delivers the scroll event.
      let top = 920;
      Object.defineProperties(feed, {
        clientHeight: {
          configurable: true,
          get: () => Number.parseFloat(feed.style.height) || 80,
        },
        scrollTop: {
          configurable: true,
          get: () => top,
          set: (value: number) => {
            top = Math.min(value, 1000 - feed.clientHeight);
          },
        },
      });
      if (path === "live post") {
        const peer = {
          ...localRoot(),
          id: "n".repeat(26),
          userId: foreign,
          createAt: 300,
          updateAt: 300,
          message: "Arrived before scroll",
        };
        account.refreshChannelHistory.mockImplementation(async (_q, signal) => {
          account.notifyChannelHistoryChanged(
            general,
            signal,
            [{ ...peer, kind: "save" }],
            [peer.id],
          );
          return { kind: "applied" };
        });
        const target = slot.current;
        if (!target) throw Error("No channel receiver");
        account.readChannelWindow.mockResolvedValue({
          posts: [localRoot(), peer],
          older: { kind: "end" },
          newer: { kind: "end" },
          firstInaccessiblePostTime: 0,
        });
        await act(async () =>
          target.apply(
            { kind: "posts", changes: [{ ...liveRoot, postId: peer.id }] },
            target.signal,
          ),
        );
        await screen.findByText(peer.message);
        expect(feed.scrollTop).toBe(920);
      } else {
        const frame = feed.parentElement;
        fits.get(frame)?.([
          { target: frame, contentRect: new DOMRect(0, 0, 400, 78) },
        ]);
        expect(feed.scrollTop).toBe(922);
      }
    } else {
      feed.scrollTop = 42;
      expect(observeTimelineOffset(feed)).not.toBe(0);
    }
    fireEvent.scroll(feed);
    height = 78;
    fits.get(feed)?.();
    expect(feed.scrollTop).toBe(
      { "channel resize": 922, "thread sample": 42, "live post": 920 }[path],
    );
    field.blur();
    expect(feed.parentElement.hasAttribute("data-short-edit")).toBe(false);
  },
);

test("own post mutation ArrowUp respects the active input before opening the latest reply", async () => {
  const account = mount(true, true, { directoryPermissions: ownPostRights });
  const rootRow = (await screen.findByText(root.message)).closest("article");
  if (!rootRow) throw Error("Missing original channel row");
  fireEvent.click(within(rootRow).getByRole("button", { name: /Open thread/ }));
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await pane.findByText(reply.message);
  const draft = await pane.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  draft.focus();
  draft.setAttribute("aria-expanded", "true");
  fireEvent.keyDown(draft, { key: "ArrowUp" });
  expect(pane.queryByRole("textbox", { name: "Edit message" })).toBeNull();
  draft.removeAttribute("aria-expanded");
  fireEvent.change(draft, { target: { value: "Unsent reply" } });
  fireEvent.keyDown(draft, { key: "ArrowUp" });
  expect(pane.queryByRole("textbox", { name: "Edit message" })).toBeNull();
  fireEvent.change(draft, { target: { value: "" } });
  fireEvent.keyDown(draft, { key: "ArrowUp" });
  const edit = await pane.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Edit message",
  });
  expect(edit.value).toBe(reply.message);
  fireEvent.keyDown(edit, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(draft));
  expect(account.editPublishedPostMessage).not.toHaveBeenCalled();
});

test("own post mutation relays a newer external revision and ignores a late response", async () => {
  const account = mount(true, true, { directoryPermissions: ownPostRights });
  const hold =
    deferred<Awaited<ReturnType<Connection["editPublishedPostMessage"]>>>();
  account.editPublishedPostMessage.mockReturnValue(hold.promise);
  await invokeOwnAction(root.message, "Edit");
  const edit = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Edit message",
  });
  fireEvent.change(edit, { target: { value: "My submitted copy" } });
  const form = edit.closest("form");
  if (!form) throw Error("Missing inline editor");
  fireEvent.submit(form);
  const newer = {
    ...localRoot(),
    kind: "save" as const,
    message: "Newer external edit",
    editAt: 500,
    updateAt: 500,
  };
  act(() =>
    account.notifyChannelHistoryChanged(general, new AbortController().signal, [
      newer,
    ]),
  );
  expect(
    await screen.findByText(/The message was edited in another window/),
  ).toBeTruthy();
  expect(edit.value).toBe("My submitted copy");
  await act(async () =>
    hold.resolve({
      ...newer,
      message: "Late confirmation",
      updateAt: 300,
      editAt: 300,
    }),
  );
  expect(edit.value).toBe("My submitted copy");
  fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
  expect(await screen.findByText("Newer external edit")).toBeTruthy();
  expect(screen.queryByText("Late confirmation")).toBeNull();
  expect(account.editPublishedPostMessage).toHaveBeenCalledTimes(1);
});

test.each([
  ["channel", "keyboard"],
  ["thread", "keyboard"],
  ["channel", "touch"],
  ["thread", "touch"],
])(
  "own post mutation returns from Check to the %s field by %s as the pane shrinks",
  async (place, mode) => {
    const fits = watchEditSizes();
    const account = mount(true, true, { directoryPermissions: ownPostRights });
    account.editPublishedPostMessage.mockRejectedValue(
      new TypeError("response lost"),
    );
    if (place === "thread") {
      const row = (await screen.findByText(root.message)).closest("article");
      if (!row) throw Error("Missing root");
      fireEvent.click(within(row).getByRole("button", { name: /Open thread/ }));
      const pane = within(
        await screen.findByRole("complementary", { name: "Thread" }),
      );
      await invokeOwnAction(reply.message, "Edit", pane);
    } else await invokeOwnAction(root.message, "Edit");
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Edit message",
    });
    const pane = field.closest<HTMLElement>(".timeline-scroll");
    if (!pane || !field.form) throw Error("Missing edit pane");
    fireEvent.change(field, { target: { value: "Edited copy" } });
    fireEvent.submit(field.form);
    const check = await screen.findByRole("button", { name: "Check" });
    expect(document.activeElement).toBe(check);
    let height = 300;
    vi.spyOn(pane, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 100, 400, height),
    );
    vi.spyOn(field.form, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 400, 480),
    );
    vi.spyOn(field, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 260 - pane.scrollTop, 330, 60),
    );
    Object.defineProperty(field, "clientWidth", {
      configurable: true,
      value: 330,
    });
    if (mode === "keyboard")
      document.documentElement.setAttribute("data-keyboard-navigation", "");
    else fireEvent.pointerDown(field, { pointerType: "touch", clientY: 280 });
    try {
      act(() => field.focus());
      expect(document.activeElement).toBe(field);
      height = 140;
      fits.get(pane)?.();
      expect(field.getBoundingClientRect().bottom).toBe(240);
      // The pane can still fit the entire field while the field clips a moved caret.
      field.setSelectionRange(4, 4);
      Object.defineProperty(field, "scrollHeight", {
        value: 310,
        configurable: true,
      });
      field.scrollTop = 27;
      vi.spyOn(HTMLSpanElement.prototype, "getClientRects").mockReturnValue([
        new DOMRect(12, 110, 42, 18),
      ] as unknown as DOMRectList);
      // Word wrap can move the selected line even at a constant height.
      Object.defineProperty(field, "clientWidth", {
        configurable: true,
        value: 230,
      });
      fits.get(field)?.();
      expect(field.scrollTop).toBe(68);
      expect(field.selectionStart).toBe(4);
      field.scrollTop = 27;
      height = 120;
      fits.get(pane)?.();
      expect(field.scrollTop).toBe(68);
      expect(field.getBoundingClientRect().bottom).toBe(220);
      // A scrollbar drag changes neither the selection nor the outer timeline.
      fireEvent.scroll(field);
      field.setSelectionRange(3, 3);
      fireEvent.pointerDown(field, { pointerType: "mouse", clientX: 240 });
      field.scrollTop = 15;
      fireEvent.scroll(field);
      fireEvent.pointerUp(field, { pointerType: "mouse", clientX: 240 });
      height = 118;
      fits.get(pane)?.();
      expect(field.scrollTop).toBe(15);
      expect(field.getBoundingClientRect().bottom).toBe(220);
      fireEvent.pointerDown(field, { pointerType: "touch", clientY: 200 });
      // A deliberate scroll inside the textarea ends the opening correction.
      if (mode === "touch") fireEvent.touchMove(field);
      else fireEvent.wheel(field, { deltaY: -41 });
      field.scrollTop = 27;
      fireEvent.scroll(field);
      height = 115;
      fits.get(pane)?.();
      expect(field.scrollTop).toBe(27);
      expect(field.getBoundingClientRect().bottom).toBe(220);
    } finally {
      document.documentElement.removeAttribute("data-keyboard-navigation");
    }
  },
);

test("own post mutation checks a lost response once and hides published material after 403", async () => {
  const file = "f".repeat(26);
  const account = mount(true, true, {
    directoryPermissions: ownPostRights,
    contents: {
      message: root.message,
      attachments: {
        fileIds: [file],
        files: [{ id: file, name: "Private file" }],
      },
    },
  });
  account.editPublishedPostMessage.mockRejectedValue(
    new TypeError("response lost"),
  );
  account.readPostAnchor.mockRejectedValue(
    new ResponseError(new Response(null, { status: 403 })),
  );
  await invokeOwnAction(root.message, "Edit");
  const edit = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Edit message",
  });
  const form = edit.closest("form");
  if (!form) throw Error("Missing inline editor");
  fireEvent.change(edit, { target: { value: "My private unsaved text" } });
  const feed = form.closest<HTMLElement>(".timeline-scroll");
  if (!feed) throw Error("Missing timeline");
  vi.spyOn(feed, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 100, 400, 200),
  );
  vi.spyOn(form, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 100, 400, 450),
  );
  vi.spyOn(
    HTMLButtonElement.prototype,
    "getBoundingClientRect",
  ).mockImplementation(() => new DOMRect(0, 370 - feed.scrollTop, 60, 30));
  fireEvent.submit(form);
  const check = await screen.findByRole("button", { name: "Check" });
  // The button mounts before the post-layout visibility effect runs.
  await waitFor(() => {
    expect(document.activeElement).toBe(check);
    expect(feed.scrollTop).toBe(100);
  });
  fireEvent.submit(form);
  fireEvent.click(check);
  await screen.findByText(
    "Message unavailable. It was deleted or you no longer have access.",
    { selector: ".own-post-removed" },
  );
  expect(
    (
      screen.getByRole("textbox", {
        name: "Edit message",
      }) as HTMLTextAreaElement
    ).value,
  ).toBe("My private unsaved text");
  expect(screen.queryByText(root.message)).toBeNull();
  expect(screen.queryByText("Private file")).toBeNull();
  expect(screen.queryByRole("button", { name: "Message actions" })).toBeNull();
  expect(account.editPublishedPostMessage).toHaveBeenCalledTimes(1);
  expect(account.readPostAnchor).toHaveBeenCalledExactlyOnceWith(
    root.id,
    expect.any(AbortSignal),
  );
});

test.each([404, 403] as const)(
  "own post mutation holds confirmed delete proof until a %s read",
  async (status) => {
    const account = mount(true, true, { directoryPermissions: ownPostRights });
    const retry = {
      apply: vi.fn(async () => "applied" as const),
      dispose: vi.fn(async () => {}),
    };
    account.deletePublishedPost.mockRejectedValue(
      new ConfirmedPostHistoryError("sqlite", retry),
    );
    account.readPostAnchor.mockRejectedValue(
      new ResponseError(new Response(null, { status })),
    );
    await invokeOwnAction(root.message, "Delete");
    const dialog = await screen.findByRole("dialog", {
      name: "Delete message?",
    });
    expect(document.activeElement).toBe(
      within(dialog).getByRole("button", { name: "Cancel" }),
    );
    expect(within(dialog).getByText(/1 reply in the thread/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await screen.findByText("Deleted. This device didn’t update.");
    expect(screen.queryByText(root.message)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(retry.dispose).toHaveBeenCalledTimes(1));
    expect(account.readPostAnchor).toHaveBeenCalledExactlyOnceWith(
      root.id,
      expect.any(AbortSignal),
    );
    expect(retry.apply).toHaveBeenCalledTimes(status === 404 ? 1 : 0);
    expect(account.deletePublishedPost).toHaveBeenCalledTimes(1);
  },
);

test("own post mutation enforces the signed edit cutoff at the instant of saving", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1099);
  const account = mount(true, true, {
    directoryPermissions: ownPostRights,
    editWindowSeconds: "1",
  });
  await invokeOwnAction(root.message, "Edit");
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Edit message",
  });
  fireEvent.change(input, { target: { value: "Just over the limit" } });
  clock.mockReturnValue(1100);
  const form = input.closest("form");
  if (!form) throw Error("Missing inline editor");
  fireEvent.submit(form);
  expect(await screen.findByText(/The edit window has expired/)).toBeTruthy();
  expect(input.value).toBe("Just over the limit");
  expect(account.editPublishedPostMessage).not.toHaveBeenCalled();
  const row = form.closest("article");
  if (!row) throw Error("Missing post row");
  fireEvent.click(within(row).getByRole("button", { name: /Message actions/ }));
  const menu = within(
    await screen.findByRole("dialog", { name: "Message actions" }),
  );
  expect(
    menu
      .getByRole("button", { name: /Edit.*1 second/ })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  expect(
    menu.getByRole("button", { name: "Delete" }).getAttribute("aria-disabled"),
  ).toBeNull();
});

test("own post mutation rechecks once on reconnect and distinguishes the same text with a different file", async () => {
  const prior = "f".repeat(26),
    other = "o".repeat(26);
  const account = mount(true, true, {
    directoryPermissions: ownPostRights,
    contents: {
      message: root.message,
      attachments: {
        fileIds: [prior],
        files: [{ id: prior, name: "Original file" }],
      },
    },
  });
  account.editPublishedPostMessage.mockRejectedValue(
    new TypeError("response lost"),
  );
  account.readPostAnchor.mockRejectedValueOnce(
    new TypeError("temporary read failure"),
  );
  await invokeOwnAction(root.message, "Edit");
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Edit message",
  });
  const text = "Same text with different files";
  fireEvent.change(input, { target: { value: text } });
  const form = input.closest("form");
  if (!form) throw Error("Missing inline editor");
  fireEvent.submit(form);
  await within(form).findByRole("button", { name: "Check" });
  await act(async () => account.setOnline(false));
  await act(async () => account.setOnline(true));
  await within(form).findByText(/Couldn’t check the message/);
  await act(async () => account.setOnline(false));
  await act(async () => account.setOnline(true));
  expect(account.readPostAnchor).toHaveBeenCalledTimes(1);
  account.readPostAnchor.mockResolvedValue({
    postId: root.id,
    rootId: null,
    channelId: general,
    post: {
      ...localRoot(),
      updateAt: 300,
      editAt: 300,
      message: text,
      attachments: { fileIds: [other] },
    },
  });
  fireEvent.click(within(form).getByRole("button", { name: "Check" }));
  await within(form).findByText("On the server now");
  expect(input.value).toBe(text);
  expect(document.activeElement).toBe(
    within(form).getByRole("button", { name: "Save my text" }),
  );
  expect(account.readPostAnchor).toHaveBeenCalledTimes(2);
  expect(account.editPublishedPostMessage).toHaveBeenCalledTimes(1);
});

async function denyOwnEditCheck(
  account: ReturnType<typeof mount>,
  original: string,
  pane: Pick<typeof screen, "findByText" | "findByRole"> = screen,
) {
  account.editPublishedPostMessage.mockRejectedValue(
    new TypeError("response lost"),
  );
  account.readPostAnchor.mockRejectedValue(
    new ResponseError(new Response(null, { status: 403 })),
  );
  await invokeOwnAction(original, "Edit", pane);
  const field = await pane.findByRole("textbox", { name: "Edit message" });
  const form = field.closest("form");
  if (!form) throw Error("Missing inline editor");
  fireEvent.change(field, { target: { value: "My typed copy" } });
  fireEvent.submit(form);
  fireEvent.click(await within(form).findByRole("button", { name: "Check" }));
  await pane.findByText(
    "Message unavailable. It was deleted or you no longer have access.",
    { selector: ".own-post-removed" },
  );
  return pane.findByRole("button", { name: "Close" });
}

test("own post mutation restores the row after an ordinary signed history refresh proves it is available again", async () => {
  const startedBeforeDenial = performance.now();
  const account = mount(true, true, { directoryPermissions: ownPostRights });
  const cancel = await denyOwnEditCheck(account, root.message);
  fireEvent.click(cancel);
  expect(screen.queryByText(root.message)).toBeNull();
  const restored = {
    ...localRoot(),
    message: "Available after signed refresh",
    updateAt: 300,
    editAt: 300,
  };
  act(() =>
    account.notifyChannelHistoryChanged(
      general,
      new AbortController().signal,
      [{ kind: "save", ...restored }],
      [root.id],
      startedBeforeDenial,
    ),
  );
  expect(screen.queryByText(restored.message)).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await screen.findByRole("textbox", { name: "Message #Design…" });
  const signed = deferred<void>();
  const read = account.readChannelWindow.getMockImplementation();
  if (!read) throw Error("Missing normal channel reader");
  account.refreshChannelHistory.mockClear();
  account.refreshChannelHistory.mockImplementation(
    async ({ channelId }, signal) => {
      const startedAt = performance.now();
      if (channelId === general) {
        await signed.promise;
        account.readChannelWindow.mockImplementation(async (where) => {
          const page = await read(where);
          return page && where.channelId === general
            ? { ...page, posts: [restored] }
            : page;
        });
        account.notifyChannelHistoryChanged(
          general,
          signal,
          [{ kind: "save", ...restored }],
          [root.id],
          startedAt,
        );
      }
      return { kind: "applied" };
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  await waitFor(() =>
    expect(account.refreshChannelHistory).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: general, kind: "latest" }),
      expect.any(AbortSignal),
    ),
  );
  expect(screen.queryByText(root.message)).toBeNull();
  expect(screen.queryByText(restored.message)).toBeNull();
  await act(async () => signed.resolve());
  const present = await screen.findByText(restored.message);
  expect(present.closest("article")?.dataset.postId).toBe(root.id);
  expect(screen.queryByText(/Message unavailable/)).toBeNull();
  expect(account.editPublishedPostMessage).toHaveBeenCalledTimes(1);
  expect(account.readPostAnchor).toHaveBeenCalledTimes(1);
});

test("own post mutation cannot refocus a new thread from a delayed removal in the old thread", async () => {
  const account = mount(true, true, {
    directoryPermissions: ownPostRights,
    second: true,
  });
  await screen.findByText(root.message);
  fireEvent.click(screen.getByRole("button", { name: /Open thread, 1 reply/ }));
  const oldPane = await screen.findByRole("complementary", { name: "Thread" });
  const oldThread = within(oldPane);
  const cancel = await denyOwnEditCheck(account, reply.message, oldThread);
  const oldFeed = oldPane.querySelector(".thread-window");
  if (!oldFeed) throw Error("Missing old thread window");
  const frames: FrameRequestCallback[] = [];
  const holdFrame = vi
    .spyOn(window, "requestAnimationFrame")
    .mockImplementation((frame) => frames.push(frame));
  fireEvent.click(cancel);
  holdFrame.mockRestore();
  expect(frames).toHaveLength(1);

  fireEvent.click(oldThread.getByRole("button", { name: "Close thread" }));
  const nextRow = screen.getByText(secondRoot.message).closest("article");
  if (!nextRow) throw Error("Missing next thread's root");
  fireEvent.click(within(nextRow).getByRole("button", { name: /Open thread/ }));
  const nextPane = await screen.findByRole("complementary", { name: "Thread" });
  const nextInput = await within(nextPane).findByRole("textbox", {
    name: "Reply in thread…",
  });
  expect(oldFeed.isConnected).toBe(false);
  const intended = screen.getByRole("button", { name: "Design" });
  intended.focus();
  act(() => frames[0](performance.now()));
  expect(document.activeElement).toBe(intended);
  expect(document.activeElement).not.toBe(nextInput);
});

test.each([false, true])(
  "own post removal leaves user-selected focus alone before its next frame (remount %s)",
  async (remount) => {
    const account = mount(true, true, { directoryPermissions: ownPostRights });
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const pane = await screen.findByRole("complementary", { name: "Thread" });
    const before = pane.querySelector(".thread-window");
    if (!before) throw Error("Missing current thread window");
    const cancel = await denyOwnEditCheck(account, reply.message, within(pane));
    cancel.focus();
    const frames: FrameRequestCallback[] = [];
    const hold = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((frame) => frames.push(frame));
    fireEvent.click(cancel);
    hold.mockRestore();
    expect(frames).toHaveLength(1);
    if (remount) {
      account.disableThreads();
      const same = await screen.findByRole("complementary", { name: "Thread" });
      await within(same).findByRole("textbox", { name: "Reply in thread…" });
    }
    expect(before.isConnected).toBe(!remount);
    const search = screen.getByRole("button", { name: "Search" });
    search.focus();
    act(() => frames[0](performance.now()));
    expect(document.activeElement).toBe(search);
  },
);

test.each(["Edit", "Delete"] as const)(
  "own post mutation keeps %s locked during a newer signed observation",
  async (action) => {
    const account = mount(true, true, { directoryPermissions: ownPostRights });
    const edit =
      deferred<Awaited<ReturnType<Connection["editPublishedPostMessage"]>>>();
    const remove = deferred<void>();
    account.editPublishedPostMessage.mockReturnValue(edit.promise);
    account.deletePublishedPost.mockReturnValue(remove.promise);
    const opener = await invokeOwnAction(root.message, action);
    let save: () => void;
    const write =
      action === "Edit"
        ? account.editPublishedPostMessage
        : account.deletePublishedPost;
    if (action === "Edit") {
      const field = await screen.findByRole("textbox", {
        name: "Edit message",
      });
      const form = field.closest("form");
      if (!form) throw Error("Missing inline editor");
      fireEvent.change(field, { target: { value: "My pending edit" } });
      save = () => fireEvent.submit(form);
    } else {
      const dialog = within(
        await screen.findByRole("dialog", { name: "Delete message?" }),
      );
      save = () =>
        fireEvent.click(dialog.getByRole("button", { name: /Delet/ }));
    }
    save();
    expect(write).toHaveBeenCalledTimes(1);
    const observation = {
      ...localRoot(),
      kind: "save" as const,
      message: "A newer signed observation",
      editAt: 500,
      updateAt: 500,
    };
    act(() =>
      account.notifyChannelHistoryChanged(
        general,
        new AbortController().signal,
        [observation],
      ),
    );
    expect(opener.closest("article")?.isConnected).toBe(true);
    save();
    expect(write).toHaveBeenCalledTimes(1);
    if (action === "Edit") {
      await act(async () =>
        edit.resolve({
          ...observation,
          message: "My pending edit",
          editAt: 300,
          updateAt: 300,
        }),
      );
      expect(
        await screen.findByText(/The message was edited in another window/),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(await screen.findByText(observation.message)).toBeTruthy();
    } else {
      await act(async () => remove.resolve());
      expect(screen.queryByText(observation.message)).toBeNull();
    }
  },
);

test("own post mutation ArrowUp skips a row whose published content is unavailable", async () => {
  const account = mount(true, true, {
    directoryPermissions: ownPostRights,
    second: true,
  });
  fireEvent.click(await denyOwnEditCheck(account, root.message));
  const composer = await screen.findByRole("textbox", {
    name: "Message #General…",
  });
  composer.focus();
  fireEvent.keyDown(composer, { key: "ArrowUp" });
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Edit message",
  });
  expect(field.value).toBe(secondRoot.message);
});

test.skipIf(isMobile)(
  "own post mutation returns a confirmed keyboard edit to its published row",
  async () => {
    const account = mount(true, true, { directoryPermissions: ownPostRights });
    const saved = "Saved from the keyboard";
    account.editPublishedPostMessage.mockResolvedValue({
      ...localRoot(),
      kind: "save",
      message: saved,
      editAt: 300,
      updateAt: 300,
    });
    const composer = await screen.findByRole("textbox", {
      name: "Message #General…",
    });
    composer.focus();
    fireEvent.keyDown(composer, { key: "ArrowUp" });
    const field = await screen.findByRole("textbox", { name: "Edit message" });
    fireEvent.change(field, { target: { value: saved } });
    fireEvent.keyDown(field, { key: "Enter" });
    const row = (
      await screen.findByText(saved, { selector: ".published-post p" })
    ).closest("article");
    await waitFor(() => expect(document.activeElement).toBe(row));
  },
);

test("own post mutation announces an unknown root outcome once across both panes", async () => {
  const account = mount(true, true, { directoryPermissions: ownPostRights });
  account.editPublishedPostMessage.mockRejectedValue(
    new TypeError("response lost"),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await invokeOwnAction(root.message, "Edit", pane);
  const field = await pane.findByRole("textbox", { name: "Edit message" });
  const form = field.closest("form");
  if (!form) throw Error("Missing inline editor");
  fireEvent.change(field, { target: { value: "Unconfirmed root edit" } });
  fireEvent.submit(form);
  await within(form).findByRole("button", { name: "Check" });
  fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
  expect(
    screen.getAllByText("Edit unconfirmed", { selector: "[role=status]" }),
  ).toHaveLength(1);
  expect(
    pane.getByRole("button", {
      name: "Check",
      description: "Edit unconfirmed",
    }),
  ).toBeTruthy();
});

test("own post mutation keeps the pending write proof when leaving after a competing edit", async () => {
  const account = mount(true, true, { directoryPermissions: ownPostRights });
  const edit =
    deferred<Awaited<ReturnType<Connection["editPublishedPostMessage"]>>>();
  account.editPublishedPostMessage.mockReturnValue(edit.promise);
  await invokeOwnAction(root.message, "Edit");
  const field = await screen.findByRole("textbox", { name: "Edit message" });
  const form = field.closest("form");
  if (!form) throw Error("Missing inline editor");
  fireEvent.change(field, { target: { value: "Typed before leaving" } });
  fireEvent.submit(form);
  const signal = account.editPublishedPostMessage.mock.calls[0]?.[2];
  const observation = {
    ...localRoot(),
    kind: "save" as const,
    message: "Signed edit while writing",
    updateAt: 500,
    editAt: 500,
  };
  act(() =>
    account.notifyChannelHistoryChanged(general, new AbortController().signal, [
      observation,
    ]),
  );
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await screen.findByRole("textbox", { name: "Message #Design…" });
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    edit.resolve({
      ...observation,
      message: "Late acknowledgement from the retired window",
      updateAt: 300,
      editAt: 300,
    }),
  );
  expect(screen.queryByText(/Late acknowledgement/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  expect(await screen.findByText(observation.message)).toBeTruthy();
  expect(await screen.findByRole("button", { name: "Check" })).toBeTruthy();
  expect(account.editPublishedPostMessage).toHaveBeenCalledTimes(1);
});

test("channel, reply and published edit share only accepted emoji insertions", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  const account = mount(true, true, { directoryPermissions: ownPostRights });
  const standard = { kind: "standard", name: "+1_dark_skin_tone" } as const;
  const custom = {
    kind: "custom",
    id: "m".repeat(26),
    name: "fixture_party",
  } as const;
  let savedTone = "default" as "default" | "1F3FF";
  account.readSavedComposerPreferences.mockImplementation(async () => ({
    formattingBarHidden: { post: null, comment: null, edit: null },
    emojiTone: savedTone,
  }));
  account.updateEmojiTonePreference.mockImplementation(async (tone) => {
    expect(tone).toBe("1F3FF");
    savedTone = "1F3FF";
    return "confirmed";
  });
  const latest: RecentEmoji[] = [];
  account.readRecentEmoji.mockImplementation(async () => latest.slice());
  account.rememberRecentEmoji.mockImplementation(async (choice) => {
    const previous = latest.findIndex(
      (entry) => entry.kind === choice.kind && entry.name === choice.name,
    );
    if (previous >= 0) latest.splice(previous, 1);
    latest.unshift(choice);
  });
  account.searchCustomEmoji.mockImplementation(async (term) => ({
    kind: "ready",
    emoji:
      term === custom.name
        ? [
            {
              ...custom,
              creatorId: "u".repeat(26),
              createAt: 1,
              updateAt: 1,
              deleteAt: 0,
            },
          ]
        : [],
  }));
  function openPicker(input: HTMLTextAreaElement) {
    const container = input.closest<HTMLElement>(
      ".draft-box, .own-post-editor",
    );
    if (!container) throw Error("The emoji button lost its source field");
    fireEvent.click(
      within(container).getByRole("button", { name: "Insert emoji" }),
    );
    return within(screen.getByRole("dialog", { name: "Insert emoji" }));
  }
  async function pick(
    picker: ReturnType<typeof within>,
    term: string,
    name: string,
  ) {
    fireEvent.change(picker.getByRole("combobox"), { target: { value: term } });
    fireEvent.click(await picker.findByRole("gridcell", { name }));
  }
  const ordinary = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  vi.spyOn(ordinary, "getClientRects").mockReturnValue([
    new DOMRect(),
  ] as unknown as DOMRectList);
  fireEvent.change(ordinary, { target: { value: "Unsent channel draft" } });
  ordinary.setSelectionRange(0, 6);
  const channelPicker = openPicker(ordinary);
  const tone = await channelPicker.findByRole("button", {
    name: "Skin tone: default",
  });
  fireEvent.click(tone);
  fireEvent.click(channelPicker.getByRole("radio", { name: "Dark" }));
  await channelPicker.findByRole("button", { name: "Skin tone: dark" });
  expect(account.rememberRecentEmoji).not.toHaveBeenCalled();
  await pick(channelPicker, "thumbsup", standard.name);
  expect(ordinary.value).toBe("👍🏿  channel draft");
  expect(ordinary.selectionStart).toBe(5);
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const replyDraft = await pane.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  vi.spyOn(replyDraft, "getClientRects").mockReturnValue([
    new DOMRect(),
  ] as unknown as DOMRectList);
  fireEvent.change(replyDraft, { target: { value: "Unsent reply draft" } });
  replyDraft.setSelectionRange(0, 6);
  const replyPicker = openPicker(replyDraft);
  replyPicker.getByRole("button", { name: "Skin tone: dark" });
  const replyRecents = within(
    replyPicker.getByRole("rowgroup", { name: "Recent" }),
  );
  await replyRecents.findByRole("gridcell", { name: standard.name });
  await pick(replyPicker, custom.name, custom.name);
  expect(replyDraft.value).toBe(":fixture_party:  reply draft");
  expect(replyDraft.selectionEnd).toBe(":fixture_party: ".length);
  await invokeOwnAction(reply.message, "Edit", pane);
  const changed = await pane.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Edit message",
  });
  const editor = changed.closest("form");
  if (!editor) throw Error("No editor for the published reply");
  const tools = within(editor);
  vi.spyOn(changed, "getClientRects").mockReturnValue([
    new DOMRect(),
  ] as unknown as DOMRectList);
  changed.setSelectionRange(0, "Selected".length, "backward");
  fireEvent.keyDown(changed, { key: "b", ctrlKey: true });
  const marked = "**Selected** reply";
  expect(changed.value).toBe(marked);
  fireEvent.click(tools.getByRole("button", { name: "Preview" }));
  const preview = tools.getByRole("region", { name: "Message preview" });
  expect(preview.querySelector("strong")?.textContent).toBe("Selected");
  fireEvent.keyDown(preview, { key: "Escape" });
  expect(document.activeElement).toBe(changed);
  expect([
    changed.selectionStart,
    changed.selectionEnd,
    changed.selectionDirection,
  ]).toEqual([2, 10, "backward"]);
  fireEvent.click(tools.getByRole("button", { name: "Insert emoji" }));
  const picker = screen.getByRole("dialog", { name: "Insert emoji" });
  within(picker).getByRole("button", { name: "Skin tone: dark" });
  expect(account.updateEmojiTonePreference).toHaveBeenCalledOnce();
  const editRecents = within(
    within(picker).getByRole("rowgroup", { name: "Recent" }),
  );
  expect(
    editRecents.getAllByRole("gridcell").map((cell) => cell.dataset.name),
  ).toEqual([custom.name, standard.name]);
  const search = within(picker).getByRole("combobox");
  fireEvent.change(search, { target: { value: "no-such-emoji" } });
  await within(picker).findByText("No emoji found.");
  fireEvent.keyDown(search, { key: "Enter" });
  expect(picker.isConnected).toBe(true);
  expect(account.editPublishedPostMessage).not.toHaveBeenCalled();
  fireEvent.change(search, { target: { value: "clap" } });
  const option = await within(picker).findByRole("gridcell", {
    name: "clap_dark_skin_tone",
  });
  fireEvent.click(option);
  expect(changed.value).toBe("** 👏🏿 ** reply");
  expect(changed.selectionStart).toBe(8);
  await pick(openPicker(changed), "thumbsup_dark_skin_tone", standard.name);
  expect(changed.value).toBe("** 👏🏿 👍🏿 ** reply");
  expect(ordinary.value).toBe("👍🏿  channel draft");
  expect(replyDraft.value).toBe(":fixture_party:  reply draft");
  await waitFor(() =>
    expect(latest).toEqual([
      standard,
      { kind: "standard", name: "clap_dark_skin_tone" },
      custom,
    ]),
  );
  expect(account.rememberRecentEmoji.mock.calls.flat()).toEqual([
    standard,
    custom,
    { kind: "standard", name: "clap_dark_skin_tone" },
    standard,
  ]);
  expect(account.editPublishedPostMessage).not.toHaveBeenCalled();
  expect(account.submitDraft).not.toHaveBeenCalled();
});

test("closing an escalated delete after external removal keeps the post unavailable", async () => {
  const account = mount(true, true, { directoryPermissions: ownPostRights });
  await invokeOwnAction(root.message, "Edit");
  const field = await screen.findByRole("textbox", { name: "Edit message" });
  const form = field.closest("form");
  if (!form) throw Error("Missing inline editor");
  fireEvent.change(field, { target: { value: "" } });
  fireEvent.submit(form);
  const dialog = within(
    await screen.findByRole("dialog", { name: "Delete message?" }),
  );
  expect(dialog.getByRole("button", { name: "Delete" })).toBeTruthy();

  act(() =>
    account.notifyChannelHistoryChanged(general, new AbortController().signal, [
      { kind: "remove", id: root.id, channelId: general },
    ]),
  );
  await dialog.findByText("The message was deleted in another window.");
  const close = dialog.getAllByRole("button", { name: "Close" }).at(-1);
  if (!close) throw Error("Missing close button");
  expect(dialog.queryByRole("button", { name: "Delete" })).toBeNull();
  fireEvent.click(close);
  expect(screen.queryByRole("dialog", { name: "Delete message?" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Edit message" })).toBeNull();
  expect(screen.queryByText(root.message)).toBeNull();
  expect(account.editPublishedPostMessage).not.toHaveBeenCalled();
  expect(account.deletePublishedPost).not.toHaveBeenCalled();
});

test("a matching signed WebSocket edit keeps one submission in progress until its HTTP confirmation", async () => {
  const account = mount(true, true, { directoryPermissions: ownPostRights });
  const hold =
    deferred<Awaited<ReturnType<Connection["editPublishedPostMessage"]>>>();
  account.editPublishedPostMessage.mockReturnValue(hold.promise);
  await invokeOwnAction(root.message, "Edit");
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Edit message",
  });
  const form = field.closest("form");
  if (!form) throw Error("Missing inline editor");
  const saved = {
    ...localRoot(),
    kind: "save" as const,
    message: "My change arrives by WebSocket first",
    editAt: 500,
    updateAt: 500,
  };
  fireEvent.change(field, { target: { value: saved.message } });
  fireEvent.submit(form);
  const eventSource = new AbortController().signal;
  expect(eventSource).not.toBe(
    account.editPublishedPostMessage.mock.lastCall?.[2],
  );
  act(() => account.notifyChannelHistoryChanged(general, eventSource, [saved]));
  expect(form.closest("article")?.querySelector(".timeline-edited")).toBeNull();
  expect(field.readOnly).toBe(true);
  expect(
    screen.queryByText(/The message was edited in another window/),
  ).toBeNull();
  fireEvent.submit(form);
  expect(account.editPublishedPostMessage).toHaveBeenCalledTimes(1);
  await act(async () => hold.resolve(saved));
  expect(screen.queryByRole("textbox", { name: "Edit message" })).toBeNull();
  expect(await screen.findByText(saved.message)).toBeTruthy();
  expect(
    screen.queryByText(/The message was edited in another window/),
  ).toBeNull();
  expect(account.editPublishedPostMessage).toHaveBeenCalledTimes(1);
});

function presenceFixture(initial: string, enabled = true, owner = userId) {
  let serverStatus = initial;
  let deadline = 0;
  let readError = 0;
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const reads: unknown[] = [];
  const writes: {
    body: { user_id: string; status: string; dnd_end_time?: number };
    signal: AbortSignal;
    reply(status?: number): void;
  }[] = [];
  const wire = (status: string) => ({
    user_id: owner,
    status,
    manual: status !== "online",
    last_activity_at: 150,
    dnd_end_time: 0,
  });
  const observer = accountPresence(
    new Configuration({
      basePath: "https://account.example.test/mm",
      fetchApi: async (url, init) => {
        const body = JSON.parse(String(init?.body));
        if (init?.method === "POST") {
          expect(new URL(String(url)).pathname).toBe(
            "/mm/api/v4/users/status/ids",
          );
          reads.push(body);
          if (readError) return Response.json({}, { status: readError });
          return Response.json(
            serverStatus === "unknown"
              ? []
              : [
                  {
                    ...wire(
                      serverStatus === "invisible" ? "offline" : serverStatus,
                    ),
                    manual:
                      serverStatus !== "online" && serverStatus !== "offline",
                    dnd_end_time: deadline,
                  },
                ],
          );
        }
        expect(init?.method).toBe("PUT");
        expect(new URL(String(url)).pathname).toBe(
          `/mm/api/v4/users/${owner}/status`,
        );
        return new Promise((resolve) =>
          writes.push({
            body,
            signal: init?.signal as AbortSignal,
            reply: (code = 200) =>
              resolve(
                Response.json(
                  code === 200 ? wire(body.status) : { message: "denied" },
                  { status: code },
                ),
              ),
          }),
        );
      },
    }),
    owner,
  );
  const workspace = mount(true, true, {
    directProfile: channelProfile({
      id: owner,
      username: "alex",
      firstName: "Alex",
    }),
    viewer: owner,
    presence: observer,
    presenceEnabled: enabled,
  });
  return {
    reads,
    writes,
    workspace,
    replyToRead(status: string, deadlineSeconds = 0, failure = 0) {
      serverStatus = status;
      deadline = deadlineSeconds;
      readError = failure;
    },
    readStatus(value: string) {
      serverStatus = value;
      observer.setActive(false);
      observer.setActive(true);
    },
  };
}
async function openPresence(label: string) {
  const owner = await screen.findByRole("button", {
    name: "Account",
    description: label,
  });
  fireEvent.click(owner);
  const menu = within(await screen.findByRole("dialog"));
  fireEvent.click(menu.getByRole("button", { name: "Status " + label }));
  return {
    owner,
    choices: within(await screen.findByRole("dialog", { name: "Status" })),
  };
}
test("choosing own presence with the keyboard keeps the channel draft and returns focus only after a successful save", async () => {
  const fixture = presenceFixture("online");
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  fireEvent.change(draft, { target: { value: "Draft before menu" } });
  const { owner, choices } = await openPresence("Online");
  expect(
    choices
      .getByRole("button", { name: "Online", current: true })
      .querySelector('.presence-mark[data-presence="online"]'),
  ).toBeTruthy();
  expect(
    choices.getByRole("button", {
      name: "Invisible",
      description: "Appear offline to others",
    }),
  ).toBeTruthy();
  expect(
    choices.getByRole("button", {
      name: "Do not disturb",
      description: "Pause notifications",
    }),
  ).toBeTruthy();
  const away = choices.getByRole("button", { name: "Away" });
  away.focus();
  await userEvent.setup().keyboard("{Enter}");
  await waitFor(() => expect(fixture.writes).toHaveLength(1));
  expect(fixture.reads).toEqual([[userId]]);
  expect(fixture.writes[0].body).toEqual({ user_id: userId, status: "away" });
  expect(owner.dataset.tooltip).toContain("Online");
  expect(choices.getByRole("status").textContent).toContain("Updating");
  fireEvent.click(away);
  expect(fixture.writes).toHaveLength(1);
  await act(async () => fixture.writes[0].reply(403));
  expect(await choices.findByRole("alert")).toBeTruthy();
  expect(owner.dataset.tooltip).toContain("Online");
  fireEvent.click(away);
  await waitFor(() => expect(fixture.writes).toHaveLength(2));
  await act(async () => fixture.writes[1].reply());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Account", description: "Away" }),
  ).toBe(owner);
  expect(document.activeElement).toBe(owner);
  expect(screen.getByRole("textbox", { name: "Message #General…" })).toBe(
    draft,
  );
  expect(draft.value).toBe("Draft before menu");
});
test.each([30, 60, 120, -1, 0])(
  "DND duration %i is sent in Unix seconds only after explicit application",
  async (minutes) => {
    const { writes } = presenceFixture("away");
    const { choices } = await openPresence("Away");
    fireEvent.click(choices.getByRole("button", { name: "Do not disturb" }));
    const form = within(
      await screen.findByRole("dialog", { name: "Do not disturb" }),
    );
    expect(document.activeElement).toBe(
      form.getByRole("button", { name: "1 hour" }),
    );
    const label = [
      "30 minutes",
      "1 hour",
      "2 hours",
      "Until tomorrow",
      "Until I turn it off",
    ][[30, 60, 120, -1, 0].indexOf(minutes)];
    expect(writes).toHaveLength(0);
    const earliest = Math.floor(Date.now() / 1000);
    fireEvent.click(form.getByRole("button", { name: label }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].body.status).toBe("dnd");
    const seconds = writes[0].body.dnd_end_time;
    if (minutes === 0) expect(seconds).toBe(0);
    else if (minutes === -1) {
      const morning = new Date(earliest * 1000);
      morning.setDate(morning.getDate() + 1);
      morning.setHours(9, 0, 0, 0);
      expect(seconds).toBe(morning.getTime() / 1000);
    } else {
      expect(seconds).toBeGreaterThanOrEqual(earliest + minutes * 60);
      expect(seconds).toBeLessThanOrEqual(
        Math.floor(Date.now() / 1000) + minutes * 60,
      );
    }
    await act(async () => writes[0].reply());
    expect(
      screen.getByRole("button", {
        name: "Account",
        description: "Do not disturb",
      }),
    ).toBeTruthy();
  },
);
test("cancelling the duration and status dialogs restores each invoking control", async () => {
  const { writes } = presenceFixture("away");
  const { choices } = await openPresence("Away");
  expect(document.activeElement).toBe(
    choices.getByRole("button", { name: "Away" }),
  );
  fireEvent.click(choices.getByRole("button", { name: "Do not disturb" }));
  const form = await screen.findByRole("dialog", { name: "Do not disturb" });
  const duration = within(form).getByRole("button", { name: "1 hour" });
  fireEvent.keyDown(duration, { key: "End" });
  expect(document.activeElement).toBe(
    within(form).getByRole("button", { name: "Until I turn it off" }),
  );
  const cancel = () => new Event("cancel", { cancelable: true });
  fireEvent(form, cancel());
  expect(document.activeElement).toBe(
    choices.getByRole("button", { name: "Do not disturb" }),
  );
  fireEvent(await screen.findByRole("dialog", { name: "Status" }), cancel());
  const account = within(await screen.findByRole("dialog"));
  expect(document.activeElement).toBe(
    account.getByRole("button", { name: "Status Away" }),
  );
  expect(writes).toHaveLength(0);
});

test("reconnecting in the duration menu requires explicitly choosing a duration", async () => {
  const { writes, workspace } = presenceFixture("away");
  const { choices } = await openPresence("Away");
  fireEvent.click(choices.getByRole("button", { name: "Do not disturb" }));
  const form = within(
    await screen.findByRole("dialog", { name: "Do not disturb" }),
  );
  const apply = form.getByRole("button", { name: "2 hours" });
  apply.focus();
  workspace.setOnline(false);
  expect(apply.getAttribute("aria-disabled")).toBe("true");
  expect(form.getByRole("status").textContent).toMatch(/You’re offline/u);
  fireEvent.click(apply);
  expect(writes).toHaveLength(0);
  workspace.setOnline(true);
  await waitFor(() => expect(apply.hasAttribute("aria-disabled")).toBe(false));
  expect(writes).toHaveLength(0);
  fireEvent.click(apply);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].body.status).toBe("dnd");
  await act(async () => writes[0].reply());
});

test("leaving Out of Office explicitly confirms the automatic reply change, and going offline aborts a pending request", async () => {
  const { writes, workspace } = presenceFixture("ooo");
  const { owner, choices } = await openPresence("Out of office");
  fireEvent.click(choices.getByRole("button", { name: "Invisible" }));
  let consent = within(
    await screen.findByRole("dialog", { name: "Turn off automatic replies?" }),
  );
  expect(consent.getByText(/Your status is Out of office/u)).toBeTruthy();
  expect(document.activeElement).toBe(
    consent.getByRole("button", { name: "Keep Out of Office" }),
  );
  fireEvent.click(consent.getByRole("button", { name: "Keep Out of Office" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(owner);
  expect(writes).toHaveLength(0);
  const reopened = await openPresence("Out of office");
  fireEvent.click(reopened.choices.getByRole("button", { name: "Invisible" }));
  consent = within(
    await screen.findByRole("dialog", { name: "Turn off automatic replies?" }),
  );
  const confirm = consent.getByRole("button", {
    name: "Change to “Invisible”",
  });
  fireEvent.click(confirm);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(document.activeElement).toBe(confirm);
  expect(
    consent.getByRole<HTMLButtonElement>("button", { name: "Back" }).disabled,
  ).toBe(true);
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(writes[0].body).toEqual({ user_id: userId, status: "offline" });
  workspace.setOnline(false);
  expect(writes[0].signal.aborted).toBe(true);
  await act(async () => writes[0].reply());
  expect(owner.hasAttribute("aria-describedby")).toBe(false);
  expect(screen.queryByText("Updating status…")).toBeNull();
  expect(consent.getByText(/You’re offline/u)).toBeTruthy();
});
test("a disabled server does not expose presence actions or fetch its user's status", async () => {
  const { reads, writes } = presenceFixture("online", false);
  fireEvent.click(await screen.findByRole("button", { name: "Account" }));
  const menu = within(await screen.findByRole("dialog"));
  expect(menu.queryByRole("button", { name: /Presence|Online/ })).toBeNull();
  expect(reads).toHaveLength(0);
  expect(writes).toHaveLength(0);
});

test("switching account windows cancels the request and keeps a late acknowledgement out of the new header", async () => {
  const previous = presenceFixture("online");
  const { choices } = await openPresence("Online");
  fireEvent.click(choices.getByRole("button", { name: "Away" }));
  await waitFor(() => expect(previous.writes).toHaveLength(1));
  previous.workspace.replaceRid(2);
  expect(previous.writes[0].signal.aborted).toBe(true);
  cleanup();
  const next = presenceFixture("dnd", true, "z".repeat(26));
  await screen.findByRole("button", {
    name: "Account",
    description: "Do not disturb",
  });
  await act(async () => previous.writes[0].reply());
  expect(
    screen.getByRole("button", {
      name: "Account",
      description: "Do not disturb",
    }),
  ).toBeTruthy();
  expect(next.writes).toHaveLength(0);
  expect(next.reads).toEqual([["z".repeat(26)]]);
});

test("an offline user and an unavailable status keep their distinct account actions", async () => {
  const offline = presenceFixture("offline");
  const { choices } = await openPresence("Offline");
  expect(
    choices
      .getByRole("button", { name: "Invisible" })
      .hasAttribute("aria-current"),
  ).toBe(false);
  expect(offline.writes).toHaveLength(0);

  cleanup();
  const unknown = presenceFixture("unknown");
  const account = await screen.findByRole("button", { name: "Account" });
  fireEvent.click(account);
  const menu = within(await screen.findByRole("dialog"));
  fireEvent.click(menu.getByRole("button", { name: /^Status/ }));
  expect(
    screen
      .getByRole("button", { name: "Online" })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  expect(unknown.writes).toHaveLength(0);
});

test("the status menu stays usable for an unrepresentable DND deadline", async () => {
  const fixture = presenceFixture("away");
  const { choices } = await openPresence("Away");
  fixture.replyToRead("dnd", Number.MAX_SAFE_INTEGER);
  await act(async () => fixture.readStatus("dnd"));
  expect(
    choices.getByRole("button", {
      name: "Do not disturb",
      current: true,
      description: "Pause notifications",
    }),
  ).toBeTruthy();
  fireEvent.click(choices.getByRole("button", { name: "Online" }));
  await waitFor(() => expect(fixture.writes).toHaveLength(1));
  await act(async () => fixture.writes[0].reply());
});
test("Out of Office is marked as current in the Status menu", async () => {
  presenceFixture("ooo");
  const { choices } = await openPresence("Out of office");
  const row = choices
    .getByText("Automatic replies are on")
    .closest("[aria-current=true]");
  expect(row?.textContent).toContain("Out of office");
  expect(choices.queryByRole("button", { name: "Out of office" })).toBeNull();
});
test("a remote presence change updates the default focus but respects the row the user reached", async () => {
  const fixture = presenceFixture("away");
  const { choices } = await openPresence("Away");
  const online = choices.getByRole("button", { name: "Online" });
  const invisible = choices.getByRole("button", { name: "Invisible" });
  await act(async () => fixture.readStatus("online"));
  expect(online.getAttribute("aria-current")).toBe("true");
  expect(document.activeElement).toBe(online);
  await userEvent.setup().keyboard("{End}");
  expect(document.activeElement).toBe(invisible);
  await act(async () => fixture.readStatus("dnd"));
  expect(
    choices
      .getByRole("button", { name: "Do not disturb" })
      .getAttribute("aria-current"),
  ).toBe("true");
  expect(document.activeElement).toBe(invisible);
  await act(async () => fixture.readStatus("invisible"));
  expect(invisible.getAttribute("aria-current")).toBe("true");
  expect(fixture.writes).toHaveLength(0);
});

test("returning to the initial presence row keeps that keyboard choice across a remote update", async () => {
  const fixture = presenceFixture("away");
  const { choices } = await openPresence("Away");
  const keyboard = userEvent.setup();
  await keyboard.keyboard("{End}{ArrowUp}{ArrowUp}");
  const away = choices.getByRole("button", { name: "Away" });
  expect(document.activeElement).toBe(away);
  await act(async () => fixture.readStatus("online"));
  expect(
    choices.getByRole("button", { name: "Online", current: true }),
  ).toBeTruthy();
  await keyboard.keyboard("{Enter}");
  await waitFor(() => expect(fixture.writes).toHaveLength(1));
  expect(fixture.writes[0].body).toEqual({ user_id: userId, status: "away" });
  await act(async () => fixture.writes[0].reply());
});

test("the open presence menu disables selection on a missing row and returns focus to the account heading", async () => {
  const fixture = presenceFixture("away");
  const { owner, choices } = await openPresence("Away");
  await act(async () => fixture.readStatus("unknown"));
  const away = choices.getByRole("button", { name: "Away" });
  expect(away.getAttribute("aria-disabled")).toBe("true");
  expect(choices.getByRole("status").textContent).toContain("unavailable");
  fireEvent.click(away);
  fireEvent.click(choices.getByRole("button", { name: "Back" }));
  const account = within(await screen.findByRole("dialog"));
  expect(document.activeElement).toBe(
    account.getByRole("button", { name: /^Status/ }),
  );
  expect(document.activeElement).not.toBe(owner);
  expect(fixture.writes).toHaveLength(0);
});

test("a suspended presence menu aborts its write, disables choices, and waits for fresh confirmation on return", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get");
  visibility.mockReturnValue("visible");
  try {
    const fixture = presenceFixture("online");
    const { owner, choices } = await openPresence("Online");
    const away = choices.getByRole("button", { name: "Away" });
    fireEvent.click(away);
    await waitFor(() => expect(fixture.writes).toHaveLength(1));
    visibility.mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    expect(away.getAttribute("aria-disabled")).toBe("true");
    expect(fixture.writes[0].signal.aborted).toBe(true);
    fireEvent.click(away);
    await act(async () => fixture.writes[0].reply());
    expect(fixture.writes).toHaveLength(1);
    expect(owner.getAttribute("aria-describedby")).toBeNull();
    visibility.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(away.hasAttribute("aria-disabled")).toBe(false));
    expect(owner.dataset.tooltip).toContain("Online");
    expect(fixture.reads).toEqual([[userId], [userId]]);
  } finally {
    visibility.mockRestore();
  }
});

test("going back keeps the chosen duration, and keeping Out of Office closes the DND flow", async () => {
  const { writes } = presenceFixture("ooo");
  const { choices, owner } = await openPresence("Out of office");
  const dnd = choices.getByRole("button", { name: "Do not disturb" });
  fireEvent.click(dnd);
  fireEvent.click(screen.getByRole("button", { name: "2 hours" }));
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  const apply = screen.getByRole("button", { name: "2 hours" });
  expect(document.activeElement).toBe(apply);
  fireEvent.click(apply);
  fireEvent.click(screen.getByRole("button", { name: "Keep Out of Office" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(owner);
  expect(writes).toHaveLength(0);
});

test.each(["applied", "previous", "unknown"])(
  "checking an unknown Out of Office reply reads the owner once (%s)",
  async (outcome) => {
    const fixture = presenceFixture("ooo");
    const { owner, choices } = await openPresence("Out of office");
    fireEvent.click(choices.getByRole("button", { name: "Online" }));
    const confirm = within(
      await screen.findByRole("dialog", {
        name: "Turn off automatic replies?",
      }),
    );
    fireEvent.click(
      confirm.getByRole("button", { name: "Change to “Online”" }),
    );
    await waitFor(() => expect(fixture.writes).toHaveLength(1));
    await act(async () => fixture.writes[0].reply(503));
    expect(confirm.getByRole("alert").textContent).toContain("unclear");
    fixture.replyToRead(
      outcome === "applied" ? "online" : "ooo",
      0,
      outcome === "unknown" ? 503 : 0,
    );
    fireEvent.click(confirm.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(fixture.reads).toEqual([[userId], [userId]]));
    expect(fixture.writes).toHaveLength(1);
    if (outcome === "applied") {
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(owner.dataset.tooltip).toContain("Online");
      expect(document.activeElement).toBe(owner);
      expect(
        screen.getByText("Status is “Online”. Automatic replies turned off."),
      ).toBeTruthy();
    } else if (outcome === "previous") {
      await confirm.findByText("Status did not change.");
      expect(document.activeElement).toBe(
        confirm.getByRole("button", { name: "Change to “Online”" }),
      );
      expect(owner.dataset.tooltip).toContain("Out of office");
    } else {
      await waitFor(() =>
        expect(confirm.getByRole("alert").textContent).toContain("unclear"),
      );
      expect(document.activeElement).toBe(
        confirm.getByRole("button", { name: "Check" }),
      );
    }
  },
);

test("a confirmed refusal lets the owner explicitly retry, while a new observed status does not claim a source", async () => {
  const fixture = presenceFixture("ooo");
  const { choices } = await openPresence("Out of office");
  fireEvent.click(choices.getByRole("button", { name: "Online" }));
  const action = screen.getByRole("button", { name: "Change to “Online”" });
  fireEvent.click(action);
  await waitFor(() => expect(fixture.writes).toHaveLength(1));
  await act(async () => fixture.writes[0].reply(403));
  expect(screen.getByRole("alert").textContent).toContain("server refused");
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Retry: change to “Online”" }),
  );
  await act(async () => fixture.readStatus("away"));
  const changed = within(
    await screen.findByRole("dialog", { name: "Status already changed" }),
  );
  expect(
    changed.getByText("Current status is “Away”. Automatic replies are off."),
  ).toBeTruthy();
  expect(document.activeElement).toBe(
    within(changed.getByRole("contentinfo")).getByRole("button", {
      name: "Close",
    }),
  );
  expect(fixture.writes).toHaveLength(1);
  await act(async () => fixture.readStatus("online"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(
    screen.getByText("Status is “Online”. Automatic replies turned off."),
  ).toBeTruthy();
  expect(fixture.writes).toHaveLength(1);
});

test.each([true, false])(
  "the readback distinguishes DND requests with a matching minute (%s)",
  async (matches) => {
    const fixture = presenceFixture("ooo");
    const { choices } = await openPresence("Out of office");
    fireEvent.click(choices.getByRole("button", { name: "Do not disturb" }));
    fireEvent.click(screen.getByRole("button", { name: "1 hour" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Turn on “Do not disturb”" }),
    );
    await waitFor(() => expect(fixture.writes).toHaveLength(1));
    const requested = fixture.writes[0].body.dnd_end_time;
    const rounded = Math.floor(Number(requested) / 60) * 60;
    await act(async () => fixture.writes[0].reply(503));
    fixture.replyToRead("dnd", rounded + (matches ? 0 : 60));
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(fixture.reads).toHaveLength(2));
    if (matches)
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    else
      expect(
        await screen.findByRole("dialog", { name: "Status already changed" }),
      ).toBeTruthy();
    expect(fixture.writes).toHaveLength(1);
  },
);

test("changing the signed connection cancels a locked Out of Office write without announcing it", async () => {
  const fixture = presenceFixture("ooo");
  const { choices } = await openPresence("Out of office");
  fireEvent.click(choices.getByRole("button", { name: "Online" }));
  fireEvent.click(screen.getByRole("button", { name: "Change to “Online”" }));
  await waitFor(() => expect(fixture.writes).toHaveLength(1));
  fixture.workspace.replaceRid(2);
  expect(fixture.writes[0].signal.aborted).toBe(true);
  await act(async () => fixture.writes[0].reply());
  expect(
    screen.queryByText("Status is “Online”. Automatic replies turned off."),
  ).toBeNull();
  expect(
    await screen.findByRole("button", {
      name: "Account",
      description: "Out of office",
    }),
  ).toBeTruthy();
});

test("closing a pending DND returns to the account button while a refusal permits retry in the same form", async () => {
  const fixture = presenceFixture("away");
  const { owner, choices } = await openPresence("Away");
  fireEvent.click(choices.getByRole("button", { name: "Do not disturb" }));
  const form = within(
    await screen.findByRole("dialog", { name: "Do not disturb" }),
  );
  const enable = form.getByRole("button", { name: "1 hour" });
  fireEvent.click(enable);
  await waitFor(() => expect(fixture.writes).toHaveLength(1));
  expect(enable.getAttribute("aria-disabled")).toBe("true");
  await act(async () => fixture.writes[0].reply(403));
  expect(form.getByRole("alert")).toBeTruthy();
  expect(owner.dataset.tooltip).toContain("Away");
  fireEvent.click(enable);
  await waitFor(() => expect(fixture.writes).toHaveLength(2));
  fireEvent.click(form.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(owner);
  expect(fixture.writes[1].signal.aborted).toBe(true);
  await act(async () => fixture.writes[1].reply());
  expect(owner.dataset.tooltip).toContain("Away");
});

test.each([
  { own: true, refused: false },
  { own: false, refused: false },
  { own: true, refused: true },
  { own: false, refused: true },
])(
  "a badge changes before network; other participants survive (own=$own refused=$refused)",
  async ({ own, refused }) => {
    const mine = fixtureReaction(root.id, "eyes");
    const peer = fixtureReaction(root.id, "eyes", foreign);
    const visitor = fixtureReaction(root.id, "eyes", "d".repeat(26));
    const other = fixtureReaction(root.id, "+1", foreign);
    const start = own ? [peer, mine, other] : [peer, other];
    const live = [...start, visitor];
    const settled = own ? [peer, visitor, other] : [peer, visitor, mine, other];
    const account = mount(true, true, {
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: start,
    });
    const lookup = deferred<Reaction[]>();
    const add = deferred<Reaction>();
    const remove = deferred<void>();
    const reconciled = deferred<void>();
    account.readPostReactions.mockReturnValue(lookup.promise);
    account.addOwnReaction.mockReturnValue(add.promise);
    account.removeOwnReaction.mockReturnValue(remove.promise);
    account.refreshAcknowledgedPostReactions.mockImplementation((_, done) => {
      void reconciled.promise.then(() => done?.(true));
    });
    const row = (await screen.findByText(root.message)).closest("article");
    if (!row) throw Error("Missing channel row");
    const viewed = within(row);
    const eyes = () => viewed.getByRole("button", { name: /^Reaction eyes,/ });
    const thumbs = viewed.getByRole("button", { name: /^Reaction \+1,/ });
    const state = (count: number, pressed: boolean, busy: boolean) => {
      expect(eyes().getAttribute("aria-label")).toMatch(
        new RegExp(`^Reaction eyes, ${count}\\b`),
      );
      expect(eyes().getAttribute("aria-pressed")).toBe(String(pressed));
      expect(eyes().getAttribute("aria-busy")).toBe(busy ? "true" : null);
      expect(eyes().getAttribute("aria-disabled")).toBe(busy ? "true" : null);
      expect(thumbs.getAttribute("aria-busy")).toBeNull();
      expect(thumbs.getAttribute("aria-disabled")).toBeNull();
    };
    state(1 + Number(own), own, false);
    fireEvent.click(eyes());
    state(1 + Number(!own), !own, true);
    await waitFor(() =>
      expect(account.readPostReactions).toHaveBeenCalledOnce(),
    );
    await act(async () => lookup.resolve(start));
    const selectedWrite = own
      ? account.removeOwnReaction
      : account.addOwnReaction;
    await waitFor(() => expect(selectedWrite).toHaveBeenCalledOnce());
    fireEvent.click(eyes());
    expect(selectedWrite).toHaveBeenCalledOnce();

    await act(async () => account.publishReaction(root.id, live));
    state(2 + Number(!own), !own, true);
    if (refused) {
      const error = new ResponseError(
        Response.json(
          { id: "api.context.permissions.app_error", status_code: 403 },
          { status: 403 },
        ),
      );
      await act(async () => (own ? remove : add).reject(error));
      await waitFor(() => state(2 + Number(own), own, false));
      expect(account.refreshAcknowledgedPostReactions).not.toHaveBeenCalled();
      expect(account.rememberRecentEmoji).not.toHaveBeenCalled();
    } else {
      await act(async () => (own ? remove.resolve() : add.resolve(mine)));
      expect(
        account.refreshAcknowledgedPostReactions,
      ).toHaveBeenCalledExactlyOnceWith(
        { channelId: general, postId: root.id },
        expect.any(Function),
      );
      state(2 + Number(!own), !own, false);
      await act(async () => {
        account.publishReaction(root.id, settled);
        reconciled.resolve();
      });
      await waitFor(() => state(2 + Number(!own), !own, false));
    }
  },
);

test("a stale shown owned badge keeps explicit remove intent and makes no opposite write", async () => {
  const mine = fixtureReaction(root.id, "eyes");
  const peer = fixtureReaction(root.id, "eyes", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer, mine],
  });
  account.readPostReactions.mockResolvedValue([peer]);
  account.addOwnReaction.mockResolvedValue(mine);
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing channel row");
  const badge = within(row).getByRole("button", { name: /^Reaction eyes, 2/ });
  expect(badge.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(badge);
  await screen.findByText("Your reaction is no longer on the message.");
  expect(account.readPostReactions).toHaveBeenCalledOnce();
  expect(account.addOwnReaction).not.toHaveBeenCalled();
  expect(account.removeOwnReaction).not.toHaveBeenCalled();
});

test("a websocket-driven committed projection may win before REST, but a lost POST cannot credit recents", async () => {
  const mine = fixtureReaction(root.id, "eyes");
  const peer = fixtureReaction(root.id, "eyes", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer],
  });
  account.readPostReactions.mockResolvedValue([peer]);
  let lose!: () => void;
  account.addOwnReaction.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        lose = () => reject(new TypeError("lost POST delivery"));
      }),
  );
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing channel row");
  const viewport = row.closest(".timeline-scroll");
  if (!viewport) throw Error("Missing channel viewport");
  Object.defineProperty(viewport, "clientHeight", { value: 480 });
  const shown = within(row);
  fireEvent.click(shown.getByRole("button", { name: /^Reaction eyes, 1/ }));
  await waitFor(() => expect(account.addOwnReaction).toHaveBeenCalledOnce());
  await act(async () => account.publishReaction(root.id, [peer, mine]));
  const updated = await shown.findByRole("button", {
    name: /^Reaction eyes, 2/,
  });
  expect(updated.getAttribute("aria-pressed")).toBe("true");
  expect(updated.getAttribute("aria-busy")).toBe("true");
  await act(async () => lose());
  expect((await shown.findByRole("button", { name: "Check" })).tagName).toBe(
    "BUTTON",
  );
  expect(updated.getAttribute("aria-pressed")).toBe("true");
  expect(account.rememberRecentEmoji).not.toHaveBeenCalled();
  expect(account.refreshAcknowledgedPostReactions).not.toHaveBeenCalled();
});

test("an existing second badge queues a fresh preflight until the first REST acknowledgement", async () => {
  const mine = fixtureReaction(root.id, "eyes");
  const peer = fixtureReaction(root.id, "eyes", foreign);
  const other = fixtureReaction(root.id, "+1", foreign);
  const addMe = fixtureReaction(root.id, "+1");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer, mine, other],
  });
  const write = deferred<void>();
  const reconciled = deferred<void>();
  const added = deferred<Reaction>();
  account.readPostReactions
    .mockResolvedValueOnce([peer, mine, other])
    .mockResolvedValueOnce([peer, other]);
  account.removeOwnReaction.mockReturnValue(write.promise);
  account.addOwnReaction.mockReturnValue(added.promise);
  account.refreshAcknowledgedPostReactions
    .mockImplementationOnce((_, done) => {
      void reconciled.promise.then(() => done?.(true));
    })
    .mockImplementationOnce((_, done) => {
      account.publishReaction(root.id, [peer, other, addMe]);
      done?.(true);
    });
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing channel row");
  const view = within(row);
  const eyes = view.getByRole("button", { name: /^Reaction eyes, 2\b/ });
  const thumbs = view.getByRole("button", { name: /^Reaction \+1, 1\b/ });
  fireEvent.click(eyes);
  fireEvent.click(thumbs);
  fireEvent.click(thumbs);
  expect(eyes.getAttribute("aria-pressed")).toBe("false");
  expect(thumbs.getAttribute("aria-pressed")).toBe("true");
  expect(thumbs.getAttribute("aria-busy")).toBe("true");
  expect(thumbs.getAttribute("aria-label")).toMatch(/^Reaction \+1, 2\b/);
  await waitFor(() => expect(account.removeOwnReaction).toHaveBeenCalledOnce());
  expect(account.readPostReactions).toHaveBeenCalledOnce();
  expect(account.addOwnReaction).not.toHaveBeenCalled();

  await act(async () => write.resolve());
  await waitFor(() => expect(account.addOwnReaction).toHaveBeenCalledOnce());
  expect(eyes.getAttribute("aria-busy")).toBeNull();
  await act(async () => {
    account.publishReaction(root.id, [peer, other]);
    reconciled.resolve();
  });
  await act(async () => added.resolve(addMe));
  await waitFor(() => expect(thumbs.getAttribute("aria-busy")).toBeNull());
  expect(account.readPostReactions).toHaveBeenCalledTimes(2);
  expect(account.addOwnReaction).toHaveBeenCalledExactlyOnceWith(
    root.id,
    "+1",
    expect.any(AbortSignal),
  );
  expect(account.removeOwnReaction).toHaveBeenCalledExactlyOnceWith(
    root.id,
    "eyes",
    expect.any(AbortSignal),
  );
  expect(thumbs.getAttribute("aria-label")).toMatch(/^Reaction \+1, 2\b/);
  expect(eyes.getAttribute("aria-label")).toMatch(/^Reaction eyes, 1\b/);
});

test("a lost first badge write pauses a queued name until an explicit read succeeds", async () => {
  const peer = fixtureReaction(root.id, "eyes", foreign);
  const other = fixtureReaction(root.id, "+1", foreign);
  const mine = fixtureReaction(root.id, "eyes");
  const addMe = fixtureReaction(root.id, "+1");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer, mine, other],
  });
  const write = deferred<void>();
  account.removeOwnReaction.mockReturnValue(write.promise);
  account.readPostReactions
    .mockResolvedValueOnce([peer, mine, other])
    .mockResolvedValueOnce([peer, other]);
  account.addOwnReaction.mockResolvedValue(addMe);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) => {
    account.publishReaction(root.id, [peer, other, addMe]);
    done?.(true);
  });
  account.verifySelectedPostReactions
    .mockRejectedValueOnce(new TypeError("lost check"))
    .mockImplementationOnce(async () => {
      account.publishReaction(root.id, [peer, other]);
      return [peer, other];
    });
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing channel row");
  const view = within(row);
  fireEvent.click(view.getByRole("button", { name: /^Reaction eyes, 2\b/ }));
  fireEvent.click(view.getByRole("button", { name: /^Reaction \+1, 1\b/ }));
  await waitFor(() => expect(account.removeOwnReaction).toHaveBeenCalledOnce());
  await act(async () => write.reject(new TypeError("lost response")));
  const check = await view.findByRole("button", { name: "Check" });
  expect(
    view
      .getByRole("button", { name: /^Reaction eyes, 2\b/ })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(
    view
      .getByRole("button", { name: /^Reaction \+1, 2\b/ })
      .getAttribute("aria-busy"),
  ).toBe("true");
  expect(account.readPostReactions).toHaveBeenCalledOnce();
  expect(account.addOwnReaction).not.toHaveBeenCalled();

  fireEvent.click(check);
  await view.findByText("Couldn’t check. The reaction is still unconfirmed.");
  expect(account.addOwnReaction).not.toHaveBeenCalled();
  fireEvent.click(check);
  await waitFor(() => expect(account.addOwnReaction).toHaveBeenCalledOnce());
  expect(account.removeOwnReaction).toHaveBeenCalledOnce();
  expect(account.verifySelectedPostReactions).toHaveBeenCalledTimes(2);
  await waitFor(() =>
    expect(account.rememberRecentEmoji).toHaveBeenCalledExactlyOnceWith({
      kind: "standard",
      name: "+1",
    }),
  );
});

test("a confirmed badge write survives a failed exact read until a later durable publication", async () => {
  const peer = fixtureReaction(root.id, "eyes", foreign);
  const own = fixtureReaction(root.id, "eyes");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer],
  });
  account.readPostReactions.mockResolvedValue([peer]);
  account.addOwnReaction.mockResolvedValue(own);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  fireEvent.click(shown.getByRole("button", { name: /^Reaction eyes, 1\b/ }));
  await waitFor(() =>
    expect(account.refreshAcknowledgedPostReactions).toHaveBeenCalledOnce(),
  );
  const saved = await shown.findByRole("button", {
    name: /^Reaction eyes, 2\b/,
  });
  expect(saved.getAttribute("aria-busy")).toBeNull();
  expect(saved.getAttribute("aria-pressed")).toBe("true");
  expect(saved.getAttribute("aria-disabled")).toBeNull();
  await shown.findByText("Reaction saved, but the list didn’t refresh.");
  expect(account.verifySelectedPostReactions).not.toHaveBeenCalled();
  expect(account.addOwnReaction).toHaveBeenCalledOnce();
  expect(account.rememberRecentEmoji).toHaveBeenCalledOnce();

  // Another client can remove the own row after this ACK. A newly committed
  // authoritative projection takes over instead of composing a stale intent.
  await act(async () => account.publishReaction(root.id, [peer]));
  await waitFor(() => expect(saved.getAttribute("aria-pressed")).toBe("false"));
  expect(saved.getAttribute("aria-label")).toMatch(/^Reaction eyes, 1\b/);
  expect(account.addOwnReaction).toHaveBeenCalledOnce();
  expect(account.verifySelectedPostReactions).not.toHaveBeenCalled();
});

test("a lost badge receipt and its queued neighbor disappear after a signed permission change", async () => {
  const peer = fixtureReaction(root.id, "eyes", foreign);
  const other = fixtureReaction(root.id, "+1", foreign);
  const mine = fixtureReaction(root.id, "eyes");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer, mine, other],
  });
  const write = deferred<void>();
  account.removeOwnReaction.mockReturnValue(write.promise);
  account.readPostReactions.mockResolvedValue([peer, mine, other]);
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  fireEvent.click(shown.getByRole("button", { name: /^Reaction eyes, 2\b/ }));
  fireEvent.click(shown.getByRole("button", { name: /^Reaction \+1, 1\b/ }));
  await waitFor(() => expect(account.removeOwnReaction).toHaveBeenCalledOnce());
  await act(async () => write.reject(new TypeError("lost response")));
  await shown.findByRole("button", { name: "Check" });

  account.readSavedTeamRoles.mockResolvedValue({
    systemRoles: "writer",
    definitions: [{ name: "writer", permissions: ["create_post"] }],
  });
  account.setOnline(false);
  await shown.findByRole("img", { name: /^Reaction eyes, 2\b/ });
  expect(shown.queryByRole("button", { name: "Check" })).toBeNull();
  expect(shown.getByRole("img", { name: /^Reaction \+1, 1\b/ })).toBeTruthy();

  account.readSavedTeamRoles.mockResolvedValue({
    systemRoles: "writer",
    definitions: [
      {
        name: "writer",
        permissions: ["create_post", "add_reaction", "remove_reaction"],
      },
    ],
  });
  account.setOnline(true);
  await shown.findByRole("button", { name: /^Reaction eyes, 2\b/ });
  expect(shown.queryByRole("button", { name: "Check" })).toBeNull();
  expect(account.readPostReactions).toHaveBeenCalledOnce();
  expect(account.addOwnReaction).not.toHaveBeenCalled();
  expect(account.verifySelectedPostReactions).not.toHaveBeenCalled();
});

test("checking a confirmed receipt reads only and keeps the selected chip active", async () => {
  const peer = fixtureReaction(root.id, "eyes", foreign);
  const own = fixtureReaction(root.id, "eyes");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer],
  });
  const first = deferred<Reaction[]>();
  account.readPostReactions.mockResolvedValue([peer]);
  account.addOwnReaction.mockResolvedValue(own);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );
  account.verifySelectedPostReactions
    .mockReturnValueOnce(first.promise)
    .mockImplementationOnce(async () => {
      account.publishReaction(root.id, [peer, own]);
      return [peer, own];
    });
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  fireEvent.click(shown.getByRole("button", { name: /^Reaction eyes, 1\b/ }));
  await shown.findByText("Reaction saved, but the list didn’t refresh.");
  const check = shown.getByRole("button", { name: "Check" });
  const chip = shown.getByRole("button", { name: /^Reaction eyes, 2\b/ });
  check.focus();
  fireEvent.click(check);
  fireEvent.click(check);
  expect(account.verifySelectedPostReactions).toHaveBeenCalledOnce();
  expect(check.getAttribute("aria-busy")).toBe("true");
  expect(chip.getAttribute("aria-disabled")).toBeNull();
  await act(async () => first.reject(new TypeError("lost check")));
  await shown.findByText("Couldn’t check: no connection.");
  expect(document.activeElement).toBe(check);
  expect(chip.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(check);
  await waitFor(() => expect(document.activeElement).toBe(chip));
  expect(shown.queryByRole("button", { name: "Check" })).toBeNull();
  expect(account.verifySelectedPostReactions).toHaveBeenCalledTimes(2);
  expect(account.addOwnReaction).toHaveBeenCalledOnce();
  expect(account.removeOwnReaction).not.toHaveBeenCalled();
  expect(account.rememberRecentEmoji).toHaveBeenCalledOnce();
});

test("an explicit same-name click supersedes a confirmed read failure without a stale callback", async () => {
  const peer = fixtureReaction(root.id, "eyes", foreign);
  const own = fixtureReaction(root.id, "eyes");
  const addProjection = deferred<boolean>();
  const remove = deferred<void>();
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer],
  });
  account.readPostReactions
    .mockResolvedValueOnce([peer])
    .mockResolvedValueOnce([peer, own]);
  account.addOwnReaction.mockResolvedValue(own);
  account.removeOwnReaction.mockReturnValue(remove.promise);
  account.refreshAcknowledgedPostReactions
    .mockImplementationOnce((_, done) => {
      void addProjection.promise.then(done);
    })
    .mockImplementationOnce((_, done) => {
      account.publishReaction(root.id, [peer]);
      done?.(true);
    });
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  const chip = shown.getByRole("button", { name: /^Reaction eyes, 1\b/ });
  fireEvent.click(chip);
  await waitFor(() => expect(chip.getAttribute("aria-busy")).toBeNull());
  expect(chip.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(chip);
  await waitFor(() =>
    expect(account.removeOwnReaction).toHaveBeenCalledExactlyOnceWith(
      root.id,
      "eyes",
      expect.any(AbortSignal),
    ),
  );
  expect(chip.getAttribute("aria-pressed")).toBe("false");
  await act(async () => addProjection.resolve(false));
  expect(shown.queryByRole("button", { name: "Check" })).toBeNull();
  expect(chip.getAttribute("aria-pressed")).toBe("false");
  await act(async () => remove.resolve());
  expect(account.addOwnReaction).toHaveBeenCalledTimes(1);
  expect(account.removeOwnReaction).toHaveBeenCalledTimes(1);
  expect(account.rememberRecentEmoji).toHaveBeenCalledTimes(1);
});

test("one later signed reaction list clears every failed acknowledged read on the post", async () => {
  const peerEyes = fixtureReaction(root.id, "eyes", foreign);
  const peerThumb = fixtureReaction(root.id, "+1", foreign);
  const ownedEyes = fixtureReaction(root.id, "eyes");
  const ownedThumb = fixtureReaction(root.id, "+1");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peerEyes, peerThumb],
  });
  account.readPostReactions
    .mockResolvedValueOnce([peerEyes, peerThumb])
    .mockResolvedValueOnce([peerEyes, peerThumb, ownedEyes]);
  account.addOwnReaction
    .mockResolvedValueOnce(ownedEyes)
    .mockResolvedValueOnce(ownedThumb);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  const eyes = shown.getByRole("button", { name: /^Reaction eyes, 1\b/ });
  const thumbs = shown.getByRole("button", { name: /^Reaction \+1, 1\b/ });
  fireEvent.click(eyes);
  await shown.findByText("Reaction saved, but the list didn’t refresh.");
  fireEvent.click(thumbs);
  await waitFor(() => expect(thumbs.getAttribute("aria-busy")).toBeNull());
  expect(account.refreshAcknowledgedPostReactions).toHaveBeenCalledTimes(2);
  expect(eyes.getAttribute("aria-pressed")).toBe("true");
  expect(thumbs.getAttribute("aria-pressed")).toBe("true");

  // Both changes were later reversed by another client. The signed list
  // contains the authoritative count for the entire post.
  await act(async () =>
    account.publishReaction(root.id, [peerEyes, peerThumb]),
  );
  expect(eyes.getAttribute("aria-label")).toMatch(/^Reaction eyes, 1\b/);
  expect(thumbs.getAttribute("aria-label")).toMatch(/^Reaction \+1, 1\b/);
  expect(eyes.getAttribute("aria-pressed")).toBe("false");
  expect(thumbs.getAttribute("aria-pressed")).toBe("false");
  expect(shown.queryByRole("button", { name: "Check" })).toBeNull();
  expect(account.addOwnReaction).toHaveBeenCalledTimes(2);
  expect(account.verifySelectedPostReactions).not.toHaveBeenCalled();
});

test("a dated thread page ignores an older notification when a reaction is acknowledged", async () => {
  const peer = fixtureReaction(root.id, "eyes", foreign);
  const own = fixtureReaction(root.id, "eyes");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer],
  });
  account.readThreadPage.mockResolvedValue({
    ...page,
    root: { ...page.root, reactions: [peer], reactionObservation: "1001" },
  });
  account.readPostReactions.mockResolvedValue([peer]);
  account.addOwnReaction.mockResolvedValue(own);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  await act(async () => account.publishReaction(root.id, [peer]));
  fireEvent.click(within(row).getByRole("button", { name: /Open thread/ }));
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  fireEvent.click(
    await pane.findByRole("button", { name: /^Reaction eyes, 1\b/ }),
  );
  await pane.findByText("Reaction saved, but the list didn’t refresh.");
  const confirmed = pane.getByRole("button", { name: /^Reaction eyes, 2\b/ });

  await act(async () => account.deliverReaction(root.id, [peer], "18"));
  expect(confirmed.getAttribute("aria-pressed")).toBe("true");
  expect(pane.getByRole("button", { name: "Check" })).toBeTruthy();

  await act(async () => account.publishReaction(root.id, [peer]));
  expect(confirmed.getAttribute("aria-pressed")).toBe("false");
  expect(pane.queryByRole("button", { name: "Check" })).toBeNull();
  expect(account.addOwnReaction).toHaveBeenCalledOnce();
});

test("keeps an accepted reaction when a latest thread prepends an older signed page", async () => {
  const intersections = observePageMarkers();

  const peer = fixtureReaction(root.id, "eyes", foreign);
  const own = fixtureReaction(root.id, "eyes");
  const earliest = {
    ...reply,
    id: "l".repeat(26),
    message: "Earlier tied reply",
  };
  const newest = {
    ...reply,
    id: "x".repeat(26),
    createAt: 300,
    updateAt: 300,
    message: "Newest reply in the thread",
  };
  const heldPage =
    deferred<Awaited<ReturnType<Connection["readThreadPage"]>>>();
  const boundary = { id: reply.id, createAt: reply.createAt };
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer],
  });

  account.readThreadPage
    .mockResolvedValueOnce({
      ...page,
      root: { ...page.root, reactions: [peer], reactionObservation: "1001" },
      replies: [newest, reply],
      next: boundary,
    })
    .mockReturnValueOnce(heldPage.promise);
  account.readPostReactions.mockResolvedValue([peer]);
  account.addOwnReaction.mockResolvedValue(own);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) => {
    account.deliverReaction(root.id, [peer, own], "1002");
    done?.(true);
  });

  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await pane.findByText(newest.message);
  expect(account.readThreadPage).toHaveBeenCalledExactlyOnceWith(
    {
      channelId: general,
      rootId: root.id,
      collapsedThreads: true,
      direction: "up",
      cursor: undefined,
    },
    expect.any(AbortSignal),
  );
  const older = pane
    .getByRole("region", { name: "Replies" })
    .querySelector('[data-thread-edge="up"]');
  const hitOlder = older && intersections.get(older);
  if (!hitOlder) throw Error("Missing current upper edge");
  await act(async () => hitOlder());
  await waitFor(() =>
    expect(account.readThreadPage).toHaveBeenLastCalledWith(
      {
        channelId: general,
        rootId: root.id,
        collapsedThreads: true,
        direction: "up",
        cursor: boundary,
      },
      expect.any(AbortSignal),
    ),
  );

  // The root stays accessible in the channel until the first page
  // reaches the top of the thread.
  expect(pane.queryByText(root.message)).toBeNull();
  fireEvent.click(
    await screen.findByRole("button", { name: /^Reaction eyes, 1\b/ }),
  );
  const accepted = await screen.findByRole("button", {
    name: /^Reaction eyes, 2\b/,
    pressed: true,
  });
  await waitFor(() => expect(accepted.getAttribute("aria-busy")).toBeNull());
  await act(async () => account.deliverReaction(root.id, [peer], "1000"));
  await act(async () =>
    heldPage.resolve({
      ...page,
      root: {
        ...page.root,
        updateAt: 900,
        reactions: [peer],
        reactionObservation: "1000",
      },
      replies: [earliest],
    }),
  );
  await pane.findByText(earliest.message);
  expect(
    pane.getByRole("button", { name: /^Reaction eyes, 2\b/, pressed: true }),
  ).toBeTruthy();
  expect(accepted.isConnected).toBe(true);
  expect(pane.queryByRole("button", { name: "Check" })).toBeNull();
  expect(pane.getAllByRole("article").map((row) => row.dataset.postId)).toEqual(
    [root.id, earliest.id, reply.id, newest.id],
  );
  expect(account.addOwnReaction).toHaveBeenCalledExactlyOnceWith(
    root.id,
    "eyes",
    expect.any(AbortSignal),
  );
  expect(account.readThreadPage).toHaveBeenCalledTimes(2);
});

test.skipIf(buildPlatform.targetPlatform !== "linux")(
  "Linux opens a recovered reply from Drafts and sends its stored revision without file selection",
  async () => {
    const choose = vi.fn<DraftFileOwner["choose"]>();
    const { account, replyDraft } = mountVersionedReplyDraft(undefined, {
      choose,
    });
    account.submitDraft.mockResolvedValue({
      kind: "sending",
      draft: { message: "", revision: "sent", clearedBySubmission: true },
      completion: Promise.resolve({ kind: "confirmed" }),
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Drafts/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Local reply draft/ }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Continue from this device" }),
    );
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    await waitFor(() => expect(field.value).toBe(replyDraft.message));
    const thread = screen.getByRole("complementary", { name: "Thread" });
    fireEvent.click(
      within(thread).getByRole("button", { name: "Send message" }),
    );
    await waitFor(() =>
      expect(account.submitDraft).toHaveBeenCalledExactlyOnceWith({
        channelId: general,
        rootId: root.id,
        revision: "r1",
      }),
    );
    await waitFor(() => expect(field.value).toBe(""));
    expect(choose).not.toHaveBeenCalled();
  },
);

test
  .skipIf(buildPlatform.targetPlatform !== "linux")
  .each(["channel", "thread"])(
  "Linux %s picker keeps focus on cancellation and returns it before uploads finish",
  async (place) => {
    type Choices = Awaited<ReturnType<DraftFileOwner["choose"]>>;
    const selection = deferred<Choices>();
    const lateSelection = deferred<Choices>();
    const choose = vi
      .fn<DraftFileOwner["choose"]>()
      .mockRejectedValueOnce("cancelled")
      .mockReturnValueOnce(selection.promise)
      .mockReturnValueOnce(lateSelection.promise);
    const file = {
      id: "local-report",
      document: { name: "report.txt", size: "20", mimeType: "text/plain" },
      upload: {
        kind: "ready",
        id: "r".repeat(26),
        name: "report.txt",
        size: "20",
      },
    } as const;
    const upload = deferred<typeof file>();
    const startUpload = vi
      .fn<DraftFileOwner["startUpload"]>()
      .mockReturnValue(upload.promise);
    mount(true, true, {
      directoryPermissions: [...ownPostRights, "upload_file"],
      fileActions: {
        choose,
        startUpload,
        read: async () => ({
          files: startUpload.mock.calls.length ? [file] : [],
          channelDenial: null,
        }),
      },
    });
    if (place === "thread")
      fireEvent.click(
        await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
      );
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: place === "thread" ? "Reply in thread…" : "Message #General…",
    });
    const composer = field.closest<HTMLElement>(".draft-wrap");
    if (!composer) throw Error("Missing draft composer");
    const attach = await within(composer).findByRole("button", {
      name: "Attach a file",
    });
    fireEvent.change(field, { target: { value: "Keep typing here" } });
    fireEvent.click(attach);
    await waitFor(() => {
      expect(choose).toHaveBeenCalledTimes(1);
      expect(attach.getAttribute("aria-disabled")).toBeNull();
    });
    expect(document.activeElement).toBe(attach);
    expect(field.value).toBe("Keep typing here");
    fireEvent.click(attach);
    await waitFor(() =>
      expect(attach.getAttribute("aria-disabled")).toBe("true"),
    );
    fireEvent.click(attach);
    expect(choose).toHaveBeenCalledTimes(2);
    await act(async () =>
      selection.resolve([
        { kind: "added", file },
        { kind: "tooLarge", document: { ...file.document, name: "large.txt" } },
      ]),
    );
    expect(startUpload).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(field);
    await act(async () => upload.resolve(file));
    await within(composer).findByRole("button", { name: "Remove report.txt" });
    expect(composer.textContent).toContain("large.txt");
    fireEvent.click(attach);
    await waitFor(() => expect(choose).toHaveBeenCalledTimes(3));
    if (place === "channel") {
      fireEvent.click(screen.getByRole("button", { name: "Design" }));
      const next = await screen.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Message #Design…",
      });
      next.focus();
      expect(field.isConnected).toBe(false);
      await act(async () =>
        lateSelection.resolve([{ kind: "tooLarge", document: file.document }]),
      );
      expect(document.activeElement).toBe(next);
      expect(next.value).toBe("");
    } else {
      const elsewhere = screen.getByRole("button", { name: "Account" });
      elsewhere.focus();
      await act(async () =>
        lateSelection.resolve([{ kind: "tooLarge", document: file.document }]),
      );
      expect(document.activeElement).toBe(elsewhere);
    }
    expect(field.value).toBe("Keep typing here");
  },
);

test.skipIf(buildPlatform.targetPlatform !== "linux")(
  "Linux removes retained files, attaches a replacement and returns to the message edit",
  async () => {
    const retained = ["a".repeat(26), "b".repeat(26)];
    const files = retained.map((id, i) => ({
      id,
      name: i ? "second.zip" : "first.zip",
      size: 25,
    }));
    const { openEdit } = readyEditFiles(retained);
    const account = mount(true, true, {
      contents: {
        message: root.message,
        attachments: { fileIds: retained, files },
      },
      directoryPermissions: [...ownPostRights, "upload_file"],
      fileActions: { openEdit },
    });
    account.readPostFiles.mockResolvedValue(files);
    account.editPublishedPostMessage.mockResolvedValue({
      ...localRoot(),
      kind: "save",
      message: root.message,
      editAt: 300,
      updateAt: 300,
    });
    await screen.findByRole("textbox", { name: "Message #General…" });
    await screen.findByRole("button", { name: "Attach a file" });
    await invokeOwnAction(root.message, "Edit");
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Edit message",
    });
    if (!field.form) throw Error("Missing message editor");
    const form = within(field.form);
    const attach = form.getByRole("button", { name: "Attach a file" });
    const first = await form.findByRole("button", { name: "Remove first.zip" });
    first.focus();
    fireEvent.click(first);
    const second = form.getByRole("button", { name: "Remove second.zip" });
    await waitFor(() => expect(document.activeElement).toBe(second));
    fireEvent.click(second);
    await waitFor(() => expect(document.activeElement).toBe(field));
    await waitFor(() =>
      expect(form.queryByRole("button", { name: /^Remove / })).toBeNull(),
    );
    expect(openEdit).toHaveBeenCalledExactlyOnceWith(
      { channelId: general, postId: root.id },
      retained,
    );
    fireEvent.click(attach);
    await form.findByRole("button", { name: "Remove notes.txt" });
    expect(document.activeElement).toBe(field);
    fireEvent.click(form.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(account.editPublishedPostMessage).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: root.id }),
        { message: root.message, fileIds: ["a".repeat(26)] },
        expect.any(AbortSignal),
      ),
    );
  },
);

test.skipIf(!buildPlatform.targetPlatform).each([true, false])(
  "retry a failed initial draft read from the sidebar (online: %s)",
  async (online) => {
    const readWorkingDrafts = vi
      .fn<DraftFileOwner["readWorkingDrafts"]>()
      .mockRejectedValue(Error("Read failed"));
    const account = mount(true, online, {
      workingDrafts: {
        readWorkingDrafts,
        readWorkingDraft: vi.fn(),
        adoptWorkingServerDraft: vi.fn(),
      },
    });
    const message = await screen.findByText("Couldn’t read drafts.");
    const notice = message.closest(".workspace-notice");
    if (!(notice instanceof HTMLElement))
      throw Error("Missing draft recovery notice");
    expect(screen.queryByRole("button", { name: /^Drafts/ })).toBeNull();
    readWorkingDrafts.mockResolvedValue({
      kind: "list",
      server: { kind: "available" },
      drafts: [],
    });
    fireEvent.click(within(notice).getByRole("button"));
    await waitFor(() =>
      expect(screen.queryByText("Couldn’t read drafts.")).toBeNull(),
    );
    if (!online)
      expect(account.refreshStoredSyncedDrafts).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^Drafts/ })).toBeNull();
  },
);

type DraftList = Awaited<ReturnType<DraftFileOwner["readWorkingDrafts"]>>;
const channelDraft: DraftList["drafts"][number] = {
  channelId: general,
  rootId: null,
  origin: "local",
  message: "Channel draft",
  editedAt: 100,
  fileCount: 0,
  serverAlternative: null,
};
const draftList = (drafts: DraftList["drafts"]): DraftList => ({
  kind: "list",
  server: { kind: "available" },
  drafts,
});

const generalComposer = () =>
  screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });

function mountSavedChannelDraft() {
  const view = mountSidebarDrafts(Promise.resolve(draftList([channelDraft])));
  view.account.readDraft.mockResolvedValue({
    message: channelDraft.message,
    revision: "saved",
  });
  return view;
}

function mountSidebarDrafts(
  initial = Promise.resolve(draftList([])),
  options: Parameters<typeof mount>[2] = {},
) {
  const readWorkingDrafts = vi
    .fn<DraftFileOwner["readWorkingDrafts"]>()
    .mockReturnValue(initial);
  const account = mount(true, true, {
    ...options,
    workingDrafts: {
      readWorkingDrafts,
      readWorkingDraft: vi.fn(),
      adoptWorkingServerDraft: vi.fn(),
    },
  });
  const entry = () => screen.queryByRole("button", { name: /^Drafts/ });
  async function publish(drafts: DraftList["drafts"]) {
    const notify = account.subscribeToDraftChanges.mock.calls.at(-1)?.[0];
    if (!notify) throw Error("Missing draft subscription");
    readWorkingDrafts.mockResolvedValue(draftList(drafts));
    await act(async () => {
      notify();
    });
  }
  return { account, entry, publish };
}

test.runIf(isAndroid)(
  "a refused Quick Switch keeps the new draft out of the sidebar",
  async () => {
    mockIPC(async () => undefined);
    onTestFinished(clearMocks);
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(390);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
    const { account, entry, publish } = mountSidebarDrafts();
    const read = account.readChannelWindow.getMockImplementation();
    if (!read) throw Error("Missing channel timeline fixture");
    account.readChannelWindow.mockImplementation(async (q) =>
      q.channelId === design
        ? {
            posts: [
              {
                ...root,
                channelId: design,
                id: secondRoot.id,
                rootId: null,
                messageSource: null,
                message: "Saved Design row",
              },
            ],
            older: { kind: "end" },
            newer: { kind: "end" },
            firstInaccessiblePostTime: 0,
          }
        : read(q),
    );
    await screen.findByText(root.message);
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    await screen.findByText("Saved Design row");
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    const main = await generalComposer();
    fireEvent.change(main, { target: { value: channelDraft.message } });
    await publish([channelDraft]);
    expect(entry()).toBeNull();
    const save = deferred<null>();
    account.selectSidebarChannel.mockClear().mockReturnValueOnce(save.promise);
    fireEvent.click(screen.getByRole("button", { name: "Find a channel" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Find a channel" }),
    );
    fireEvent.change(dialog.getByRole("combobox"), {
      target: { value: "Design" },
    });
    fireEvent.click(await dialog.findByRole("option", { name: "Design" }));
    await waitFor(() =>
      expect(account.selectSidebarChannel).toHaveBeenCalledOnce(),
    );
    expect(entry()).toBeNull();
    await act(async () => save.resolve(null));
    expect(await generalComposer()).toBe(main);
    expect(entry()).toBeNull();
  },
);

function mountSidebarPicker(
  initial: Promise<DraftList>,
  picker?: Promise<void>,
  upload?: Promise<void>,
) {
  const file = {
    id: "selected-id",
    document: { name: "notes.txt", size: "16", mimeType: "text/plain" },
    upload: {
      kind: "ready",
      id: "a".repeat(26),
      name: "notes.txt",
      size: "16",
    },
  } as const;
  let attached = false;
  return mountSidebarDrafts(initial, {
    directoryPermissions: [...ownPostRights, "upload_file"],
    fileActions: {
      choose: async () => {
        await picker;
        attached = true;
        return [{ kind: "added", file }];
      },
      startUpload: async () => {
        await upload;
        return file;
      },
      read: async (place) => ({
        files: attached && place.channelId === general ? [file] : [],
        channelDenial: null,
      }),
    },
  });
}

test.runIf(buildPlatform.hasDocumentPicker && !isMobile)(
  "a late attachment does not expose a new draft in the next channel",
  async () => {
    const picker = deferred<void>();
    const { entry, publish } = mountSidebarPicker(
      Promise.resolve(draftList([])),
      picker.promise,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Attach a file" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    const main = await screen.findByRole("textbox", {
      name: "Message #Design…",
    });
    const text = { ...channelDraft, channelId: design };
    fireEvent.change(main, { target: { value: text.message } });
    await publish([text]);
    expect(entry()).toBeNull();
    await act(async () => picker.resolve());
    await publish([text, { ...channelDraft, message: "", fileCount: 1 }]);
    expect(entry()?.textContent).toBe("Drafts1");
  },
);

test.runIf(buildPlatform.hasDocumentPicker && !isMobile)(
  "attaching to a restored draft before the sidebar finishes loading keeps it visible",
  async () => {
    const list = deferred<DraftList>();
    const { account, entry } = mountSidebarPicker(list.promise);
    account.readDraft.mockResolvedValue({
      message: channelDraft.message,
      revision: "saved",
    });
    await screen.findByDisplayValue(channelDraft.message);
    fireEvent.click(
      await screen.findByRole("button", { name: "Attach a file" }),
    );
    await screen.findByRole("button", { name: "Remove notes.txt" });
    await act(async () =>
      list.resolve(draftList([{ ...channelDraft, fileCount: 1 }])),
    );
    expect(entry()?.textContent).toBe("Drafts1");
  },
);

test.runIf(buildPlatform.hasDocumentPicker && !isMobile)(
  "a selected attachment stays counted when typing after returning during upload startup",
  async () => {
    const gate = deferred<void>();
    const { entry, publish } = mountSidebarPicker(
      Promise.resolve(draftList([])),
      undefined,
      gate.promise,
    );
    const attach = await screen.findByRole("button", { name: "Attach a file" });
    await act(async () => {
      fireEvent.click(attach);
    });
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    await screen.findByRole("heading", { name: "Design" });
    await publish([{ ...channelDraft, message: "", fileCount: 1 }]);
    expect(entry()?.textContent).toBe("Drafts1");
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    const main = await generalComposer();
    expect(
      screen.queryByRole("button", { name: "Remove notes.txt" }),
    ).toBeNull();
    fireEvent.change(main, { target: { value: channelDraft.message } });
    await publish([{ ...channelDraft, fileCount: 1 }]);
    await act(async () => gate.resolve());
    await screen.findByRole("button", { name: "Remove notes.txt" });
    expect(entry()?.textContent).toBe("Drafts1");
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "a matching server draft stays counted when copied into the empty editor",
  async () => {
    const serverVersion = "a".repeat(64);
    const { entry, publish } = mountSidebarDrafts();
    const main = await generalComposer();
    await publish([{ ...channelDraft, origin: "server", serverVersion }]);
    expect(entry()?.textContent).toBe("Drafts1");
    fireEvent.change(main, { target: { value: channelDraft.message } });
    await publish([{ ...channelDraft, serverVersion }]);
    expect(entry()?.textContent).toBe("Drafts1");
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "a saved draft stays visible when replacing its text before autosave",
  async () => {
    const { account, entry, publish } = mountSavedChannelDraft();
    const main = await screen.findByDisplayValue(channelDraft.message);
    await screen.findByRole("button", { name: /^Drafts/ });
    const updated = { ...channelDraft, message: "Replacement text" };
    fireEvent.change(main, { target: { value: "" } });
    fireEvent.change(main, { target: { value: updated.message } });
    fireEvent.blur(main);
    await waitFor(() => expect(account.saveDraft).toHaveBeenCalledOnce());
    expect(account.saveDraft.mock.calls[0][0].message).toBe(updated.message);
    await publish([updated]);
    expect(entry()?.textContent).toBe("Drafts1");
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "a new draft after sending stays hidden while the sidebar still has the previous draft",
  async () => {
    const { account, entry, publish } = mountSavedChannelDraft();
    account.submitDraft.mockResolvedValue({
      kind: "sending",
      draft: { message: "", revision: "sent", clearedBySubmission: true },
      completion: Promise.resolve({ kind: "confirmed" }),
    });
    const main = await screen.findByDisplayValue<HTMLTextAreaElement>(
      channelDraft.message,
    );
    await screen.findByRole("button", { name: /^Drafts/ });
    fireEvent.click(
      await screen.findByRole("button", { name: "Send message" }),
    );
    await waitFor(() => expect(main.value).toBe(""));
    expect(entry()?.textContent).toBe("Drafts1");
    const next = { ...channelDraft, message: "Second note" };
    fireEvent.change(main, { target: { value: next.message } });
    await publish([next]);
    expect(entry()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    await screen.findByRole("heading", { name: "Design" });
    expect(entry()?.textContent).toBe("Drafts1");
  },
);

test.skipIf(!buildPlatform.targetPlatform).each([947, 1180])(
  "new drafts join the sidebar independently when leaving each composer at %i px",
  async (width) => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
    const single = width === 947;
    const replyDraft = {
      ...channelDraft,
      rootId: root.id,
      message: "Reply draft",
    };
    const { entry, publish } = mountSidebarDrafts();
    const main = await generalComposer();
    const switcher = screen.getByRole("button", { name: "Find a channel" });
    const threads = await screen.findByRole("button", { name: /^Threads/ });
    for (const control of [switcher, threads]) {
      expect(control.closest(".channels-sidebar")).toBeTruthy();
      expect(control.closest(".channels-pane-body")).toBeNull();
    }
    fireEvent.change(main, { target: { value: channelDraft.message } });
    fireEvent.blur(main);
    await publish([channelDraft]);
    expect(entry()).toBeNull();
    // The server text continues beyond the preview. Only storage sees the full copy.
    const alternative = {
      message: " ".repeat(256),
      fileCount: 0,
      editedAt: 100,
    };
    await publish([{ ...channelDraft, serverAlternative: alternative }]);
    expect(entry()?.textContent).toBe("Drafts1");
    await publish([{ ...channelDraft, channelId: design }, channelDraft]);
    expect(entry()?.textContent).toBe("Drafts1");
    await publish([channelDraft]);
    expect(entry()).toBeNull();
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const reply = await screen.findByRole("textbox", {
      name: "Reply in thread…",
    });
    expect(entry()?.textContent).toBe(single ? "Drafts1" : undefined);
    fireEvent.change(reply, { target: { value: replyDraft.message } });
    await publish([replyDraft, channelDraft]);
    expect(entry()?.textContent).toBe(single ? "Drafts1" : undefined);
    const name = single ? "Back to channel" : "Close thread";
    fireEvent.click(screen.getByRole("button", { name }));
    expect((await generalComposer()).value).toBe(channelDraft.message);
    expect(entry()?.textContent).toBe(single ? "Drafts2" : "Drafts1");
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    await screen.findByRole("heading", { name: "Design" });
    expect(entry()?.textContent).toBe("Drafts2");
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    await generalComposer();
    expect(entry()?.textContent).toBe("Drafts2");
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "the first working draft shows the sidebar entry and removing the last hides it",
  async () => {
    const { entry, publish } = mountSidebarDrafts();
    await generalComposer();
    expect(entry()).toBeNull();
    await publish([channelDraft]);
    expect(entry()?.textContent).toBe("Drafts1");
    await publish([]);
    expect(entry()).toBeNull();
  },
);

function mountVersionedReplyDraft(
  eventSlot?: {
    current: OpenEventTarget | null;
  },
  fileActions?: { choose: DraftFileOwner["choose"] },
) {
  const replyDraft = {
    channelId: general,
    rootId: root.id,
    origin: "local" as const,
    message: "Local reply draft",
    editedAt: 200,
    fileCount: 1,
    serverAlternative: {
      message: "Remote reply draft",
      editedAt: 201,
      fileCount: 1,
      serverVersion: "remote-a",
    },
  };
  const channelDraft = {
    channelId: general,
    rootId: null,
    origin: "local" as const,
    message: "Other local draft",
    editedAt: 100,
    fileCount: 0,
    serverAlternative: null,
  };
  const nativeRead = vi
    .fn<DraftFileOwner["readWorkingDraft"]>()
    .mockResolvedValue({
      kind: "address",
      server: { kind: "available" },
      files: [],
      draft: {
        origin: "local",
        local: { message: replyDraft.message, revision: "r1" },
        serverDraft: {
          userId,
          channelId: general,
          rootId: root.id,
          fileIds: ["f".repeat(26)],
          message: "Remote reply draft",
          createAt: 100,
          updateAt: 201,
        },
        serverVersion: "remote-a",
        serverAdoption: { kind: "ready", fileCount: 1 },
        serverComparison: null,
      },
    });
  const adopt = vi.fn<DraftFileOwner["adoptWorkingServerDraft"]>();
  const account = mount(true, true, {
    eventSlot,
    fileActions,
    workingDrafts: {
      readWorkingDrafts: async () => ({
        kind: "list",
        server: { kind: "available" },
        drafts: [replyDraft, channelDraft],
      }),
      readWorkingDraft: nativeRead,
      adoptWorkingServerDraft: adopt,
    },
  });
  account.readDraft.mockImplementation(async ({ rootId }) => ({
    message: rootId ? replyDraft.message : channelDraft.message,
    revision: "r1",
  }));
  return { account, replyDraft, adopt };
}

test.skipIf(!buildPlatform.targetPlatform)(
  "a reply draft hides its point-read root while the initial thread page is pending",
  async () => {
    const { account } = mountVersionedReplyDraft();
    const signed = {
      ...root,
      rootId: null,
      messageSource: null,
      message: "Root from a signed point read",
    };
    account.readSavedPost.mockResolvedValue(null);
    account.readPostAnchor.mockResolvedValue({
      postId: root.id,
      channelId: general,
      post: signed,
      rootId: null,
    });
    const held = deferred<typeof page>();
    account.readThreadPage.mockReturnValue(held.promise);
    const drafts = await screen.findByRole("button", { name: /^Drafts/ });
    await waitFor(() => expect(drafts.textContent).toBe("Drafts2"));
    fireEvent.click(drafts);
    fireEvent.click(
      await screen.findByRole("button", { name: /Local reply draft/ }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Continue from this device" }),
    );
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    await pane.findByText(signed.message);
    await waitFor(() => expect(account.readThreadPage).toHaveBeenCalledOnce());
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
    expect(pane.queryByText(signed.message)).toBeNull();
    await act(async () => held.resolve(page));
    expect(pane.queryByText(root.message)).toBeNull();
    expect(pane.queryByText(reply.message)).toBeNull();
  },
);

test.skipIf(!buildPlatform.targetPlatform).each(["header", "keyboard"])(
  "the sidebar Drafts entry opens a reply and %s Back restores its row and badge",
  async (via) => {
    const header = via === "header";
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
      header || isAndroid ? 700 : 1180,
    );
    const { account, replyDraft, adopt } = mountVersionedReplyDraft();
    const draftsEntry = await screen.findByRole("button", { name: /^Drafts/ });
    await waitFor(() => expect(draftsEntry.textContent).toBe("Drafts2"));
    fireEvent.click(draftsEntry);
    expect(await screen.findByRole("heading", { name: "Drafts" })).toBeTruthy();
    const row = await screen.findByRole("button", {
      name: /Local reply draft/,
    });
    row.focus();
    fireEvent.click(row, { detail: 0 });
    const options = await screen.findByRole("group", {
      name: "Two draft versions",
    });
    expect(await within(options).findByText("Remote reply draft")).toBeTruthy();
    const local = within(options).getByRole("button", {
      name: "Continue from this device",
    });
    fireEvent.keyDown(local, { key: "Escape" });
    expect(
      screen.queryByRole("group", { name: "Two draft versions" }),
    ).toBeNull();
    expect(document.activeElement).toBe(row);
    const motion = isAndroid ? compactScreenMotion() : null;

    fireEvent.click(row, { detail: 0 });
    fireEvent.click(
      await screen.findByRole("button", { name: "Continue from this device" }),
    );
    const editor = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    expect(editor.value).toBe(replyDraft.message);
    if (motion) {
      expect(motion.mock.calls).toEqual([[editor.closest("aside"), "forward"]]);
      motion.mockClear();
    }
    expect(account.readSavedPost).toHaveBeenCalledExactlyOnceWith(
      general,
      root.id,
    );
    expect(adopt).not.toHaveBeenCalled();
    if (usesMacOSOverlay && !header) {
      const buttons = document.querySelectorAll(
        ".channels-conversation > .collection-result-steps button",
      );
      expect(Array.from(buttons, (button) => button.textContent)).toEqual([
        "Back to drafts",
      ]);
    }
    if (header) {
      const pane = screen.getByRole("complementary", { name: "Thread" });
      fireEvent.click(
        within(pane).getByRole("button", { name: "Back to drafts" }),
      );
    } else if (isAndroid) {
      await waitFor(() => expect(androidBack).toBeTypeOf("function"));
      act(() => androidBack?.());
    } else fireEvent.keyDown(editor, { key: "Escape" });
    const restored = await screen.findByRole("button", {
      name: /Local reply draft/,
    });
    await waitFor(() => expect(document.activeElement).toBe(restored));
    if (motion)
      expect(motion.mock.calls).toEqual([[restored.closest("main"), "back"]]);
    expect(draftsEntry.textContent).toBe("Drafts2");
    expect(account.openDraftFileWorkspace).toHaveBeenCalledOnce();
  },
);

test.skipIf(!isAndroid).each(["row", "version", "channel"] as const)(
  "a retained channel save and draft root lookup honor the newer %s choice",
  async (latest) => {
    const height = vi
      .spyOn(Element.prototype, "clientHeight", "get")
      .mockImplementation(function (this: Element) {
        return this.classList.contains("timeline-scroll") ? 600 : 0;
      });
    onTestFinished(() => height.mockRestore());
    const { account, replyDraft } = mountVersionedReplyDraft();
    await screen.findByText(root.message);
    fireEvent.click(screen.getByRole("button", { name: "Open channels" }));
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    await screen.findByRole("main", { name: "Design" });
    fireEvent.click(screen.getByRole("button", { name: "Open channels" }));
    fireEvent.click(screen.getByRole("button", { name: /^Drafts/ }));
    const row = await screen.findByRole("button", {
      name: /Local reply draft/,
    });
    const stored = deferred<LocalPost | null>();
    account.readSavedPost.mockReturnValueOnce(stored.promise);
    const openVersion = async () => {
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Continue from this device",
        }),
      );
      await waitFor(() =>
        expect(account.readSavedPost).toHaveBeenCalledWith(general, root.id),
      );
    };
    if (latest !== "row") fireEvent.click(row);
    if (latest === "channel") await openVersion();
    const save = deferred<{
      version: string;
      previous: { kind: "channel"; channelId: string };
    }>();
    account.selectSidebarChannel.mockReturnValueOnce(save.promise);
    fireEvent.keyDown(document, { code: "KeyK", key: "k", ctrlKey: true });
    const picker = within(
      await screen.findByRole("dialog", { name: "Find a channel" }),
    );
    fireEvent.change(picker.getByRole("combobox"), {
      target: { value: "General" },
    });
    fireEvent.click(await picker.findByRole("option", { name: /General/ }));
    await waitFor(() =>
      expect(account.selectSidebarChannel).toHaveBeenLastCalledWith(
        team.id,
        general,
      ),
    );
    expect(row.isConnected).toBe(true);
    if (latest === "row") fireEvent.click(row);
    if (latest === "version") await openVersion();
    const releaseRoot = () =>
      act(async () =>
        stored.resolve({ ...root, rootId: null, messageSource: null }),
      );
    if (latest === "channel") await releaseRoot();
    await act(async () =>
      save.resolve({
        version: "3".repeat(32),
        previous: { kind: "channel", channelId: design },
      }),
    );
    if (latest === "channel") {
      await screen.findByRole("main", { name: "General" });
      expect(
        screen.queryByRole("textbox", { name: "Reply in thread…" }),
      ).toBeNull();
      return;
    }
    expect(row.isConnected).toBe(true);
    expect(account.replaceSidebarSelection).toHaveBeenCalledExactlyOnceWith(
      team.id,
      "3".repeat(32),
      { kind: "channel", channelId: design },
      "restorePrevious",
    );
    if (latest === "row") await openVersion();
    await releaseRoot();
    const editor = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    expect(editor.value).toBe(replyDraft.message);
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "draft navigation does not open a hidden direct conversation in the sidebar",
  async () => {
    const direct = {
      channelId: design,
      rootId: null,
      origin: "local" as const,
      message: "Private draft",
      editedAt: 200,
      fileCount: 0,
      serverAlternative: null,
    };
    const account = mount(true, true, {
      directDesign: true,
      workingDrafts: {
        readWorkingDrafts: async () => ({
          kind: "list",
          server: { kind: "available" },
          drafts: [direct],
        }),
        readWorkingDraft: async () => ({
          kind: "address",
          server: { kind: "available" },
          files: [],
          draft: {
            origin: "local",
            local: { message: direct.message, revision: "d1" },
            serverDraft: null,
            serverVersion: null,
            serverAdoption: null,
            serverComparison: "missing",
          },
        }),
        adoptWorkingServerDraft: vi.fn(),
      },
    });
    const peer = channelProfile({ id: foreign, username: "hidden-peer" });
    account.readSavedProfiles.mockImplementation(async ({ ids }) =>
      ids.includes(foreign)
        ? {
            profiles: { [foreign]: peer },
            usernames: { "hidden-peer": foreign },
          }
        : { profiles: {}, usernames: {} },
    );
    account.refreshSavedProfiles.mockImplementation(async ({ ids }) =>
      ids.includes(foreign) ? [peer] : [],
    );
    account.readDraft.mockImplementation(async ({ channelId }) => ({
      message: channelId === design ? direct.message : "",
      revision: "d1",
    }));
    const navigation = within(
      await screen.findByRole("region", { name: "Channel categories" }),
    );
    expect(navigation.getByRole("button", { name: "General" })).toBeTruthy();
    expect(
      navigation.queryByRole("button", { name: "hidden-peer" }),
    ).toBeNull();
    const draftsEntry = await screen.findByRole("button", { name: /^Drafts/ });
    await waitFor(() => expect(draftsEntry.textContent).toBe("Drafts1"));
    fireEvent.click(draftsEntry);
    expect(
      account.refreshSavedProfiles.mock.calls.some(([query]) =>
        query.ids.includes(foreign),
      ),
    ).toBe(false);
    const draftRow = await screen.findByRole("button", {
      name: /hidden-peer.*Private draft/,
    });
    const motion = isAndroid ? compactScreenMotion() : null;
    fireEvent.click(draftRow);
    expect(account.refreshSavedProfiles).toHaveBeenCalledWith(
      expect.objectContaining({ ids: expect.arrayContaining([foreign]) }),
      expect.any(AbortSignal),
    );
    const opened = await screen.findByDisplayValue("Private draft");
    expect(opened.tagName).toBe("TEXTAREA");
    expect(account.selectSidebarChannel).not.toHaveBeenCalled();
    expect(
      navigation.queryByRole("button", { name: "hidden-peer" }),
    ).toBeNull();
    if (motion) {
      expect(motion.mock.calls).toEqual([[opened.closest("main"), "forward"]]);
      motion.mockClear();
      expect(androidBack).toBeTypeOf("function");
      await act(async () => androidBack?.());
    } else fireEvent.keyDown(opened, { key: "Escape" });
    const restored = await screen.findByRole("button", {
      name: /Private draft/,
    });
    if (motion)
      expect(motion.mock.calls).toEqual([[restored.closest("main"), "back"]]);
    expect(
      navigation.queryByRole("button", { name: "hidden-peer" }),
    ).toBeNull();
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "a late draft thread lookup cannot replace a manually opened channel",
  async () => {
    const message = "Stay with the old draft";
    const stored = deferred<LocalPost | null>();
    const account = mount(true, true, {
      workingDrafts: {
        readWorkingDrafts: async () => ({
          kind: "list",
          server: { kind: "available" },
          drafts: [
            {
              channelId: general,
              rootId: root.id,
              origin: "local",
              message,
              editedAt: 100,
              fileCount: 0,
              serverAlternative: null,
            },
          ],
        }),
        readWorkingDraft: async () => ({
          kind: "address",
          server: { kind: "available" },
          files: [],
          draft: {
            origin: "local",
            local: { message, revision: "r1" },
            serverDraft: null,
            serverVersion: null,
            serverComparison: null,
            serverAdoption: null,
          },
        }),
        adoptWorkingServerDraft: vi.fn(),
      },
    });
    account.readSavedPost.mockReturnValueOnce(stored.promise);
    const entry = await screen.findByRole("button", { name: /^Drafts/ });
    await waitFor(() => expect(entry.textContent).toBe("Drafts1"));
    fireEvent.click(entry);
    fireEvent.click(
      await screen.findByRole("button", { name: new RegExp(message) }),
    );
    await waitFor(() =>
      expect(account.readSavedPost).toHaveBeenCalledExactlyOnceWith(
        general,
        root.id,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    await act(async () =>
      stored.resolve({ ...root, rootId: null, messageSource: null }),
    );
    expect(
      await screen.findByRole("textbox", { name: "Message #Design…" }),
    ).toBeTruthy();
    expect(account.selectSidebarChannel).toHaveBeenCalledExactlyOnceWith(
      team.id,
      design,
    );
    expect(
      screen.queryByRole("textbox", { name: "Reply in thread…" }),
    ).toBeNull();
    expect(entry.textContent).toBe("Drafts1");
  },
);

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

test("a full catalog from a lagging replica cannot clear a group conversation manual unread", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const account = mount(true, true, { accountEvents: true, direct: "G" });
  await screen.findByText(root.message);
  await waitFor(() =>
    expect(account.recordChannelVisit).toHaveBeenCalledWith(
      expect.any(String),
      general,
    ),
  );
  await act(() =>
    account.deliverAccountNotice({
      kind: "channelReadIntent",
      scope: "channelUnread",
      channelId: general,
      postId: root.id,
      lastViewedAt: 299,
      msgCount: 2,
      msgCountRoot: 2,
      mentionCount: 1,
      mentionCountRoot: 1,
      urgentMentionCount: 0,
    }),
  );
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  account.refreshTeamSidebar.mockResolvedValue(true);
  const sidebar: TeamSidebar = await account.readTeamSidebar();
  account.readTeamSidebar.mockResolvedValue({
    ...sidebar,
    memberOrders: { [general]: "40" },
    data: {
      ...sidebar.data,
      channels: sidebar.data.channels.map((channel) => ({
        ...channel,
        lastViewedAt: 301,
      })),
    },
  });
  await act(() => account.deliverAccountNotice({ kind: "reconcile" }));
  await waitFor(() =>
    expect(account.visits.snapshot().get(general)?.counts.lastViewedAt).toBe(
      301,
    ),
  );
  const post = {
    ...root,
    id: "p".repeat(26),
    rootId: null,
    userId: foreign,
    createAt: 400,
    message: "Later group mention",
    messageSource: null,
  };
  account.recordChannelVisit.mockClear();
  await act(() =>
    account.deliverAccountNotice({
      kind: "postActivity",
      post: {
        kind: "created",
        channelId: general,
        rootId: null,
        postId: post.id,
      },
      channelIds: [],
      deletedReply: false,
    }),
  );
  await act(async () =>
    account.notifyChannelHistoryChanged(
      general,
      new AbortController().signal,
      [{ kind: "save", ...post }],
      [post.id],
    ),
  );
  await account.visits.afterPending(async () => {});
  expect(account.recordChannelVisit).not.toHaveBeenCalled();
});

test("only a fresh event queue checks the held membership in the open channel", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1180);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const account = mount(true, true, { accountEvents: true });
  await screen.findByText(root.message);
  await waitFor(() =>
    expect(account.recordChannelVisit).toHaveBeenCalledWith(team.id, general),
  );
  const [, , socket, audience] = account.observeChannelEvents.mock.calls[0];
  const fresh = (generation: number) =>
    audience?.({
      kind: "policyChanged",
      policyGeneration: generation,
      freshQueue: true,
    });
  await act(async () => fresh(1));
  expect(account.checkChannelMember).not.toHaveBeenCalled();
  const remoteMark = () =>
    account.deliverAccountNotice({
      kind: "channelReadIntent",
      scope: "channelUnread",
      channelId: general,
      postId: root.id,
      lastViewedAt: 299,
      msgCount: 2,
      msgCountRoot: 2,
      mentionCount: 1,
      mentionCountRoot: 1,
      urgentMentionCount: 0,
    });
  await act(remoteMark);
  account.recordChannelVisit.mockClear();
  await act(async () => {
    socket?.(null);
    socket?.("resumed");
    audience?.({ kind: "policyChanged", policyGeneration: 2 });
  });
  expect(account.checkChannelMember).not.toHaveBeenCalled();
  const held = deferred<void>();
  account.checkChannelMember.mockImplementationOnce(
    async (_team, _channel, _signal, primary) => {
      await held.promise;
      primary?.(301);
      return null;
    },
  );
  await act(async () => {
    fresh(3);
    fresh(3);
  });
  expect(account.checkChannelMember).toHaveBeenCalledExactlyOnceWith(
    team.id,
    general,
    expect.any(AbortSignal),
    expect.any(Function),
  );
  await act(remoteMark);
  await act(async () => held.resolve());
  const post = {
    ...root,
    id: "p".repeat(26),
    rootId: null,
    userId: foreign,
    createAt: 400,
    message: "After phone read",
    messageSource: null,
  };
  const publish = (id: string) =>
    act(async () => {
      await account.deliverAccountNotice({
        kind: "postActivity",
        post: { kind: "created", channelId: general, rootId: null, postId: id },
        channelIds: [],
        deletedReply: false,
      });
      account.notifyChannelHistoryChanged(
        general,
        new AbortController().signal,
        [{ kind: "save", ...post, id }],
        [id],
      );
      await account.visits.afterPending(async () => {});
    });
  await publish(post.id);
  expect(account.recordChannelVisit).not.toHaveBeenCalled();
  const phoneRead = deferred<void>();
  account.checkChannelMember.mockImplementationOnce(
    async (_team, _channel, signal, primary) => {
      await phoneRead.promise;
      if (!signal?.aborted) primary?.(301);
      return null; // A simultaneous catalog can supersede the SQLite write.
    },
  );
  await act(async () => fresh(4));
  if (!isMobile) {
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    await screen.findByRole("textbox", { name: "Reply in thread…" });
  }
  await act(async () => phoneRead.resolve());
  expect(account.recordChannelVisit).not.toHaveBeenCalled();
  await publish("q".repeat(26));
  expect(account.recordChannelVisit).toHaveBeenCalledExactlyOnceWith(
    team.id,
    general,
  );
  // Android can replay an already confirmed creation after the observer resumes.
  await publish("q".repeat(26));
  expect(account.recordChannelVisit).toHaveBeenCalledTimes(1);
  await act(async () => fresh(5));
  expect(account.checkChannelMember).toHaveBeenCalledTimes(2);
});

test.each([947, 1180])(
  "a peer mention and an ignored join renew once when the channel is visible at %i px",
  async (width) => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const account = mount(true, true, { accountEvents: true });
    await screen.findByText(root.message);
    await waitFor(() =>
      expect(account.recordChannelVisit).toHaveBeenCalledWith(team.id, general),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const back = await screen.findByRole("button", {
      name: width === 947 ? "Back to channel" : "Close thread",
    });
    account.recordChannelVisit.mockClear();
    const mention = {
      ...root,
      kind: "save" as const,
      messageSource: null,
      id: "p".repeat(26),
      rootId: null,
      userId: foreign,
      type: "",
    };
    const joined = {
      ...mention,
      id: "j".repeat(26),
      type: "system_add_to_channel",
    };
    await act(async () => {
      for (const row of [mention, joined]) {
        await account.deliverAccountNotice({
          kind: "postActivity",
          channelIds: [general],
          deletedReply: false,
          post: {
            kind: "created",
            channelId: general,
            postId: row.id,
            rootId: null,
            visit:
              row === joined
                ? {
                    own: false,
                    type: row.type,
                    fromWebhook: false,
                    addedSelf: false,
                  }
                : undefined,
          },
        });
      }
      await account.visits.afterPending(async () => {});
      expect(account.recordChannelVisit).not.toHaveBeenCalled();
      account.notifyChannelHistoryChanged(
        general,
        new AbortController().signal,
        [mention, joined],
        [mention.id, joined.id],
      );
      await account.visits.afterPending(async () => {});
    });
    if (width === 947) {
      expect(account.recordChannelVisit).not.toHaveBeenCalled();
      fireEvent.click(back);
      await account.visits.afterPending(async () => {});
    }
    expect(account.recordChannelVisit).toHaveBeenCalledExactlyOnceWith(
      team.id,
      general,
    );
  },
);

test("a bot mention in the open channel renews its visit without navigating away", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const account = mount(true, true, { accountEvents: true, second: true });
  const first = await screen.findByText(root.message);
  await waitFor(() =>
    expect(account.recordChannelVisit).toHaveBeenCalledWith(
      expect.any(String),
      general,
    ),
  );
  account.recordChannelVisit.mockClear();
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  const post = { ...liveRoot, audience: { mentioned: true, following: false } };
  const address = (row: ChannelPostChange) => {
    if (row.kind === "edited") return;
    return account.deliverAccountNotice({
      kind: "postActivity",
      channelIds: [],
      deletedReply: false,
      post: {
        kind: row.kind,
        postId: row.postId,
        channelId: row.channelId,
        rootId: row.rootId,
      },
    });
  };
  const publish = (changes: ChannelPostChange[]) =>
    act(async () => {
      for (const change of changes) await address(change);
      await account.deliverAccountNotice({ kind: "posts", changes });
    });
  await publish([{ ...post, channelId: design }, liveReply]);
  expect(account.recordChannelVisit).not.toHaveBeenCalled();
  // The socket has the address, but the replica still serves the previous page.
  await publish([post]);
  expect(account.recordChannelVisit).not.toHaveBeenCalled();
  const feed = first.closest(".timeline-scroll");
  if (!feed) throw Error("Missing open channel timeline");
  Object.defineProperties(feed, {
    clientHeight: { value: 400 },
    scrollHeight: { value: 400 },
  });
  const sidebar: TeamSidebar = await account.readTeamSidebar();
  const channel = sidebar.data.channels.find((row) => row.id === general);
  if (!channel) throw Error("Missing open channel");
  const unread = {
    ...channel,
    totalMsgCount: 11,
    totalMsgCountRoot: 11,
    msgCount: 10,
    msgCountRoot: 10,
    mentionCount: 1,
    mentionCountRoot: 1,
  };
  account.recordChannelVisit.mockResolvedValue(
    channelReadReceipt({
      channel: {
        ...unread,
        msgCount: 11,
        msgCountRoot: 11,
        mentionCount: 0,
        mentionCountRoot: 0,
      },
      memberOrder: "52",
    }),
  );
  const slowSidebar = deferred<void>();
  const published = deferred<void>();
  account.refreshReadSidebars.mockImplementation(
    async (_team, _ids, _signal, commit) => {
      await slowSidebar.promise;
      commit([
        channelReadReceipt({
          channel: unread,
          memberOrder: "50",
          totalOrder: "51",
        }),
      ]);
      published.resolve();
    },
  );
  const message = {
    ...root,
    id: post.postId,
    rootId: null,
    userId: foreign,
    createAt: 300,
    updateAt: 300,
    message: "The bot mentioned you",
    messageSource: null,
  };
  const page = await account.readChannelWindow({
    channelId: general,
    kind: "latest",
    collapsedThreads: true,
    limit: 60,
  });
  if (!page) throw Error("Missing open channel history");
  account.refreshChannelHistory.mockImplementation(async (_query, signal) => {
    account.readChannelWindow.mockResolvedValue({
      ...page,
      posts: [message, ...page.posts],
    });
    account.notifyChannelHistoryChanged(general, signal, [
      { kind: "save", ...message },
    ]);
    return { kind: "applied" };
  });
  // The missing body now arrives on an independent signed refresh with no new posted event.
  await act(() => account.deliverAccountNotice({ kind: "reconcile" }));
  await waitFor(() =>
    expect(account.recordChannelVisit).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      general,
    ),
  );
  await act(async () => {
    slowSidebar.resolve();
    await published.promise;
  });
  const selected = document.querySelector(
    ".sidebar-conversation-row[aria-current]",
  );
  expect(selected?.textContent).toContain("General");
  expect(selected?.hasAttribute("data-unread")).toBe(false);
  await screen.findByText(message.message);
  account.refreshReadSidebars.mockResolvedValue(undefined);
  const remoteMark = {
    scope: "channelUnread" as const,
    channelId: general,
    postId: message.id,
    lastViewedAt: message.createAt - 1,
    msgCount: 10,
    msgCountRoot: 10,
    mentionCount: 1,
    mentionCountRoot: 1,
    urgentMentionCount: 0,
  };
  account.recordChannelVisit.mockClear();
  const savedPage = page;
  async function checkHeldPost(
    id: string,
    text: string,
    duringRead: () => Promise<void>,
  ) {
    const next = {
      ...message,
      id,
      message: text,
      createAt: 350,
      updateAt: 350,
    };
    const entered = deferred<void>();
    const release = deferred<void>();
    account.refreshChannelHistory.mockImplementation(async (_query, signal) => {
      entered.resolve();
      await release.promise;
      account.readChannelWindow.mockResolvedValue({
        ...savedPage,
        posts: [next, message, ...savedPage.posts],
      });
      account.notifyChannelHistoryChanged(
        general,
        signal,
        [{ kind: "save", ...next }],
        [id],
      );
      return { kind: "applied" };
    });
    let receiving!: Promise<void>;
    await act(async () => {
      const arriving = { ...post, postId: id };
      await address(arriving);
      receiving = account.deliverAccountNotice({
        kind: "posts",
        changes: [arriving],
      });
      await entered.promise;
    });
    await act(async () => {
      await duringRead();
      release.resolve();
      await receiving;
    });
    expect(
      account.recordChannelVisit.mock.calls.filter(
        ([, channel]) => channel === general,
      ),
    ).toHaveLength(0);
  }
  const removed = "n".repeat(26);
  await checkHeldPost(removed, "Deleted during history read", async () => {
    await address({
      kind: "deleted",
      channelId: general,
      postId: removed,
      rootId: null,
    });
  });
  await checkHeldPost("o".repeat(26), "After a remote unread", () =>
    account.deliverAccountNotice({ kind: "channelReadIntent", ...remoteMark }),
  );
  await act(() =>
    account.deliverAccountNotice({ kind: "ownReadChange", ...remoteMark }),
  );
  await screen.findByText("After a remote unread");
  expect(
    account.recordChannelVisit.mock.calls.filter(([, id]) => id === general),
  ).toHaveLength(0);
  // The addressed member check can see a later read without a view broadcast.
  account.refreshReadSidebars.mockImplementation(
    async (_team, ids, _signal, commit, _check, _catalog, observation) => {
      if (!ids?.includes(general)) return;
      const mark = channelReadReceipt({
        channel: {
          ...unread,
          lastViewedAt: message.createAt + 1,
          mentionCount: 0,
          mentionCountRoot: 0,
        },
        memberOrder: "60",
      });
      observation?.confirm(mark);
      commit([mark]);
    },
  );
  await act(() =>
    account.deliverAccountNotice({ kind: "ownReadChange", ...remoteMark }),
  );
  const views = () =>
    account.recordChannelVisit.mock.calls.filter(([, id]) => id === general);
  expect(views()).toHaveLength(0);
  const later = {
    ...message,
    id: "p".repeat(26),
    createAt: 400,
    message: "After reading on the other device",
  };
  account.refreshChannelHistory.mockImplementation(async (_query, signal) => {
    account.readChannelWindow.mockResolvedValue({
      ...savedPage,
      posts: [later, message, ...savedPage.posts],
    });
    account.notifyChannelHistoryChanged(
      general,
      signal,
      [{ kind: "save", ...later }],
      [later.id],
    );
    return { kind: "applied" };
  });
  await publish([{ ...post, postId: later.id }]);
  await screen.findByText(later.message);
  await waitFor(() => expect(views()).toHaveLength(1));
  expect(first.isConnected).toBe(true);
});

test.each([
  { label: "ordinary post", expected: true },
  { label: "flat reply", collapsed: false, rootPost: false, expected: true },
  { label: "collapsed reply", rootPost: false, expected: false },
  { label: "muted channel", muted: true, expected: false },
  { label: "muted mention", muted: true, mentions: 1, expected: true },
  { label: "direct message", direct: true, expected: true },
])(
  "a new post updates the neighboring sidebar row for $label",
  async ({
    collapsed = true,
    muted,
    rootPost = true,
    mentions = 0,
    direct,
    expected,
  }) => {
    const account = mount(collapsed, true, {
      accountEvents: true,
      second: true,
      mutedDesign: muted,
      directDesign: direct,
    });
    const active = await screen.findByText(root.message);
    const saved: TeamSidebar = await account.readTeamSidebar();
    const row = saved.data.channels.find((r) => r.id === design);
    if (!row) throw Error("Missing neighboring channel");
    const unread = {
      ...row,
      totalMsgCount: 10,
      totalMsgCountRoot: rootPost ? 10 : 9,
      mentionCount: mentions,
      mentionCountRoot: mentions,
      msgCount: 9,
      msgCountRoot: 9,
      lastViewedAt: 50,
    };
    account.refreshReadSidebars.mockImplementation(
      async (_team, ids, _signal, publish) => {
        expect(ids).toEqual([design]);
        publish([
          channelReadReceipt({
            channel: unread,
            memberOrder: "55",
            totalOrder: "55",
          }),
        ]);
      },
    );
    const neighbor = () =>
      document.querySelector<HTMLButtonElement>(
        ".sidebar-conversation-row:not([aria-current])",
      );
    expect(neighbor()?.hasAttribute("data-unread")).toBeFalsy();
    await act(() =>
      account.deliverAccountNotice({
        kind: "posts",
        changes: [{ ...liveRoot, channelId: design }],
      }),
    );
    expect(account.refreshReadSidebars).toHaveBeenCalled();
    const target = neighbor();
    if (!target)
      throw Error("Missing neighboring sidebar row after signed read");
    expect(target.hasAttribute("data-unread")).toBe(expected);
    if (mentions) expect(target.textContent).toContain(String(mentions));
    expect(active.isConnected).toBe(true);
  },
);

test.each([0, 1])(
  "deleting a reply while another channel is open leaves %i unread threads",
  async (remaining) => {
    const account = mount(true, true, { accountEvents: true });
    const nav = await screen.findByRole("button", {
      name: /^Threads, unread discussions: 1/,
    });
    account.readFollowedThreadTotals.mockResolvedValue({
      total: 2,
      totalUnreadThreads: remaining,
      totalUnreadMentions: 0,
      totalUnreadUrgentMentions: 0,
    });

    await act(() =>
      account.deliverAccountNotice({
        kind: "posts",
        changes: [
          {
            kind: "deleted",
            channelId: design,
            postId: reply.id,
            rootId: root.id,
          },
        ],
      }),
    );
    expect(!!nav.querySelector(".workspace-unread")).toBe(Boolean(remaining));
    expect(account.readFollowedThreads).toHaveBeenCalledTimes(2);
  },
);

test("the neighboring channel shows its first unread count while newer post batches are still arriving", async () => {
  const account = mount(true, true, { accountEvents: true, second: true });
  await screen.findByText(root.message);
  const saved: TeamSidebar = await account.readTeamSidebar();
  const row = saved.data.channels.find((r) => r.id === design);
  if (!row) throw Error("Missing neighboring channel");
  const receipt = channelReadReceipt({
    channel: {
      ...row,
      totalMsgCount: 10,
      totalMsgCountRoot: 10,
      msgCount: 9,
      msgCountRoot: 9,
      lastViewedAt: 50,
    },
    memberOrder: "55",
    totalOrder: "55",
  });
  const first = deferred<void>(),
    trailing = deferred<void>();
  const signals: AbortSignal[] = [];
  account.refreshReadSidebars.mockImplementation(
    async (_team, _ids, delivery, publish, check) => {
      await check(
        `channel/${design}`,
        async (signal) => {
          signals.push(signal);
          await (signals.length === 1 ? first : trailing).promise;
          signal.throwIfAborted();
          publish([receipt]);
        },
        delivery,
      );
    },
  );
  const post = () =>
    act(() =>
      account.deliverAccountNotice({
        kind: "posts",
        changes: [{ ...liveRoot, channelId: design }],
      }),
    );
  try {
    await post();
    await waitFor(() => expect(signals).toHaveLength(1));
    for (let i = 0; i < 8; i++) await post();
    expect(signals[0].aborted).toBe(false);
    await act(async () => first.resolve());
    await waitFor(() =>
      expect(
        document
          .querySelector(".sidebar-conversation-row:not([aria-current])")
          ?.hasAttribute("data-unread"),
      ).toBe(true),
    );
    await waitFor(() => expect(signals).toHaveLength(2));
  } finally {
    await act(async () => {
      first.resolve();
      trailing.resolve();
    });
  }
});

test.runIf(isAndroid)(
  "a member count update preserves the transition into channel info",
  async () => {
    const motion = compactScreenMotion();
    const cancel = vi.fn();
    motion.mockImplementation(() => cancel);
    const account = mount(true);
    const count = deferred<number>();
    account.readChannelMemberCount.mockReturnValue(count.promise);
    const info = await screen.findByRole("button", { name: "Channel info" });
    fireEvent.click(info);
    const pane = await screen.findByRole("complementary", {
      name: "About this channel",
    });
    expect(motion).toHaveBeenLastCalledWith(pane, "forward");
    cancel.mockClear();
    await act(async () => count.resolve(23));
    expect(account.readChannelMemberCount).toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  },
);

test("a compact thread covers its channel timeline for live sidebar marks", async () => {
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("innerHeight", 844);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  compactScreenMotion();
  const account = mount(true, true, { accountEvents: true });
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  await screen.findByRole("complementary", { name: "Thread" });
  expect(
    document.querySelector(".channels-panes")?.getAttribute("data-page"),
  ).toBe("thread");
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  account.refreshReadSidebars.mockClear();
  await act(() =>
    account.deliverAccountNotice({
      kind: "posts",
      changes: [{ ...liveRoot, channelId: general }],
    }),
  );
  expect(account.refreshReadSidebars.mock.calls.map((args) => args[1])).toEqual(
    [[general]],
  );
});

test("marking a reply unread confirms the open bell before any follow echo", async () => {
  const { account, openThread, target } = liveWorkspace();
  account.readThreadPage.mockResolvedValue({
    ...page,
    root: { ...root, isFollowing: true },
  });
  const panel = await openThread();
  const pane = within(panel);
  const bell = await pane.findByRole("button", {
    name: "Follow thread",
    pressed: true,
  });
  const owner = target();
  await act(() =>
    owner.apply(
      {
        kind: "followedThreadsChanged",
        change: "following",
        threadId: root.id,
        following: false,
      },
      owner.signal,
    ),
  );
  expect(bell.getAttribute("aria-pressed")).toBe("false");
  account.markThreadUnreadFromPost.mockResolvedValue({
    id: root.id,
    lastViewedAt: reply.createAt - 1,
    unreadReplies: 1,
    unreadMentions: 0,
  });
  fireEvent.click(await rowActions(reply.message, panel));
  fireEvent.click(
    (await savingMenu()).getByRole("button", { name: "Mark as unread" }),
  );
  await pane.findByRole("separator", { name: "Unread replies" });
  expect(bell.getAttribute("aria-pressed")).toBe("true");
  expect(account.setThreadFollowing).not.toHaveBeenCalled();
});

test("a remote unfollow during a delayed manual unread receipt keeps the server's subscription", async () => {
  const { account, openThread, target } = liveWorkspace();
  account.readThreadPage.mockResolvedValue({
    ...page,
    root: { ...root, isFollowing: true },
  });
  const held =
    deferred<Awaited<ReturnType<Connection["markThreadUnreadFromPost"]>>>();
  account.markThreadUnreadFromPost.mockReturnValueOnce(held.promise);
  const panel = await openThread();
  const pane = within(panel);
  const bell = await pane.findByRole("button", {
    name: "Follow thread",
    pressed: true,
  });
  fireEvent.click(await rowActions(reply.message, panel));
  fireEvent.click(
    (await savingMenu()).getByRole("button", { name: "Mark as unread" }),
  );
  await waitFor(() =>
    expect(account.markThreadUnreadFromPost).toHaveBeenCalledOnce(),
  );
  const owner = target();
  await act(() =>
    owner.apply(
      {
        kind: "followedThreadsChanged",
        change: "following",
        threadId: root.id,
        following: false,
      },
      owner.signal,
    ),
  );
  expect(bell.getAttribute("aria-pressed")).toBe("false");
  account.readThreadPage
    .mockClear()
    .mockResolvedValue({ ...page, root: { ...root, isFollowing: false } });
  await act(async () =>
    held.resolve({
      id: root.id,
      lastViewedAt: reply.createAt - 1,
      unreadReplies: 1,
      unreadMentions: 0,
    }),
  );
  await pane.findByRole("separator", { name: "Unread replies" });
  expect(bell.getAttribute("aria-pressed")).toBe("false");
  expect(
    account.readThreadPage.mock.calls.filter(([scope]) => scope.perPage === 1),
  ).toHaveLength(1);
  expect(account.setThreadFollowing).not.toHaveBeenCalled();
});

test("the sidebar receives root posts in the channel of an open Global Threads discussion", async () => {
  const account = mount(true, true, { accountEvents: true });
  const source = inboxRow(account);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Review this build/ }),
  );
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  await waitFor(() => expect(account.readThreadPage).toHaveBeenCalled());
  account.refreshReadSidebars.mockClear();
  const [, , , , , historyChannel] = account.observeChannelEvents.mock.calls[0];
  expect(historyChannel?.()).toBe(source.channelId);
  await act(() =>
    account.deliverAccountNotice({
      kind: "posts",
      changes: [{ ...liveRoot, channelId: source.channelId }],
    }),
  );
  expect(account.refreshReadSidebars.mock.calls.map((args) => args[1])).toEqual(
    [[source.channelId]],
  );
  expect(pane.isConnected).toBe(true);
});

test.each(["channel", "Threads"])(
  "remote subscription changes update only the matching open bell from %s",
  async (entry) => {
    const { account, openThread, target } = liveWorkspace();
    const source = entry === "Threads" ? inboxRow(account) : root;
    account.readFollowedThreadState.mockResolvedValue({
      id: source.id,
      following: true,
      lastViewedAt: 200,
      unreadReplies: 0,
      unreadMentions: 0,
    });
    account.readThreadPage.mockResolvedValue({
      ...page,
      root: {
        ...source,
        rootId: "",
        messageSource: undefined,
        isFollowing: true,
      },
      replies: [{ ...reply, rootId: source.id, channelId: source.channelId }],
    });
    if (entry === "Threads") {
      fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
      fireEvent.click(
        await screen.findByRole("button", { name: /Review this build/ }),
      );
    }
    const pane = within(
      entry === "channel"
        ? await openThread()
        : await screen.findByRole("complementary", { name: "Thread" }),
    );
    const bell = await pane.findByRole("button", {
      name: "Follow thread",
      pressed: true,
    });
    async function remote(threadId: string, following: boolean) {
      const owner = target();
      await act(() =>
        owner.apply(
          {
            kind: "followedThreadsChanged",
            change: "following",
            threadId,
            following,
          },
          owner.signal,
        ),
      );
    }
    await remote(reply.id, false);
    expect(bell.getAttribute("aria-pressed")).toBe("true");
    account.readFollowedThreads.mockResolvedValue({
      items: [],
      nextBefore: null,
    });
    await remote(source.id, false);
    expect(bell.getAttribute("aria-pressed")).toBe("false");
    await remote(source.id, true);
    expect(bell.getAttribute("aria-pressed")).toBe("true");
    expect(account.setThreadFollowing).not.toHaveBeenCalled();
  },
);

test("a direct conversation stays open while a followed reply updates the Threads navigation", async () => {
  const eventSlot: { current: OpenEventTarget | null } = { current: null };
  const account = mount(true, true, { direct: "D", eventSlot });
  const counts = {
    total: 2,
    totalUnreadThreads: 0,
    totalUnreadMentions: 0,
    totalUnreadUrgentMentions: 0,
  };
  account.readFollowedThreadTotals.mockResolvedValue(counts);
  const channel = await screen.findByText(root.message);
  const nav = await screen.findByRole("button", { name: "Threads" });
  expect(nav.querySelector(".workspace-unread")).toBeNull();
  account.readFollowedThreadTotals.mockResolvedValue({
    ...counts,
    totalUnreadThreads: 1,
  });
  async function updated() {
    const owner = eventSlot.current;
    if (!owner) throw Error("Missing mounted conversation");
    await act(async () =>
      owner.apply(
        { kind: "followedThreadsChanged", change: "updated" },
        owner.signal,
      ),
    );
  }
  await updated();
  expect(nav.querySelector(".workspace-unread")).toBeTruthy();
  await updated();
  expect(nav.getAttribute("aria-label")).toMatch(/: 1$/);
  account.readFollowedThreadTotals.mockResolvedValue({
    ...counts,
    totalUnreadThreads: 1,
    totalUnreadMentions: 2,
  });
  await updated();
  expect(nav.querySelector(".workspace-count")?.textContent).toBe("2");
  account.readFollowedThreadTotals.mockResolvedValue(counts);
  await updated();
  expect(nav.getAttribute("aria-label")).toBe("Threads");
  expect(channel.isConnected).toBe(true);
  expect(account.readFollowedThreads).toHaveBeenCalledTimes(5);
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
});

test("opening Threads joins the acknowledged team read", async () => {
  const account = mount(true, true, { accountEvents: true });
  await screen.findByText(root.message);
  const page =
    deferred<Awaited<ReturnType<Connection["readFollowedThreads"]>>>();
  const read = account.readFollowedThreads
    .mockClear()
    .mockReturnValueOnce(page.promise);
  await act(() =>
    account.deliverAccountNotice({
      kind: "ownReadChange",
      scope: "teamThreads",
      teamId: team.id,
      timestamp: null,
    }),
  );
  const signal = read.mock.calls[0][1];
  fireEvent.click(screen.getByRole("button", { name: /^Threads/ }));
  expect(signal?.aborted).toBe(false);
  await act(async () =>
    page.resolve({
      items: [inboxItem({ ...localRoot(), message: "Signed list" })],
      nextBefore: null,
    }),
  );
  expect(
    await screen.findByRole("button", { name: /Signed list/ }),
  ).toBeTruthy();
  expect(read).toHaveBeenCalledOnce();
});

test.each(["thread", "teamThreads"] as const)(
  "a remote %s read updates a shared DM in another team and preserves an open draft",
  async (scope) => {
    const { account, target } = liveWorkspace();
    const post = unreadInbox(account, true);
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    await screen.findByRole("button", { name: /Review this build/ });
    const signalRead = async (changedTeam: string) => {
      const owner = target();
      await act(async () =>
        owner.apply(
          {
            kind: "ownReadChange",
            ...(scope === "teamThreads"
              ? { scope, teamId: changedTeam, timestamp: null }
              : {
                  scope,
                  teamId: changedTeam,
                  threadId: post.id,
                  channelId: post.channelId,
                  timestamp: 125,
                  unreadReplies: 0,
                  unreadMentions: 0,
                  previousUnreadReplies: 1,
                  previousUnreadMentions: 0,
                }),
          },
          owner.signal,
        ),
      );
    };
    account.readFollowedThreads.mockClear();
    const renamed = { ...post, message: "Signed row after reading elsewhere" };
    account.readFollowedThreads.mockResolvedValue({
      items: [
        { ...inboxItem(renamed), unreadReplies: 0 },
        inboxItem({ ...localRoot(), message: "Local channel still unread" }),
      ],
      nextBefore: null,
    });
    await signalRead("q".repeat(26));
    expect(
      (
        await screen.findByRole("button", {
          name: /Local channel still unread/,
        })
      ).closest("[data-unread]"),
    ).toBeTruthy();
    const updated = await screen.findByRole("button", {
      name: /Signed row after reading elsewhere/,
    });
    expect(updated.closest("[data-unread]")).toBeNull();
    expect(account.readFollowedThreads).toHaveBeenCalledOnce();
    fireEvent.click(updated);
    const pane = await screen.findByRole("complementary", { name: "Thread" });
    const editor = await within(pane).findByRole("textbox", {
      name: "Reply in thread…",
    });
    fireEvent.change(editor, { target: { value: "A draft on this device" } });
    const before = account.markFollowedThreadRead.mock.calls.length;
    await signalRead(team.id);
    expect(screen.getByRole("complementary", { name: "Thread" })).toBe(pane);
    expect(
      within(pane).getByRole("textbox", { name: "Reply in thread…" }),
    ).toHaveProperty("value", "A draft on this device");
    expect(account.markFollowedThreadRead).toHaveBeenCalledTimes(before);
  },
);

test.each([403, 404])(
  "a reconnect denial of the open team (%i) checks its signed roster",
  async (status) => {
    const account = mount(true, true, { accountEvents: true });
    await screen.findByText(root.message);
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    account.refreshTeamSidebar.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status })),
    );
    await act(() => account.deliverAccountNotice({ kind: "reconcile" }));
    expect(account.refreshJoinedTeams).toHaveBeenCalledExactlyOnceWith(
      expect.any(AbortSignal),
      "passive",
    );
    expect(screen.queryByText(root.message)).toBeNull();
    expect(account.refreshJoinedTeams.mock.calls[0][0].aborted).toBe(false);
    account.refreshTeamSidebar.mockResolvedValue(true);
    await act(() => account.deliverAccountNotice({ kind: "reconcile" }));
    expect(await screen.findByText(root.message)).toBeTruthy();
  },
);

test("personal channel events refresh the signed sidebar even while only the Threads list is open", async () => {
  const account = mount(true, true, { accountEvents: true });
  inboxRow(account);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  await screen.findByRole("button", { name: /Review this build/ });
  const delivery = new AbortController();
  await act(async () =>
    account.deliverAccountNotice(
      {
        kind: "ownReadChange",
        scope: "channelViews",
        channelTimes: { [general]: 125 },
      },
      delivery.signal,
    ),
  );
  expect(account.refreshReadSidebars).toHaveBeenCalledExactlyOnceWith(
    team.id,
    [general],
    expect.any(AbortSignal),
    expect.any(Function),
    expect.any(Function),
    expect.any(Function),
    undefined, // The Threads list has no open channel membership to confirm.
  );
  expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
});

test.each(["finish", "unmount"] as const)(
  "a held Threads refresh releases the DM and coalesces later notices until %s",
  async (end) => {
    const account = mount(true, true, { direct: "D", accountEvents: true });
    await screen.findByText(root.message);
    await screen.findByRole("button", {
      name: /^Threads, unread discussions: 1/,
    });
    const held =
      deferred<Awaited<ReturnType<Connection["readFollowedThreadTotals"]>>>();
    const totals = {
      total: 2,
      totalUnreadThreads: 0,
      totalUnreadMentions: 0,
      totalUnreadUrgentMentions: 0,
    };
    account.readFollowedThreadTotals
      .mockClear()
      .mockReturnValueOnce(held.promise)
      .mockResolvedValue(totals);
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    const activity = {
      kind: "followedThreadsChanged",
      change: "updated",
    } as const;
    const acknowledged = vi.fn();
    try {
      await act(async () => {
        void account.deliverAccountNotice(activity).then(acknowledged);
      });
      await waitFor(() => expect(acknowledged).toHaveBeenCalledOnce());
      await act(() =>
        account.deliverAccountNotice({ kind: "posts", changes: [liveRoot] }),
      );
      expect(account.refreshChannelHistory).toHaveBeenCalled();
      await act(() => account.deliverAccountNotice(activity));
      await act(() => account.deliverAccountNotice(activity));
      expect(account.readFollowedThreadTotals).toHaveBeenCalledTimes(1);
      if (end === "unmount") {
        const signal = account.readFollowedThreadTotals.mock.calls[0][1];
        account.unmount();
        expect(signal?.aborted).toBe(true);
      }
    } finally {
      await act(async () => held.resolve(totals));
    }
    expect(account.readFollowedThreadTotals).toHaveBeenCalledTimes(
      end === "finish" ? 2 : 1,
    );
  },
);

test.each(["thread notice", "reconnect"])(
  "retiring a %s releases the mounted Threads inbox",
  async (kind) => {
    const { account, target } = liveWorkspace();
    const post = unreadInbox(account);
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    await screen.findByRole("button", { name: /Review this build/ });
    const held =
      deferred<Awaited<ReturnType<Connection["readFollowedThreads"]>>>();
    const started = deferred<AbortSignal | undefined>();
    account.readFollowedThreads.mockImplementationOnce(
      async (_query, signal) => {
        started.resolve(signal);
        return held.promise;
      },
    );
    const delivery = new AbortController();
    const done = vi.fn();
    const notice =
      kind === "reconnect"
        ? { kind: "reconcile" as const }
        : {
            kind: "ownReadChange" as const,
            scope: "teamThreads" as const,
            teamId: team.id,
            timestamp: null,
          };
    let pending!: Promise<void>;
    await act(async () => {
      pending = target().apply(notice, delivery.signal).then(done);
    });
    const active = await started.promise;
    try {
      await act(async () => delivery.abort());
      expect(active?.aborted).toBe(true);
      await waitFor(() => expect(done).toHaveBeenCalledOnce());
      await act(async () => target().apply(notice, target().signal));
      expect(
        screen.getByRole("button", { name: /Review this build/ }),
      ).toBeTruthy();
    } finally {
      await act(async () => {
        held.resolve({ items: [inboxItem(post)], nextBefore: null });
        await pending;
      });
    }
  },
);

test("a held background catalog allows a manual unread write in the open channel", async () => {
  const account = mount(true, true, { accountEvents: true });
  const button = await rowActions(root.message);
  const entered = deferred<void>();
  const held = deferred<void>();
  account.refreshReadSidebars.mockImplementationOnce(async () => {
    entered.resolve();
    await held.promise;
  });
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  account.recordChannelUnread.mockResolvedValue(null);

  let pending!: Promise<void>;
  await act(async () => {
    pending = account.deliverAccountNotice({ kind: "reconcile" });
  });
  await entered.promise;
  try {
    fireEvent.click(button);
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
  } finally {
    await act(async () => {
      held.resolve();
      await pending;
    });
  }
});

test("the open DM accepts current member and message counts from a later background catalog", async () => {
  const account = mount(true, true, { direct: "D", accountEvents: true });
  await screen.findByText(root.message);
  const saved: TeamSidebar = await account.readTeamSidebar();
  function snapshot(order: string, total: number, mentions: number) {
    return {
      ...saved,
      memberOrders: { [general]: order },
      totalOrders: { [general]: order },
      data: {
        ...saved.data,
        channels: saved.data.channels.map((room) =>
          room.id === general
            ? {
                ...room,
                msgCount: 3,
                msgCountRoot: 3,
                totalMsgCount: total,
                totalMsgCountRoot: total,
                mentionCount: mentions,
                mentionCountRoot: mentions,
              }
            : room,
        ),
      },
    };
  }
  account.readTeamSidebar.mockResolvedValue(snapshot("41", 3, 1));
  account.refreshTeamSidebar.mockResolvedValue(true);
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  const background = deferred<void>();
  account.refreshReadSidebars.mockImplementationOnce(async (...args) => {
    const [, , , publish] = args;
    await account.reconcileMountedCatalog(...args);
    await background.promise;
    publish(personalReadReceipts(snapshot("42", 4, 0)));
  });
  let done!: Promise<void>;
  await act(async () => {
    done = account.deliverAccountNotice({ kind: "reconcile" });
  });
  try {
    expect(
      await screen.findByRole("button", { name: "Direct message Mentions: 1" }),
    ).toBeTruthy();
  } finally {
    await act(async () => {
      background.resolve();
      await done;
    });
  }
  expect(
    screen.queryByRole("button", { name: "Direct message Mentions: 1" }),
  ).toBeNull();
  const row = screen.getByRole("button", { name: /^Direct message/ });
  expect(row.getAttribute("data-unread")).toBe("true");
  expect(screen.getByText(root.message)).toBeTruthy();
});

test("returning to Threads reads signed state once even without a socket notice", async () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { account } = liveWorkspace();
  const post = unreadInbox(account);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  await screen.findByRole("button", { name: /Review this build/ });
  account.readFollowedThreads.mockClear();
  account.refreshTeamSidebar.mockClear();
  focused.mockReturnValue(false);
  fireEvent(window, new Event("blur"));
  account.readFollowedThreads.mockResolvedValue({
    items: [{ ...inboxItem(post), unreadReplies: 0 }],
    nextBefore: null,
  });
  const locate = () =>
    screen.getByRole("button", { name: /Review this build/ });
  expect(locate().closest("[data-unread]")).toBeTruthy();
  focused.mockReturnValue(true);
  fireEvent(window, new Event("focus"));
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(locate().closest("[data-unread]")).toBeNull());
  expect(account.readFollowedThreads).toHaveBeenCalledOnce();
  expect(account.refreshTeamSidebar).toHaveBeenCalledOnce();
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
});

test.each([403, 404])(
  "reconnect commits an accessible team's counters after a %i withdraws the open team's panel",
  async (status) => {
    const account = mount(true, true, { accountEvents: true });
    await screen.findByText(root.message);
    const started = deferred<void>(),
      held = deferred<void>();
    const commit = vi.fn();
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    account.refreshTeamSidebar.mockImplementationOnce(async () => {
      await started.promise;
      throw new ResponseError(new Response(null, { status }));
    });
    account.refreshReadSidebars.mockImplementationOnce(async (...args) => {
      const visible = account.reconcileMountedCatalog(...args);
      started.resolve();
      await held.promise;
      args[2].throwIfAborted();
      commit();
      await visible;
    });
    let done!: Promise<void>;
    await act(async () => {
      done = account.deliverAccountNotice({ kind: "reconcile" });
    });
    try {
      await waitFor(() =>
        expect(account.refreshJoinedTeams).toHaveBeenCalledOnce(),
      );
      expect(screen.queryByText(root.message)).toBeNull();
      expect(commit).not.toHaveBeenCalled();
    } finally {
      await act(async () => {
        held.resolve();
        await done;
      });
    }
    expect(commit).toHaveBeenCalledOnce();
    expect(account.refreshReadSidebars).toHaveBeenCalledOnce();
  },
);

test("bulk thread reading names its scope, handles a lost receipt and only checks on retry", async () => {
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
    throw new TypeError("AbortSignal.timeout is unavailable in this WebView");
  });
  const account = mount(true);
  const post = unreadInbox(account);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  await screen.findByRole("button", { name: /Review this build/ });
  const all = await screen.findByRole("button", {
    name: "Mark all discussions as read",
  });
  fireEvent.click(all);
  const prompt = within(
    await screen.findByRole("dialog", {
      name: "Mark all discussions as read?",
    }),
  );
  expect(
    prompt.getByText(/direct and group messages across all teams/),
  ).toBeTruthy();
  const cancel = prompt.getByRole("button", { name: "Cancel" });
  expect(document.activeElement).toBe(cancel);
  fireEvent.click(cancel);
  expect(document.activeElement).toBe(all);
  expect(account.markTeamThreadsRead).not.toHaveBeenCalled();
  fireEvent.click(all);
  account.markTeamThreadsRead.mockRejectedValueOnce(Error("Lost receipt"));
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "Mark as read",
    }),
  );
  const check = await screen.findByRole("button", {
    name: "Check read status",
  });
  expect(
    screen
      .getByText("Couldn’t confirm the read status.")
      .closest('[role="status"]'),
  ).toBeTruthy();
  expect(account.markTeamThreadsRead).toHaveBeenCalledExactlyOnceWith(
    team.id,
    expect.any(AbortSignal),
  );
  account.readFollowedThreads.mockResolvedValue({
    items: [{ ...inboxItem(post), unreadReplies: 0 }],
    nextBefore: null,
  });
  expect(document.activeElement).toBe(check);
  await act(async () => account.setDirectoryScope({ teamId: foreign }));
  await act(async () => account.setDirectoryScope({ teamId: team.id }));
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  const recovery = await screen.findByRole("button", {
    name: "Check read status",
  });
  const reads = account.readFollowedThreadTotals.mock.calls.length;
  fireEvent.click(recovery);
  await waitFor(() =>
    expect(account.readFollowedThreadTotals.mock.calls.length).toBeGreaterThan(
      reads,
    ),
  );
  await screen.findByRole("button", { name: "Mark all discussions as read" });
  expect(account.markTeamThreadsRead).toHaveBeenCalledTimes(1);
  expect(
    screen
      .getByRole("button", { name: /Review this build/ })
      .closest("[data-unread]"),
  ).toBeNull();
});

test("a confirmed team read keeps its account lifetime after switching teams", async () => {
  const account = mount(true);
  unreadInbox(account);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  const held = deferred<void>();
  account.markTeamThreadsRead.mockReturnValueOnce(held.promise);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all discussions as read" }),
  );
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "Mark as read",
    }),
  );
  const signal = account.markTeamThreadsRead.mock.calls[0]?.[1];
  try {
    await act(async () => account.setDirectoryScope({ teamId: foreign }));
    expect(signal?.aborted).toBe(false);
    expect(signal).toBe(account.lifetime);
  } finally {
    await act(async () => held.resolve());
  }
});
test("a category reports partial receipts even if its first readback fails", async () => {
  const account = mount(true, true, {
    unreadCategory: true,
    accountEvents: true,
  });
  const button = await screen.findByRole("button", {
    name: "Actions for Channels",
  });
  const saved: TeamSidebar = await account.readTeamSidebar();
  const channel = saved.data.channels.find((row) => row.id === general);
  if (!channel) throw Error("Missing General in the signed sidebar");
  const memberMark = (order: string) =>
    channelReadReceipt({ channel, memberOrder: order });
  const earlier = deferred<ReturnType<typeof memberMark>>();
  account.recordChannelUnread.mockReturnValueOnce(earlier.promise);
  fireEvent.click(await rowActions(root.message));
  fireEvent.click(
    (await savingMenu()).getByRole("button", { name: "Mark as unread" }),
  );
  await waitFor(() =>
    expect(account.recordChannelUnread).toHaveBeenCalledOnce(),
  );
  fireEvent.click(button);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all as read" }),
  );
  const prompt = within(
    await screen.findByRole("dialog", { name: "Mark this category as read?" }),
  );
  account.recordChannelsRead.mockResolvedValueOnce({
    order: "41",
    times: { [general]: 125 },
  });
  const held = deferred<boolean>();
  account.refreshTeamSidebar.mockReturnValueOnce(held.promise);
  fireEvent.click(prompt.getByRole("button", { name: "Mark read" }));
  expect(account.recordChannelsRead).not.toHaveBeenCalled();
  await act(async () => earlier.resolve(memberMark("40")));
  await screen.findByText("Confirmed 1 of 2 channels.");
  const visibleDesign = screen.getAllByRole("button", {
    name: "Design Unread",
  })[0];
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  account.recordChannelVisit.mockClear();
  try {
    fireEvent.click(visibleDesign);
    await waitFor(() =>
      expect(account.recordChannelVisit).toHaveBeenCalledWith(team.id, design),
    );
  } finally {
    focused.mockRestore();
    await act(async () => held.resolve(false));
  }
  expect(
    screen.queryAllByRole("button", { name: "General Unread" }),
  ).toHaveLength(0);
  account.refreshReadSidebars.mockImplementationOnce(
    async (_team, _ids, _signal, publish) => {
      publish([memberMark("42")]);
    },
  );
  await act(() =>
    account.deliverAccountNotice({
      kind: "ownReadChange",
      scope: "channelUnread",
      channelId: general,
      postId: root.id,
      lastViewedAt: 0,
      msgCount: 0,
      msgCountRoot: 0,
      mentionCount: 0,
      mentionCountRoot: 0,
      urgentMentionCount: 0,
    }),
  );
  expect(
    screen.getAllByRole("button", { name: "General Unread" }).length,
  ).toBeGreaterThan(0);
  fireEvent.click(button);
  const menu = within(await screen.findByRole("dialog", { name: "Channels" }));
  const reads = account.refreshTeamSidebar.mock.calls.length;
  fireEvent.click(await menu.findByRole("button", { name: "Check the list" }));
  await waitFor(() =>
    expect(account.refreshTeamSidebar.mock.calls.length).toBeGreaterThan(reads),
  );
  expect(account.recordChannelsRead).toHaveBeenCalledTimes(1);
});

test("a signed focus read during a bulk POST preserves a remote unread through failed verification", async () => {
  const account = mount(true, true, {
    unreadCategory: true,
    accountEvents: true,
  });
  const button = await screen.findByRole("button", {
    name: "Actions for Channels",
  });
  const sidebar = await account.readTeamSidebar();
  const response =
    deferred<Awaited<ReturnType<Connection["recordChannelsRead"]>>>();
  account.recordChannelsRead.mockReturnValueOnce(response.promise);
  fireEvent.click(button);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all as read" }),
  );
  const prompt = within(
    await screen.findByRole("dialog", { name: "Mark this category as read?" }),
  );
  fireEvent.click(prompt.getByRole("button", { name: "Mark read" }));
  await waitFor(() =>
    expect(account.recordChannelsRead).toHaveBeenCalledOnce(),
  );
  const focused = vi.spyOn(document, "hasFocus");
  try {
    account.refreshTeamSidebar.mockImplementationOnce(async () => {
      account.readTeamSidebar.mockResolvedValue({
        ...sidebar,
        memberOrders: { ...sidebar.memberOrders, [general]: "42" },
        data: {
          ...sidebar.data,
          channels: sidebar.data.channels.map(
            (row: TeamSidebar["data"]["channels"][number]) =>
              row.id === general
                ? {
                    ...row,
                    lastViewedAt: 90,
                    msgCountRoot: (row.totalMsgCountRoot ?? 1) - 1,
                  }
                : row,
          ),
        },
      });
      return true;
    });
    focused.mockReturnValue(false);
    fireEvent(window, new Event("blur"));
    focused.mockReturnValue(true);
    await act(async () => {
      fireEvent(window, new Event("focus"));
    });
    await screen.findAllByRole("button", { name: "General Unread" });
    account.refreshTeamSidebar.mockResolvedValueOnce(false);
    await act(async () =>
      response.resolve({ order: "41", times: { [general]: 125 } }),
    );
    await screen.findByText("Confirmed 1 of 2 channels.");
    fireEvent.click(button);
    const menu = within(
      await screen.findByRole("dialog", { name: "Channels" }),
    );
    await menu.findByRole("button", { name: "Check the list" });
    expect(
      screen.getAllByRole("button", { name: "General Unread" }).length,
    ).toBeGreaterThan(0);
    expect(account.recordChannelsRead).toHaveBeenCalledOnce();
  } finally {
    focused.mockRestore();
  }
});

test("an earlier member GET published during a partial bulk write cannot override its signed receipt", async () => {
  const account = mount(true, true, {
    unreadCategory: true,
    accountEvents: true,
  });
  const button = await screen.findByRole("button", {
    name: "Actions for Channels",
  });
  const saved: TeamSidebar = await account.readTeamSidebar();
  const channel = saved.data.channels.find((row) => row.id === general);
  if (!channel) throw Error("Missing General in the signed sidebar");
  const memberMark = (order: string) =>
    channelReadReceipt({ channel, memberOrder: order });
  const memberRead = deferred<void>();
  const started = deferred<void>();
  account.refreshReadSidebars.mockImplementationOnce(
    async (_team, _ids, _signal, publish) => {
      started.resolve();
      await memberRead.promise;
      publish([memberMark("40")]);
    },
  );
  const delivery = account.deliverAccountNotice({
    kind: "ownReadChange",
    scope: "channelUnread",
    channelId: general,
    postId: root.id,
    lastViewedAt: 0,
    msgCount: 0,
    msgCountRoot: 0,
    mentionCount: 0,
    mentionCountRoot: 0,
    urgentMentionCount: 0,
  });
  await started.promise;
  fireEvent.click(button);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all as read" }),
  );
  const prompt = within(
    await screen.findByRole("dialog", { name: "Mark this category as read?" }),
  );
  const response =
    deferred<Awaited<ReturnType<Connection["recordChannelsRead"]>>>();
  account.recordChannelsRead.mockReturnValueOnce(response.promise);
  account.refreshTeamSidebar.mockResolvedValueOnce(false);
  fireEvent.click(prompt.getByRole("button", { name: "Mark read" }));
  await waitFor(() =>
    expect(account.recordChannelsRead).toHaveBeenCalledOnce(),
  );
  await act(async () => {
    memberRead.resolve();
    await delivery;
  });
  await act(async () =>
    response.resolve({ order: "41", times: { [general]: 125 } }),
  );
  await screen.findByText("Confirmed 1 of 2 channels.");
  expect(
    screen.queryAllByRole("button", { name: "General Unread" }),
  ).toHaveLength(0);
  expect(
    screen.getAllByRole("button", { name: "Design Unread" }).length,
  ).toBeGreaterThan(0);
});

test("a stalled category write allows read-only checking while retaining its affected-channel barrier", async () => {
  const account = mount(true, true, {
    unreadCategory: true,
    accountEvents: true,
  });
  const button = await screen.findByRole("button", {
    name: "Actions for Channels",
  });
  fireEvent.click(button);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all as read" }),
  );
  const confirm = within(
    await screen.findByRole("dialog", { name: "Mark this category as read?" }),
  ).getByRole("button", { name: "Mark read" });
  const receipt =
    deferred<Awaited<ReturnType<Connection["recordChannelsRead"]>>>();
  account.recordChannelsRead.mockImplementationOnce((_ids, _signal, sent) => {
    sent?.();
    return receipt.promise;
  });
  vi.useFakeTimers();
  try {
    await act(async () => fireEvent.click(confirm));
    expect(account.recordChannelsRead).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(31_000));
  } finally {
    vi.useRealTimers();
  }
  const later = vi.fn(async () => {});
  const pending = account.visits.enqueue(later, general);
  fireEvent.click(button);
  const menu = within(await screen.findByRole("dialog", { name: "Channels" }));
  const check = await menu.findByRole("button", { name: "Check the list" });
  account.refreshTeamSidebar.mockClear();
  fireEvent.click(check);
  await waitFor(() => expect(account.refreshTeamSidebar).toHaveBeenCalled());
  expect(later).not.toHaveBeenCalled();
  await act(async () => {
    receipt.resolve({ order: "43", times: { [general]: 125 } });
    await pending;
  });
  expect(later).toHaveBeenCalledOnce();
  expect(account.recordChannelsRead).toHaveBeenCalledOnce();
});

test("checking a category that timed out in the queue never dispatches that write later", async () => {
  const account = mount(true, true, {
    unreadCategory: true,
    accountEvents: true,
  });
  const button = await screen.findByRole("button", {
    name: "Actions for Channels",
  });
  const held = deferred<void>();
  const earlier = account.visits.enqueue(() => held.promise, general);
  fireEvent.click(button);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all as read" }),
  );
  const confirm = within(
    await screen.findByRole("dialog", { name: "Mark this category as read?" }),
  ).getByRole("button", { name: "Mark read" });
  vi.useFakeTimers();
  try {
    await act(async () => fireEvent.click(confirm));
    await act(async () => vi.advanceTimersByTimeAsync(31_000));
  } finally {
    vi.useRealTimers();
  }
  fireEvent.click(button);
  const menu = within(await screen.findByRole("dialog", { name: "Channels" }));
  account.refreshTeamSidebar.mockClear();
  fireEvent.click(await menu.findByRole("button", { name: "Check the list" }));
  await waitFor(() => expect(account.refreshTeamSidebar).toHaveBeenCalled());
  fireEvent.click(
    (await screen.findAllByRole("button", { name: /^Design(?: Unread)?$/ }))[0],
  );
  await waitFor(() =>
    expect(account.recordChannelVisit).toHaveBeenCalledWith(team.id, design),
  );
  await act(async () => {
    held.resolve();
    await earlier;
  });
  expect(account.recordChannelsRead).not.toHaveBeenCalled();
});

test("a category receipt supersedes a focus catalog started while the bulk POST is still open", async () => {
  const account = mount(true, true, {
    unreadCategory: true,
    accountEvents: true,
  });
  const button = await screen.findByRole("button", {
    name: "Actions for Channels",
  });
  const saved = await account.readTeamSidebar();
  fireEvent.click(button);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all as read" }),
  );
  const prompt = within(
    await screen.findByRole("dialog", { name: "Mark this category as read?" }),
  );
  const receipt =
    deferred<Awaited<ReturnType<Connection["recordChannelsRead"]>>>();
  account.recordChannelsRead.mockReturnValueOnce(receipt.promise);
  fireEvent.click(prompt.getByRole("button", { name: "Mark read" }));
  await waitFor(() =>
    expect(account.recordChannelsRead).toHaveBeenCalledOnce(),
  );
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  try {
    fireEvent(window, new Event("blur"));
    account.refreshTeamSidebar.mockImplementationOnce(async () => {
      account.readTeamSidebar.mockResolvedValue({
        ...saved,
        memberOrders: { ...saved.memberOrders, [general]: "42" },
      });
      return true;
    });
    focus.mockReturnValue(true);
    await act(async () => fireEvent(window, new Event("focus")));
    account.refreshTeamSidebar.mockResolvedValueOnce(false);
    await act(async () =>
      receipt.resolve({ order: "43", times: { [general]: 125 } }),
    );
    await screen.findByText("Confirmed 1 of 2 channels.");
    expect(
      screen.queryAllByRole("button", { name: "General Unread" }),
    ).toHaveLength(0);
    expect(
      screen.getAllByRole("button", { name: "Design Unread" }).length,
    ).toBeGreaterThan(0);
  } finally {
    focus.mockRestore();
  }
});

test("bulk category reading deduplicates members and keeps new mentions after a partial receipt", async () => {
  const account = mount(true, true, { unreadCategory: true });
  const button = await screen.findByRole("button", {
    name: "Actions for Channels",
  });
  fireEvent.click(button);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all as read" }),
  );
  const prompt = within(
    await screen.findByRole("dialog", { name: "Mark this category as read?" }),
  );
  expect(prompt.getByText("Channels")).toBeTruthy();
  const saved = await account.readTeamSidebar();
  account.recordChannelsRead.mockResolvedValueOnce({
    order: "41",
    times: { [general]: 125 },
  });
  account.refreshTeamSidebar.mockImplementationOnce(async () => {
    account.readTeamSidebar.mockResolvedValue({
      ...saved,
      data: {
        ...saved.data,
        channels: saved.data.channels.map(
          (
            room: ReturnType<typeof projectTeamSidebar>["channels"][number],
          ) => ({
            ...room,
            msgCountRoot: room.id === general ? 3 : 0,
            mentionCountRoot: room.id === design ? 1 : 0,
          }),
        ),
      },
    });
    return true;
  });
  fireEvent.click(prompt.getByRole("button", { name: "Mark read" }));
  await screen.findByText("Confirmed 1 of 2 channels.");
  expect(account.recordChannelsRead).toHaveBeenCalledExactlyOnceWith(
    [general, design],
    expect.any(AbortSignal),
    expect.any(Function),
  );
  fireEvent.click(button);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all as read" }),
  );
  fireEvent.click(
    within(
      await screen.findByRole("dialog", {
        name: "Mark this category as read?",
      }),
    ).getByRole("button", { name: "Mark read" }),
  );
  await waitFor(() =>
    expect(account.recordChannelsRead).toHaveBeenLastCalledWith(
      [design],
      expect.any(AbortSignal),
      expect.any(Function),
    ),
  );
});

test("a category confirmation keeps newly unread channels outside the original selection", async () => {
  const account = mount(true, true, {
    unreadCategory: true,
    accountEvents: true,
  });
  const button = await screen.findByRole("button", {
    name: "Actions for Channels",
  });
  const saved = await account.readTeamSidebar();
  const readDesign = {
    ...saved,
    data: {
      ...saved.data,
      channels: saved.data.channels.map(
        (room: ReturnType<typeof projectTeamSidebar>["channels"][number]) =>
          room.id === design
            ? { ...room, msgCountRoot: room.totalMsgCountRoot }
            : room,
      ),
    },
  };
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  async function returnToWindow(sidebar: typeof saved) {
    account.refreshTeamSidebar.mockImplementationOnce(async () => {
      account.readTeamSidebar.mockResolvedValue(sidebar);
      return true;
    });
    focused.mockReturnValue(false);
    fireEvent(window, new Event("blur"));
    focused.mockReturnValue(true);
    await act(async () => {
      fireEvent(window, new Event("focus"));
    });
  }
  try {
    await returnToWindow(readDesign);
    fireEvent.click(button);
    fireEvent.click(
      await screen.findByRole("button", { name: "Mark all as read" }),
    );
    const prompt = within(
      await screen.findByRole("dialog", {
        name: "Mark this category as read?",
      }),
    );
    await returnToWindow(saved);
    const held =
      deferred<Awaited<ReturnType<Connection["recordChannelsRead"]>>>();
    account.recordChannelsRead.mockReturnValueOnce(held.promise);
    fireEvent.click(prompt.getByRole("button", { name: "Mark read" }));
    await waitFor(() =>
      expect(account.recordChannelsRead).toHaveBeenCalledExactlyOnceWith(
        [general],
        expect.any(AbortSignal),
        expect.any(Function),
      ),
    );
    account.refreshReadSidebars.mockClear();
    const readChannel = vi.fn(async (_id: string) => {});
    account.refreshReadSidebars.mockImplementation(
      async (_team, ids, signal, _publish, check) => {
        await Promise.all(
          (ids ?? []).map((id) =>
            check(`channel/${id}`, () => readChannel(id), signal),
          ),
        );
      },
    );
    const delivery = (async () => {
      for (const id of [general, design]) {
        await account.deliverAccountNotice(
          {
            kind: "ownReadChange",
            scope: "channelViews",
            channelTimes: { [id]: 200 },
          },
          new AbortController().signal,
        );
      }
    })();
    try {
      await waitFor(() => expect(readChannel).toHaveBeenCalledWith(design));
      expect(readChannel).not.toHaveBeenCalledWith(general);
    } finally {
      held.resolve({ order: "41", times: { [general]: 125 } });
      await act(async () => {
        await delivery;
      });
      await waitFor(() => expect(readChannel).toHaveBeenCalledWith(general));
    }
  } finally {
    focused.mockRestore();
  }
});

test("an empty category leaves its bulk command disabled", async () => {
  const account = mount(true);
  fireEvent.click(
    await screen.findByRole("button", { name: "Actions for Channels" }),
  );
  const action = await screen.findByRole("button", {
    name: "Mark all as read",
  });
  expect((action as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(action);
  expect(
    screen.queryByRole("dialog", { name: "Mark this category as read?" }),
  ).toBeNull();
  expect(account.recordChannelsRead).not.toHaveBeenCalled();
});

test("a category with a lost write receipt checks the sidebar without repeating the write", async () => {
  const account = mount(true, true, { unreadCategory: true });
  const origin = await screen.findByRole("button", {
    name: "Actions for Channels",
  });
  fireEvent.click(origin);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all as read" }),
  );
  account.recordChannelsRead.mockRejectedValueOnce(Error("Lost response"));
  fireEvent.click(
    within(
      await screen.findByRole("dialog", {
        name: "Mark this category as read?",
      }),
    ).getByRole("button", { name: "Mark read" }),
  );
  await screen.findByText("Could not confirm the change.");
  account.refreshTeamSidebar.mockResolvedValueOnce(true);
  fireEvent.click(origin);
  fireEvent.click(
    within(await screen.findByRole("dialog", { name: "Channels" })).getByRole(
      "button",
      { name: "Check the list" },
    ),
  );
  await waitFor(() => expect(account.refreshTeamSidebar).toHaveBeenCalled());
  expect(account.recordChannelsRead).toHaveBeenCalledTimes(1);
});

test("separately grouped unreads are outside the ordinary category command", async () => {
  const account = mount(true, true, {
    unreadCategory: true,
    separateUnreads: true,
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Actions for Channels" }),
  );
  const menu = within(await screen.findByRole("dialog", { name: "Channels" }));
  expect(menu.queryByRole("button", { name: "Mark all as read" })).toBeNull();
  expect(account.recordChannelsRead).not.toHaveBeenCalled();
});

test.each(["offline", "other team"])(
  "a bulk confirmation closes on %s and cannot submit the former scope",
  async (change) => {
    const account = mount(true, true, { unreadCategory: true });
    fireEvent.click(
      await screen.findByRole("button", { name: "Actions for Channels" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Mark all as read" }),
    );
    await screen.findByRole("dialog", { name: "Mark this category as read?" });
    if (change === "offline") {
      await act(async () => account.setOnline(false));
      await act(async () => account.setOnline(true));
    } else {
      await act(async () => account.setDirectoryScope({ teamId: foreign }));
      await act(async () => account.setDirectoryScope({ teamId: team.id }));
    }
    expect(
      screen.queryByRole("dialog", { name: "Mark this category as read?" }),
    ).toBeNull();
    expect(account.recordChannelsRead).not.toHaveBeenCalled();
  },
);

test.skipIf(isMobile).each([true, false])(
  "only the visible conversation in the focused desktop window suppresses a post notice (collapsed %s)",
  async (collapsed) => {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("visible");
    const { account, openThread, target } = liveWorkspace(collapsed);
    await screen.findByText(root.message);
    const feed = document.querySelector<HTMLElement>(
      ".channels-conversation .timeline-scroll",
    );
    if (!feed) throw Error("Missing mounted channel");
    const box = new DOMRect(40, 50, 350, 600);
    const bounds = vi.spyOn(feed, "getBoundingClientRect").mockReturnValue(box);
    const address = {
      account: account.accountConnection,
      teamId: team.id,
      channelId: general,
      rootId: null,
    };
    const reading = (patch: Partial<NotificationReadingAddress> = {}) =>
      target().suppressDesktopNotification({ ...address, ...patch });

    // A parked timeline can precede the currently visible timeline.
    const parked = feed.cloneNode(false) as HTMLElement;
    parked.hidden = true;
    feed.before(parked);
    expect(reading()).toBe(true);
    for (const surface of [
      "pdf-reader media-viewer",
      "private-channel-access",
    ]) {
      const dialog = document.createElement("dialog");
      dialog.className = surface;
      document.body.append(dialog);
      dialog.showModal();
      expect(reading()).toBe(false);
      dialog.close();
      dialog.remove();
      expect(reading()).toBe(true);
    }
    expect(reading({ rootId: root.id })).toBe(!collapsed);
    expect(reading({ channelId: design })).toBe(false);
    expect(reading({ teamId: "z".repeat(26) })).toBe(false);
    expect(reading({ account: { ...address.account } })).toBe(false);
    expect(reading({ force: true })).toBe(false);
    focus.mockReturnValue(false);
    expect(reading()).toBe(false);
    focus.mockReturnValue(true);
    visibility.mockReturnValue("hidden");
    expect(reading()).toBe(false);
    visibility.mockReturnValue("visible");
    bounds.mockReturnValue(new DOMRect());
    expect(reading()).toBe(false);
    bounds.mockReturnValue(box);

    if (collapsed) {
      const pane = await openThread();
      const replies = within(pane).getByRole("region", { name: "Replies" });
      vi.spyOn(replies, "getBoundingClientRect").mockReturnValue(
        new DOMRect(420, 50, 350, 600),
      );
      expect(reading()).toBe(true);
      expect(reading({ rootId: root.id })).toBe(true);
      expect(reading({ rootId: secondRoot.id })).toBe(false);
      fireEvent.click(
        within(pane).getByRole("button", { name: "Close thread" }),
      );
      await waitFor(() => expect(reading({ rootId: root.id })).toBe(false));
    }

    const selected = target();
    account.unmount();
    expect(selected.signal.aborted).toBe(true);
    expect(selected.suppressDesktopNotification(address)).toBe(false);
    if (collapsed) {
      const another = liveWorkspace(collapsed);
      await screen.findByText(root.message);
      expect(another.account.rid).toBe(account.rid);
      expect(another.target().suppressDesktopNotification(address)).toBe(false);
    }
  },
);

test.skipIf(!usesMacOSOverlay)(
  "the reading address follows a parked Threads view when returning from Drafts",
  async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const slot = { current: null as OpenEventTarget | null };
    const { account } = mountVersionedReplyDraft(slot);
    const source = unreadInbox(account);
    const address = {
      account: account.accountConnection,
      teamId: team.id,
      channelId: source.channelId,
      rootId: source.id,
    };
    const reading = () =>
      slot.current?.suppressDesktopNotification(address) ?? false;
    const threads = await screen.findByRole("button", { name: /^Threads/ });
    fireEvent.click(threads);
    fireEvent.click(
      await screen.findByRole("button", { name: /Review this build/ }),
    );
    async function setViewport() {
      const feed = await screen.findByRole("region", { name: "Replies" });
      vi.spyOn(feed, "getBoundingClientRect").mockReturnValue(
        new DOMRect(420, 50, 350, 600),
      );
    }
    await setViewport();
    expect(reading()).toBe(true);
    const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    fireEvent.input(draft, { target: { value: "A parked reply draft" } });
    fireEvent.click(await screen.findByRole("button", { name: /^Drafts/ }));
    await screen.findByRole("heading", { name: "Drafts" });
    expect(reading()).toBe(false);
    fireEvent.click(threads);
    await setViewport();
    expect(reading()).toBe(true);
    expect(
      (
        await screen.findByRole<HTMLTextAreaElement>("textbox", {
          name: "Reply in thread…",
        })
      ).value,
    ).toBe("A parked reply draft");
  },
);

test.skipIf(buildPlatform.targetPlatform !== "linux")(
  "Linux opens Channels with decorative desktop and compact marks before search",
  async () => {
    mount(true);
    await screen.findByRole("textbox", { name: "Message #General…" });
    const bar = document.querySelector(".channels-bar");
    const logo = bar?.querySelector(".channels-linux-lockup");
    expect(logo?.getAttribute("src")).toContain("lockup-small.svg");
    expect(logo?.getAttribute("alt")).toBe("");
    expect(logo?.nextElementSibling?.getAttribute("src")).toContain(
      "ummka-small.svg",
    );
    expect(logo?.nextElementSibling?.getAttribute("alt")).toBe("");
    expect(logo?.closest("button, a, [tabindex]")).toBeNull();
    expect(bar?.hasAttribute("data-tauri-drag-region")).toBe(false);
  },
);

test("the desktop Find shortcut focuses the scoped query and preserves its draft", async () => {
  const command = buildPlatform.targetPlatform === "darwin";
  vi.spyOn(buildPlatform, "usesMacOSOverlay", "get").mockReturnValue(!command);
  const account = mount(true);
  const composer = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  const shortcut = {
    code: "KeyF",
    key: "а",
    metaKey: command,
    ctrlKey: !command,
  };
  composer.focus();
  for (const modifiers of [
    { altKey: true },
    { metaKey: true, ctrlKey: true },
    { metaKey: !command, ctrlKey: command },
    { isComposing: true },
  ]) {
    expect(fireEvent.keyDown(composer, { ...shortcut, ...modifiers })).toBe(
      true,
    );
  }
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(fireEvent.keyDown(composer, shortcut)).toBe(!buildPlatform.isDesktop);
  if (!buildPlatform.isDesktop) {
    expect(screen.queryByRole("dialog")).toBeNull();
    return;
  }
  const field = await screen.findByRole<HTMLInputElement>("combobox", {
    name: "Search messages",
  });
  expect(field.value).toBe("in:General ");
  fireEvent.change(field, { target: { value: "in:General shipped" } });
  const submit = within(screen.getByRole("dialog")).getByRole("button", {
    name: "Search",
  });
  submit.focus();
  fireEvent.keyDown(submit, { ...shortcut, repeat: true });
  expect(document.activeElement).toBe(submit);
  fireEvent.keyDown(submit, shortcut);
  expect(document.activeElement).toBe(field);
  expect(field.value).toBe("in:General shipped");
  fireEvent.keyDown(field, { key: "Escape" });
  expect(document.activeElement).toBe(composer);
  expect(account.readPostSearchPage).not.toHaveBeenCalled();
});

test("the conversation shortcut leaves Quick Switch in control", async () => {
  const command = buildPlatform.targetPlatform === "darwin";
  vi.spyOn(buildPlatform, "usesMacOSOverlay", "get").mockReturnValue(!command);
  mount(true, true);
  const trigger = await screen.findByRole("button", { name: "Find a channel" });
  expect(trigger.getAttribute("aria-keyshortcuts")).toBe(
    command ? "Meta+K" : "Control+K",
  );
  expect(trigger.querySelector("kbd")?.textContent).toBe(
    command ? "⌘K" : "Ctrl+K",
  );
  fireEvent.keyDown(trigger, {
    code: "KeyK",
    metaKey: !command,
    ctrlKey: command,
  });
  expect(screen.queryByRole("dialog", { name: "Find a channel" })).toBeNull();
  fireEvent.keyDown(trigger, {
    code: "KeyK",
    metaKey: command,
    ctrlKey: !command,
  });
  const chooser = await screen.findByRole("dialog", { name: "Find a channel" });
  const field = within(chooser).getByRole("combobox");
  fireEvent.keyDown(field, {
    code: "KeyF",
    key: "F",
    shiftKey: true,
    ...workspaceCommandModifier(),
  });
  expect(screen.getAllByRole("dialog")).toEqual([chooser]);
  expect(document.activeElement).toBe(field);
});
test.each([
  ["public", {}, "General"],
  ["private", { privateChannel: true }, "General"],
  ["direct", { direct: "D" as const }, general],
  ["group", { direct: "G" as const }, general],
] as const)(
  "the %s conversation opens the same scoped editor from its header and keyboard",
  async (_kind, options, value) => {
    const account = mount(true, true, options);
    const opener = await screen.findByRole("button", {
      name: "Search in this conversation",
    });
    const composer = await screen.findByRole<HTMLTextAreaElement>("textbox");
    fireEvent.change(composer, { target: { value: "local message draft" } });
    opener.focus();
    fireEvent.click(opener);
    const terms = await screen.findByRole<HTMLInputElement>("combobox", {
      name: "Search messages",
    });
    expect(terms.value).toBe(`in:${value} `);
    expect(document.activeElement).toBe(terms);
    fireEvent.keyDown(terms, { key: "Escape" });
    expect(document.activeElement).toBe(opener);
    composer.focus();
    const shortcut = {
      code: "KeyF",
      key: "F",
      shiftKey: true,
      metaKey: usesMacOSOverlay,
      ctrlKey: !usesMacOSOverlay,
    };
    fireEvent.keyDown(composer, { ...shortcut, isComposing: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(composer, shortcut);
    const keyboard = await screen.findByRole<HTMLInputElement>("combobox", {
      name: "Search messages",
    });
    expect(keyboard.value).toBe(`in:${value} `);
    fireEvent.change(keyboard, { target: { value: "on:2024-02-2" } });
    await screen.findByRole("listbox");
    fireEvent.keyDown(keyboard, shortcut);
    expect(document.activeElement).toBe(keyboard);
    expect(keyboard.value).toBe("on:2024-02-2");
    fireEvent.keyDown(keyboard, { key: "Escape" });
    fireEvent.keyDown(keyboard, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(composer);
    expect(composer.value).toBe("local message draft");
    expect(account.readPostSearchPage).not.toHaveBeenCalled();
  },
);

test("clearing a folded query preserves an independent addressed message and its saved return", async () => {
  const account = mount(true);
  await screen.findByText(root.message);
  const { panel } = await enterSearch();
  fireEvent.click(
    within(panel).getByRole("button", { name: "Collapse results" }),
  );
  account.setPosition({
    request: {
      kind: "focus",
      requestId: 1,
      rid: account.rid,
      teamId: team.id,
      post: { ...reply, messageSource: null },
    },
    membership: "",
    saved: {
      teamId: "z".repeat(26),
      teamName: "Summer",
      channelId: null,
      index: 0,
      scroll: 0,
      reading: null,
    },
  });
  await screen.findByRole("button", {
    name: "Back to saved messages in team “Summer”",
  });
  const previousClears = vi.mocked(account.messageNavigation.clear).mock.calls
    .length;
  fireEvent.click(screen.getByRole("button", { name: "Clear query" }));
  expect(account.messageNavigation.clear).toHaveBeenCalledTimes(previousClears);
  expect(account.messageNavigation.browser.stop).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Clear query" })).toBeNull();
  expect(
    await screen.findByRole("button", {
      name: "Back to saved messages in team “Summer”",
    }),
  ).toBeTruthy();
});

test("the results drawer retains the same thread editor and restores its own row without searching again", async () => {
  const account = mount(true);
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  const reply = await within(thread).findByRole<HTMLTextAreaElement>(
    "textbox",
    { name: "Reply in thread…" },
  );
  fireEvent.change(reply, { target: { value: "still editing" } });
  const { panel } = await enterSearch();
  const row = await within(panel).findByRole("button", {
    name: "Found in search",
  });
  expect(thread.isConnected).toBe(true);
  expect(
    within(thread).getByRole("textbox", { name: "Reply in thread…" }),
  ).toBe(reply);
  expect(
    within(thread).queryByRole("button", { name: "Close thread" }),
  ).toBeNull();
  row.focus();
  const list = row.closest<HTMLElement>(".search-result-list");
  if (!list) throw Error("No scroll container");
  list.scrollTop = 31;
  fireEvent.click(
    within(panel).getByRole("button", { name: "Collapse results" }),
  );
  const back = screen.getByRole("button", {
    name: /^Back to results, winter/i,
  });
  expect(document.activeElement).toBe(back);
  expect(await screen.findByRole("complementary", { name: "Thread" })).toBe(
    thread,
  );
  expect(reply.value).toBe("still editing");
  fireEvent.click(back);
  const restored = await screen.findByRole("button", {
    name: "Found in search",
  });
  await waitFor(() => expect(document.activeElement).toBe(restored));
  expect(restored.closest(".search-result-list")?.scrollTop).toBe(31);
  expect(account.readPostSearchPage).toHaveBeenCalledOnce();
});

test.runIf(isAndroid)(
  "rotating the open results keeps both the toolbar and the conversation covered",
  async () => {
    vi.stubGlobal("innerWidth", 390);
    vi.stubGlobal("innerHeight", 840);
    mount(true);
    await screen.findByText(root.message);
    const { panel, trigger } = await enterSearch();
    const layer = panel.closest<HTMLElement>(".search-drawer-layer");
    const toolbar = trigger.closest<HTMLElement>(".channels-bar");
    expect(layer?.dataset.layout).toBe("screen");
    expect(toolbar?.hasAttribute("inert")).toBe(true);
    vi.stubGlobal("innerWidth", 840);
    vi.stubGlobal("innerHeight", 360);
    fireEvent.resize(window);
    expect(layer?.dataset.layout).toBe("screen");
    expect(toolbar?.hasAttribute("inert")).toBe(true);
    expect(screen.queryByRole("button", { name: "Open channels" })).toBeNull();
    fireEvent.click(
      within(panel).getByRole("button", { name: "Close search" }),
    );
    expect(toolbar?.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(trigger);
  },
);

test.each(["channel", "thread"])(
  "resuming results preserves a covered %s edit through Back",
  async (surface) => {
    vi.stubGlobal("innerWidth", 390);
    vi.stubGlobal("innerHeight", 840);
    const account = mount(true, true, { directoryPermissions: ownPostRights });
    const post = (await screen.findByText(root.message)).closest("article");
    if (!post) throw Error("Missing root row");
    if (surface === "thread") {
      fireEvent.click(
        within(post).getByRole("button", { name: /Open thread/ }),
      );
      await screen.findByText(reply.message);
    }
    const { panel } = await enterSearch();
    fireEvent.click(
      within(panel).getByRole("button", { name: "Collapse results" }),
    );
    const composer = screen.getByRole("textbox", {
      name: surface === "thread" ? "Reply in thread…" : "Message #General…",
    });
    composer.focus();
    fireEvent.keyDown(composer, { key: "ArrowUp" });
    const edit = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Edit message",
    });
    fireEvent.change(edit, { target: { value: "Keep my unsaved edit" } });
    fireEvent.click(screen.getByRole("button", { name: /^Back to results,/ }));
    const open = await screen.findByRole("complementary", {
      name: "Search results",
    });
    const heading = within(open).getByRole("heading", {
      name: "Search results",
    });
    const fold = within(open).getByRole("button", { name: "Collapse results" });
    expect(
      fold.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    if (isAndroid) {
      expect(androidBack).toBeTypeOf("function");
      await act(async () => androidBack?.());
    } else fireEvent.keyDown(heading, { key: "Escape" });
    expect(
      screen.queryByRole("complementary", { name: "Search results" }),
    ).toBeNull();
    expect(await screen.findByRole("textbox", { name: "Edit message" })).toBe(
      edit,
    );
    expect(edit.value).toBe("Keep my unsaved edit");
    expect(account.editPublishedPostMessage).not.toHaveBeenCalled();
  },
);

test.each([
  ["automatic", "true", undefined, "11:45 PM", "Wednesday, July 1"],
  ["manual", "false", undefined, "9:45 AM", "Thursday, July 2"],
  [
    "manual without display preferences",
    "false",
    null,
    "9:45 AM",
    "Thursday, July 2",
  ],
] as const)(
  "cold offline startup applies the time zone at midnight (%s)",
  async (_, useAutomaticTimezone, quickReactions, expectedClock, expectedDay) => {
    const at = Date.UTC(2026, 6, 1, 23, 45);
    const text = "Cached midnight timestamp";
    mount(true, false, {
      quickReactions,
      displayTimezone: {
        value: null,
        deviceZone: "UTC",
        refresh: vi.fn(),
        readFailed: false,
        retryRead: vi.fn(),
      },
      additionalProfiles: [
        channelProfile({
          id: userId,
          username: "reader",
          timezone: {
            useAutomaticTimezone,
            automaticTimezone: "Asia/Vladivostok",
            manualTimezone: "Asia/Vladivostok",
          },
        }),
      ],
      additionalPosts: [
        {
          ...root,
          id: "z".repeat(26),
          createAt: at,
          updateAt: at,
          message: text,
          messageSource: null,
          rootId: null,
        },
      ],
    });
    const post = (await screen.findByText(text)).closest("article");
    expect(post?.querySelector("time")?.textContent).toBe(expectedClock);
    expect(screen.getByText(expectedDay)).toBeTruthy();
  },
);

test("macOS update menu keeps the workspace draft", async ({ skip }) => {
  if (!buildPlatform.usesMacOSOverlay) skip();
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("innerHeight", 800);
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const support = vi
    .spyOn(buildPlatform, "updatesFromGitHub", "get")
    .mockReturnValue(true);
  const menu = vi
    .spyOn(updateClient, "nativeUpdateMenu")
    .mockReturnValue(() => {});
  const check = vi.spyOn(updateClient, "checkUpdate").mockResolvedValue(null);
  onTestFinished(() => {
    support.mockRestore();
    menu.mockRestore();
    check.mockRestore();
  });
  mount(true, true, { updateReady: true });
  await screen.findByRole("button", { name: "Settings" });
  await waitFor(() => expect(menu.mock.calls.length).toBeGreaterThan(0));
  const open = menu.mock.calls.at(-1)?.[1];
  if (!open) throw Error("Missing native menu");
  const composer = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: /Message #General/,
  });
  fireEvent.change(composer, { target: { value: "Keep this draft" } });
  composer.focus();
  await act(async () => open());
  const card = within(
    await screen.findByRole("region", { name: "Ummka updates" }),
  );
  await card.findByText(/up to date/);
  expect(screen.queryByRole("dialog")).toBeNull();
  const checked = check.mock.calls.length;
  await act(async () => open());
  expect(check).toHaveBeenCalledTimes(checked + 1);
  fireEvent.click(
    card.getByRole("button", { name: "Hide until the next check" }),
  );
  expect(document.activeElement).toBe(composer);
  expect(composer.value).toBe("Keep this draft");
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const settings = await screen.findByRole("dialog");
  const closeSettings = within(settings).getByRole("button", { name: "Close" });
  closeSettings.focus();
  closeSettings.blur();
  expect(document.activeElement).toBe(document.body);
  await act(async () => open());
  const nested = await within(settings).findByRole("region", {
    name: "Ummka updates",
  });
  expect(
    within(settings).queryByRole("heading", { name: "Version and updates" }),
  ).toBeNull();
  const form = within(settings);
  fireEvent.click(
    form.queryByRole("tab", { name: "Sidebar" }) ??
      form.getByRole("button", { name: "Sidebar" }),
  );
  const trigger = form.getByRole("button", { name: /Direct messages to show/ });
  const incoming = deferred<updateClient.Offer>();
  check.mockReturnValueOnce(incoming.promise);
  await act(async () => {
    void open();
  });
  fireEvent.click(trigger);
  const list = await screen.findByRole("listbox", {
    name: "Direct messages to show",
  });
  await act(async () =>
    incoming.resolve({ version: "0.1.8", downloaded: false }),
  );
  const picker = list.closest("dialog");
  if (!picker) throw Error("Missing picker dialog");
  await within(picker).findByRole("button", { name: "Download" });
  fireEvent.keyDown(list, { key: "Tab" });
  const download = await form.findByRole("button", { name: "Download" });
  expect(document.activeElement).toBe(trigger);
  download.focus();
  expect(document.activeElement).toBe(download);
  fireEvent.click(within(settings).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(nested.isConnected).toBe(false));
  expect(
    await screen.findByRole("region", { name: "Ummka updates" }),
  ).toBeTruthy();
});
test("Settings keeps inline install progress reachable until the native installer settles", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const support = vi
    .spyOn(buildPlatform, "updatesFromGitHub", "get")
    .mockReturnValue(true);
  const mac = vi
    .spyOn(buildPlatform, "usesMacOSOverlay", "get")
    .mockReturnValue(!isAndroid);
  const menu = vi
    .spyOn(updateClient, "nativeUpdateMenu")
    .mockReturnValue(() => {});
  const check = vi
    .spyOn(updateClient, "checkUpdate")
    .mockResolvedValue({ version: "0.1.6", downloaded: true });
  const handoff = deferred<"installer">();
  const install = vi
    .spyOn(updateClient, "installUpdate")
    .mockReturnValue(handoff.promise);
  onTestFinished(() => {
    support.mockRestore();
    mac.mockRestore();
    menu.mockRestore();
    check.mockRestore();
    install.mockRestore();
  });
  mount(true, true, { updateReady: true });
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  const form = await screen.findByRole("dialog");
  const dialog = within(form);
  fireEvent.click(
    dialog.queryByRole("tab", { name: "Application" }) ??
      dialog.getByRole("button", { name: "Application" }),
  );
  fireEvent.click(
    await dialog.findByRole("button", {
      name: isAndroid ? "Install" : "Restart",
    }),
  );
  await dialog.findByText("Installing update…");
  const close = dialog.getByRole<HTMLButtonElement>("button", {
    name: "Close",
  });
  expect(close.disabled).toBe(true);
  fireEvent.click(close);
  fireEvent(form, new Event("cancel", { cancelable: true }));
  expect(form.isConnected).toBe(true);
  expect(screen.queryByRole("region", { name: "Ummka updates" })).toBeNull();
  await act(async () => handoff.resolve("installer"));
  expect(close.disabled).toBe(false);
  fireEvent.click(close);
  expect(form.isConnected).toBe(false);
});

test("the full-screen drawer covers update actions and a running install locks the drawer", async () => {
  const support = vi
    .spyOn(buildPlatform, "updatesFromGitHub", "get")
    .mockReturnValue(true);
  const overlay = vi
    .spyOn(buildPlatform, "usesMacOSOverlay", "get")
    .mockReturnValue(!isAndroid);
  const menu = vi
    .spyOn(updateClient, "nativeUpdateMenu")
    .mockReturnValue(() => {});
  const check = vi
    .spyOn(updateClient, "checkUpdate")
    .mockResolvedValue({ version: "0.1.6", downloaded: true });
  const handoff = deferred<"installer" | "restarting">();
  const install = vi
    .spyOn(updateClient, "installUpdate")
    .mockReturnValue(handoff.promise);
  onTestFinished(() => {
    support.mockRestore();
    overlay.mockRestore();
    menu.mockRestore();
    check.mockRestore();
    install.mockRestore();
  });
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("innerHeight", 840);
  const account = mount(true, true, { updateReady: true });
  await screen.findByText(root.message);
  const action = await screen.findByRole("button", {
    name: isAndroid ? "Install" : "Restart",
  });
  const notice = action.closest("section");
  const { panel } = await enterSearch();
  const row = await within(panel).findByRole("button", {
    name: "Found in search",
  });
  expect(notice?.hasAttribute("inert")).toBe(true);
  expect(
    screen.queryByRole("button", { name: isAndroid ? "Install" : "Restart" }),
  ).toBeNull();
  if (!isAndroid) {
    const native = menu.mock.calls.at(-1)?.[1];
    if (!native) throw Error("Missing native menu");
    row.focus();
    await act(async () => native());
    const restart = screen.getByRole("button", { name: "Restart" });
    expect(notice?.hasAttribute("inert")).toBe(false);
    expect(notice?.hasAttribute("data-foreground-overlay")).toBe(true);
    restart.focus();
    expect(document.activeElement).toBe(restart);
    expect(row.isConnected).toBe(true);
  }
  vi.stubGlobal("innerWidth", 1300);
  vi.stubGlobal("innerHeight", 900);
  fireEvent.resize(window);
  expect(notice?.hasAttribute("inert")).toBe(false);
  fireEvent.click(action);
  await waitFor(() => expect(install).toHaveBeenCalledOnce());
  expect(
    row.closest<HTMLElement>(".search-drawer-layer")?.hasAttribute("inert"),
  ).toBe(true);
  expect(fireEvent.click(row)).toBe(false);
  expect(account.readPostDestination).not.toHaveBeenCalled();
  vi.stubGlobal("innerWidth", 390);
  fireEvent.resize(window);
  expect(notice?.hasAttribute("inert")).toBe(false);
  expect(row.closest<HTMLElement>(".search-drawer-layer")?.hidden).toBe(true);
  await act(async () =>
    handoff.resolve(isAndroid ? "installer" : "restarting"),
  );
});

test("losing the channel history position keeps the pending command actions available", async () => {
  const real = channelHistoryReader.useChannelTimeline;
  const spy = vi
    .spyOn(channelHistoryReader, "useChannelTimeline")
    .mockImplementation((...args) => ({
      ...real(...args),
      status: "positionLost",
    }));
  try {
    const account = mount(true, true, {
      privateReplies: privateSystem.privateMessages(),
    });
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #General…",
    });
    account.readDraft.mockResolvedValue({
      message: "/deploy",
      revision: "pending",
      commandPending: true,
    });
    fireEvent(window, new Event("focus"));
    await screen.findByRole("button", { name: "Clear field" });
    expect(field.readOnly).toBe(true);
    expect(
      screen.queryByRole("region", { name: "Channel messages" }),
    ).toBeNull();
  } finally {
    spy.mockRestore();
  }
});

test.each(["saved", "storageUnavailable"] as const)(
  "a dispatched command delivers its private reply after the thread closes (%s)",
  async (settlement) => {
    const personal = privateSystem.privateMessages();
    const account = mount(true, true, {
      privateReplies: personal,
      accountEvents: true,
    });
    const response =
      deferred<Awaited<ReturnType<Connection["submitDraftCommand"]>>>();
    await checkClosedThreadReply(account, personal, settlement, response);
  },
);

test("a refused thread leave keeps its explanation together with a failed readback", async () => {
  const personal = privateSystem.privateMessages();
  const account = mount(true, true, { privateReplies: personal });
  const save = account.saveDraft.getMockImplementation();
  expect.assert(save !== undefined);
  account.saveDraft.mockImplementation(async (change) => {
    const answer = await save(change);
    if (change.message === "")
      account.readDraft.mockRejectedValueOnce("history_storage_unavailable");
    return answer;
  });
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const thread = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const field = await thread.findByRole("textbox", {
    name: "Reply in thread…",
  });
  const pane = thread.getByRole("region", { name: "Replies" });
  Object.defineProperties(pane, {
    scrollHeight: { value: 700 },
    clientHeight: { value: 300 },
  });
  pane.scrollTop = 100;
  vi.spyOn(pane, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 390, 300),
  );
  fireEvent.scroll(pane);
  fireEvent.change(field, { target: { value: "/leave" } });
  fireEvent.click(thread.getByRole("button", { name: "Run command" }));
  await waitFor(() =>
    expect(personal.read({ channelId: general, rootId: root.id })).toHaveLength(
      2,
    ),
  );
  const tray = screen
    .getByRole("complementary", { name: "Thread" })
    .querySelector<HTMLElement>(".historical-private-message");
  expect.assert(tray != null);
  expect(tray.textContent).toContain("doesn’t work in a thread");
  expect(tray.textContent).toContain("Couldn’t read the saved draft");
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
});
test("thread leave preserves its local refusal when the saved draft cannot be cleared", async () => {
  const personal = privateSystem.privateMessages();
  const account = mount(true, true, { privateReplies: personal });
  const save = account.saveDraft.getMockImplementation();
  if (!save) throw Error("missing fixture writer");
  account.saveDraft.mockImplementation((change) => {
    if (change.message === "")
      return Promise.reject("history_storage_unavailable");
    return save(change);
  });
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const thread = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const field = await thread.findByRole("textbox", {
    name: "Reply in thread…",
  });
  fireEvent.change(field, { target: { value: "/leave " } });
  fireEvent.click(thread.getByRole("button", { name: "Run command" }));
  await waitFor(() =>
    expect(
      personal.read({ channelId: general, rootId: root.id }).map((n) => n.text),
    ).toEqual([
      "`/leave` doesn’t work in a thread. Leave from the channel instead.",
      "Couldn’t clear the draft.",
    ]),
  );
  expect((field as HTMLTextAreaElement).value).toBe("/leave ");
});

test("the thread /leave response is personal, dismissible, and returns focus to its editor", async () => {
  const personal = privateSystem.privateMessages();
  const account = mount(true, true, { privateReplies: personal });
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const thread = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const reply = await thread.findByRole("textbox", {
    name: "Reply in thread…",
  });
  fireEvent.change(reply, { target: { value: "/leave " } });
  fireEvent.click(thread.getByRole("button", { name: "Run command" }));
  await thread.findByRole("button", {
    name: "Dismiss private response",
  });
  await waitFor(() => expect((reply as HTMLTextAreaElement).value).toBe(""));
  expect(personal.read({ channelId: general })).toHaveLength(0);
  expect(
    thread
      .getAllByRole("status")
      .some((status) =>
        status.textContent?.includes("doesn’t work in a thread"),
      ),
  ).toBe(true);
  fireEvent.click(thread.getByRole("button", { name: "Close thread" }));
  expect(reply.isConnected).toBe(false);
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const reopened = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const field = await reopened.findByRole("textbox", {
    name: "Reply in thread…",
  });
  const dismiss = reopened.getByRole("button", {
    name: "Dismiss private response",
  });
  dismiss.focus();
  fireEvent.click(dismiss);
  expect(reopened.queryByText("Only visible to you")).toBeNull();
  expect(document.activeElement).toBe(field);
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
});
test.each(["town-square", "guest", "group"] as const)(
  "the %s restriction consumes /leave in this channel without changing membership",
  async (leaveRule) => {
    const personal = privateSystem.privateMessages();
    const account = mount(true, true, { privateReplies: personal, leaveRule });
    const field = await screen.findByRole("textbox", {
      name: "Message #General…",
    });
    fireEvent.change(field, { target: { value: "/leave" } });
    fireEvent.click(screen.getByRole("button", { name: "Run command" }));
    await screen.findByRole("button", { name: "Dismiss private response" });
    expect(personal.read({ channelId: general })[0]?.text).toContain(
      leaveRule === "town-square" ? "Town Square" : "permission",
    );
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
  },
);
test.each([
  "open",
  "confirm",
  "cancel",
  "stale",
  "read failed",
  "second read failed",
  "switch",
] as const)(
  "channel /leave handles %s through the normal editor",
  async (mode) => {
    const account = mount(true, true, {
      privateChannel: mode !== "open",
      privateReplies: privateSystem.privateMessages(),
    });
    account.changeOwnMembership.mockResolvedValue({
      kind: "refused",
      refusal: { message: "denied", status: 403, code: "denied" },
    });
    const field = await screen.findByRole("textbox", {
      name: "Message #General…",
    });
    fireEvent.change(field, { target: { value: "/leave" } });
    fireEvent.click(screen.getByRole("button", { name: "Run command" }));
    if (mode !== "open") {
      const dialog = await screen.findByRole("dialog", {
        name: "Leave private channel?",
      });
      const buttons = within(dialog);
      expect(document.activeElement).toBe(
        buttons.getByRole("button", { name: "Cancel" }),
      );
      expect(account.changeOwnMembership).not.toHaveBeenCalled();
      if (mode === "switch") {
        account.unmount();
        expect(dialog.isConnected).toBe(false);
        return;
      }
      if (mode === "cancel") {
        fireEvent.click(buttons.getByRole("button", { name: "Cancel" }));
        await waitFor(() => expect(dialog.isConnected).toBe(false));
        expect((field as HTMLTextAreaElement).value).toBe("/leave");
        return;
      }
      if (mode === "stale")
        account.readDraft.mockResolvedValue({
          message: "replacement",
          revision: "new",
        });
      if (mode === "read failed")
        account.readDraft.mockRejectedValueOnce("history_storage_unavailable");
      const membershipRequest = vi.fn();
      if (mode === "second read failed") {
        account.changeOwnMembership.mockImplementationOnce(
          async (_target, _change, _signal, check) => {
            account.readDraft.mockRejectedValueOnce(
              "history_storage_unavailable",
            );
            await check?.();
            membershipRequest();
            return { kind: "unauthorized" };
          },
        );
      }
      fireEvent.click(buttons.getByRole("button", { name: "Leave channel" }));
      if (mode === "read failed" || mode === "second read failed") {
        await screen.findByRole("article", { name: /Only visible to you/ });
        expect(
          screen.getAllByText("Couldn’t read the saved draft on this device.")
            .length,
        ).toBeGreaterThan(0);
        expect(membershipRequest).not.toHaveBeenCalled();
        expect(account.changeOwnMembership).toHaveBeenCalledTimes(
          mode === "read failed" ? 0 : 1,
        );
        expect((field as HTMLTextAreaElement).value).toBe("/leave");
        return;
      }
      if (mode === "stale") {
        await waitFor(() =>
          expect((field as HTMLTextAreaElement).value).toBe("replacement"),
        );
        expect(account.changeOwnMembership).not.toHaveBeenCalled();
        return;
      }
    }
    await waitFor(() =>
      expect(account.changeOwnMembership).toHaveBeenCalledExactlyOnceWith(
        { kind: "channel", id: general, teamId: team.id },
        "leave",
        expect.any(AbortSignal),
        expect.any(Function),
      ),
    );
  },
);

test.each(["D", "G"] as const)(
  "/leave hides a %s conversation using its preference and retains the reply draft",
  async (direct) => {
    const account = mount(true, true, {
      direct,
      directProfile: channelProfile({ id: "v".repeat(26), username: "vera" }),
    });
    const read = account.readTeamSidebar.getMockImplementation();
    expect.assert(read);
    account.readTeamSidebar.mockImplementation(async (...args) => ({
      ...(await read(...args)),
      selection: {
        kind: "channel",
        channelId: general,
        version: "2".repeat(32),
      },
    }));
    await account.saveDraft({
      channelId: general,
      rootId: root.id,
      expectedRevision: null,
      message: "keep reply",
    });
    const field = await screen.findByRole("textbox");
    fireEvent.change(field, { target: { value: "/leave " } });
    fireEvent.click(screen.getByRole("button", { name: "Run command" }));
    await waitFor(() =>
      expect(account.closeKnownConversation).toHaveBeenCalledExactlyOnceWith(
        team.id,
        general,
        expect.any(AbortSignal),
        expect.any(Function),
      ),
    );
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        account.saveDraft.mock.calls.some(
          ([request]) =>
            request.channelId === general &&
            !request.rootId &&
            request.message === "",
        ),
      ).toBe(true),
    );
    expect(
      (await account.readDraft({ channelId: general, rootId: root.id }))
        .message,
    ).toBe("keep reply");
  },
);

test.each(["refused", "open after readback"] as const)(
  "/leave keeps the conversation draft when hiding is %s",
  async (outcome) => {
    const personal = privateSystem.privateMessages();
    const account = mount(true, true, {
      direct: "D",
      directProfile: channelProfile({ id: "v".repeat(26), username: "vera" }),
      privateReplies: personal,
    });
    const read = account.readTeamSidebar.getMockImplementation();
    expect.assert(read);
    account.readTeamSidebar.mockImplementation(async (...args) => ({
      ...(await read(...args)),
      selection: {
        kind: "channel",
        channelId: general,
        version: "2".repeat(32),
      },
    }));
    const error =
      outcome === "refused"
        ? new ResponseError(
            Response.json({ id: "denied", status_code: 403 }, { status: 403 }),
          )
        : new TypeError("response lost");
    account.closeKnownConversation.mockRejectedValueOnce(error);
    account.readKnownConversationVisibility.mockResolvedValue("open");

    const field = await screen.findByRole("textbox");
    fireEvent.change(field, { target: { value: "/leave" } });
    fireEvent.click(screen.getByRole("button", { name: "Run command" }));
    await screen.findByRole("button", { name: "Dismiss private response" });
    expect(account.closeKnownConversation).toHaveBeenCalledTimes(1);
    expect(account.readKnownConversationVisibility).toHaveBeenCalledTimes(
      outcome === "refused" ? 0 : 1,
    );
    expect((await account.readDraft({ channelId: general })).message).toBe(
      "/leave",
    );
    expect((field as HTMLTextAreaElement).value).toBe("/leave");
  },
);

test.each([{ kind: "applied" }, { kind: "unconfirmed" }] as const)(
  "/leave checks $kind membership without submitting the command a second time",
  async (receipt) => {
    const account = mount(true);
    account.changeOwnMembership.mockResolvedValue(receipt);
    account.readOwnChannelMembership.mockResolvedValue("absent");
    const field = await screen.findByRole("textbox", {
      name: "Message #General…",
    });
    fireEvent.change(field, { target: { value: "/leave " } });
    fireEvent.click(screen.getByRole("button", { name: "Run command" }));
    await waitFor(() =>
      expect(account.readOwnChannelMembership).toHaveBeenCalledWith(
        team.id,
        general,
        expect.any(AbortSignal),
      ),
    );
    expect(account.changeOwnMembership).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);
test("going offline while confirming /leave cancels the prompt and reconnecting does not retry", async () => {
  const account = mount(true, true, { privateChannel: true });
  const field = await screen.findByRole("textbox", {
    name: "Message #General…",
  });
  fireEvent.change(field, { target: { value: "/leave" } });
  fireEvent.click(screen.getByRole("button", { name: "Run command" }));
  await screen.findByRole("dialog", { name: "Leave private channel?" });
  await act(async () => account.setOnline(false));
  expect(
    screen.queryByRole("dialog", { name: "Leave private channel?" }),
  ).toBeNull();
  await act(async () => account.setOnline(true));
  expect(screen.getByDisplayValue("/leave")).toBeTruthy();
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
});

test("an offline transition invalidates /leave while its final revision read is pending", async () => {
  const account = mount(true, true, { privateChannel: true });
  const field = await screen.findByRole("textbox", {
    name: "Message #General…",
  });
  fireEvent.change(field, { target: { value: "/leave " } });
  fireEvent.click(screen.getByRole("button", { name: "Run command" }));
  const dialog = await screen.findByRole("dialog", {
    name: "Leave private channel?",
  });
  const gate = deferred<void>(),
    entered = deferred<void>();
  const read = account.readDraft.getMockImplementation();
  expect.assert(read);
  account.readDraft.mockImplementationOnce(async (place) => {
    entered.resolve();
    await gate.promise;
    return read(place);
  });
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Leave channel" }),
  );
  await entered.promise;
  await act(async () => account.setOnline(false));
  await act(async () => account.setOnline(true));
  await act(async () => gate.resolve());
  expect(
    (
      await screen.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Message #General…",
      })
    ).value,
  ).toBe("/leave ");
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
});

test("a reconnect during sidebar preparation does not dispatch /leave in a direct conversation", async () => {
  const account = mount(true, true, {
    direct: "D",
    directProfile: channelProfile({ id: "v".repeat(26), username: "vera" }),
  });
  const field = await screen.findByRole("textbox");
  const gate = deferred<void>(),
    entered = deferred<void>();
  const read = account.readTeamSidebar.getMockImplementation();
  expect.assert(read);
  account.readTeamSidebar.mockImplementationOnce(async (...args) => {
    entered.resolve();
    await gate.promise;
    return {
      ...(await read(...args)),
      selection: {
        kind: "channel",
        channelId: general,
        version: "2".repeat(32),
      },
    };
  });
  fireEvent.change(field, { target: { value: "/leave" } });
  fireEvent.click(screen.getByRole("button", { name: "Run command" }));
  await entered.promise;
  await act(async () => account.setOnline(false));
  await act(async () => account.setOnline(true));
  await act(async () => gate.resolve());
  expect(account.closeKnownConversation).not.toHaveBeenCalled();
  expect((await screen.findByRole<HTMLTextAreaElement>("textbox")).value).toBe(
    "/leave",
  );
});
test.skipIf(!buildPlatform.targetPlatform).each([
  { kind: "D", selected: true },
  { kind: "G", selected: true },
  { kind: "D", selected: false },
  { kind: "G", selected: false },
] as const)(
  "/leave from Drafts closes a cross-team $kind in its signed catalog (saved selection matches: $selected)",
  async ({ kind, selected }) => {
    const catalogTeamId = "x".repeat(26);
    const channel = projectTeamSidebar({
      teamId: catalogTeamId,
      channels: [
        {
          channel: {
            id: design,
            name: kind === "D" ? [userId, foreign].sort().join("__") : "group",
            displayName: "Study group",
            type: kind,
            deleteAt: 0,
          },
          membership: { channelId: design, userId, roles: "writer" },
        },
      ],
      categories: [],
    }).channels[0];
    const address = { channelId: design };
    const row = {
      ...address,
      rootId: null,
      origin: "local" as const,
      message: "Private draft",
      editedAt: 200,
      fileCount: 0,
      serverAlternative: null,
    };
    const account = mount(true, true, {
      otherTeamDraft: true,
      workingDrafts: {
        readWorkingDrafts: async () => ({
          kind: "list",
          server: { kind: "available" },
          drafts: [row],
        }),
        readWorkingDraft: async () => ({
          kind: "address",
          server: { kind: "available" },
          files: [],
          personalChannel: { ...channel, catalogTeamId },
          draft: {
            origin: "local",
            local: { message: row.message, revision: "d1" },
            serverDraft: null,
            serverVersion: null,
            serverAdoption: null,
            serverComparison: "missing",
          },
        }),
        adoptWorkingServerDraft: vi.fn(),
      },
    });
    const read = account.readTeamSidebar.getMockImplementation();
    expect.assert(read);
    account.readTeamSidebar.mockImplementation(async (...args) => ({
      ...(await read(...args)),
      selection: {
        kind: "channel",
        channelId: selected ? design : general,
        version: "2".repeat(32),
      },
    }));
    account.closeKnownConversation.mockImplementation(
      async (_team, _id, _signal, check) => {
        expect.assert(check);
        await check();
        return "confirmed";
      },
    );
    await account.saveDraft({
      ...address,
      expectedRevision: null,
      message: row.message,
    });
    const drafts = await screen.findByRole("button", { name: /^Drafts/ });
    await waitFor(() => expect(drafts.textContent).toBe("Drafts1"));
    fireEvent.click(drafts);
    fireEvent.click(
      await screen.findByRole("button", { name: /Private draft/ }),
    );
    const field = await screen.findByDisplayValue(row.message);
    fireEvent.change(field, { target: { value: "/leave" } });
    fireEvent.click(screen.getByRole("button", { name: "Run command" }));
    await waitFor(() =>
      expect(account.closeKnownConversation).toHaveBeenCalledExactlyOnceWith(
        catalogTeamId,
        design,
        expect.any(AbortSignal),
        expect.any(Function),
      ),
    );
    await waitFor(() => expect(field.isConnected).toBe(false));
    if (selected) {
      expect(account.replaceSidebarSelection).toHaveBeenCalledExactlyOnceWith(
        team.id,
        "2".repeat(32),
        { kind: "list" },
      );
    } else expect(account.replaceSidebarSelection).not.toHaveBeenCalled();
    expect(
      await screen.findByRole("button", { name: /Private draft/ }),
    ).toBeTruthy();
    expect((await account.readDraft(address)).message).toBe("");
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
  },
);

test("Reply from a message menu quotes the whole post into the editor that owns the menu", async () => {
  const markdown = "A __bold__ line\n\n> nested";
  mount(true, true, {
    contents: { message: markdown },
    threadRootText: markdown,
  });
  const expected = "> A __bold__ line\n>\n> > nested\n\n";
  const command = vi.fn(() => true);
  const old = Object.getOwnPropertyDescriptor(document, "execCommand");
  Object.defineProperty(document, "execCommand", {
    configurable: true,
    value: command,
  });
  const choose = async (container: Element, firstAction: string) => {
    const more = container.querySelector<HTMLButtonElement>(
      ".timeline-post-actions",
    );
    expect.assert(more);
    fireEvent.click(more);
    const dialog = within(await screen.findByRole("dialog"));
    expect(document.activeElement).toBe(
      dialog.getByRole("button", { name: firstAction }),
    );
    fireEvent.click(dialog.getByRole("button", { name: "Reply" }));
  };
  try {
    const channel = (await screen.findByRole("textbox", {
      name: "Message #General…",
    })) as HTMLTextAreaElement;
    fireEvent.change(channel, { target: { value: "draft" } });
    channel.setSelectionRange(1, 1);
    Object.defineProperty(channel, "scrollHeight", { value: 640 });
    const row = document.querySelector(
      '.channels-conversation [data-post-id="' + root.id + '"]',
    );
    expect.assert(row);
    await choose(row, "Reply in thread");
    expect(channel.scrollTop).toBe(640);
    expect(document.activeElement).toBe(channel);
    expect(channel.selectionStart).toBe(5);
    expect(command).toHaveBeenLastCalledWith(
      "insertText",
      false,
      "\n\n" + expected,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const thread = (await screen.findByRole("textbox", {
      name: "Reply in thread…",
    })) as HTMLTextAreaElement;
    const pane = thread.closest(".thread-window");
    expect.assert(pane);
    await waitFor(() =>
      expect(
        pane.querySelector('[data-post-id="' + reply.id + '"]'),
      ).toBeTruthy(),
    );
    const threadRow = pane.querySelector('[data-post-id="' + reply.id + '"]');
    expect.assert(threadRow);
    await choose(threadRow, "Reply");
    expect(command).toHaveBeenLastCalledWith("insertText", false, expected);
    expect(document.activeElement).toBe(thread);
    expect(channel.value).toBe("draft");
  } finally {
    if (old) Object.defineProperty(document, "execCommand", old);
    else Reflect.deleteProperty(document, "execCommand");
  }
});

test.each([
  { name: "no message text", options: { contents: { message: " " } } },
  { name: "an archived channel", options: { archived: true } },
])("omits menu Reply for $name", async ({ options }) => {
  mount(true, true, options);
  const more = await waitFor(() => {
    const button = document.querySelector<HTMLButtonElement>(
      '.channels-conversation [data-post-id="' +
        root.id +
        '"] .timeline-post-actions',
    );
    expect.assert(button);
    return button;
  });
  fireEvent.click(more);
  const menu = within(await screen.findByRole("dialog"));
  expect(menu.queryByRole("button", { name: "Reply" })).toBeNull();
});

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
