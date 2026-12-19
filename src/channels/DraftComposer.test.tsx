import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { type ComponentProps, createRef, useState } from "react";
import { afterEach, expect, type MockInstance, test, vi } from "vitest";
import * as platform from "../build-platform.ts";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import { rememberComposerText } from "../mattermost/composer-text-history.ts";
import type {
  ComposerDraft,
  DraftLocation,
  DraftSave,
} from "../mattermost/native-rest.ts";
import { projectTeamSidebar } from "../mattermost/team-sidebar.ts";
import type { ComposerEmojiAccount } from "./ComposerEmojiPicker.tsx";
import { channelDraftActions } from "./channel-draft-actions.ts";
import { createComposerFileWorkspace } from "./composer-file-workspace.ts";
import {
  ComposerFormattingPreferences,
  observeComposerFormatting,
} from "./composer-formatting-preferences.ts";
import { DraftComposer as ComposerField } from "./DraftComposer.tsx";
import {
  HistoricalPrivateMessage,
  PrivateMessages,
  PrivateSystemMessage,
  privateMessages,
  usePrivateMessages,
  usePrivateMessageWindow,
} from "./PrivateSystemMessages.tsx";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";
import * as clipboard from "./read-clipboard-paste.ts";
import { openThreadReplyWindow } from "./thread-reply-window.ts";
import * as fileDrop from "./use-composer-file-drop.ts";
import type { ComposerCommandSource } from "./use-composer-suggestions.tsx";
import * as composerTools from "./use-composer-tools.ts";
import "./workspace-dom.test-utils.ts";

afterEach(cleanup);
function DraftComposer({
  historical,
  responses,
  ...props
}: ComponentProps<typeof ComposerField> & {
  historical?: boolean;
  responses?: ReturnType<typeof privateMessages>;
}) {
  const [personal] = useState(responses ?? privateMessages);
  return (
    <PrivateMessages value={personal}>
      {historical ? (
        <section aria-label="Conversation messages">
          <TestHistory {...props} />
        </section>
      ) : (
        <TestResponses {...props} />
      )}
      <ComposerField {...props} />
    </PrivateMessages>
  );
}
function TestHistory({
  channelId,
  rootId,
  language,
}: ComponentProps<typeof ComposerField>) {
  const personal = usePrivateMessageWindow({ channelId, rootId });
  return (
    <HistoricalPrivateMessage notices={personal.nearby} locale={language} />
  );
}
function TestResponses({
  channelId,
  rootId,
  language,
}: ComponentProps<typeof ComposerField>) {
  return (
    <section aria-label="Conversation messages">
      {usePrivateMessages({ channelId, rootId }).map((notice) => (
        <PrivateSystemMessage
          key={notice.id}
          notice={notice}
          locale={language}
        />
      ))}
    </section>
  );
}
function storage(rid = 1) {
  const rows = new Map<string, ComposerDraft>();
  const key = (place: DraftLocation) =>
    [place.channelId, place.rootId ?? ""].join("/");
  const empty: ComposerDraft = { message: "", revision: null };
  let revision = 0;
  const connection = {
    rid,
    readDraft: vi.fn(
      async (place: DraftLocation) => rows.get(key(place)) ?? empty,
    ),
    saveDraft: vi.fn(
      async (
        change: DraftLocation & {
          message: string;
          expectedRevision: string | null;
        },
      ): Promise<DraftSave> => {
        const latest = rows.get(key(change)) ?? empty;
        if (change.expectedRevision !== latest.revision)
          return { kind: "conflict", draft: latest };
        const draft = {
          message: change.message,
          revision: String(++revision),
          ...(latest.adopted && { adopted: latest.adopted }),
        };
        rows.set(key(change), draft);
        return { kind: "saved", draft };
      },
    ),
    submitDraft: vi.fn(),
    refreshComposerPreferences: vi
      .fn<ComposerEmojiAccount["refreshComposerPreferences"]>()
      .mockResolvedValue({
        formattingBarHidden: { post: null, comment: null, edit: null },
        emojiTone: "default",
      }),
    readSavedComposerPreferences: vi
      .fn<ComposerEmojiAccount["readSavedComposerPreferences"]>()
      .mockResolvedValue({
        formattingBarHidden: { post: null, comment: null, edit: null },
        emojiTone: "default",
      }),
    updateEmojiTonePreference: vi
      .fn<ComposerEmojiAccount["updateEmojiTonePreference"]>()
      .mockResolvedValue("confirmed"),
    readRecentEmoji: vi
      .fn<ComposerEmojiAccount["readRecentEmoji"]>()
      .mockResolvedValue([]),
    rememberRecentEmoji: vi
      .fn<ComposerEmojiAccount["rememberRecentEmoji"]>()
      .mockResolvedValue(),
    readCustomEmojiPage: vi
      .fn<ComposerEmojiAccount["readCustomEmojiPage"]>()
      .mockResolvedValue({ kind: "ready", emoji: [] }),
    searchCustomEmoji: vi
      .fn<ComposerEmojiAccount["searchCustomEmoji"]>()
      .mockResolvedValue({ kind: "ready", emoji: [] }),
    lifetime: new AbortController().signal,
    imageSources: {
      peek: () => undefined,
      acquire: vi
        .fn<ComposerEmojiAccount["imageSources"]["acquire"]>()
        .mockRejectedValue(new Error("missing")),
    },
  };
  return { rows, connection };
}
function inputs(connection: ReturnType<typeof storage>["connection"]) {
  const directory = {
    readChannelMemberCount: vi.fn().mockResolvedValue(12),
    readChannelTimezoneCount: vi.fn().mockResolvedValue(2),
    readAssociatedMentionGroups: vi.fn(),
    searchMentionGroups: vi.fn(),
    readMentionGroupCounts: vi.fn(),
  };
  return {
    conversation: { name: "общий", direct: false },
    keys: { sendOnCtrlEnter: false, codeBlockOnCtrlEnter: false },
    sendContext: {
      post: {
        account: directory,
        channel: { id: "c".repeat(26) },
        team: null,
        settings: {
          maxNotificationsPerChannel: "100",
          confirmNotifications: true,
          ldapGroups: false,
          customGroups: false,
        },
        channelPermission: "allowed" as const,
        groupPermission: "allowed" as const,
      },
      route: vi.fn().mockResolvedValue({ kind: "post" }),
      performOther: vi.fn(),
      resolveAttempt: vi.fn(),
    },
    connection,
    language: "ru" as const,
    online: false,
    label: "Написать сообщение…",
    channelId: "A",
    fieldRef: createRef<HTMLTextAreaElement>(),
    sessionIssue: vi.fn(),
  };
}
const field = () =>
  screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Написать сообщение…",
  });

test.each([
  "same draft",
  "sent in another window",
  "next draft already saved",
  "refresh still reading",
])(
  "Enter waits for Linux paste and attaches only to the same draft: %s",
  async (scenario) => {
    const linux = vi
      .spyOn(platform, "targetPlatform", "get")
      .mockReturnValue("linux");
    const read = vi.spyOn(clipboard, "readClipboardPaste");
    const attach = vi.fn();
    const realTools = composerTools.useComposerTools;
    // jsdom cannot dispatch a trusted browser event. Keep the actual composer and clipboard path.
    const tools = vi
      .spyOn(composerTools, "useComposerTools")
      .mockImplementation((props) => {
        const current = realTools({ ...props, attach });
        return {
          ...current,
          paste: (event) =>
            current.paste({
              ...event,
              nativeEvent: { ...event.nativeEvent, isTrusted: true },
              preventDefault: () => event.preventDefault(),
            }),
        };
      });
    try {
      let finish!: (
        value: Awaited<ReturnType<typeof clipboard.readClipboardPaste>>,
      ) => void;
      read.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const { connection, rows } = storage();
      rows.set("A/", { message: "Ready to send", revision: "1" });
      const props = inputs(connection);
      render(<DraftComposer {...props} online />);
      const message = await field();
      message.focus();
      fireEvent.paste(message, { clipboardData: { types: [] } });
      expect(read).toHaveBeenCalledOnce();
      fireEvent.keyDown(message, { key: "Enter" });
      expect(message.value).toBe("Ready to send");
      expect(props.sendContext.route).not.toHaveBeenCalled();
      const send = screen.getByRole<HTMLButtonElement>("button", {
        name: "Отправить сообщение",
      });
      expect(send.disabled).toBe(true);
      const png = {
        images: [new File(["png"], "photo.png", { type: "image/png" })],
      };
      if (scenario === "refresh still reading") {
        let finishRead!: (draft: ComposerDraft) => void;
        connection.readDraft.mockReturnValueOnce(
          new Promise((resolve) => {
            finishRead = resolve;
          }),
        );
        fireEvent(window, new Event("focus"));
        await act(async () => finish(png));
        expect(attach).not.toHaveBeenCalled();
        expect(send.disabled).toBe(true);
        await act(async () =>
          finishRead({ message: "Next draft", revision: "later" }),
        );
      } else {
        if (scenario !== "same draft") {
          const nextMessage =
            scenario === "next draft already saved" ? "Already saved" : "";
          rows.set("A/", {
            message: nextMessage,
            revision: "another-window",
            clearedBySubmission: !nextMessage,
          });
          fireEvent(window, new Event("focus"));
          await waitFor(() => expect(message.value).toBe(nextMessage));
          fireEvent.change(message, { target: { value: "Next draft" } });
          await waitFor(() => expect(send.disabled).toBe(false));
        }
        await act(async () => finish(png));
      }
      expect(attach).toHaveBeenCalledTimes(scenario === "same draft" ? 1 : 0);
      expect(send.disabled).toBe(false);
      expect(connection.submitDraft).not.toHaveBeenCalled();
    } finally {
      tools.mockRestore();
      read.mockRestore();
      linux.mockRestore();
    }
  },
);

async function channelDraft() {
  const { connection } = storage();
  const props = inputs(connection);
  const post = props.sendContext.post;
  const search = vi.fn().mockResolvedValue([]);
  const mentions = {
    ...post,
    teamId: "t".repeat(26),
    account: { ...post.account, readMentionPeople: vi.fn() },
    groups: post.settings,
    channels: {
      joined: [
        {
          id: "c".repeat(26),
          name: "design-review",
          displayName: "Design",
          kind: "O" as const,
          deleteAt: 0,
          purpose: "",
        },
      ],
      search,
      canSearch: true,
      delayed: false,
      archives: false,
    },
  };
  render(<DraftComposer {...props} online mentions={mentions} />);
  const input = await field();
  input.focus();
  return { input, search };
}

test("formatting before a completed channel keeps subsequent prose out of search", async () => {
  const { input, search } = await channelDraft();
  fireEvent.change(input, { target: { value: "See ~design" } });
  fireEvent.click(screen.getByRole("option", { name: /~design-review/ }));
  expect(input.value).toBe("See ~design-review ");
  fireEvent.change(input, { target: { value: "See ~design-review, next" } });
  input.setSelectionRange(0, 3);
  fireEvent.keyDown(input, { key: "b", ctrlKey: true });
  expect(input.value).toBe("**See** ~design-review, next");
  fireEvent.change(input, { target: { value: input.value + " steps" } });
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 250)));
  expect(search).not.toHaveBeenCalled();
  expect(
    input.closest(".draft-box")?.querySelector(".draft-command-popup"),
  ).toBeNull();
});

test("formatting after a retained dash keeps it outside the channel address", async () => {
  const { input, search } = await channelDraft();
  const term = "See ~design";
  fireEvent.change(input, {
    target: {
      value: term + "-next",
      selectionStart: term.length,
      selectionEnd: term.length,
    },
  });
  fireEvent.click(screen.getByRole("option", { name: /~design-review/ }));
  const prefix = "See ~design-review-";
  expect(input.value).toBe(prefix + "next");
  input.setSelectionRange(prefix.length, prefix.length + 1);
  fireEvent.keyDown(input, { key: "b", ctrlKey: true });
  expect(input.value).toBe(prefix + "**n**ext");
  const caret = prefix.length + 1;
  fireEvent.change(input, {
    target: {
      value: prefix + "x**n**ext",
      selectionStart: caret,
      selectionEnd: caret,
    },
  });
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 250)));
  expect(search).not.toHaveBeenCalled();
});

test("format and preview return the source selection without saving or submitting on a view toggle", async () => {
  const { connection, rows } = storage();
  rows.set("A/", { message: "🎉 первая\nвторая", revision: "1" });
  connection.readSavedComposerPreferences.mockResolvedValue({
    formattingBarHidden: { post: true, comment: null, edit: null },
  });
  const update = vi.fn().mockResolvedValue("confirmed");
  const preferences = observeComposerFormatting({
    ...connection,
    subscribeToWorkspacePreferences: () => () => {},
    updateFormattingBarPreference: update,
  });
  render(
    <ComposerFormattingPreferences value={preferences}>
      <DraftComposer {...inputs(connection)} online />
    </ComposerFormattingPreferences>,
  );
  const message = await field();
  message.focus();
  message.setSelectionRange(0, 2, "backward");
  fireEvent.keyDown(message, { key: "b", ctrlKey: true });
  expect(message.value).toBe("**🎉** первая\nвторая");
  expect([
    message.selectionStart,
    message.selectionEnd,
    message.selectionDirection,
  ]).toEqual([2, 4, "backward"]);
  fireEvent.click(screen.getByRole("button", { name: "Форматирование" }));
  message.setSelectionRange(8, message.value.length, "forward");
  fireEvent.click(
    await screen.findByRole("button", { name: "Нумерованный список" }),
  );
  expect(message.value).toBe("1. **🎉** первая\n2. вторая");
  message.setSelectionRange(
    message.value.length - "вторая".length,
    message.value.length,
  );
  fireEvent.click(screen.getByRole("button", { name: "Вставить ссылку" }));
  expect(
    message.value.slice(message.selectionStart, message.selectionEnd),
  ).toBe("https://");
  const marked = message.value;
  const range = [message.selectionStart, message.selectionEnd];
  await waitFor(() => expect(rows.get("A/")?.message).toBe(marked));
  const draft = rows.get("A/");
  fireEvent.click(screen.getByRole("button", { name: "Предпросмотр" }));
  const preview = screen.getByRole("region", {
    name: "Предпросмотр сообщения",
  });
  expect(document.activeElement).toBe(preview);
  expect(message.hidden).toBe(true);
  expect(preview.querySelector("strong")?.textContent).toBe("🎉");
  fireEvent.keyDown(preview, { key: "Escape" });
  expect(document.activeElement).toBe(message);
  expect([message.selectionStart, message.selectionEnd]).toEqual(range);
  expect(message.value).toBe(marked);
  expect(rows.get("A/")).toBe(draft);
  expect(connection.submitDraft).not.toHaveBeenCalled();
  expect(update).toHaveBeenCalledExactlyOnceWith(
    "post",
    false,
    expect.any(AbortSignal),
  );
  preferences.close();
});

