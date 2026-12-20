import {
  androidBack,
  type Connection,
  type DraftFileOwner,
  deferred,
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
import { expect, onTestFinished, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import * as buildPlatform from "../build-platform";
import { isAndroid, isMobile } from "../build-platform.ts";
import type { RecentEmoji } from "../mattermost/account-recent-emoji.ts";
import { ConfirmedPostHistoryError } from "../mattermost/published-post-mutation.ts";
import * as updateClient from "../updates/client";
import {
  observeTimelineOffset,
  setTimelineScrollTop,
} from "./timeline-viewport.ts";
import type { OpenEventTarget } from "./use-account-post-observer.ts";
import {
  watchEditSizes,
  workspaceCommandModifier,
} from "./workspace-dom.test-utils.ts";
import {
  design,
  foreign,
  general,
  liveRoot,
  localRoot,
  reply,
  root,
  secondRoot,
} from "./workspace-thread.test-utils.ts";
import {
  fixtureReaction,
  invokeOwnAction,
  mockNativeFilePicker,
  ownPostRights,
  readyEditFiles,
} from "./workspace-thread-actions.test-utils.tsx";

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
  act(() => account.commitRootSummary(2, 400, [foreign]));
  await screen.findByRole("button", { name: /Open thread, 2 replies/ });
  expect(screen.getByText("Updated in this window")).toBeTruthy();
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
  const account = mount(true, true, {
    directoryPermissions: ownPostRights,
    second: true,
  });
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
  const check = pane.getByRole("button", {
    name: "Check",
    description: "Edit unconfirmed",
  });
  const other = screen.getByText(secondRoot.message).closest("article");
  if (!other) throw Error("Missing second root");
  fireEvent.click(
    within(other).getByRole("button", { name: /^Message actions/ }),
  );
  const menu = await screen.findByRole("dialog", { name: "Message actions" });
  fireEvent.click(within(menu).getByRole("button", { name: "Close" }));
  expect(pane.getByRole("button", { name: "Check" })).toBe(check);
  account.readPostAnchor.mockResolvedValue({
    postId: root.id,
    rootId: null,
    channelId: general,
    post: {
      ...localRoot(),
      updateAt: 300,
      editAt: 300,
      message: "Unconfirmed root edit",
    },
  });
  fireEvent.click(check);
  await pane.findByText("Unconfirmed root edit");
  expect(pane.queryByRole("button", { name: "Check" })).toBeNull();
  expect(account.editPublishedPostMessage).toHaveBeenCalledTimes(1);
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
  const liveEmoji = {
    ...custom,
    creatorId: "u".repeat(26),
    createAt: 1,
    updateAt: 1,
    deleteAt: 0,
  };
  account.readCustomEmojiPage.mockResolvedValue({
    kind: "ready",
    emoji: [liveEmoji],
  });
  account.searchCustomEmoji.mockImplementation(async (term) => ({
    kind: "ready",
    emoji: term === custom.name ? [liveEmoji] : [],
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
