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
import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import * as buildPlatform from "../build-platform";
import { isAndroid } from "../build-platform.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import * as threadReplies from "./thread-reply-window.ts";
import { setTimelineScrollTop } from "./timeline-viewport.ts";
import type { OpenEventTarget } from "./use-account-post-observer.ts";
import {
  foreign,
  general,
  liveReply,
  localRoot,
  page,
  reply,
  root,
  secondRoot,
  userId,
} from "./workspace-thread.test-utils.ts";
import {
  invokeOwnAction,
  mockNativeFilePicker,
  ownPostRights,
  readyEditFiles,
} from "./workspace-thread-actions.test-utils.tsx";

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