test("preview shows ready files and a drop restores the draft and queues its file", async () => {
  const drop = vi.spyOn(fileDrop, "useComposerFileDrop");
  const policy = {
    kind: "allowed",
    maxFileBytes: "1000",
    checkSize: () => "withinLimit" as const,
  } as const;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const native = {
    choose: vi.fn(),
    startUpload: vi.fn(),
    read: vi.fn().mockResolvedValue({
      channelDenial: null,
      files: [
        {
          id: "ready",
          document: { name: null, size: "12", mimeType: "image/png" },
          upload: {
            kind: "ready",
            id: "server",
            name: "ready.png",
            size: "12",
          },
        },
        {
          id: "selected",
          document: {
            name: "selected.txt",
            size: "24",
            mimeType: "text/plain",
          },
          upload: { kind: "selected" },
        },
      ],
    }),
    remove: vi.fn(),
    readDraftCollection: vi.fn(),
    readWorkingDraft: vi.fn(),
    readWorkingDrafts: vi.fn(),
    adoptWorkingServerDraft: vi.fn(),
    clearWorkingDraft: vi.fn(),
    removeRetainedWorkingDraftFile: vi.fn(),
    close: vi.fn(),
    stage: vi.fn(),
    submit: vi.fn(),
    confirmUploadPolicy: vi.fn(),
    openEdit: vi.fn(),
    scheduleDraft: vi.fn(),
    verifyScheduleAttempt: vi.fn(),
  };
  const workspace = createComposerFileWorkspace(
    async () => native,
    vi.fn(),
    "t".repeat(26),
  );
  const attachments = workspace.draft({ channelId: "A" });
  await attachments.poll();
  const { connection, rows } = storage();
  rows.set("A/", { message: "Draft source", revision: "1" });
  const view = render(
    <DraftComposer
      {...inputs(connection)}
      online
      upload={policy}
      attachments={attachments}
    />,
  );
  try {
    const message = await field();
    message.focus();
    message.setSelectionRange(1, 6, "backward");
    await waitFor(() => {
      expect(native.read).toHaveBeenCalledTimes(2);
      expect(attachments.snapshot().busy).toBe(false);
    });
    expect(document.activeElement).toBe(message);
    expect([
      message.selectionStart,
      message.selectionEnd,
      message.selectionDirection,
    ]).toEqual([1, 6, "backward"]);
    fireEvent.click(screen.getByRole("button", { name: "Предпросмотр" }));
    const preview = within(
      screen.getByRole("region", { name: "Предпросмотр сообщения" }),
    );
    expect(preview.getByText("ready.png")).toBeTruthy();
    expect(screen.queryByText("selected.txt")).toBeNull();
    expect(attachments.snapshot().files.map(({ id }) => id)).toEqual([
      "ready",
      "selected",
    ]);
    expect(native.startUpload).not.toHaveBeenCalled();
    expect(native.submit).not.toHaveBeenCalled();
    expect(connection.saveDraft).not.toHaveBeenCalled();
    const onDrop = drop.mock.lastCall;
    expect(onDrop?.[0]).toBe(true);
    if (!onDrop) throw Error("Missing composer drop target");
    const file = {
      id: "dropped",
      document: { name: "drop.txt", size: "20", mimeType: "text/plain" },
      upload: { kind: "selected" },
    };
    native.choose.mockResolvedValue([{ kind: "added", file }]);
    native.read.mockResolvedValue({ files: [file], channelDenial: null });
    await act(() => onDrop[1]("native-drop"));
    expect((await field()).value).toBe("Draft source");
    expect(
      screen.queryByRole("region", { name: "Предпросмотр сообщения" }),
    ).toBeNull();
    expect(native.choose).toHaveBeenCalledExactlyOnceWith(
      { channelId: "A" },
      policy,
      "native-drop",
    );
    expect(native.startUpload).toHaveBeenCalledExactlyOnceWith(
      { channelId: "A" },
      file.id,
      policy,
    );
    expect(await screen.findByText("drop.txt")).toBeTruthy();
  } finally {
    drop.mockRestore();
    view.unmount();
    workspace.close();
  }
});

test("horizontal arrows edit a nonempty emoji query without moving the active result", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  const { connection } = storage();
  render(<DraftComposer {...inputs(connection)} />);
  await field();
  fireEvent.click(screen.getByRole("button", { name: "Вставить эмодзи" }));
  const picker = within(
    screen.getByRole("dialog", { name: "Вставить эмодзи" }),
  );
  const search = picker.getByRole<HTMLInputElement>("combobox");
  fireEvent.change(search, { target: { value: "heart" } });
  const options = await picker.findAllByRole("gridcell");
  expect(options.length).toBeGreaterThan(1);
  for (const option of options) option.scrollIntoView = vi.fn();
  fireEvent.pointerMove(options[1]);
  const selected = search.getAttribute("aria-activedescendant");
  expect(selected).toBe(options[1].id);
  search.setSelectionRange(search.value.length, search.value.length);
  for (const key of ["ArrowLeft", "ArrowRight"]) {
    expect(fireEvent.keyDown(search, { key })).toBe(true);
    expect(search.getAttribute("aria-activedescendant")).toBe(selected);
  }
});

test("the emoji picker preserves both drafts and aborts a closed account’s search", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  const { connection, rows } = storage();
  const { connection: next } = storage(2);
  rows.set("A/", { message: "Канал", revision: "1" });
  rows.set("A/root", { message: "Будет ответ", revision: "2" });
  const props = inputs(connection);
  const reply = {
    ...props,
    fieldRef: createRef<HTMLTextAreaElement>(),
    label: "Ответить…",
    rootId: "root",
  };
  const view = render(
    <>
      <section aria-label="Канал">
        <DraftComposer {...props} />
      </section>
      <section aria-label="Тред">
        <DraftComposer {...reply} />
      </section>
    </>,
  );
  const channel = await field();
  const inside = within(screen.getByRole("region", { name: "Тред" }));
  const replyField = await inside.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Ответить…",
  });
  const opener = inside.getByRole("button", { name: "Вставить эмодзи" });
  vi.spyOn(replyField, "getClientRects").mockReturnValue([
    new DOMRect(),
  ] as unknown as DOMRectList);
  replyField.focus();
  replyField.setSelectionRange(0, 5);
  fireEvent.click(opener);
  const picker = screen.getByRole("dialog", { name: "Вставить эмодзи" });
  const search = within(picker).getByRole("combobox");
  expect(document.activeElement).toBe(search);
  fireEvent.change(search, { target: { value: "thumbsup" } });
  await within(picker).findByRole("gridcell", { name: "+1" });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(replyField.value).toBe("👍  ответ");
  expect(replyField.selectionStart).toBe(3);
  expect(document.activeElement).toBe(replyField);
  expect(channel.value).toBe("Канал");
  await waitFor(() =>
    expect(connection.rememberRecentEmoji).toHaveBeenCalledExactlyOnceWith({
      kind: "standard",
      name: "+1",
    }),
  );

  let release!: (
    value: Awaited<ReturnType<ComposerEmojiAccount["searchCustomEmoji"]>>,
  ) => void;
  connection.searchCustomEmoji.mockReturnValue(
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  replyField.setSelectionRange(3, 8, "backward");
  fireEvent.click(opener);
  const opened = screen.getByRole("dialog", { name: "Вставить эмодзи" });
  fireEvent.change(within(opened).getByRole("combobox"), {
    target: { value: "server_only" },
  });
  const signal = connection.searchCustomEmoji.mock.lastCall?.[1];
  expect(signal?.aborted).toBe(false);
  fireEvent(opened, new Event("cancel", { cancelable: true }));
  expect(signal?.aborted).toBe(true);
  expect(document.activeElement).toBe(opener);
  expect([
    replyField.selectionStart,
    replyField.selectionEnd,
    replyField.selectionDirection,
  ]).toEqual([3, 8, "backward"]);
  fireEvent.click(opener);
  const retiring = screen.getByRole("dialog", { name: "Вставить эмодзи" });
  fireEvent.change(within(retiring).getByRole("combobox"), {
    target: { value: "old_account_only" },
  });
  const retiredSignal = connection.searchCustomEmoji.mock.lastCall?.[1];
  expect(retiredSignal?.aborted).toBe(false);
  const nextProps = inputs(next);
  view.rerender(
    <>
      <section aria-label="Канал">
        <DraftComposer {...nextProps} />
      </section>
      <section aria-label="Тред">
        <DraftComposer {...reply} connection={next} />
      </section>
    </>,
  );
  await field();
  expect(retiredSignal?.aborted).toBe(true);
  expect(retiring.isConnected).toBe(false);
  await act(async () => release({ kind: "ready", emoji: [] }));
  expect(screen.queryByRole("dialog", { name: "Вставить эмодзи" })).toBeNull();
  expect((await field()).value).toBe("");
  expect(next.searchCustomEmoji).not.toHaveBeenCalled();
  expect(connection.rememberRecentEmoji).toHaveBeenCalledOnce();
  expect(next.rememberRecentEmoji).not.toHaveBeenCalled();
});

test("the opening toolbar has no focusable help link before the draft is ready", async () => {
  const { connection } = storage();
  let resolve!: (value: ComposerDraft) => void;
  connection.readDraft.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  connection.readSavedComposerPreferences.mockResolvedValue({
    formattingBarHidden: { post: false, comment: null, edit: null },
  });
  const preferences = observeComposerFormatting({
    ...connection,
    subscribeToWorkspacePreferences: () => () => {},
    updateFormattingBarPreference: vi.fn(),
  });
  try {
    const view = render(
      <ComposerFormattingPreferences value={preferences}>
        <PublishedLinkNavigation
          value={{ serverUrl: "https://chat.example.test", open: vi.fn() }}
        >
          <DraftComposer {...inputs(connection)} />
        </PublishedLinkNavigation>
      </ComposerFormattingPreferences>,
    );
    await waitFor(() =>
      expect(
        view.container.querySelector(
          ".draft-opening .composer-help-placeholder",
        ),
      ).toBeTruthy(),
    );
    expect(
      view.container.querySelector(
        ".draft-opening a, .draft-opening textarea:not(:disabled), .draft-opening button:not(:disabled)",
      ),
    ).toBeNull();
    await act(async () => resolve({ message: "", revision: null }));
    expect(
      view.container.querySelector(".composer-markdown-help a"),
    ).toBeTruthy();
  } finally {
    preferences.close();
  }
});

test("switching again while storage opens keeps the new location in control", async () => {
  const { connection, rows } = storage();
  rows.set("C/", { message: "Current destination", revision: "3" });
  const props = inputs(connection);
  const view = render(<DraftComposer {...props} />);
  await field();
  const live = view.container.querySelector(".draft-announcement[role=status]");
  await waitFor(() => expect(live?.textContent).toBe(""));
  let resolve!: (draft: ComposerDraft) => void;
  connection.readDraft.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  view.rerender(<DraftComposer {...props} channelId="B" />);
  expect(view.container.querySelector(".draft-opening[inert]")).toBeTruthy();
  expect(screen.getByText("Открываем черновик…")).toBe(live);
  expect(
    view.container
      .querySelector(".composer-preview-toggle")
      ?.getAttribute("aria-pressed"),
  ).toBe("false");
  expect(screen.queryByRole("textbox")).toBeNull();
  view.rerender(<DraftComposer {...props} channelId="C" />);
  const current = await field();
  await act(async () =>
    resolve({ message: "Late draft from B", revision: "2" }),
  );
  expect(live?.isConnected).toBe(true);
  await waitFor(() => expect(live?.textContent).toBe(""));
  expect(current.value).toBe("Current destination");
  expect(current.isConnected).toBe(true);
  expect(connection.saveDraft).not.toHaveBeenCalled();
  expect(connection.submitDraft).not.toHaveBeenCalled();
});

test("leaving a channel with the emoji picker open leaves the next draft alone", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  const { connection, rows } = storage();
  rows.set("A/", { message: "Черновик канала A", revision: "1" });
  rows.set("B/", { message: "Черновик канала B", revision: "2" });
  let answer!: (
    value: Awaited<ReturnType<ComposerEmojiAccount["searchCustomEmoji"]>>,
  ) => void;
  connection.searchCustomEmoji.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  const props = inputs(connection);
  const view = render(<DraftComposer {...props} />);
  const original = await field();
  original.focus();
  original.setSelectionRange(2, 7, "backward");
  fireEvent.click(screen.getByRole("button", { name: "Вставить эмодзи" }));
  const picker = screen.getByRole("dialog", { name: "Вставить эмодзи" });
  fireEvent.change(within(picker).getByRole("combobox"), {
    target: { value: "pending_search" },
  });
  const signal = connection.searchCustomEmoji.mock.lastCall?.[1];
  view.rerender(<DraftComposer {...props} channelId="B" />);
  const next = await field();
  await waitFor(() => expect(next.value).toBe("Черновик канала B"));
  expect(picker.isConnected).toBe(false);
  expect(signal?.aborted).toBe(true);
  await act(async () => answer({ kind: "ready", emoji: [] }));
  expect(next.value).toBe("Черновик канала B");
  expect(next.selectionDirection).not.toBe("backward");
  expect(screen.queryByRole("dialog", { name: "Вставить эмодзи" })).toBeNull();
});

