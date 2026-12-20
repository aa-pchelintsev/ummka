import { deferred, mount } from "./workspace-thread-mount.test-utils.tsx";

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
import { isMobile, usesMacOSOverlay } from "../build-platform.ts";
import { measureFeedbackSafeArea } from "../controls/feedback-notice.test-utils.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { createEditorTyping } from "../mattermost/editor-typing.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import * as privateSystem from "./PrivateSystemMessages.tsx";
import * as threadReplies from "./thread-reply-window.ts";
import * as workspaceSearch from "./use-workspace-search.tsx";
import {
  foreign,
  general,
  page,
  reply,
  root,
  secondRoot,
  team,
  userId,
} from "./workspace-thread.test-utils.ts";
import { fixtureReaction } from "./workspace-thread-actions.test-utils.tsx";

test("an open touch menu replaces today with the post date after midnight", async ({
  onTestFinished,
}) => {
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("pointer: coarse"),
  }));
  const createAt = new Date(2026, 10, 19, 12).getTime();
  const now = vi.spyOn(Date, "now").mockReturnValue(createAt);
  const post = {
    ...root,
    id: "m".repeat(26),
    rootId: null,
    createAt,
    updateAt: createAt,
    message: "Yesterday's message",
    messageSource: null,
  };
  const account = mount(true, true, { additionalPosts: [post] });
  const row = (await screen.findByText(post.message)).closest("article");
  if (!row) throw Error("Missing message");
  fireEvent.click(
    within(row).getByRole("button", { name: /^Message actions/ }),
  );
  const menu = await screen.findByRole("dialog", { name: "Message actions" });
  const stamp = menu.querySelector(".post-actions-byline time");
  expect(stamp?.textContent).toMatch(/^today, /);
  now.mockReturnValue(new Date(2026, 10, 20).getTime());
  account.setOnline(true);
  expect(stamp?.isConnected).toBe(true);
  expect(stamp?.textContent).toMatch(/^November 19, /);
});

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
