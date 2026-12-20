import {
  androidBack,
  type DraftFileOwner,
  deferred,
  mount,
  unreadInbox,
} from "./workspace-thread-mount.test-utils.tsx";

// Install the native mocks before importing Tauri.

import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import * as buildPlatform from "../build-platform";
import { isAndroid, isMobile, usesMacOSOverlay } from "../build-platform.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { compactScreenMotion } from "./android-screen-motion.test-utils.ts";
import type { OpenEventTarget } from "./use-account-post-observer.ts";
import {
  design,
  foreign,
  general,
  page,
  reply,
  root,
  secondRoot,
  team,
  userId,
} from "./workspace-thread.test-utils.ts";
import { ownPostRights } from "./workspace-thread-actions.test-utils.tsx";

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

test.skipIf(!buildPlatform.targetPlatform)(
  "draft titles use the first nonempty root line only in the current channel",
  async () => {
    const unknown = "z".repeat(26);
    const drafts = draftList([
      channelDraft,
      { ...channelDraft, rootId: root.id },
      { ...channelDraft, rootId: secondRoot.id },
      { ...channelDraft, channelId: design, rootId: root.id },
      { ...channelDraft, channelId: unknown, rootId: root.id },
      { ...channelDraft, channelId: unknown },
    ]);
    mountSidebarDrafts(Promise.resolve(drafts), {
      contents: { message: "  \n  First line  \nNext line" },
    });
    await generalComposer();
    fireEvent.click(await screen.findByRole("button", { name: /^Drafts/ }));
    const titles = () =>
      [...document.querySelectorAll(".working-draft-row-button strong")].map(
        (node) => node.textContent,
      );
    await waitFor(() =>
      expect(titles()).toEqual([
        "# General",
        "First line",
        "Thread reply · # General",
        "Thread reply · # Design",
        "Thread reply",
        "Drafts",
      ]),
    );
  },
);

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

test.skipIf(!buildPlatform.targetPlatform).each([true, false])(
  "a late draft thread lookup cannot replace a manually opened channel (cached: %s)",
  async (cached) => {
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
      stored.resolve(
        cached ? { ...root, rootId: null, messageSource: null } : null,
      ),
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
    expect(account.readPostAnchor).not.toHaveBeenCalled();
    expect(entry.textContent).toBe("Drafts1");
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