test("a stale or unavailable draft does not record a choice, and a history refusal keeps an accepted insertion", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  const { connection } = storage();
  connection.readRecentEmoji.mockResolvedValue([
    { kind: "standard", name: "clap" },
  ]);
  connection.rememberRecentEmoji.mockRejectedValue(
    "history_storage_unavailable",
  );
  render(<DraftComposer {...inputs(connection)} />);
  const draft = await field();
  const geometry = vi
    .spyOn(draft, "getClientRects")
    .mockReturnValue([new DOMRect()] as unknown as DOMRectList);
  const opener = screen.getByRole("button", { name: "Вставить эмодзи" });
  async function chooseWave() {
    fireEvent.click(opener);
    const dialog = within(
      screen.getByRole("dialog", { name: "Вставить эмодзи" }),
    );
    fireEvent.change(dialog.getByRole("combobox"), {
      target: { value: "wave" },
    });
    return dialog.findByRole("gridcell", { name: "wave" });
  }
  fireEvent.change(draft, { target: { value: "old draft" } });
  draft.setSelectionRange(0, 3);
  const stale = await chooseWave();
  fireEvent.change(draft, { target: { value: "updated text" } });
  fireEvent.click(stale);
  expect(draft.value).toBe("updated text");
  expect(connection.rememberRecentEmoji).not.toHaveBeenCalled();

  const hidden = await chooseWave();
  geometry.mockReturnValue([] as unknown as DOMRectList);
  fireEvent.click(hidden);
  expect(draft.value).toBe("updated text");
  expect(connection.rememberRecentEmoji).not.toHaveBeenCalled();

  geometry.mockReturnValue([new DOMRect()] as unknown as DOMRectList);
  draft.setSelectionRange(0, 7);
  fireEvent.click(await chooseWave());
  await waitFor(() =>
    expect(connection.rememberRecentEmoji).toHaveBeenCalledExactlyOnceWith({
      kind: "standard",
      name: "wave",
    }),
  );
  expect(draft.value).toBe("👋  text");
  fireEvent.click(opener);
  const recent = within(screen.getByRole("rowgroup", { name: "Недавние" }));
  expect(await recent.findByRole("gridcell", { name: "clap" })).toBeTruthy();
  expect(recent.queryByRole("gridcell", { name: "wave" })).toBeNull();
});

test("picker artwork fits the loaded image area without resizing its preview", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  const observed = new Set<() => void>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly update: IntersectionObserverCallback) {}
      observe(target: Element) {
        observed.add(() =>
          this.update(
            [{ target, isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          ),
        );
      }
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = () => "blob:wide-picker-art";
      static revokeObjectURL = () => {};
    },
  );
  const { connection } = storage();
  const wide = { kind: "custom" as const, name: "wide", id: "e".repeat(26) };
  connection.readRecentEmoji.mockResolvedValue([wide]);
  connection.imageSources.acquire.mockResolvedValue({
    url: "ummka-image://localhost/wide",
    result: async () => null,
  });
  render(<DraftComposer {...inputs(connection)} />);
  await field();
  fireEvent.click(screen.getByRole("button", { name: "Вставить эмодзи" }));
  const tile = await screen.findByRole("gridcell", { name: wide.name });
  const preview = screen
    .getByText(`:${wide.name}:`)
    .closest(".composer-emoji-preview");
  if (!preview) throw Error("Missing separate emoji preview");
  await waitFor(() => expect(observed.size).toBeGreaterThanOrEqual(2));
  await act(async () => {
    for (const publish of observed) publish();
  });
  const image = tile.querySelector("img");
  const previewImage = preview.querySelector("img");
  if (!image || !previewImage)
    throw Error("Both image projections should be available");
  for (const node of [image, previewImage]) {
    Object.defineProperties(node, {
      naturalWidth: { value: 96 },
      naturalHeight: { value: 48 },
    });
    fireEvent.load(node);
  }
  expect(image.style.getPropertyValue("--emoji-fit-width")).toBe(
    String(Math.sqrt(2)),
  );
  expect(image.style.getPropertyValue("--emoji-source-limit")).toBe("192px");
  expect(previewImage.style.getPropertyValue("--emoji-fit-width")).toBe("");
});

test("switching the signed editor revokes the old image even if the new catalog reuses its ID", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  const observations = new Map<Element, (isIntersecting: boolean) => void>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly changed: IntersectionObserverCallback) {}
      observe(target: HTMLElement) {
        observations.set(target, (isIntersecting) => {
          const rect = target.getBoundingClientRect();
          this.changed(
            [
              {
                target,
                isIntersecting,
                time: 0,
                rootBounds: null,
                intersectionRatio: isIntersecting ? 1 : 0,
                boundingClientRect: rect,
                intersectionRect: isIntersecting ? rect : new DOMRect(),
              },
            ],
            this as unknown as IntersectionObserver,
          );
        });
      }
      disconnect() {}
    },
  );
  function intersection(option: HTMLElement) {
    return waitFor(() => {
      const face = option.querySelector(".composer-emoji-image");
      const changed = face && observations.get(face);
      if (!changed) throw Error("The visible option has no observer yet");
      return changed;
    });
  }
  const createUrl = vi.fn(() => "blob:old-account-face");
  const revokeUrl = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = createUrl;
      static revokeObjectURL = revokeUrl;
    },
  );
  const { connection } = storage();
  const { connection: next } = storage(2);
  const sameEmoji = {
    id: "e".repeat(26),
    creatorId: "u".repeat(26),
    name: "account_only_old",
    createAt: 1,
    updateAt: 1,
    deleteAt: 0,
  };
  connection.readCustomEmojiPage.mockResolvedValue({
    kind: "ready",
    emoji: [sameEmoji],
  });
  next.readCustomEmojiPage.mockResolvedValue({
    kind: "ready",
    emoji: [{ ...sameEmoji, name: "account_only_new" }],
  });
  connection.imageSources.acquire.mockImplementation(
    async (_source, signal) => {
      const url = createUrl();
      signal.addEventListener("abort", () => revokeUrl(url));
      return { url, result: async () => null };
    },
  );
  const view = render(<DraftComposer {...inputs(connection)} />);
  await field();
  const open = () =>
    fireEvent.click(screen.getByRole("button", { name: "Вставить эмодзи" }));
  open();
  const old = await screen.findByRole("gridcell", { name: "account_only_old" });
  const oldIntersection = await intersection(old);
  expect(connection.imageSources.acquire).not.toHaveBeenCalled();
  act(() => oldIntersection(false));
  expect(connection.imageSources.acquire).not.toHaveBeenCalled();
  await act(async () => oldIntersection(true));
  await waitFor(() =>
    expect(old.querySelector("img")?.src).toBe("blob:old-account-face"),
  );

  view.rerender(<DraftComposer {...inputs(next)} />);
  await field();
  expect(old.isConnected).toBe(false);
  expect(revokeUrl.mock.calls).toEqual([["blob:old-account-face"]]);
  expect(screen.queryByRole("dialog")).toBeNull();
  open();
  const replacement = await screen.findByRole("gridcell", {
    name: "account_only_new",
  });
  const newIntersection = await intersection(replacement);
  expect(next.imageSources.acquire).not.toHaveBeenCalled();
  act(() => newIntersection(false));
  expect(next.imageSources.acquire).not.toHaveBeenCalled();
  await act(async () => newIntersection(true));
  expect(next.imageSources.acquire).toHaveBeenCalledExactlyOnceWith(
    { kind: "emoji", id: sameEmoji.id },
    expect.any(AbortSignal),
  );
  expect(replacement.querySelector("img")).toBeNull();
  expect(
    screen.queryByRole("gridcell", { name: "account_only_old" }),
  ).toBeNull();
  expect(createUrl).toHaveBeenCalledTimes(1);
});

test("a late tone ACK from the previous editor owner cannot change the new signed palette", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  const { connection: first } = storage();
  const { connection: second } = storage(2);
  second.readSavedComposerPreferences.mockResolvedValue({
    formattingBarHidden: { post: null, comment: null, edit: null },
    emojiTone: "1F3FB",
  });
  let complete!: (result: "confirmed") => void;
  first.updateEmojiTonePreference.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const view = render(<DraftComposer {...inputs(first)} online />);
  await field();
  const open = () =>
    fireEvent.click(screen.getByRole("button", { name: "Вставить эмодзи" }));
  open();
  fireEvent.click(
    await screen.findByRole("button", { name: "Тон кожи: по умолчанию" }),
  );
  const old = screen.getByRole("radio", { name: "Тёмный" });
  fireEvent.click(old);

  view.rerender(<DraftComposer {...inputs(second)} online />);
  await field();
  expect(old.isConnected).toBe(false);
  open();
  const newTone = await screen.findByRole("button", {
    name: "Тон кожи: светлый",
  });
  await act(async () => complete("confirmed"));
  expect(newTone.textContent).toBe("👋🏻");
  expect(screen.queryByRole("button", { name: "Тон кожи: тёмный" })).toBeNull();
  expect(second.updateEmojiTonePreference).not.toHaveBeenCalled();
  expect(first.rememberRecentEmoji).not.toHaveBeenCalled();
  expect(second.rememberRecentEmoji).not.toHaveBeenCalled();
});

async function submitWithEnter(
  input: HTMLTextAreaElement,
  buttonName: string,
  route: MockInstance,
  ctrlKey = false,
) {
  await act(async () => {
    const native = fireEvent.keyDown(input, { key: "Enter", ctrlKey });
    expect(native).toBe(platform.isMobile);
  });
  if (!platform.isMobile) return;
  expect(route).not.toHaveBeenCalled();
  const button = screen.getByRole<HTMLButtonElement>("button", {
    name: buttonName,
  });
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
}

test("Submitting a quick emoji in a thread reacts to its latest reply and clears only that editor", async () => {
  const { rows, connection: drafts } = storage();
  const channelId = "c".repeat(26);
  const userId = "u".repeat(26);
  const teamId = "t".repeat(26);
  const root = {
    channelId,
    userId,
    id: "r".repeat(26),
    rootId: "",
    deleteAt: 0,
    createAt: 10,
    updateAt: 10,
    editAt: 0,
    type: "",
    message: "Thread",
    hashtags: "",
    isPinned: false,
  };
  const reply = {
    ...root,
    id: "p".repeat(26),
    rootId: root.id,
    createAt: 20,
    updateAt: 20,
    message: "Latest reply",
  };
  let accept!: () => void;
  const accepted = new Promise<void>((resolve) => {
    accept = resolve;
  });
  const connection = {
    ...drafts,
    readThreadPage: vi
      .fn()
      .mockResolvedValue({ kind: "page", root, replies: [reply], next: null }),
    lifetime: new AbortController().signal,
    prepareOpeningPosts: vi.fn(),
    readSavedProfiles: vi
      .fn()
      .mockResolvedValue({ profiles: {}, usernames: {} }),
    readChannelWindow: vi.fn(),
    readPostReactions: vi.fn().mockResolvedValue([]),
    addOwnReaction: vi.fn(() => accepted),
  };
  const reader = openThreadReplyWindow(connection, {
    channelId,
    rootId: root.id,
    collapsedThreads: true,
  });
  await reader.open();
  try {
    const channel = projectTeamSidebar({
      teamId,
      channels: [
        {
          channel: {
            id: channelId,
            name: "winter",
            displayName: "Winter",
            type: "O",
            deleteAt: 0,
          },
          membership: { channelId, userId },
        },
      ],
      categories: [],
    }).channels[0];
    const workspace = {
      connection,
      team: { id: teamId },
      userId,
      policy: { server: { value: { uniqueReactionLimit: "50" } } },
    } as unknown as TeamWorkspace;
    const sendContext = channelDraftActions(
      workspace,
      channel,
      () => "allowed",
      true,
      vi.fn(),
      vi.fn(),
      reader,
    );
    const message = "+:eyes:";
    const channelKey = `${channelId}/`;
    const neighborKey = channelKey + "x".repeat(26);
    const unchanged = { message, revision: "1" };
    rows.set(channelKey, { ...unchanged });
    rows.set(neighborKey, { ...unchanged });
    render(
      <DraftComposer
        {...inputs(connection)}
        language="en"
        online
        label="Reply in thread…"
        channelId={channelId}
        rootId={root.id}
        sendContext={sendContext}
      />,
    );
    const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    input.focus();
    fireEvent.change(input, { target: { value: message } });
    await submitWithEnter(
      input,
      "Send message",
      vi.spyOn(sendContext, "route"),
    );
    await waitFor(() =>
      expect(connection.addOwnReaction).toHaveBeenCalledExactlyOnceWith(
        reply.id,
        "eyes",
        expect.any(AbortSignal),
      ),
    );
    expect(input.value).toBe(message);
    expect(rows.get(channelKey + root.id)).toEqual(unchanged);
    await act(async () => accept());
    await within(
      screen.getByRole("region", { name: "Conversation messages" }),
    ).findByText("Added 👀.");
    await waitFor(() => expect(input.value).toBe(""));
    expect(connection.readPostReactions).toHaveBeenCalledExactlyOnceWith(
      reply.id,
      expect.any(AbortSignal),
    );
    expect(connection.readChannelWindow).not.toHaveBeenCalled();
    expect(connection.submitDraft).not.toHaveBeenCalled();
    expect(connection.saveDraft.mock.calls).toEqual([
      [{ channelId, rootId: root.id, expectedRevision: null, message }],
      [{ channelId, rootId: root.id, expectedRevision: "1", message: "" }],
    ]);
    expect(rows.get(channelKey)).toEqual(unchanged);
    expect(rows.get(neighborKey)).toEqual(unchanged);
  } finally {
    reader.close();
  }
});

test("a late read cannot expose a previous room and an empty draft is editable only after reading", async () => {
  const { rows, connection } = storage();
  rows.set("B/root", { message: "ответ", revision: "thread" });
  let finish!: (value: ComposerDraft) => void;
  connection.readDraft.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const props = inputs(connection);
  const view = render(<DraftComposer {...props} />);
  expect(screen.queryByRole("textbox")).toBeNull();
  view.rerender(<DraftComposer {...props} channelId="B" rootId="root" />);
  expect((await field()).value).toBe("ответ");
  await act(async () =>
    finish({ message: "в другой беседе", revision: "late" }),
  );
  expect((await field()).value).toBe("ответ");
  expect(connection.submitDraft).not.toHaveBeenCalled();
});

