import {
  type Connection,
  deferred,
  inboxRow,
  mount,
  rowActions,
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
import * as buildPlatform from "../build-platform";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import {
  deliveredReply,
  holdDeliveredReply,
} from "./thread-history.test-utils.ts";
import * as scrollRange from "./timeline-scroll-range.ts";
import { fixtureClipboard } from "./workspace-dom.test-utils.ts";
import {
  design,
  foreign,
  general,
  inboxItem,
  liveReply,
  localRoot,
  page,
  reply,
  root,
  secondRoot,
  team,
  userId,
} from "./workspace-thread.test-utils.ts";
import { liveWorkspace } from "./workspace-thread-actions.test-utils.tsx";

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
    const reads = account.readThreadPage.mock.calls.length;
    await openPost(root.message);
    expect(account.readThreadPage).toHaveBeenCalledTimes(reads);
    expect(first.getByText(reply.message)).toBeTruthy();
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

test("closing an archived channel opens the first joined channel when public joins are denied", async () => {
  const account = mount(true, true, { archived: true });
  fireEvent.click(await screen.findByRole("button", { name: "Close channel" }));
  await waitFor(() =>
    expect(account.selectSidebarChannel).toHaveBeenCalledWith(team.id, design),
  );
  expect(
    await screen.findByRole("heading", { name: "Design", level: 1 }),
  ).toBeTruthy();
});

test("closing a deactivated DM offers teams when Town Square is missing and public joins are allowed", async () => {
  const account = mount(true, true, {
    direct: "D",
    directProfile: channelProfile({
      id: "v".repeat(26),
      username: "former",
      deleteAt: 1,
    }),
    directoryPermissions: ["join_public_channels"],
  });
  await screen.findByText("This account has been deactivated.");
  fireEvent.click(screen.getByRole("button", { name: "Close channel" }));
  expect(
    await screen.findByRole("dialog", { name: "Teams and servers" }),
  ).toBeTruthy();
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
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
    expect(
      within(pane).queryByRole("button", { name: "Close channel" }),
    ).toBeNull();
    if ("writable" in options)
      expect(
        screen.queryByRole("button", { name: "Close channel" }),
      ).toBeNull();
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
    // The viewport and the composer can watch the same frame.
    const observers = new Map<Element, Set<Fit>>();
    function resize(target: Element): Fit | undefined {
      const callbacks = observers.get(target);
      if (!callbacks?.size) return;
      return (entries) => {
        for (const fit of callbacks) fit(entries);
      };
    }
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly fit: Fit) {}
        observe(target: Element) {
          const callbacks = observers.get(target) ?? new Set<Fit>();
          callbacks.add(this.fit);
          observers.set(target, callbacks);
        }
        unobserve(target: Element) {
          observers.get(target)?.delete(this.fit);
        }
        disconnect() {
          for (const callbacks of observers.values())
            callbacks.delete(this.fit);
        }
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
    const fit = pane.parentElement && resize(pane.parentElement);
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
    const resizeGroup = group && resize(group);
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
      const resizeRow = nested && resize(nested);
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