test("keeps the first queued keystrokes when a newly opened composer is reopened", async () => {
  const { rows, connection } = storage();
  const props = inputs(connection);
  const typed = new Promise<HTMLTextAreaElement>((resolve) => {
    // Deliver the queued input as soon as the native field can receive focus.
    const observer = new MutationObserver(() => {
      const input = props.fieldRef.current;
      if (!input) return;
      observer.disconnect();
      input.focus();
      for (const letter of "abc") {
        fireEvent.input(input, {
          data: letter,
          inputType: "insertText",
          target: { value: input.value + letter },
        });
      }
      resolve(input);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  const view = render(<DraftComposer {...props} />);
  const input = await typed;
  expect(document.activeElement).toBe(input);
  await waitFor(() => expect(input.value).toBe("abc"));
  view.rerender(<DraftComposer {...props} channelId="B" />);
  expect((await field()).value).toBe("");
  await waitFor(() => expect(rows.get("A/")?.message).toBe("abc"));
  view.rerender(<DraftComposer {...props} />);
  expect((await field()).value).toBe("abc");
  expect(connection.submitDraft).not.toHaveBeenCalled();
});

test("immediate return during a save keeps exact Markdown and typing can continue offline", async () => {
  const { rows, connection } = storage();
  const props = inputs(connection);
  const save = connection.saveDraft.getMockImplementation();
  if (!save) throw Error("missing fixture writer");
  let complete!: () => void;
  connection.saveDraft.mockImplementationOnce(async (change) => {
    await new Promise<void>((resolve) => {
      complete = resolve;
    });
    return save(change);
  });
  const view = render(<DraftComposer {...props} />);
  fireEvent.change(await field(), { target: { value: "  **один**\n" } });
  view.rerender(<DraftComposer {...props} channelId="B" />);
  expect((await field()).value).toBe("");
  expect(connection.saveDraft).toHaveBeenCalledTimes(1);
  view.rerender(<DraftComposer {...props} />);
  expect((await field()).value).toBe("  **один**\n");
  fireEvent.change(await field(), { target: { value: "  **один**\nдва" } });
  await act(async () => {
    complete();
  });
  fireEvent(window, new Event("pagehide"));
  await waitFor(() => expect(rows.get("A/")?.message).toBe("  **один**\nдва"));
  expect(rows.has("B/")).toBe(false);
  expect(screen.getByText("Черновик · без сети")).toBeTruthy();
  expect(connection.submitDraft).not.toHaveBeenCalled();
});

test("conflict shows both versions and resolves the revision the user saw", async () => {
  const { rows, connection } = storage();
  const props = inputs(connection);
  const local = "мой текст";
  const remote = "сохранённый текст из другого окна";
  render(<DraftComposer {...props} />);
  fireEvent.change(await field(), { target: { value: local } });
  rows.set("A/", { message: remote, revision: "other" });
  fireEvent(window, new Event("focus"));
  await screen.findByRole("group", {
    name: "Черновик изменился в другом окне",
  });
  expect((await field()).value).toBe(local);
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Сейчас на устройстве",
    }).value,
  ).toBe(remote);
  fireEvent.click(screen.getByRole("button", { name: "Взять с устройства" }));
  await waitFor(() => expect(props.fieldRef.current?.value).toBe(remote));
  expect(document.activeElement).toBe(props.fieldRef.current);
  expect(props.fieldRef.current?.selectionStart).toBe(remote.length);
  fireEvent.change(await field(), { target: { value: local } });
  rows.set("A/", { message: "", revision: "sent", clearedBySubmission: true });
  fireEvent(window, new Event("focus"));
  await screen.findByRole("group", {
    name: "Черновик отправлен из другого окна",
  });
  fireEvent.click(screen.getByRole("button", { name: "Оставить черновиком" }));
  await waitFor(() => expect(screen.queryByRole("group")).toBeNull());
  expect(rows.get("A/")?.message).toBe(local);
  expect(connection.saveDraft).toHaveBeenLastCalledWith({
    channelId: "A",
    expectedRevision: "sent",
    message: local,
  });
});

test("read and write errors can be retried without sending or clearing the input", async () => {
  const { rows, connection } = storage();
  const props = inputs(connection);
  connection.readDraft.mockRejectedValueOnce("history_storage_unavailable");
  connection.saveDraft.mockRejectedValueOnce("history_storage_unavailable");
  render(<DraftComposer {...props} />);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "открыть черновик",
  );
  const reopen = screen.getByRole("button", { name: "Повторить" });
  reopen.focus();
  fireEvent.click(reopen);
  const opened = await field();
  expect(document.activeElement).toBe(opened);
  fireEvent.change(opened, { target: { value: "написано" } });
  act(() => opened.blur());
  expect((await screen.findByRole("alert")).textContent).toContain(
    "обновить черновик",
  );
  expect((await field()).value).toBe("написано");
  const writeAgain = screen.getByRole("button", { name: "Повторить" });
  writeAgain.focus();
  fireEvent.click(writeAgain);
  await waitFor(() => expect(rows.get("A/")?.message).toBe("написано"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(await field());
});

test("keeps keyboard focus in the conflict when another window changes the chosen revision again", async () => {
  const { rows, connection } = storage();
  render(<DraftComposer {...inputs(connection)} />);
  fireEvent.change(await field(), { target: { value: "новый черновик" } });
  rows.set("A/", { message: "первая правка", revision: "2" });
  fireEvent(window, new Event("focus"));
  const keep = await screen.findByRole("button", {
    name: "Сохранить набранное здесь",
  });
  keep.focus();
  rows.set("A/", { message: "вторая правка", revision: "3" });
  fireEvent.click(keep);
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", {
        name: "Сейчас на устройстве",
      }).value,
    ).toBe("вторая правка"),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Сохранить набранное здесь" }),
  );
  expect((await field()).value).toBe("новый черновик");
});

test.each([true, false])(
  "taking the device draft after an unacknowledged write keeps keyboard focus (committed: %s)",
  async (committed) => {
    const { rows, connection } = storage();
    const props = inputs(connection);
    render(<DraftComposer {...props} />);
    const input = await field();
    // Keep the independent 600 ms autosave out of this lost-acknowledgement scenario.
    vi.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.change(input, { target: { value: "набранный текст" } });
        rows.set("A/", { message: "увиденная версия", revision: "other" });
        fireEvent(window, new Event("focus"));
      });
      connection.saveDraft.mockImplementationOnce(async ({ message }) => {
        if (committed) rows.set("A/", { message, revision: "written" });
        throw new Error("acknowledgement lost");
      });
      const keep = screen.getByRole("button", {
        name: "Сохранить набранное здесь",
      });
      await act(async () => {
        fireEvent.click(keep);
      });
      expect(screen.getByRole("alert")).toBeTruthy();
      expect(connection.saveDraft).toHaveBeenCalledExactlyOnceWith({
        channelId: "A",
        expectedRevision: "other",
        message: "набранный текст",
      });
      const take = screen.getByRole("button", { name: "Взять с устройства" });
      await act(async () => {
        take.focus();
        fireEvent.click(take);
      });
      expect(input.value).toBe("увиденная версия");
      if (committed) {
        expect(
          screen.getByRole<HTMLTextAreaElement>("textbox", {
            name: "Сейчас на устройстве",
          }).value,
        ).toBe("набранный текст");
        expect(document.activeElement).toBe(
          screen.getByRole("button", { name: "Взять с устройства" }),
        );
      } else {
        expect(screen.queryByRole("group")).toBeNull();
        expect(document.activeElement).toBe(input);
      }
      expect(connection.saveDraft).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  },
);

test("retry after a failed choice saves only against the revision the user accepted", async () => {
  const { rows, connection } = storage();
  const props = inputs(connection);
  render(<DraftComposer {...props} />);
  fireEvent.change(await field(), { target: { value: "мой текст" } });
  rows.set("A/", { message: "чужая правка", revision: "other" });
  fireEvent(window, new Event("focus"));
  const keep = await screen.findByRole("button", {
    name: "Сохранить набранное здесь",
  });
  connection.saveDraft.mockRejectedValueOnce("history_storage_unavailable");
  keep.focus();
  fireEvent.click(keep);
  await screen.findByRole("alert");
  expect(document.activeElement).toBe(keep);
  rows.set("A/", { message: "более новая правка", revision: "newer" });
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  await waitFor(() => expect(connection.saveDraft).toHaveBeenCalledTimes(2));
  expect(connection.saveDraft).toHaveBeenLastCalledWith({
    channelId: "A",
    expectedRevision: "other",
    message: "мой текст",
  });
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Сейчас на устройстве",
    }).value,
  ).toBe("более новая правка");
  expect((await field()).value).toBe("мой текст");
  expect(rows.get("A/")?.message).toBe("более новая правка");
  connection.saveDraft.mockRejectedValueOnce("history_storage_unavailable");
  fireEvent.click(
    screen.getByRole("button", { name: "Сохранить набранное здесь" }),
  );
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  await waitFor(() => expect(rows.get("A/")?.message).toBe("мой текст"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("group")).toBeNull();
  expect(document.activeElement).toBe(await field());
  expect(connection.submitDraft).not.toHaveBeenCalled();
});

test("retrying a failed refresh keeps an unresolved draft choice", async () => {
  const { rows, connection } = storage();
  render(<DraftComposer {...inputs(connection)} />);
  fireEvent.change(await field(), { target: { value: "локальный вариант" } });
  rows.set("A/", { message: "на устройстве", revision: "remote" });
  fireEvent(window, new Event("focus"));
  await screen.findByRole("group");
  connection.readDraft.mockRejectedValueOnce("history_storage_unavailable");
  fireEvent(window, new Event("focus"));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(screen.getByRole("group")).toBeTruthy();
  expect((await field()).value).toBe("локальный вариант");
  expect(connection.saveDraft).not.toHaveBeenCalled();
});

test.each(["button", "the Enter key flow"])(
  "submits the visible draft once using %s and clears it after staging",
  async (action) => {
    const { connection, rows } = storage();
    const props = { ...inputs(connection), online: true };
    let finishStaging!: () => void;
    const staged = new Promise<void>((resolve) => {
      finishStaging = resolve;
    });
    const message = "Первая строка\nВторая";
    connection.submitDraft.mockImplementation(
      async (place: DraftLocation & { revision: string }) => {
        const saved = rows.get("A/root");
        expect(saved).toEqual({
          message,
          revision: place.revision,
        });
        await staged;
        const draft = {
          message: "",
          revision: "sent",
          clearedBySubmission: true,
        };
        rows.set("A/root", draft);
        return {
          kind: "sending",
          draft,
          completion: Promise.resolve({ kind: "unconfirmed" }),
        };
      },
    );
    render(<DraftComposer {...props} rootId="root" />);
    const input = await field();
    fireEvent.change(input, { target: { value: message } });
    expect(input.value).toBe(message);
    if (action === "button")
      fireEvent.click(
        screen.getByRole("button", { name: "Отправить сообщение" }),
      );
    else
      await submitWithEnter(
        input,
        "Отправить сообщение",
        props.sendContext.route,
      );
    await waitFor(() =>
      expect(connection.submitDraft).toHaveBeenCalledExactlyOnceWith({
        channelId: "A",
        rootId: "root",
        revision: "1",
      }),
    );
    expect(input.value).toBe(message);
    await act(async () => finishStaging());
    await waitFor(() => expect(input.value).toBe(""));
    expect(connection.submitDraft).toHaveBeenCalledTimes(1);
    expect(
      props.sendContext.post.account.readChannelMemberCount,
    ).not.toHaveBeenCalled();
  },
);

test.each([false, true])(
  "an unauthorized first delivery reports only to its original room (switched %s)",
  async (switched) => {
    const { connection, rows } = storage();
    const props = { ...inputs(connection), online: true };
    let unauthorized!: () => void;
    const completion = new Promise<{ kind: "unauthorized" }>((resolve) => {
      unauthorized = () => resolve({ kind: "unauthorized" });
    });
    connection.submitDraft.mockImplementation(async () => {
      const draft = {
        message: "",
        revision: "sent",
        clearedBySubmission: true,
      };
      rows.set("A/", draft);
      return { kind: "sending", draft, completion };
    });
    const view = render(<DraftComposer {...props} />);
    const input = await field();
    fireEvent.change(input, { target: { value: "ready to send" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Отправить сообщение" }),
    );
    await waitFor(() => expect(input.value).toBe(""));
    if (switched) {
      view.rerender(<DraftComposer {...props} channelId="B" />);
      await waitFor(() => expect(input.isConnected).toBe(false));
    }
    await act(async () => unauthorized());
    if (switched) expect(props.sessionIssue).not.toHaveBeenCalled();
    else
      expect(props.sessionIssue).toHaveBeenCalledExactlyOnceWith(
        "unauthorized",
      );
    expect(connection.submitDraft).toHaveBeenCalledTimes(1);
  },
);

test("Escape restores focus and text, and a later confirmed mention can send", async () => {
  const { connection, rows } = storage();
  const draft = { message: "@here встречаемся", revision: "mention" };
  rows.set("A/", draft);
  const props = { ...inputs(connection), online: true };
  let releaseAudience!: (count: number) => void;
  const audience = new Promise<number>((resolve) => {
    releaseAudience = resolve;
  });
  const { readChannelTimezoneCount } = props.sendContext.post.account;
  readChannelTimezoneCount.mockReturnValueOnce(audience);
  connection.submitDraft.mockResolvedValue({
    kind: "sending",
    draft: { message: "", revision: "sent", clearedBySubmission: true },
    completion: Promise.resolve({ kind: "unconfirmed" }),
  });
  render(<DraftComposer {...props} />);
  const input = await field();
  expect(input.value).toBe(draft.message);
  const sendButton = screen.getByRole("button", {
    name: "Отправить сообщение",
  });
  fireEvent.click(sendButton);
  await waitFor(() => expect(readChannelTimezoneCount).toHaveBeenCalledOnce());
  expect(screen.queryByRole("button", { name: "Отправить" })).toBeNull();
  await act(async () => releaseAudience(2));
  const confirm = await screen.findByRole("button", { name: "Отправить" });
  expect(document.activeElement).toBe(confirm);
  fireEvent.keyDown(confirm, { key: "Escape" });
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe(draft.message);
  expect(rows.get("A/")).toEqual(draft);
  expect(connection.submitDraft).not.toHaveBeenCalled();
  fireEvent.click(sendButton);
  fireEvent.click(await screen.findByRole("button", { name: "Отправить" }));
  expect(readChannelTimezoneCount).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(input.value).toBe(""));
  expect(connection.submitDraft).toHaveBeenCalledExactlyOnceWith({
    channelId: "A",
    revision: draft.revision,
  });
});

test("switching rooms while the audience is loading never submits the other room's draft", async () => {
  const { connection, rows } = storage();
  const props = { ...inputs(connection), online: true };
  const first = { message: "@all проверьте", revision: "first" };
  const second = { message: "Другой черновик", revision: "second" };
  rows.set("A/", first);
  rows.set("B/", second);
  let finish!: (count: number) => void;
  const audience = new Promise<number>((resolve) => {
    finish = resolve;
  });
  const { readChannelMemberCount } = props.sendContext.post.account;
  readChannelMemberCount.mockReturnValueOnce(audience);
  const view = render(<DraftComposer {...props} />);
  expect((await field()).value).toBe(first.message);
  const send = screen.getByRole("button", { name: "Отправить сообщение" });
  await act(async () => {
    fireEvent.click(send);
  });
  expect(readChannelMemberCount).toHaveBeenCalledExactlyOnceWith(
    props.sendContext.post.channel.id,
    expect.any(AbortSignal),
  );
  const signal = readChannelMemberCount.mock.calls[0][1] as AbortSignal;
  expect(signal.aborted).toBe(false);
  view.rerender(<DraftComposer {...props} channelId="B" />);
  expect((await field()).value).toBe(second.message);
  expect(signal.aborted).toBe(true);
  await act(async () => finish(21));
  expect(screen.queryByRole("group")).toBeNull();
  expect(rows.get("A/")).toEqual(first);
  expect(rows.get("B/")).toEqual(second);
  expect(connection.submitDraft).not.toHaveBeenCalled();
});

test("only an explicit send-as-text sends an unknown command, and its released revision still requires mention confirmation", async () => {
  const { connection, rows } = storage();
  const message = "/xyz @all";
  const props = { ...inputs(connection), online: true };
  props.sendContext.route.mockResolvedValue({ kind: "command" });
  props.sendContext.performOther.mockImplementationOnce(async () => {
    const draft = { message, revision: "released" };
    rows.set("A/", draft);
    return {
      kind: "command",
      answer: {
        kind: "answered",
        result: {
          kind: "unknownCommand",
          refusal: { status: 404, code: "missing", message: null },
        },
        settlement: "saved",
        draft,
      },
    };
  });
  connection.submitDraft.mockResolvedValue({
    kind: "sending",
    draft: { message: "", revision: "sent" },
    completion: Promise.resolve({ kind: "unconfirmed" }),
  });
  await act(async () => {
    render(<DraftComposer {...props} />);
  });
  const input = await field();
  fireEvent.change(input, { target: { value: message } });
  expect(input.value).toBe(message);
  fireEvent.click(screen.getByRole("button", { name: "Выполнить команду" }));
  const asText = await screen.findByRole("button", {
    name: "Отправить текстом",
  });
  expect(
    props.sendContext.post.account.readChannelMemberCount,
  ).not.toHaveBeenCalled();
  expect(connection.submitDraft).not.toHaveBeenCalled();
  fireEvent.click(asText);
  const confirm = await screen.findByRole("button", { name: "Отправить" });
  expect(input.value).toBe(message);
  expect(connection.submitDraft).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await waitFor(() => expect(input.value).toBe(""));
  expect(connection.submitDraft).toHaveBeenCalledExactlyOnceWith({
    channelId: "A",
    revision: "released",
  });
  expect(props.sendContext.performOther).toHaveBeenCalledOnce();
});
const commandCatalog = [
  {
    trigger: "release",
    autoComplete: true,
    autoCompleteHint: "status · notes",
    autoCompleteDesc: "Выпуск",
  },
  { trigger: "help", autoComplete: true, autoCompleteDesc: "Справка" },
  {
    trigger: "me",
    autoComplete: true,
    autoCompleteHint: "текст",
    autoCompleteDesc: "Действие",
  },
  { trigger: "hidden", autoComplete: false },
];
const commandRead = () =>
  vi.fn<ComposerCommandSource["read"]>().mockResolvedValue([]);
const typeCommand = (input: HTMLTextAreaElement, value: string) =>
  fireEvent.change(input, { target: { value } });
const slashOptions = () =>
  within(
    screen.getByRole("listbox", { name: "Подсказки редактора" }),
  ).getAllByRole("option");

test("slash choices leave the input visible when a thread notice moves the draft", async () => {
  const { connection } = storage();
  render(
    <div className="channels-pane-body">
      <div className="thread-view-status">Checking…</div>
      <DraftComposer
        {...inputs(connection)}
        rootId="root"
        online
        commands={{
          teamId: "team",
          catalog: commandCatalog,
          read: commandRead(),
        }}
      />
    </div>,
  );
  const input = await field();
  const panel = input.closest<HTMLElement>(".channels-pane-body");
  const wrap = input.closest<HTMLElement>(".draft-wrap");
  const box = input.closest<HTMLElement>(".draft-box");
  if (!panel || !wrap || !box) throw Error("missing thread composer");
  wrap.style.overflowY = "auto";
  panel.getBoundingClientRect = () => new DOMRect(0, 97, 320, 133);
  let wrapTop = 97;
  wrap.getBoundingClientRect = () => new DOMRect(0, wrapTop, 320, 133);
  box.getBoundingClientRect = () => new DOMRect(0, 83, 320, 200);
  let y = 99;
  input.getBoundingClientRect = () => new DOMRect(8, y, 304, 24);
  input.focus();
  typeCommand(input, "/");
  const popup = screen.getByRole("listbox");
  expect(popup.dataset.placement).toBe("field");
  const property = (name: string) =>
    popup.style.getPropertyValue(`--draft-command-${name}`);
  // Leave the file removal and send buttons outside the popup.
  expect(property("width")).toBe("256px");
  expect(property("top")).toBe("127px");
  expect(property("shift")).toBe("0px");
  expect(property("space")).toBe("103px");
  // Scroll the outer pane to reveal the notice. The first result now fits above the input.
  wrapTop = 150;
  y = 152;
  fireEvent.scroll(panel);
  expect(property("top")).toBe("148px");
  expect(property("shift")).toBe("-100%");
  expect(property("space")).toBe("51px");
  const option = slashOptions()[0];
  fireEvent.pointerDown(option, { pointerType: "touch" });
  fireEvent.click(option);
  expect(input.value).toBe("/help ");
  typeCommand(input, "/");
  expect(screen.getByRole("listbox")).toBeTruthy();
  // The upward swipe leaves part of the input visible.
  y = 142;
  fireEvent.scroll(wrap);
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(input.value).toBe("/");
});

test("the thread editor chooses triggers and argument completions before sending", async () => {
  const { connection } = storage();
  const read = commandRead();
  read.mockResolvedValueOnce([
    {
      complete: "release notes",
      suggestion: "notes",
      description: "Заметки ответом в тред",
    },
    {
      complete: "release status ",
      suggestion: "status",
      description: "Состояние выпуска",
    },
    { complete: "release", suggestion: "", hint: "[text]" },
  ]);
  const props = {
    ...inputs(connection),
    online: true,
    commands: { teamId: "team", catalog: commandCatalog, read },
  };
  render(<DraftComposer {...props} rootId="root" />);
  const input = await field();
  input.focus();
  vi.useFakeTimers();
  try {
    typeCommand(input, "/");
    expect(
      slashOptions().map((option) => option.getAttribute("aria-label")),
    ).toEqual([
      "/help. Справка",
      "/me текст. Действие",
      "/release status · notes. Выпуск",
    ]);
    typeCommand(input, "/ReL");
    expect(slashOptions()).toHaveLength(1);
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(input.value).toBe("/ReL");
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("/ReL");
    fireEvent.compositionEnd(input);
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(input.value).toBe("/ReL");
      // WKWebView can deliver selection from the old controlled value before
      // React applies the completion and moves the caret.
      input.setSelectionRange(3, 3);
      fireEvent.select(input);
    });
    expect(input.value).toBe("/release ");
    expect(input.selectionStart).toBe(input.value.length);
    fireEvent.keyDown(input, { key: "Enter", repeat: true });
    await act(async () => vi.advanceTimersByTime(199));
    expect(read).not.toHaveBeenCalled();
    expect(props.sendContext.route).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1));
    expect(read).toHaveBeenCalledExactlyOnceWith(
      {
        teamId: "team",
        channelId: "A",
        rootId: "root",
        userInput: "/release ",
      },
      expect.any(AbortSignal),
    );
    expect(slashOptions()).toHaveLength(2);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe(
      slashOptions()[1].id,
    );
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("/release status ");
    expect(input.selectionStart).toBe(input.value.length);
    expect(document.activeElement).toBe(input);
    await act(async () => vi.advanceTimersByTime(200));
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(input.getAttribute("aria-describedby")).toMatch(/^\S+-length$/u);
    expect(props.sendContext.performOther).not.toHaveBeenCalled();
    expect(connection.submitDraft).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test("free arguments use a described sample, and the saved example remains available offline", async () => {
  const { connection } = storage();
  const read = commandRead().mockResolvedValueOnce([
    {
      complete: "Me  MiX  ",
      suggestion: "",
      hint: "[text]",
      description: "Произвольный текст",
    },
  ]);
  const props = {
    ...inputs(connection),
    online: true,
    commands: { teamId: "team", catalog: commandCatalog, read },
  };
  const view = render(<DraftComposer {...props} />);
  const input = await field();
  input.focus();
  typeCommand(input, "/Me  MiX  ");
  const sample = await screen.findByText("/me [text]");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(
    sample.parentElement?.id,
  );
  expect(read).toHaveBeenCalledExactlyOnceWith(
    {
      teamId: "team",
      channelId: "A",
      rootId: undefined,
      userInput: "/Me  MiX  ",
    },
    expect.any(AbortSignal),
  );
  view.rerender(<DraftComposer {...props} online={false} />);
  expect(screen.getByText("/me текст")).toBeTruthy();
  expect(
    screen.getByText("Действие. Варианты аргументов — когда вернётся связь."),
  ).toBeTruthy();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(input.getAttribute("aria-describedby")).toMatch(/^\S+-length$/u);
  expect(input.value).toBe("/Me  MiX  ");
  typeCommand(input, "/missing");
  expect(input.hasAttribute("aria-describedby")).toBe(true);
  fireEvent.keyDown(input, { key: "Tab" });
  expect(input.getAttribute("aria-describedby")).toMatch(/^\S+-length$/u);
  expect(input.value).toBe("/missing");
  view.rerender(
    <DraftComposer
      {...props}
      online={false}
      commands={{ ...props.commands, catalog: null }}
    />,
  );
  typeCommand(input, "/missing-prefix");
  expect(input.getAttribute("aria-describedby")).toMatch(/^\S+-length$/u);
  view.rerender(
    <DraftComposer
      {...props}
      online={false}
      commands={{ ...props.commands, catalog: [] }}
    />,
  );
  expect(input.hasAttribute("aria-describedby")).toBe(true);
  expect(read).toHaveBeenCalledOnce();
  expect(props.sendContext.route).not.toHaveBeenCalled();
});

test.each([undefined, "thread"])(
  "Enter waits for server-defined invite arguments (thread %s)",
  async (rootId) => {
    const { connection } = storage();
    const props = inputs(connection);
    const read = commandRead();
    let finish!: (rows: Awaited<ReturnType<typeof read>>) => void;
    read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(
      <DraftComposer
        {...props}
        online
        rootId={rootId}
        commands={{
          teamId: "team",
          catalog: [{ id: "custom", trigger: "invite", autoComplete: true }],
          read,
        }}
      />,
    );
    const input = await field();
    input.focus();
    typeCommand(input, "/invite   @al");
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(props.sendContext.route).not.toHaveBeenCalled();
    await act(async () =>
      finish([{ complete: "invite @alpha", suggestion: "@alpha" }]),
    );
    await screen.findByRole("option", { name: /@alpha/ });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("/invite @alpha ");
    expect(props.sendContext.route).not.toHaveBeenCalled();
  },
);

test("a late exact suggestion from another editor or input cannot replace this draft", async () => {
  const { connection } = storage();
  const other = storage(2).connection;
  const read = commandRead();
  let release!: (rows: Awaited<ReturnType<typeof read>>) => void;
  const hold = () =>
    new Promise<Awaited<ReturnType<typeof read>>>((done) => {
      release = done;
    });
  const staleOptions = [{ complete: "release stale", suggestion: "stale" }];
  const base = inputs(connection);
  const props = {
    ...base,
    online: true,
    commands: { teamId: "team", catalog: commandCatalog, read },
  };
  const view = render(<DraftComposer {...props} />);
  const first = await field();
  first.focus();
  read.mockImplementationOnce(hold);
  typeCommand(first, "/release prior");
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  const oldInput = read.mock.calls[0][1];
  typeCommand(first, "/he");
  expect(oldInput?.aborted).toBe(true);
  await act(async () => release(staleOptions));
  expect(slashOptions()[0].getAttribute("aria-label")).toBe("/help. Справка");

  read.mockImplementationOnce(hold);
  typeCommand(first, "/release older");
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  const oldEditor = read.mock.calls[1][1];
  view.rerender(<DraftComposer {...props} rootId="thread" />);
  const reply = await field();
  expect(reply).not.toBe(first);
  expect(oldEditor?.aborted).toBe(true);
  reply.focus();
  typeCommand(reply, "/re");
  await act(async () => release(staleOptions));
  expect(slashOptions()[0].getAttribute("aria-label")).toMatch(
    /release status/,
  );

  read.mockImplementationOnce(hold);
  typeCommand(reply, "/release third");
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  const oldAccount = read.mock.calls[2][1];
  view.rerender(
    <DraftComposer {...props} rootId="thread" connection={other} />,
  );
  expect(await field()).not.toBe(reply);
  expect(oldAccount?.aborted).toBe(true);
  await act(async () => release(staleOptions));
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(props.sendContext.performOther).not.toHaveBeenCalled();
});

test("Submitting after Ctrl+Enter executes a slash command unchanged through the existing submit path", async () => {
  const { connection } = storage();
  const props = {
    ...inputs(connection),
    online: true,
    commands: { teamId: "team", catalog: commandCatalog, read: commandRead() },
  };
  props.sendContext.route.mockResolvedValue({ kind: "command" });
  props.sendContext.performOther.mockResolvedValue({ kind: "search" });
  render(<DraftComposer {...props} rootId="thread" />);
  const input = await field();
  input.focus();
  typeCommand(input, "/HELP");
  expect(slashOptions()).toHaveLength(1);
  await submitWithEnter(
    input,
    "Выполнить команду",
    props.sendContext.route,
    true,
  );
  await waitFor(() =>
    expect(props.sendContext.performOther).toHaveBeenCalledOnce(),
  );
  expect(props.sendContext.performOther.mock.calls[0][1]).toMatchObject({
    message: "/HELP",
  });
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(connection.submitDraft).not.toHaveBeenCalled();
});

test("a saved command with an uncertain result cannot execute again simply by reopening its editor", async () => {
  const { connection, rows } = storage();
  rows.set("A/", {
    message: "/me test",
    revision: "pending",
    commandPending: true,
  });
  const props = { ...inputs(connection), online: true };
  render(<DraftComposer {...props} />);
  await field();
  expect(
    screen.getByRole("group", {
      name: /Неизвестно, выполнилась ли команда \/me/,
    }),
  ).toBeTruthy();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Выполнить команду" })
      .disabled,
  ).toBe(true);
  expect(props.sendContext.performOther).not.toHaveBeenCalled();
});

test("a pending thread command needs two explicit actions and Escape returns to the first one", async () => {
  const { connection, rows } = storage();
  const props = { ...inputs(connection), online: true };
  rows.set("A/reply", {
    message: "/me ready",
    revision: "attempt",
    commandPending: true,
  });
  props.sendContext.resolveAttempt.mockImplementation(async () => {
    rows.set("A/reply", {
      message: "",
      revision: "done",
      clearedBySubmission: true,
    });
    return {
      kind: "command",
      answer: {
        kind: "answered",
        result: { kind: "executed", response: {} },
        settlement: "saved",
        draft: rows.get("A/reply"),
      },
    };
  });
  render(<DraftComposer {...props} rootId="reply" />);
  const input = await field();
  expect(input.readOnly).toBe(true);
  fireEvent.keyDown(input, { key: "Enter" });
  const repeat = screen.getByRole("button", { name: "Выполнить ещё раз" });
  fireEvent.click(repeat);
  const confirm = screen.getByRole("button", { name: "Всё равно выполнить" });
  expect(document.activeElement).toBe(confirm);
  fireEvent.keyDown(confirm, { key: "Escape" });
  const again = screen.getByRole("button", { name: "Выполнить ещё раз" });
  expect(document.activeElement).toBe(again);
  expect(props.sendContext.resolveAttempt).not.toHaveBeenCalled();
  fireEvent.click(again);
  fireEvent.click(screen.getByRole("button", { name: "Всё равно выполнить" }));
  await waitFor(() => expect(input.value).toBe(""));
  expect(props.sendContext.resolveAttempt).toHaveBeenCalledExactlyOnceWith(
    { channelId: "A", rootId: "reply" },
    "attempt",
    "repeat",
  );
  expect(connection.submitDraft).not.toHaveBeenCalled();
});

test.each(["edit", "clear"] as const)(
  "the pending draft can %s offline without sending",
  async (action) => {
    const { connection, rows } = storage();
    const props = {
      ...inputs(connection),
      language: "en" as const,
      online: false,
    };
    rows.set("A/", {
      message: "/me ready",
      revision: "previous",
      commandPending: true,
    });
    props.sendContext.resolveAttempt.mockImplementation(async () => {
      rows.set("A/", {
        message: action === "edit" ? "/me ready" : "",
        revision: "changed",
      });
      return { kind: "changedPendingCommand", action };
    });
    render(<DraftComposer {...props} />);
    const input = await field();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Run again" })
        .disabled,
    ).toBe(true);
    fireEvent.click(
      screen.getByRole("button", {
        name: action === "edit" ? "Edit text" : "Clear field",
      }),
    );
    await waitFor(() => expect(input.readOnly).toBe(false));
    expect(input.value).toBe(action === "edit" ? "/me ready" : "");
    expect(document.activeElement).toBe(input);
    expect(props.sendContext.resolveAttempt).toHaveBeenCalledExactlyOnceWith(
      { channelId: "A", rootId: undefined },
      "previous",
      action,
    );
    expect(connection.submitDraft).not.toHaveBeenCalled();
    expect(props.sendContext.performOther).not.toHaveBeenCalled();
  },
);

test("losing connectivity after handing off a command still displays its saved attempt", async () => {
  const { connection, rows } = storage();
  const props = { ...inputs(connection), online: true };
  props.sendContext.route.mockResolvedValue({ kind: "command" });
  let finish!: () => void;
  props.sendContext.performOther.mockImplementation(async () => {
    rows.set("A/", {
      message: "/me ready",
      revision: "started",
      commandPending: true,
    });
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return {
      kind: "command",
      answer: { kind: "unconfirmed", attemptRevision: "started" },
    };
  });
  const view = render(<DraftComposer {...props} />);
  const input = await field();
  fireEvent.change(input, { target: { value: "/me ready" } });
  const wrap = input.closest<HTMLElement>(".draft-wrap");
  expect.assert(wrap);
  const first = wrap.firstElementChild;
  const statuses = within(wrap).getAllByRole("status");
  fireEvent.click(screen.getByRole("button", { name: "Выполнить команду" }));
  await waitFor(() =>
    expect(props.sendContext.performOther).toHaveBeenCalledOnce(),
  );
  expect(statuses).toContain(await screen.findByText("Команда выполняется…"));
  expect(wrap.firstElementChild).toBe(first);
  view.rerender(<DraftComposer {...props} online={false} />);
  const pending = rows.get("A/");
  expect.assert(pending);
  let finishRead!: () => void;
  connection.readDraft.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      finishRead = resolve;
    });
    return pending;
  });
  await act(async () => finish());
  expect(statuses).toContain(
    await screen.findByText(/Сервер мог выполнить команду/),
  );
  expect(input.readOnly).toBe(true);
  await act(async () => finishRead());
  await screen.findByText(/Связь прервалась после передачи/);
  expect(screen.queryByText("Команда выполняется…")).toBeNull();
  expect(input.readOnly).toBe(true);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Выполнить ещё раз" })
      .disabled,
  ).toBe(true);
});

test.each(["saved", "storageUnavailable"] as const)(
  "a new attempt from another window cannot inherit an earlier %s reply",
  async (settlement) => {
    const { connection, rows } = storage();
    const responses = privateMessages();
    const props = {
      ...inputs(connection),
      language: "en" as const,
      online: true,
    };
    const place = "A/";
    const message = "/me same text";
    rows.set(place, { message, revision: "draft-before-first-attempt" });
    props.sendContext.route.mockResolvedValue({ kind: "command" });
    props.sendContext.performOther.mockImplementationOnce(async () => {
      responses.receive({
        kind: "personalPost",
        change: "created",
        postId: "personal",
        channelId: "A",
        rootId: null,
        userId: null,
        username: null,
        at: Date.now(),
        message: "Response from the first attempt",
        attachments: [],
      });
      const stored: ComposerDraft =
        settlement === "saved"
          ? { message: "", revision: "finished", clearedBySubmission: true }
          : { message, revision: "first-attempt", commandPending: true };
      rows.set(place, stored);
      return {
        kind: "command",
        answer: {
          kind: "answered",
          attemptRevision: "first-attempt",
          result: {
            kind: "executed",
            response: {
              responseType: "ephemeral",
              text: "Response from the first attempt",
            },
          },
          settlement,
          draft: stored,
        },
      };
    });
    render(<DraftComposer {...props} responses={responses} />);
    const input = await field();
    expect(input.value).toBe(message);
    fireEvent.click(await screen.findByRole("button", { name: "Run command" }));
    const timeline = within(
      screen.getByRole("region", { name: "Conversation messages" }),
    );
    await timeline.findByText("Response from the first attempt");
    if (settlement === "saved")
      await waitFor(() => expect(input.value).toBe(""));
    else
      await screen.findByText(
        /The server responded. Your saved draft could not be updated/,
      );
    rows.set(place, {
      message,
      revision: "second-attempt",
      commandPending: true,
    });
    fireEvent(window, new Event("focus"));
    await screen.findByText(/It’s unclear whether the command ran/);
    await screen.findByRole("button", { name: "Run again" });
    expect(input.value).toBe(message);
    expect(input.readOnly).toBe(true);
    expect(
      screen.queryByText(
        /The server responded. Your saved draft could not be updated/,
      ),
    ).toBeNull();
  },
);

test.each(["channel button", "reply editor"] as const)(
  "a restored attachment with empty text can be sent through the %s",
  async (entry) => {
    const { connection, rows } = storage();
    const rootId = entry === "reply editor" ? "r".repeat(26) : undefined;
    const location = { channelId: "A", rootId };
    rows.set(["A", rootId ?? ""].join("/"), {
      message: "",
      revision: "kept",
      adopted: { files: [{ id: "f".repeat(26), name: null, size: null }] },
    });
    connection.submitDraft.mockResolvedValue({
      kind: "sending",
      draft: { message: "", revision: "queued" },
      completion: Promise.resolve({ kind: "unconfirmed" }),
    });
    const props = inputs(connection);
    render(<DraftComposer {...props} rootId={rootId} online />);
    const input = await field();
    const attachment = screen.getByText("Сведения не загружены");
    expect(attachment.closest("li")?.textContent).toContain("Файл");
    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Отправить сообщение",
    });
    expect(send.disabled).toBe(false);
    if (rootId)
      await submitWithEnter(
        input,
        "Отправить сообщение",
        props.sendContext.route,
      );
    else fireEvent.click(send);
    await waitFor(() =>
      expect(connection.submitDraft).toHaveBeenCalledExactlyOnceWith({
        ...location,
        revision: "kept",
      }),
    );
    expect(props.sendContext.route).toHaveBeenCalledWith(
      "",
      expect.any(AbortSignal),
      true,
    );
    await waitFor(() => expect(send.disabled).toBe(true));
  },
);

test("an online draft reads a retained thumbnail with uploads disabled", async ({
  onTestFinished,
}) => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const { connection, rows } = storage();
  const file = { id: "f".repeat(26), name: "photo.png", size: 72 };
  rows.set("A/", {
    message: "Draft",
    revision: "1",
    adopted: { files: [file] },
  });
  const peek = vi.spyOn(connection.imageSources, "peek");
  const props = inputs(connection);
  const draw = (online: boolean) => (
    <DraftComposer {...props} online={online} upload={{ kind: "denied" }} />
  );
  const view = render(draw(true));
  await screen.findByText("photo.png");
  const target = {
    kind: "attachment",
    request: {
      fileId: file.id,
      variant: "thumbnail",
      maxWidth: 128,
      maxHeight: 128,
      access: "obtain",
    },
  };
  expect(peek).toHaveBeenCalledWith(target);
  view.rerender(draw(false));
  expect(peek).toHaveBeenCalledWith({
    ...target,
    request: { ...target.request, access: "cache" },
  });
});

test("removing a retained tile waits for its own text save and keeps later typing and selected neighbors", async () => {
  const { connection, rows } = storage();
  const known = { id: "f".repeat(26), name: "отчёт.pdf", size: 12 };
  const unknown = { id: "e".repeat(26), name: null, size: null };
  const initial = {
    message: "",
    revision: "initial",
    adopted: { files: [known, unknown] },
  };
  rows.set("A/", initial);
  rows.set("A/reply", { message: "Reply stays", revision: "reply" });
  const selected = [known.id, "g".repeat(26)].map((id, index) => ({
    id: `selection-${index}`,
    document: { name: known.name, size: "12", mimeType: null },
    upload: { kind: "ready" as const, id, name: known.name, size: "12" },
  }));
  let finishSave!: () => void;
  connection.saveDraft.mockImplementationOnce(
    ({ message }) =>
      new Promise((resolve) => {
        finishSave = () => {
          const draft = { ...initial, message, revision: "typed" };
          rows.set("A/", draft);
          resolve({ kind: "saved", draft });
        };
      }),
  );
  let finishRemove!: () => void;
  const native = {
    choose: vi.fn(),
    startUpload: vi.fn(),
    read: vi.fn().mockResolvedValue({ files: selected, channelDenial: null }),
    remove: vi.fn(),
    readDraftCollection: vi.fn(),
    readWorkingDraft: vi.fn(),
    readWorkingDrafts: vi.fn(),
    adoptWorkingServerDraft: vi.fn(),
    clearWorkingDraft: vi.fn(),
    removeRetainedWorkingDraftFile: vi.fn(
      () =>
        new Promise((resolve) => {
          finishRemove = () => {
            const draft = {
              message: "Before the removal",
              revision: "removed",
              adopted: { files: [unknown] },
            };
            rows.set("A/", draft);
            resolve({ kind: "updated", draft, files: [selected[1]] });
          };
        }),
    ),
    close: vi.fn(),
    stage: vi.fn(),
    submit: vi.fn(),
    confirmUploadPolicy: vi.fn(),
    openEdit: vi.fn(),
  } as unknown as Awaited<
    ReturnType<Parameters<typeof createComposerFileWorkspace>[0]>
  >;
  const team = "t".repeat(26);
  const workspace = createComposerFileWorkspace(
    async () => native,
    vi.fn(),
    team,
  );
  const attachments = workspace.draft({ channelId: "A" });
  await attachments.poll();
  const view = render(
    <DraftComposer {...inputs(connection)} attachments={attachments} online />,
  );
  try {
    const input = await field();
    await waitFor(() => expect(attachments.snapshot().busy).toBe(false));
    const tiles = screen.getByRole("list", { name: "Файлы сообщения" });
    expect(within(tiles).getAllByRole("listitem")).toHaveLength(3);
    expect(
      within(tiles).getAllByRole("button", { name: known.name }),
    ).toHaveLength(2);

    input.focus();
    fireEvent.change(input, { target: { value: "Before the removal" } });
    const remove = within(tiles).getAllByRole("button", {
      name: "Убрать файл отчёт.pdf",
    })[0];
    act(() => remove.focus());
    expect(connection.saveDraft).toHaveBeenCalledOnce();
    fireEvent.click(remove);
    expect(native.removeRetainedWorkingDraftFile).not.toHaveBeenCalled();
    await act(async () => finishSave());
    await waitFor(() =>
      expect(
        native.removeRetainedWorkingDraftFile,
      ).toHaveBeenCalledExactlyOnceWith(
        team,
        { channelId: "A" },
        "typed",
        selected.map(({ id }) => id),
        known.id,
      ),
    );

    input.focus();
    fireEvent.change(input, { target: { value: "Typed while removing" } });
    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Отправить сообщение",
    });
    expect(send.disabled).toBe(true);
    fireEvent.click(send);
    expect(connection.submitDraft).not.toHaveBeenCalled();
    await act(async () => finishRemove());
    expect(input.value).toBe("Typed while removing");
    expect(document.activeElement).toBe(input);
    expect(within(tiles).getAllByRole("listitem")).toHaveLength(2);
    expect(
      within(tiles).getAllByRole("button", { name: known.name }),
    ).toHaveLength(1);
    expect(native.remove).not.toHaveBeenCalled();
    expect(native.startUpload).not.toHaveBeenCalled();
    await act(async () => fireEvent.blur(input));
    expect(rows.get("A/")).toMatchObject({
      message: "Typed while removing",
      adopted: { files: [unknown] },
    });
    expect(rows.get("A/reply")?.message).toBe("Reply stays");
    expect(connection.saveDraft).toHaveBeenLastCalledWith({
      channelId: "A",
      rootId: undefined,
      message: "Typed while removing",
      expectedRevision: "removed",
    });
  } finally {
    view.unmount();
    workspace.close();
  }
});

test("the composer describes a suppressed broadcast before send and removes the notice for code or a command", async () => {
  const { connection } = storage();
  const props = inputs(connection);
  const post = {
    ...props.sendContext.post,
    channelPermission: "denied" as const,
  };
  render(
    <DraftComposer {...props} sendContext={{ ...props.sendContext, post }} />,
  );
  const input = await field();
  const notice = input
    .closest(".draft-box")
    ?.querySelector(".draft-quiet-mention");
  expect(notice?.getAttribute("role")).toBe("status");
  expect(notice?.textContent).toBe("");
  expect(
    input.getAttribute("aria-describedby")?.split(" ") ?? [],
  ).not.toContain(notice?.id);
  for (const token of ["@all", "@channel", "@here"]) {
    fireEvent.change(input, { target: { value: token } });
    const text = screen.getByText(
      `${token} никого не уведомит: нет права упоминать весь канал.`,
    );
    expect(text).toBe(notice);
    expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(
      text.id,
    );
    expect(
      screen
        .getByRole("button", { name: "Отправить сообщение" })
        .getAttribute("aria-describedby"),
    ).toContain(text.id);
  }
  for (const value of ["`@all`", "/me @here", "https://example.org/@channel"]) {
    fireEvent.change(input, { target: { value } });
    expect(screen.queryByText(/никого не уведомит/)).toBeNull();
  }
  expect(post.account.readChannelMemberCount).not.toHaveBeenCalled();
});

test.each([
  ["Привет ", undefined],
  ["/invite ", undefined],
  ["/invite ", "thread"],
])(
  "the composer completes %s@ from its signed scope without sending (thread %s)",
  async (prefix, rootId) => {
    const { connection } = storage();
    const people = {
      users: [
        {
          id: "u".repeat(26),
          username: "alice",
          firstName: "Алиса",
          lastName: "",
          nickname: "",
          remoteUsername: "",
        },
      ],
      outOfChannel: [],
    };
    let finishSearch!: (result: typeof people) => void;
    const readMentionPeople = vi.fn(
      () =>
        new Promise<typeof people>((resolve) => {
          finishSearch = resolve;
        }),
    );
    const props = {
      ...inputs(connection),
      online: true,
      commands: {
        teamId: "team",
        catalog: [{ trigger: "invite", autoComplete: true }],
        read: commandRead(),
      },
      mentions: {
        teamId: "t".repeat(26),
        account: {
          readMentionPeople,
          searchMentionGroups: vi.fn(),
          readAssociatedMentionGroups: vi.fn(),
          readMentionGroupCounts: vi.fn(),
        },
        channel: { id: "c".repeat(26) },
        team: null,
        groups: undefined,
        channelPermission: "denied" as const,
        groupPermission: "denied" as const,
      },
    };
    render(<DraftComposer {...props} rootId={rootId} />);
    const input = await field();
    input.focus();
    fireEvent.change(input, { target: { value: prefix + "@al" } });
    if (prefix === "/invite ") {
      await act(async () => {
        fireEvent.keyDown(input, { key: "Enter" });
      });
      expect(props.sendContext.route).not.toHaveBeenCalled();
    }
    await waitFor(() => expect(readMentionPeople).toHaveBeenCalledOnce());
    if (prefix === "/invite ") {
      await act(async () => {
        fireEvent.keyDown(input, { key: "Enter" });
      });
      expect(props.sendContext.route).not.toHaveBeenCalled();
    }
    await act(async () => finishSearch(people));
    await screen.findByRole("option", { name: "@alice. Алиса" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe(prefix + "@alice ");
    const now = vi
      .spyOn(performance, "now")
      .mockReturnValue(performance.now() + 1500);
    try {
      await act(async () => {
        fireEvent.keyDown(input, { key: "Enter", repeat: true });
      });
    } finally {
      now.mockRestore();
    }
    fireEvent.keyUp(input, { key: "Enter" });
    expect(input.value).toBe(prefix + "@alice ");
    expect(readMentionPeople).toHaveBeenCalledExactlyOnceWith(
      "t".repeat(26),
      "c".repeat(26),
      "al",
      expect.any(AbortSignal),
    );
    expect(props.mentions.account.searchMentionGroups).not.toHaveBeenCalled();
    expect(props.sendContext.route).not.toHaveBeenCalled();
    expect(connection.submitDraft).not.toHaveBeenCalled();
    if (prefix === "/invite ") {
      props.sendContext.route.mockResolvedValue({ kind: "command" });
      props.sendContext.performOther.mockResolvedValue({ kind: "search" });
      fireEvent.click(
        screen.getByRole("button", { name: "Выполнить команду" }),
      );
      await waitFor(() =>
        expect(props.sendContext.performOther).toHaveBeenCalledOnce(),
      );
      expect(
        props.sendContext.performOther.mock.calls[0][1].message.trimEnd(),
      ).toBe("/invite @alice");
    }
  },
);

test("selection link, history browsing and the length warning preserve the draft", async () => {
  const { connection } = storage();
  const props = inputs(connection);
  rememberComposerText(connection.lifetime, "первое", "id0");
  rememberComposerText(connection.lifetime, "второе", "id1");
  render(<DraftComposer {...props} maxPostSize={12} />);
  const input = await field();
  input.focus();
  fireEvent.keyDown(input, { key: "ArrowUp", ctrlKey: true });
  expect(input.value).toBe("второе");
  const lengthId = input
    .getAttribute("aria-describedby")
    ?.split(" ")
    .find((id) => id.endsWith("-length"));
  if (!lengthId) throw Error("The focused field has no length description");
  const lengthRegion = document.getElementById(lengthId);
  expect(lengthRegion?.textContent).toBe("");
  rememberComposerText(connection.lifetime, "из другого треда", "id2");
  fireEvent.keyDown(input, { key: "ArrowUp", ctrlKey: true });
  expect(input.value).toBe("первое");
  fireEvent.keyDown(input, { key: "ArrowDown", ctrlKey: true });
  fireEvent.keyDown(input, { key: "ArrowDown", ctrlKey: true });
  expect(input.value).toBe("");
  fireEvent.change(input, { target: { value: "План выпуска" } });
  fireEvent.keyDown(input, { key: "ArrowUp", metaKey: true });
  expect(input.value).toBe("План выпуска");
  input.setSelectionRange(5, 12);
  fireEvent.keyDown(input, { key: "л", code: "KeyK", metaKey: true });
  expect(lengthRegion?.textContent).toContain("24 / 12");
  expect(input.value).toBe("План [выпуска](https://)");
  expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe(
    "https://",
  );
  expect(
    input
      .getAttribute("aria-describedby")
      ?.split(" ")
      .some((id) =>
        document.getElementById(id)?.textContent?.includes("24 / 12"),
      ),
  ).toBe(true);
  fireEvent.change(input, { target: { value: "допустимо" } });
  expect(screen.queryByText(/Сообщение слишком длинное/)).toBeNull();
});

test("an over-limit slash command can run, while a recalled slash post keeps its original send intent", async () => {
  const { connection } = storage();
  const props = inputs(connection);
  const slash = "/fixture command";
  rememberComposerText(connection.lifetime, slash, "id");
  props.sendContext.route.mockResolvedValue({ kind: "command" });
  props.sendContext.performOther.mockResolvedValue({
    kind: "post",
    result: "unchanged",
  });
  const view = render(<DraftComposer {...props} online maxPostSize={5} />);
  const input = await field();
  input.focus();
  fireEvent.change(input, { target: { value: slash } });
  fireEvent.click(screen.getByRole("button", { name: "Выполнить команду" }));
  await waitFor(() =>
    expect(props.sendContext.performOther).toHaveBeenCalledOnce(),
  );
  view.rerender(<DraftComposer {...props} online maxPostSize={40} />);
  fireEvent.change(input, { target: { value: "" } });
  fireEvent.keyDown(input, { key: "ArrowUp", ctrlKey: true });
  expect(input.value).toBe(slash);
  view.unmount();
  await waitFor(() => expect(connection.saveDraft).toHaveBeenCalled());
  render(<DraftComposer {...props} online maxPostSize={40} />);
  expect((await field()).value).toBe(slash);
  fireEvent.click(screen.getByRole("button", { name: "Отправить сообщение" }));
  await waitFor(() => expect(connection.submitDraft).toHaveBeenCalledOnce());
  expect(props.sendContext.performOther).toHaveBeenCalledOnce();
});

test("quick reactions get classified before the post limit", async () => {
  const { connection } = storage();
  const props = inputs(connection);
  props.sendContext.route
    .mockResolvedValueOnce({
      kind: "reaction",
      action: "add",
      emoji: "thumbsup",
    })
    .mockResolvedValueOnce({ kind: "post" });
  props.sendContext.performOther.mockResolvedValue({
    kind: "reaction",
    answer: { kind: "unavailable" },
    emoji: "thumbsup",
  });
  render(<DraftComposer {...props} online maxPostSize={5} />);
  const input = await field();
  fireEvent.change(input, { target: { value: "+:thumbsup:" } });
  const send = screen.getByRole<HTMLButtonElement>("button", {
    name: "Отправить сообщение",
  });
  expect(send.disabled).toBe(false);
  fireEvent.click(send);
  await waitFor(() =>
    expect(props.sendContext.performOther).toHaveBeenCalledOnce(),
  );
  fireEvent.change(input, { target: { value: "+:unknown:" } });
  fireEvent.click(send);
  await screen.findByText(/Сообщение слишком длинное/);
  expect(send.disabled).toBe(true);
  expect(connection.submitDraft).not.toHaveBeenCalled();
});

test.each([
  { responseType: "", text: "" },
  { responseType: "ephemeral", text: "  " },
  { responseType: "ephemeral", text: "A real reply comes from the socket" },
  { responseType: "in_channel", text: "Done 👍" },
])(
  "successful $responseType command leaves the conversation free of synthetic acknowledgements",
  async (response) => {
    const { connection, rows } = storage();
    const props = { ...inputs(connection), online: true };
    props.sendContext.route.mockResolvedValue({ kind: "command" });
    props.sendContext.performOther.mockImplementationOnce(async () => {
      const draft = { message: "", revision: "finished" };
      rows.set("A/", draft);
      return {
        kind: "command",
        answer: {
          kind: "answered",
          attemptRevision: "sent",
          settlement: "saved",
          draft,
          result: { kind: "executed", response },
        },
      };
    });
    render(<DraftComposer {...props} />);
    const input = await field();
    fireEvent.change(input, { target: { value: "/deployer example --help" } });
    fireEvent.click(
      await screen.findByRole("button", { name: "Выполнить команду" }),
    );
    await waitFor(() => expect(input.value).toBe(""));
    expect(screen.queryAllByRole("article")).toHaveLength(0);
    expect(
      screen.queryByText(/Команда выполнена|Command completed/),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /Dismiss|Убрать/ })).toBeNull();
  },
);

test("an unknown command in a thread offers plain text only for its rejected revision", async () => {
  const { connection } = storage();
  const props = {
    ...inputs(connection),
    language: "en" as const,
    rootId: "thread",
    online: true,
  };
  props.sendContext.route.mockResolvedValue({ kind: "command" });
  props.sendContext.performOther.mockImplementationOnce(async () => ({
    kind: "command",
    answer: {
      kind: "answered",
      attemptRevision: "sent",
      settlement: "saved",
      draft: await connection.readDraft({ channelId: "A", rootId: "thread" }),
      result: { kind: "unknownCommand" },
    },
  }));
  render(<DraftComposer {...props} />);
  const input = await field();
  fireEvent.change(input, { target: { value: "/missing" } });
  fireEvent.click(await screen.findByRole("button", { name: "Run command" }));
  const card = await screen.findByRole("article", {
    name: /Only visible to you/,
  });
  const asText = within(card).getByRole("button", {
    name: "Send as a message",
  });
  expect(
    within(card).getByText("The server doesn’t recognize this command."),
  ).toBeTruthy();
  fireEvent.change(input, { target: { value: "/replacement" } });
  await waitFor(() => expect(asText.isConnected).toBe(false));
  expect(connection.submitDraft).not.toHaveBeenCalled();
});

test.each([true, false])(
  "an acknowledged private reply survives draft recovery in anchored history (read failure: %s)",
  async (readFails) => {
    const { connection, rows } = storage();
    const responses = privateMessages();
    const props = {
      ...inputs(connection),
      language: "en" as const,
      online: true,
    };
    props.sendContext.route.mockResolvedValue({ kind: "command" });
    props.sendContext.performOther.mockImplementationOnce(async () => {
      responses.receive({
        kind: "personalPost",
        change: "created",
        postId: "personal",
        channelId: "A",
        rootId: null,
        userId: null,
        username: null,
        at: Date.now(),
        message: "Deployment receipt",
        attachments: [],
      });
      rows.set("A/", {
        message: "/deployer",
        revision: "attempt",
        commandPending: true,
      });
      if (readFails)
        connection.readDraft.mockRejectedValueOnce(
          "history_storage_unavailable",
        );
      return {
        kind: "command",
        answer: {
          kind: "answered",
          attemptRevision: "attempt",
          settlement: "storageUnavailable",
          result: {
            kind: "executed",
            response: { responseType: "ephemeral", text: "Deployment receipt" },
          },
        },
      };
    });
    render(<DraftComposer {...props} responses={responses} historical />);
    const input = await field();
    fireEvent.change(input, { target: { value: "/deployer" } });
    fireEvent.click(await screen.findByRole("button", { name: "Run command" }));
    const history = within(
      screen.getByRole("region", { name: "Conversation messages" }),
    );
    if (readFails) {
      await history.findByText(
        "The server responded. Couldn’t read the saved draft on this device.",
      );
      expect(history.getByText("Deployment receipt")).toBeTruthy();
      expect(history.queryByText(/couldn’t confirm the result/i)).toBeNull();
      fireEvent(window, new Event("focus"));
    }
    await history.findByRole("button", { name: "Run again" });
    expect(history.getByText("Deployment receipt")).toBeTruthy();
    expect(input.readOnly).toBe(true);
    expect(props.sendContext.performOther).toHaveBeenCalledTimes(1);
  },
);

test.each(["Edit text", "Clear field"])(
  "pending command controls follow the editor into older history after a failed %s",
  async (label) => {
    const { connection, rows } = storage();
    rows.set("A/", {
      message: "/me test",
      revision: "pending",
      commandPending: true,
    });
    const props = {
      ...inputs(connection),
      online: true,
      language: "en" as const,
    };
    props.sendContext.resolveAttempt.mockRejectedValueOnce(
      "history_storage_unavailable",
    );
    const view = render(<DraftComposer {...props} />);
    await screen.findByRole("button", { name: label });
    view.rerender(<DraftComposer {...props} historical />);
    fireEvent.click(await screen.findByRole("button", { name: label }));
    await within(
      screen.getByRole("region", { name: "Conversation messages" }),
    ).findByText("Couldn’t update the draft on this device.");
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: label }).disabled,
    ).toBe(false);
    expect(screen.queryByText(/couldn’t confirm the result/i)).toBeNull();
    expect(props.sendContext.performOther).not.toHaveBeenCalled();
  },
);

test.each(["Run anyway", "Cancel"])(
  "pending retry confirmation keeps focus on %s across timelines",
  async (label) => {
    const { connection, rows } = storage();
    rows.set("A/", {
      message: "/me test",
      revision: "pending",
      commandPending: true,
    });
    const props = {
      ...inputs(connection),
      online: true,
      language: "en" as const,
    };
    const view = render(<DraftComposer {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Run again" }));
    screen.getByRole("button", { name: label }).focus();
    for (const historical of [true, false]) {
      view.rerender(<DraftComposer {...props} historical={historical} />);
      expect(document.activeElement).toBe(
        await screen.findByRole("button", { name: label }),
      );
      expect(screen.queryByRole("button", { name: "Run again" })).toBeNull();
    }
    expect(props.sendContext.resolveAttempt).not.toHaveBeenCalled();
  },
);

test.each(["reaction", "unconfirmed"] as const)(
  "a %s result stays visible if reading the draft fails in older history",
  async (kind) => {
    const { connection, rows } = storage();
    const props = {
      ...inputs(connection),
      online: true,
      language: "en" as const,
    };
    props.sendContext.route.mockResolvedValue(
      kind === "reaction"
        ? { kind: "reaction", action: "add", emoji: "eyes" }
        : { kind: "command" },
    );
    props.sendContext.performOther.mockImplementationOnce(async () => {
      connection.readDraft.mockRejectedValueOnce("history_storage_unavailable");
      if (kind === "reaction")
        return {
          kind: "reaction",
          emoji: "eyes",
          answer: { kind: "applied", action: "add" },
        };
      rows.set("A/", {
        message: "/deploy",
        revision: "attempt",
        commandPending: true,
      });
      return {
        kind: "command",
        answer: { kind: "unconfirmed", attemptRevision: "attempt" },
      };
    });
    render(<DraftComposer {...props} historical />);
    const input = await field();
    fireEvent.change(input, {
      target: { value: kind === "reaction" ? "+:eyes:" : "/deploy" },
    });
    fireEvent.click(
      screen.getByRole("button", {
        name: kind === "reaction" ? /reaction|send/i : "Run command",
      }),
    );
    const history = within(
      screen.getByRole("region", { name: "Conversation messages" }),
    );
    await history.findByText("Couldn’t read the saved draft on this device.");
    expect(
      history.getByText(
        kind === "reaction" ? /Added/ : /command may have run/i,
      ),
    ).toBeTruthy();
    if (kind === "unconfirmed") {
      expect(history.queryByRole("button", { name: "Run again" })).toBeNull();
      fireEvent(window, new Event("focus"));
      await history.findByRole("button", { name: "Run again" });
    }
    expect(props.sendContext.performOther).toHaveBeenCalledTimes(1);
  },
);

test.each([
  [true, true],
  [true, false],
  [false, true],
  [false, false],
])(
  "a replaced command attempt leaves its uncertainty in the original conversation (historical %s, replacement pending %s)",
  async (historical, replacementPending) => {
    const { connection, rows } = storage();
    const props = {
      ...inputs(connection),
      online: true,
      language: "en" as const,
    };
    props.sendContext.route.mockResolvedValue({ kind: "command" });
    props.sendContext.performOther.mockImplementationOnce(async () => {
      rows.set("A/", {
        message: "later draft",
        revision: "later",
        commandPending: replacementPending ? true : undefined,
      });
      return {
        kind: "command",
        answer: { kind: "unconfirmed", attemptRevision: "previous" },
      };
    });
    render(<DraftComposer {...props} historical={historical} />);
    const input = await field();
    fireEvent.change(input, { target: { value: "/deploy" } });
    fireEvent.click(await screen.findByRole("button", { name: "Run command" }));
    const history = within(
      screen.getByRole("region", { name: "Conversation messages" }),
    );
    await history.findByText(/command may have run/i);
    expect(input.value).toBe("later draft");
    expect(!!history.queryByRole("button", { name: "Run again" })).toBe(
      replacementPending,
    );
    expect(props.sendContext.performOther).toHaveBeenCalledTimes(1);
  },
);

test.each([
  { rootId: undefined, event: "focus", count: 4 },
  { rootId: "reply", event: "visibilitychange", count: 1 },
])(
  "a $event refresh keeps uploaded files and the send row stable",
  async ({ rootId, event, count }) => {
    const snapshot = {
      channelDenial: null,
      files: Array.from({ length: count }, (_, i) => ({
        id: "local" + i,
        document: { name: "notes.txt", size: "12", mimeType: "text/plain" },
        upload: {
          kind: "ready" as const,
          id: "server" + i,
          name: "notes.txt",
          size: "12",
        },
      })),
    };
    const native = {
      read: vi.fn().mockResolvedValue(snapshot),
      startUpload: vi.fn(),
      submit: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const workspace = createComposerFileWorkspace(
      async () =>
        native as unknown as Awaited<
          ReturnType<Parameters<typeof createComposerFileWorkspace>[0]>
        >,
      vi.fn(),
      "t".repeat(26),
    );
    const attachments = workspace.draft({ channelId: "A", rootId });
    await attachments.poll();
    const { connection, rows } = storage();
    rows.set("A/" + (rootId ?? ""), {
      message: "Keep this draft",
      revision: "1",
    });
    const props = inputs(connection);
    const view = render(
      <DraftComposer
        {...props}
        rootId={rootId}
        attachments={attachments}
        online
      />,
    );
    try {
      const input = await field();
      const send = screen.getByRole<HTMLButtonElement>("button", {
        name: "Отправить сообщение",
      });
      await waitFor(() => expect(attachments.snapshot().busy).toBe(false));
      native.submit.mockRejectedValueOnce("files_changed");
      fireEvent.click(send);
      const failure = "Не удалось отправить. Текст остался в поле.";
      await screen.findByText(failure);
      expect(native.submit).toHaveBeenCalledTimes(1);
      expect(props.sendContext.route).toHaveBeenCalledTimes(1);
      const refresh = () =>
        fireEvent(event === "focus" ? window : document, new Event(event));
      const holdRead = async () => {
        let finish!: () => void;
        native.read.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = () => resolve(snapshot);
            }),
        );
        send.focus();
        await act(async () => {
          refresh();
        });
        expect(send.getAttribute("aria-busy")).toBe("true");
        return () => act(async () => finish());
      };
      const finish = await holdRead();
      expect(screen.queryByText("Ждём загрузку файлов")).toBeNull();
      expect(send.getAttribute("aria-disabled")).toBe("true");
      expect(send.disabled).toBe(false);
      expect(document.activeElement).toBe(send);
      expect(attachments.prepareSubmission()).toBeUndefined();
      const key = rootId ? " " : "Enter";
      expect(fireEvent.keyDown(send, { key })).toBe(false);
      expect(screen.getByText("Проверяем…")).toBeTruthy();
      fireEvent.click(send);
      expect(screen.getByText(failure)).toBeTruthy();
      fireEvent.keyDown(input, { key: "Enter" });
      expect(screen.getByText(failure)).toBeTruthy();
      expect(props.sendContext.route).toHaveBeenCalledTimes(1);
      const pointer = {
        pointerType: "mouse",
        isPrimary: true,
        button: 0,
        buttons: 1,
      };
      // Android 7 WebView delivers mouse events for both a tap and a physical mouse.
      const mouseEvent = (
        type: "mousedown" | "click",
        firesTouchEvents: boolean,
      ) => {
        const event = new MouseEvent(type, {
          bubbles: true,
          button: 0,
          detail: 1,
        });
        Object.defineProperty(event, "sourceCapabilities", {
          value: { firesTouchEvents },
        });
        fireEvent(send, event);
      };
      const finishTap = () => {
        // WebKit reports the compatibility click as a mouse click unless touchend is consumed.
        expect(fireEvent.touchEnd(send, { touches: [] })).toBe(false);
        // Also exercise a touch-originated click carrying Chromium's source capabilities.
        mouseEvent("mousedown", true);
        fireEvent.mouseUp(send);
        mouseEvent("click", true);
      };
      if (rootId) fireEvent.pointerDown(send, pointer);
      else fireEvent.pointerDown(send, { ...pointer, pointerType: "touch" });
      await finish();
      await act(async () => {
        if (rootId) {
          fireEvent.pointerUp(send, { ...pointer, buttons: 0 });
          fireEvent.click(send, { detail: 1 });
        } else {
          // The same tap's touchstart may arrive after the check completes.
          fireEvent.touchStart(send, { touches: [{ identifier: 1 }] });
          // A fresh mouse press cannot unlock a tap still in progress.
          fireEvent.pointerDown(send, pointer);
          mouseEvent("mousedown", false);
          finishTap();
        }
      });
      expect(props.sendContext.route).toHaveBeenCalledTimes(1);
      expect(fireEvent.keyDown(send, { key, repeat: true })).toBe(false);
      fireEvent.keyUp(send, { key });
      fireEvent.keyDown(input, { key: "Enter", repeat: true });
      expect(fireEvent.keyDown(send, { key })).toBe(true);
      fireEvent.keyUp(send, { key });
      expect(send.getAttribute("aria-disabled")).toBeNull();
      expect(send.getAttribute("aria-busy")).toBeNull();
      expect(document.activeElement).toBe(send);
      expect(send.disabled).toBe(false);
      expect(attachments.prepareSubmission()).toBeTypeOf("function");
      expect(input.value).toBe("Keep this draft");
      expect(screen.getByText(failure)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Предпросмотр" }));
      const finishPreview = await holdRead();
      const shortcut = {
        key: "Enter",
        ctrlKey: !rootId,
        metaKey: Boolean(rootId),
      };
      fireEvent.keyDown(send, shortcut);
      await finishPreview();
      await act(async () => {
        fireEvent.keyDown(send, { ...shortcut, repeat: true });
        fireEvent.keyUp(send, shortcut);
      });
      expect(props.sendContext.route).toHaveBeenCalledTimes(1);
      expect(screen.getByText(failure)).toBeTruthy();
      fireEvent.keyDown(send, { key: "Escape" });
      fireEvent.change(input, { target: { value: "Edited draft" } });
      expect(screen.queryByText(failure)).toBeNull();

      native.read.mockRejectedValueOnce("ipc_interrupted");
      await act(async () => {
        refresh();
      });
      expect(
        screen.getByText("Не удалось прочитать состояние файлов"),
      ).toBeTruthy();
      expect(send.getAttribute("aria-disabled")).toBe("true");
      expect(attachments.prepareSubmission()).toBeUndefined();
      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", {
            name: "Проверить состояние файлов, без повторной загрузки",
          }),
        );
      });
      expect(send.getAttribute("aria-disabled")).toBeNull();
      expect(attachments.prepareSubmission()).toBeTypeOf("function");
      expect(native.startUpload).not.toHaveBeenCalled();
      expect(native.submit).toHaveBeenCalledTimes(1);
      expect(connection.submitDraft).not.toHaveBeenCalled();
      const finishMouse = await holdRead();
      const mouse = { pointerType: "mouse", isPrimary: true };
      fireEvent.pointerDown(send, { ...mouse, button: 1, buttons: 4 });
      await finishMouse();
      native.submit.mockRejectedValueOnce("files_changed");
      await act(async () => {
        // With the middle button held, the new left press and release are pointermove events.
        fireEvent.pointerMove(send, { ...mouse, button: 0, buttons: 5 });
        fireEvent.pointerMove(send, { ...mouse, button: 0, buttons: 4 });
        fireEvent.click(send, { detail: 1 });
        fireEvent.pointerUp(send, { ...mouse, button: 1, buttons: 0 });
      });
      expect(native.submit).toHaveBeenCalledTimes(2);

      vi.stubGlobal("PointerEvent", undefined);
      try {
        const finishLegacy = await holdRead();
        if (rootId) mouseEvent("mousedown", false);
        else {
          fireEvent.touchStart(send, { touches: [{ identifier: 1 }] });
          finishTap();
        }
        await finishLegacy();
        if (rootId)
          await act(async () => {
            fireEvent.mouseUp(send);
            fireEvent.click(send, { detail: 1 });
          });
        expect(native.submit).toHaveBeenCalledTimes(2);
        native.submit.mockRejectedValueOnce("files_changed");
        await act(async () => {
          mouseEvent("mousedown", false);
          fireEvent.mouseUp(send);
          fireEvent.click(send, { detail: 1 });
        });
        expect(native.submit).toHaveBeenCalledTimes(3);
      } finally {
        vi.unstubAllGlobals();
      }
      const penDown = () => {
        fireEvent.pointerDown(send, { ...pointer, pointerType: "pen" });
        mouseEvent("mousedown", false);
      };
      const releaseMouse = async () => {
        await act(async () => {
          fireEvent.pointerUp(send, { ...pointer, buttons: 0 });
          fireEvent.click(send, { detail: 1 });
        });
      };
      // The compatibility mousedown for a pen must never change a mouse press.
      const finishPen = await holdRead();
      fireEvent.pointerDown(send, pointer);
      await finishPen();
      penDown();
      await releaseMouse();
      expect(native.submit).toHaveBeenCalledTimes(3);

      fireEvent.pointerDown(send, pointer);
      const finishOverlap = await holdRead();
      if (rootId) penDown();
      else fireEvent.pointerDown(send, { ...pointer, pointerType: "touch" });
      await finishOverlap();
      native.submit.mockRejectedValueOnce("files_changed");
      await releaseMouse();
      expect(native.submit).toHaveBeenCalledTimes(4);
    } finally {
      view.unmount();
      workspace.close();
    }
  },
);
