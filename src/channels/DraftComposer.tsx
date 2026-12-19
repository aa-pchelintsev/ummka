import {
  type DOMAttributes,
  type PointerEvent,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { hasDocumentPicker, isAndroid, isMobile } from "../build-platform.ts";
import { guardButtonActivation } from "../controls/button-activation.ts";
import type { EntryLanguage } from "../entry/language.ts";
import type { ComposerFileSource } from "../mattermost/account-draft-files.ts";
import type { FormattingBarContext } from "../mattermost/account-formatting-bar.ts";
import type { SidebarPreferences } from "../mattermost/workspace-preferences.ts";
import { useInstallingUpdate } from "../updates/AppUpdates";
import {
  type ComposerEmojiAccount,
  ComposerEmojiPicker,
} from "./ComposerEmojiPicker.tsx";
import {
  ComposerLengthNotice,
  composerLimit,
} from "./ComposerLengthNotice.tsx";
import {
  ComposerAttachButton,
  ComposerFormatRow,
  ComposerFormattingStatus,
  ComposerPreview,
  ComposerToolButtons,
  composerLinkLabel,
} from "./ComposerTools.tsx";
import { composerAttachments } from "./composer-attachments.ts";
import { composerEnter } from "./composer-enter.ts";
import {
  composerFileCopy,
  draftFileAnnouncement,
  draftFileName,
} from "./composer-file-copy.ts";
import {
  type ComposerDraftFiles,
  isFileTransferring,
} from "./composer-file-workspace.ts";
import { composerMentionTerm } from "./composer-mention-choices.ts";
import { composerPostMentions } from "./composer-mentions.ts";
import { parseComposerSubmission } from "./composer-submission.ts";
import { DraftAttachmentList } from "./DraftAttachmentList.tsx";
import { DraftCommandResponse } from "./DraftCommandResponse.tsx";
import { DraftFileIcon } from "./DraftFileIcon.tsx";
import { DraftPostConfirmation } from "./DraftPostConfirmation.tsx";
import { feedbackForDraft } from "./draft-action-feedback.ts";
import { draftCopy } from "./draft-copy.ts";
import { EditorTypingLine } from "./EditorTypingLine.tsx";
import { liveChannelAudience } from "./live-channel-audience.ts";
import { openVisibleDraft, type VisibleDraft } from "./open-visible-draft.ts";
import { PrivateMessages } from "./PrivateSystemMessages.tsx";
import type { QuoteDraft } from "./post-action-scope.ts";
import { quietMentionNotice } from "./quiet-mention-notice.ts";
import { SelectionReply } from "./SelectionReply.tsx";
import { useComposerFileDrop } from "./use-composer-file-drop.ts";
import { useComposerHeight } from "./use-composer-height.ts";
import {
  type ComposerCommandSource,
  type ComposerMentionSource,
  useComposerSuggestions,
} from "./use-composer-suggestions.tsx";
import {
  useComposerFormatting,
  useComposerTools,
} from "./use-composer-tools.ts";
import { type DraftSendContext, useDraftSend } from "./use-draft-send.ts";
import { useLiveChannelAudience } from "./use-live-channel-audience.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";
import "./draft.css";

export type DraftSelection = [number, number, "forward" | "backward" | "none"];

type FieldProps = {
  onStartDraft?: (place: VisibleDraft["location"]) => void;
  onQuoteDraft?: (target: QuoteDraft | null) => void;
  maxPostSize?: number;
  formattingKey?: FormattingBarContext;
  attachments?: ComposerDraftFiles;
  commands?: ComposerCommandSource;
  mentions?: ComposerMentionSource;
  editLast?: (field: HTMLTextAreaElement) => boolean;
  upload?: ReturnType<
    typeof import("./channel-upload-policy.ts").channelUploadCapability
  >;
  selections?: Map<string, DraftSelection>;
  language: EntryLanguage;
  sendContext: DraftSendContext;
  conversation: { name: string; direct: boolean };
  keys: SidebarPreferences["composerKeys"];
  online: boolean;
  typing?: WorkspaceConnection;
  typingAuthor?: import("./TimelinePost.tsx").TimelineAuthor;
  label: string;
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  focusWhenReady?: boolean;
  sessionIssue: (issue: "session" | "unauthorized") => void;
};
type DraftOwner = {
  connection: Pick<
    WorkspaceConnection,
    "readDraft" | "saveDraft" | "submitDraft" | "rid"
  > &
    ComposerEmojiAccount;
  channelId: string;
  rootId?: string;
};
type DeletedFieldProps = Pick<FieldProps, "language" | "sessionIssue"> & {
  rootId: string;
  deletedRoot: true;
};

type Props = DraftOwner & (FieldProps | DeletedFieldProps);

export function DraftComposer(props: Props) {
  const [opening, setOpening] = useState(false);
  return (
    <>
      <span className="draft-announcement" role="status">
        {opening && draftCopy[props.language].loading}
      </span>
      <DraftPlace
        key={JSON.stringify([
          props.connection.rid,
          props.channelId,
          props.rootId,
        ])}
        {...props}
        onOpening={setOpening}
      />
    </>
  );
}

function DraftPlace({
  connection,
  channelId,
  rootId,
  onOpening,
  ...field
}: Props & { onOpening: (loading: boolean) => void }) {
  const [attempt, setAttempt] = useState(0);
  const [switchedAt] = useState(() =>
    rootId === undefined ? performance.now() : undefined,
  );
  const [loaded, setLoaded] = useState<{
    attempt: number;
    value: VisibleDraft | "failed";
  } | null>(null);
  const result = loaded?.attempt === attempt ? loaded.value : null;
  const opening = result === null && !("deletedRoot" in field);
  useEffect(() => onOpening(opening), [opening, onOpening]);
  const retryButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (
      attempt &&
      result === "failed" &&
      document.activeElement === document.body
    )
      retryButton.current?.focus({ preventScroll: true });
  }, [attempt, result]);
  const { sessionIssue } = field;
  useEffect(() => {
    let visible = true;
    const lease = openVisibleDraft(connection, { channelId, rootId });
    void lease.opened.then(
      (editor) => {
        if (!visible) return;
        setLoaded({ attempt, value: editor });
        if (lease.reused) void editor.refresh().catch(() => {});
      },
      (error: unknown) => {
        if (!visible) return;
        const issue = workspaceFailure(error, "storage");
        if (issue === "session" || issue === "unauthorized")
          sessionIssue(issue);
        else setLoaded({ attempt, value: "failed" });
      },
    );
    return () => {
      visible = false;
      lease.close();
    };
  }, [connection, channelId, rootId, attempt, sessionIssue]);
  const copy = draftCopy[field.language];
  if (result && result !== "failed")
    return (
      <DraftField
        editor={result}
        emojiAccount={connection}
        channelId={channelId}
        switchedAt={switchedAt}
        afterRetry={attempt > 0}
        {...field}
      />
    );
  if (result === "failed")
    return (
      <div className="workspace-notice" role="alert">
        {copy.loadFailed}
        <button
          ref={retryButton}
          type="button"
          onClick={() => setAttempt((n) => n + 1)}
        >
          {copy.retry}
        </button>
      </div>
    );
  if ("deletedRoot" in field) return null;
  return <OpeningDraft {...field} rootId={rootId} channelId={channelId} />;
}

// The new location owns this inert form until its own SQLite read settles.
function OpeningDraft({
  language,
  channelId,
  rootId,
  label,
  attachments,
  upload,
  typing,
  typingAuthor,
  online,
  formattingKey = rootId ? "comment" : "post",
}: FieldProps & { rootId?: string; channelId: string }) {
  const formatting = useComposerFormatting(formattingKey);
  const files = useSyncExternalStore(
    attachments?.subscribe ?? ignoreFileUpdates,
    attachments?.snapshot ?? noFiles,
  );
  const showFiles = Boolean(
    attachments && upload?.kind === "allowed" && !files?.denied,
  );
  const typingLine = typing?.incomingTyping && typingAuthor && (
    <EditorTypingLine
      read={typing.incomingTyping}
      channelId={channelId}
      rootId={rootId}
      author={typingAuthor}
      language={language}
    />
  );
  return (
    <div
      className="draft-wrap draft-opening"
      data-thread-attachments={attachments && rootId ? "" : undefined}
      aria-busy="true"
      aria-hidden="true"
      inert
    >
      {isMobile && typingLine}
      <div className="draft-box">
        <ComposerFormatRow
          language={language}
          visible={formatting.hidden === false}
          disabled
        />
        <textarea rows={1} disabled tabIndex={-1} aria-label={label} />
        <div className="draft-send-row">
          <ComposerToolButtons
            language={language}
            disabled
            quick={
              isAndroid
                ? {
                    hasText: false,
                    mediaEnabled: false,
                    showMedia: showFiles,
                  }
                : undefined
            }
            attachment={
              hasDocumentPicker &&
              showFiles && (
                <button className="draft-attach" type="button" disabled>
                  <DraftFileIcon name="attachment" />
                </button>
              )
            }
          />
          {!online && <small>{draftCopy[language].offline}</small>}
          <button type="button" className="draft-send" disabled>
            <SendIcon />
          </button>
        </div>
      </div>
      {!isMobile && typingLine}
    </div>
  );
}

function DraftField({
  editor,
  emojiAccount,
  channelId,
  afterRetry,
  switchedAt,
  ...field
}: (FieldProps | Omit<DeletedFieldProps, "rootId">) & {
  editor: VisibleDraft;
  emojiAccount: ComposerEmojiAccount;
  channelId: string;
  afterRetry: boolean;
  switchedAt: number | undefined;
}) {
  const deletedRoot = "deletedRoot" in field;
  const { language, sessionIssue } = field;
  const editing: Partial<FieldProps> = deletedRoot ? {} : field;
  const {
    attachments,
    commands,
    mentions,
    editLast,
    upload,
    selections,
    focusWhenReady = true,
    label,
    online = false,
    typing,
    formattingKey = editor.location.rootId ? "comment" : "post",
    sendContext,
    conversation,
    keys,
  } = editing;
  const typingTeam = sendContext?.post.team?.id ?? null;
  const inactiveField = useRef<HTMLTextAreaElement>(null);
  // Edit actions keep the writable ref. React clears it when the same node
  // becomes read-only, so a completion from the old editor loses ownership.
  const fieldRef = editing.fieldRef ?? inactiveField;
  const [deletedMessage, setDeletedMessage] = useState<string>();
  if (deletedRoot && deletedMessage === undefined)
    setDeletedMessage(editor.getSnapshot().message);
  else if (!deletedRoot && deletedMessage !== undefined)
    setDeletedMessage(undefined);
  const [state, setState] = useState(editor.getSnapshot);
  useLayoutEffect(() => {
    if (deletedRoot) return;
    // Subscribe before autofocus so queued keystrokes update the controlled field immediately.
    const refresh = () => setState(editor.getSnapshot());
    const unsubscribe = editor.subscribe(refresh);
    refresh();
    return unsubscribe;
  }, [editor, deletedRoot]);
  const [announcement, setAnnouncement] = useState("");
  const [fileAnnouncement, setFileAnnouncement] = useState<{
    message: string;
    turn: number;
  } | null>(null);
  const announceFile = useCallback((message: string) => {
    setFileAnnouncement((previous) => ({
      message,
      turn: (previous?.turn ?? 0) + 1,
    }));
  }, []);
  const files = useSyncExternalStore(
    attachments?.subscribe ?? ignoreFileUpdates,
    attachments?.snapshot ?? noFiles,
  );
  const retained = state.stored.adopted?.files ?? [];
  const visibleFiles = composerAttachments(retained, files?.files ?? []);
  const checkButton = useRef<HTMLButtonElement>(null);
  const [focusRequest, requestFocus] = useState(afterRetry ? 1 : 0);
  const retryButton = useRef<HTMLButtonElement>(null);
  const id = useId();
  const copy = draftCopy[language];
  const [pasteError, setPasteError] = useState("");
  const [sendError, setSendError] = useState("");
  const limit = composerLimit(editing.maxPostSize);
  const personal = useContext(PrivateMessages);
  const sending = useDraftSend(
    editor,
    sendContext,
    online,
    fieldRef,
    sessionIssue,
    (error, command) => {
      if (error === "mention_policy_unavailable") {
        setSendError(copy.mentionPolicy);
        return;
      }
      const issue = workspaceFailure(error, "network");
      if (issue === "session" || issue === "unauthorized") sessionIssue(issue);
      else if (command) {
        personal?.add(editor.location, copy.commandFailed, true);
        setAnnouncement(copy.commandFailed);
      } else setSendError(copy.sendFailed);
    },
    setAnnouncement,
    limit,
    language,
  );
  const feedback = feedbackForDraft(
    sending.feedback,
    state.message === state.stored.message && !state.conflict
      ? state.stored.revision
      : null,
  );
  const answer = feedback?.kind === "command" ? feedback.answer : null;
  const unknown =
    answer?.kind === "answered" &&
    answer.result.kind === "unknownCommand" &&
    answer.settlement === "saved"
      ? answer.draft
      : null;
  const textRevision =
    unknown?.revision &&
    unknown.revision === state.stored.revision &&
    state.message === unknown.message &&
    !state.conflict
      ? unknown.revision
      : null;
  const pending =
    state.stored.commandPending && state.message === state.stored.message;
  const wide = useMemo(
    () =>
      !deletedRoot &&
      (!state.message.startsWith("/") ||
        state.recalled === state.message ||
        textRevision)
        ? composerPostMentions(state.message).channel
        : [],
    [deletedRoot, state.message, state.recalled, textRevision],
  );
  const postContext = sendContext?.post;
  const needsAudience =
    wide.length > 0 &&
    postContext?.channelPermission === "allowed" &&
    postContext.settings !== undefined;
  const audience = useLiveChannelAudience(
    typing,
    online && (typing?.composerTyping?.enabled() || needsAudience)
      ? channelId
      : null,
    online,
    typingTeam,
    sessionIssue,
  ).value;
  const quiet = quietMentionNotice(
    language,
    wide,
    postContext,
    audience.status === "ready" ? audience.value : undefined,
  );
  const quietId = `${id}-quiet-mention`;
  const lengthId = id + "-length";
  const fileCopy = composerFileCopy[language];
  const fileStateId = `${id}-file-state`;
  const holdId = files?.syncFailed ? fileStateId : undefined;
  function submit(amended?: string, textRevision?: string): void {
    if (editor.getSnapshot().changingFiles) return;
    const publishRecalled = state.recalled === state.message;
    suggestions.dismiss();
    const block = tools.readingPaste
      ? "waiting"
      : fileSendBlock(attachments?.snapshot());
    if (block) {
      announceFile(
        block === "waiting"
          ? fileCopy.waitAnnouncement
          : block === "failed"
            ? fileCopy.failureAnnouncement
            : fileCopy[block],
      );
      return;
    }
    setPasteError("");
    setSendError("");
    const stageFiles = attachments?.prepareSubmission();
    void sending.begin(amended, textRevision, stageFiles, publishRecalled);
  }
  const installing = useInstallingUpdate();
  function startDraftIfEmpty() {
    const draft = editor.getSnapshot();
    if (
      !attachments?.hasSelection() &&
      !draft.stored.adopted?.files.length &&
      !draft.stored.message.trim() &&
      !draft.message.trim()
    )
      editing.onStartDraft?.(editor.location);
  }
  function changeMessage(message: string, expected?: string, recalled = false) {
    if (installing) return false;
    if (expected !== undefined) {
      const live = editor.getSnapshot();
      if (
        deletedRoot ||
        live.message !== expected ||
        live.submitting ||
        live.changingFiles ||
        live.conflict ||
        (live.stored.commandPending && live.message === live.stored.message)
      )
        return false;
    }
    setPasteError("");
    setSendError("");
    sending.clearFeedback();
    if (message.trim()) startDraftIfEmpty();
    editor.edit(message, recalled);
    return true;
  }
  const readyFiles = visibleFiles.flatMap((file) =>
    !("upload" in file)
      ? [{ id: file.id, name: file.name ?? fileCopy.unknownName, image: false }]
      : file.upload.kind === "ready"
        ? [
            {
              id: file.upload.id,
              name: draftFileName(file),
              image: file.document.mimeType?.startsWith("image/"),
            },
          ]
        : [],
  );
  const toolsDisabled =
    installing ||
    sending.busy ||
    state.changingFiles ||
    Boolean(pending) ||
    state.conflict;
  const currentChoose = useRef(chooseFiles);
  useLayoutEffect(() => {
    currentChoose.current = chooseFiles;
  });
  const tools = useComposerTools({
    attach: (images, signal) =>
      editor.attachImages((revision) =>
        currentChoose.current({ images, signal, receiver: { revision } }),
      ),
    unreadable: () => setPasteError(fileCopy.badSource),
    field: fieldRef,
    draft: editor,
    message: state.message,
    change: changeMessage,
    onEdit: (value, end) => suggestions.trackEdit(value, end),
    emojiAccount,
    historyAccount: emojiAccount.lifetime,
    formattingKey,
    online,
    disabled: toolsDisabled,
    readyFiles: readyFiles.length > 0,
    linkLabel: composerLinkLabel(language),
    submit: () => submit(),
  });
  useComposerHeight(
    fieldRef,
    deletedMessage ?? state.message,
    !deletedRoot && tools.preview,
  );
  const blockedByFiles = tools.readingPaste ? "waiting" : fileSendBlock(files);
  const checkingFiles = blockedByFiles === "checking";
  const sendActivation = useSendActivation(
    checkingFiles,
    () => announceFile(fileCopy.checking),
    () => submit(),
  );
  const visibleBlock = checkingFiles ? null : blockedByFiles;
  const command =
    state.message.startsWith("/") && state.recalled !== state.message;
  const tooLong = state.message.length > limit;
  const postCandidate =
    parseComposerSubmission({
      message: state.message,
      hasAttachments: visibleFiles.length > 0,
      scheduled: false,
    }).kind === "post";
  const postTooLong =
    tooLong &&
    (postCandidate ||
      state.recalled === state.message ||
      sending.oversized === state.message);
  const labelSend = command ? copy.command : copy.send;
  const attachEnabled = Boolean(
    attachments &&
      upload?.kind === "allowed" &&
      online &&
      !deletedRoot &&
      !toolsDisabled &&
      !files?.denied &&
      !files?.busy &&
      !holdId,
  );
  const pasteBlock = attachEnabled
    ? ""
    : files?.denied || upload?.kind === "denied"
      ? fileCopy.denied
      : !online
        ? copy.offline
        : upload?.kind !== "allowed"
          ? fileCopy.policy
          : fileCopy.unavailable;
  if (
    pasteError &&
    pasteError !== pasteBlock &&
    pasteError !== fileCopy.badSource
  )
    setPasteError("");
  function chooseFiles(source?: ComposerFileSource, onSelected?: () => void) {
    if (
      !attachEnabled ||
      !attachments ||
      upload?.kind !== "allowed" ||
      editor.getSnapshot().changingFiles
    ) {
      if (typeof source === "object") setPasteError(pasteBlock);
      return;
    }
    setPasteError("");
    setFileAnnouncement(null);
    return attachments.choose(upload, source, (added) => {
      if (added) startDraftIfEmpty();
      onSelected?.();
    });
  }
  const drop = useComposerFileDrop(attachEnabled, (token) => {
    if (tools.preview) tools.togglePreview();
    else fieldRef.current?.focus({ preventScroll: true });
    chooseFiles(token);
  });
  const suggestions = useComposerSuggestions({
    commands,
    mentions,
    location: editor.location,
    field: fieldRef,
    language,
    online,
    enabled: !deletedRoot && !toolsDisabled && !tools.preview && !tools.emoji,
    message: state.message,
    change: changeMessage,
    sessionIssue,
  });
  function startMobileToken(token: "@" | "/") {
    const input = fieldRef.current;
    if (
      !input ||
      input.hidden ||
      input.disabled ||
      input.readOnly ||
      toolsDisabled ||
      (token === "/" && input.value)
    )
      return;
    const start = input.selectionStart;
    input.focus({ preventScroll: true });
    if (
      token === "@" &&
      start === input.selectionEnd &&
      composerMentionTerm(input.value, start)?.term === ""
    ) {
      suggestions.type(input);
      return;
    }
    const prefix =
      token === "@" && start && !/\s/u.test(input.value[start - 1]) ? " " : "";
    // Native insertion updates the controlled field, caret, IME and ordinary suggestion handler together.
    document.execCommand("insertText", false, prefix + token);
  }
  const conversationName = conversation?.name;
  useEffect(
    () =>
      conversationName === undefined
        ? undefined
        : attachments?.observe(conversationName, {
            visible: () =>
              Boolean(
                fieldRef.current?.closest(".draft-box")?.getClientRects()
                  .length,
              ),
            notify: (notice) =>
              announceFile(draftFileAnnouncement(notice, language)),
            beforeResyncPublish() {
              if (
                checkButton.current &&
                document.activeElement === checkButton.current
              )
                (fieldRef.current?.hidden
                  ? tools.previewRef.current
                  : fieldRef.current
                )?.focus({ preventScroll: true });
            },
          }),
    [
      attachments,
      conversationName,
      fieldRef,
      language,
      announceFile,
      tools.previewRef,
    ],
  );
  const empty = !state.stored.message;
  const conflictTitle = !empty
    ? copy.changed
    : state.stored.clearedBySubmission
      ? copy.sent
      : copy.cleared;

  useLayoutEffect(() => {
    if (deletedRoot) return;
    const field = fieldRef.current;
    if (!field) return;
    if (
      focusRequest &&
      retryButton.current &&
      document.activeElement === document.body
    ) {
      retryButton.current.focus({ preventScroll: true });
      return;
    }
    const pane = field.closest("main, aside");
    if (
      (focusRequest &&
        (document.activeElement === document.body ||
          document.activeElement === field)) ||
      (focusWhenReady &&
        pane?.querySelector("h1, h2") === document.activeElement &&
        !(
          editor.location.rootId &&
          (isMobile || pane?.closest('[data-thread-single="inbox"]'))
        ) &&
        (field.closest(".channels-frame")?.clientWidth ?? 0) > 740)
    )
      field.focus({ preventScroll: true });
    const remembered = selections?.get(channelId);
    if (!focusRequest && remembered) field.setSelectionRange(...remembered);
    else field.setSelectionRange(field.value.length, field.value.length);
    return () => {
      if (
        field.selectionStart === field.value.length &&
        field.selectionEnd === field.value.length
      ) {
        selections?.delete(channelId);
      } else {
        selections?.set(channelId, [
          field.selectionStart,
          field.selectionEnd,
          field.selectionDirection,
        ]);
      }
    };
  }, [
    channelId,
    fieldRef,
    focusRequest,
    selections,
    editor,
    deletedRoot,
    focusWhenReady,
  ]);

  useEffect(() => {
    if (deletedRoot) return;
    let visible = true;
    const refresh = async () => {
      void attachments?.resync();
      const before = editor.getSnapshot();
      try {
        await editor.refresh();
      } catch {
        return;
      }
      const after = editor.getSnapshot();
      if (
        visible &&
        !after.conflict &&
        before.stored.revision !== after.stored.revision &&
        before.message !== after.message
      )
        setAnnouncement(
          after.stored.clearedBySubmission ? copy.sent : copy.updated,
        );
    };
    const save = () => {
      void editor.flush().catch(() => {});
    };
    const visibility = () => {
      if (document.hidden) save();
      else void refresh();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("blur", save);
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      visible = false;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("blur", save);
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [editor, copy, attachments, deletedRoot]);
  useEffect(() => {
    if (!deletedRoot && state.conflict)
      setAnnouncement(conflictTitle + ". " + copy.unsaved);
  }, [state.conflict, conflictTitle, copy.unsaved, deletedRoot]);
  useEffect(() => {
    if (deletedRoot || state.error === null) return;
    const issue = workspaceFailure(state.error, "storage");
    if (issue === "unauthorized" || issue === "session") sessionIssue(issue);
  }, [state.error, sessionIssue, deletedRoot]);

  async function resolve(keep: boolean) {
    const field = fieldRef.current;
    try {
      if (keep) await editor.keepLocal(state.stored.revision);
      else await editor.takeStored(state.stored.revision);
    } catch {
      if (field?.isConnected && fieldRef.current === field)
        requestFocus((n) => n + 1);
      return;
    }
    if (
      editor.getSnapshot().conflict ||
      !field?.isConnected ||
      fieldRef.current !== field
    )
      return;
    requestFocus((n) => n + 1);
    setAnnouncement(keep ? copy.kept : copy.used);
  }

  async function retry() {
    const field = fieldRef.current;
    try {
      await editor.retryStorage();
    } catch {
      if (field?.isConnected && fieldRef.current === field)
        requestFocus((n) => n + 1);
      return;
    }
    if (
      editor.getSnapshot().error === null &&
      field?.isConnected &&
      fieldRef.current === field
    )
      requestFocus((n) => n + 1);
  }
  const { closePreview } = tools;
  const insertQuote = useCallback(
    (quote: string) => {
      const field = fieldRef.current;
      if (
        !field ||
        field.readOnly ||
        field.disabled ||
        editor.getSnapshot().message !== field.value
      )
        return;
      if (field.hidden) flushSync(closePreview);
      field.focus({ preventScroll: true });
      field.setSelectionRange(field.value.length, field.value.length);
      const prefix = field.value ? "\n\n" : "";
      if (document.execCommand("insertText", false, prefix + quote)) {
        field.scrollTop = field.scrollHeight;
        setAnnouncement(
          language === "ru"
            ? "Цитата добавлена в черновик."
            : "Quote added to draft.",
        );
      }
    },
    [editor, fieldRef, language, closePreview],
  );
  const { onQuoteDraft } = editing;
  useLayoutEffect(() => {
    if (!onQuoteDraft || deletedRoot || toolsDisabled) return;
    onQuoteDraft({ ...editor.location, insert: insertQuote });
    return () => onQuoteDraft(null);
  }, [onQuoteDraft, deletedRoot, toolsDisabled, editor, insertQuote]);
  if (deletedRoot) {
    if (!deletedMessage) return null;
    // Keep the same box and textarea as the writable branch while its controls retire.
    return (
      <div className="draft-wrap">
        <div className="draft-box" key="draft-box">
          <textarea
            key="draft-input"
            ref={inactiveField}
            rows={1}
            aria-label={copy.reply}
            aria-describedby={id}
            readOnly
            value={deletedMessage}
          />
          <div className="draft-send-row">
            <small id={id}>{copy.deletedRoot}</small>
            <button
              className="draft-send"
              type="button"
              aria-label={copy.send}
              data-tooltip={copy.deletedRoot}
              disabled
            >
              <SendIcon />
            </button>
          </div>
        </div>
      </div>
    );
  }
  const typingLine = typing?.incomingTyping && editing.typingAuthor && (
    <EditorTypingLine
      read={typing.incomingTyping}
      channelId={channelId}
      rootId={editor.location.rootId}
      author={editing.typingAuthor}
      language={language}
    />
  );
  return (
    <div
      className="draft-wrap"
      data-thread-attachments={
        attachments && editor.location.rootId ? "" : undefined
      }
    >
      {!toolsDisabled && (
        <SelectionReply
          field={fieldRef}
          language={language}
          channelId={channelId}
          inThread={Boolean(editor.location.rootId)}
          insert={insertQuote}
        />
      )}
      {state.conflict && (
        <fieldset className="draft-conflict">
          <legend>{conflictTitle}</legend>
          {!empty && (
            <>
              <label htmlFor={id + "-stored"}>{copy.stored}</label>
              <textarea
                id={id + "-stored"}
                className="draft-stored"
                rows={3}
                readOnly
                value={state.stored.message}
              />
            </>
          )}
          <p id={id + "-hint"}>
            {empty && copy.empty + " "}
            {copy.unsaved}
          </p>
          <div className="draft-actions">
            <button
              type="button"
              aria-describedby={id + "-hint"}
              onClick={() => void resolve(true)}
            >
              {empty ? copy.keepDraft : copy.keep}
            </button>
            <button
              type="button"
              aria-describedby={id + (empty ? "-hint" : "-stored")}
              onClick={() => void resolve(false)}
            >
              {empty ? copy.clear : copy.take}
            </button>
          </div>
        </fieldset>
      )}
      {state.error !== null && (
        <div className="workspace-notice" role="alert">
          {copy.saveFailed}
          <button type="button" ref={retryButton} onClick={() => void retry()}>
            {copy.retry}
          </button>
        </div>
      )}
      {sending.confirmation && conversation && (
        <DraftPostConfirmation
          language={language}
          conversation={conversation}
          confirmation={sending.confirmation}
          confirm={() => void sending.confirm()}
          cancel={sending.back}
        />
      )}
      {pasteError && (
        <p role="alert" className="draft-submit-error">
          {pasteError}
        </p>
      )}
      {sendError && (
        <p role="alert" className="draft-submit-error">
          {sendError}
        </p>
      )}
      {isMobile && typingLine}
      <div
        className="draft-box"
        ref={drop.box}
        key="draft-box"
        onKeyDownCapture={tools.keyDown}
      >
        {drop.hover &&
          createPortal(
            <div
              className="composer-drop-column"
              aria-hidden="true"
              style={{ top: drop.hover.top }}
            >
              <DraftFileIcon name="attachment" />
            </div>,
            drop.hover.pane,
          )}
        <ComposerFormatRow
          language={language}
          tools={tools}
          disabled={toolsDisabled}
        />
        {suggestions.panel}
        <textarea
          key="draft-input"
          ref={fieldRef}
          hidden={tools.preview}
          rows={1}
          aria-label={label}
          placeholder={label}
          readOnly={installing || sending.runningCommand || Boolean(pending)}
          {...suggestions.fieldProps}
          aria-describedby={
            [
              state.conflict
                ? id + "-hint"
                : suggestions.fieldProps["aria-describedby"],
              quiet && quietId,
              lengthId,
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
          onPaste={tools.paste}
          onKeyUp={tools.endPlainPaste}
          value={state.message}
          onKeyDown={(event) => {
            if (suggestions.keyDown(event)) return;
            if (
              event.key === "ArrowUp" &&
              !event.repeat &&
              !event.altKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              !pending &&
              !state.conflict &&
              !sending.busy &&
              !editor.getSnapshot().changingFiles &&
              !event.currentTarget.value &&
              !editor.getSnapshot().stored.adopted?.files.length &&
              !attachments?.snapshot().files.length &&
              !attachments?.snapshot().busy &&
              !attachments?.snapshot().syncFailed &&
              event.currentTarget.getAttribute("aria-expanded") !== "true" &&
              editLast?.(event.currentTarget)
            ) {
              event.preventDefault();
              return;
            }
            const decision = composerEnter(event.nativeEvent, {
              message: event.currentTarget.value,
              caret: event.currentTarget.selectionStart,
              mobile: isMobile,
              preferences: keys,
              millisecondsSinceChannelSwitch:
                switchedAt === undefined
                  ? undefined
                  : performance.now() - switchedAt,
            });
            if (decision.kind === "native") return;
            event.preventDefault();
            if (decision.kind === "submit" && !pending && !event.repeat)
              submit(decision.message);
          }}
          onChange={(event) => {
            const { value, readOnly } = event.currentTarget;
            if (readOnly) return;
            tools.resetHistory();
            const changed = value !== editor.getSnapshot().message;
            suggestions.type(event.currentTarget);
            changeMessage(value);
            if (typing?.composerTyping && online && changed && value.trim())
              void typing.composerTyping.signal(
                editor.location,
                liveChannelAudience(typing).confirmed(channelId),
                typingTeam,
              );
          }}
          onSelect={(event) => suggestions.select(event.currentTarget)}
          onCompositionStart={(event) =>
            suggestions.composition(event.currentTarget, true)
          }
          onCompositionEnd={(event) =>
            suggestions.composition(event.currentTarget, false)
          }
          onBlur={(event) => {
            tools.endPlainPaste();
            suggestions.blur(event);
            void editor.flush().catch(() => {});
          }}
        />
        <ComposerPreview
          language={language}
          tools={tools}
          message={state.message}
          files={readyFiles}
          inThread={Boolean(editor.location.rootId)}
        />
        {attachments && files?.syncFailed && (
          <p className="draft-attachment-hold">
            <span id={holdId}>{fileCopy[files.syncFailed]}</span>
            <button
              ref={checkButton}
              className="draft-check-files"
              type="button"
              aria-label={fileCopy.checkName}
              aria-describedby={holdId}
              aria-busy={files.busy || undefined}
              aria-disabled={files.busy || undefined}
              onClick={(event) => {
                if (files.busy) return;
                event.currentTarget.focus({ preventScroll: true });
                void attachments.resync();
              }}
            >
              {files.busy ? fileCopy.checking : fileCopy.check}
            </button>
          </p>
        )}
        {!tools.preview && (visibleFiles.length > 0 || files?.notice) && (
          <DraftAttachmentList
            channelId={editor.location.channelId}
            imageAccount={{
              imageSources: emojiAccount.imageSources,
              lifetime: emojiAccount.lifetime,
              online,
            }}
            language={language}
            thread={Boolean(editor.location.rootId)}
            online={online && upload?.kind === "allowed" && !files?.denied}
            disabled={
              !attachments ||
              Boolean(files?.busy) ||
              state.changingFiles ||
              Boolean(pending) ||
              state.conflict ||
              Boolean(holdId) ||
              sending.busy
            }
            holdId={holdId}
            files={visibleFiles}
            notice={files?.notice ?? null}
            field={fieldRef}
            remove={async (file) => {
              if (!attachments || sending.busy || pending || state.conflict)
                return false;
              if ("upload" in file) return attachments.remove(file);
              const selected = (files?.files ?? []).map(({ id }) => id);
              const removed = await editor.removeRetainedFile(
                state.stored.revision,
                (revision) =>
                  attachments.removeAdopted(file.id, selected, revision),
              );
              if (removed)
                announceFile(
                  fileCopy.removed(
                    fileCopy.quote(file.name ?? fileCopy.unknownName),
                  ),
                );
              return removed;
            }}
            retry={(file) =>
              attachments && "upload" in file && upload?.kind === "allowed"
                ? attachments.retry(file, upload)
                : Promise.resolve(false)
            }
          />
        )}
        <ComposerLengthNotice
          count={
            postTooLong || textRevision !== null ? state.message.length : 0
          }
          limit={limit}
          language={language}
          id={lengthId}
        />
        <ComposerFormattingStatus
          tools={tools}
          language={language}
          disabled={toolsDisabled}
        />
        <p className="draft-quiet-mention" id={quietId} role="status">
          {quiet}
        </p>
        <div className="draft-send-row">
          <ComposerToolButtons
            language={language}
            tools={tools}
            disabled={toolsDisabled}
            quick={
              isAndroid && !deletedRoot
                ? {
                    start: startMobileToken,
                    hasText: Boolean(state.message),
                    mediaEnabled: attachEnabled,
                    pick:
                      attachments &&
                      upload?.kind === "allowed" &&
                      !files?.denied
                        ? (kind) => chooseFiles({ media: { kind } })
                        : undefined,
                  }
                : undefined
            }
            attachment={
              hasDocumentPicker &&
              attachments &&
              upload?.kind === "allowed" &&
              !files?.denied && (
                <ComposerAttachButton
                  label={fileCopy.attach}
                  describedBy={holdId}
                  field={fieldRef}
                  unavailable={!attachEnabled}
                  choose={(onSelected) => chooseFiles(undefined, onSelected)}
                />
              )
            }
          />
          {visibleBlock && !holdId && (
            <small id={fileStateId}>{fileCopy[visibleBlock]}</small>
          )}
          {!online && <small>{copy.offline}</small>}
          <button
            className="draft-send"
            type="button"
            aria-label={labelSend}
            aria-describedby={
              [visibleBlock && fileStateId, quiet && quietId]
                .filter(Boolean)
                .join(" ") || undefined
            }
            aria-disabled={Boolean(holdId || checkingFiles) || undefined}
            aria-busy={checkingFiles || undefined}
            data-tooltip={labelSend}
            disabled={
              !holdId &&
              (postTooLong ||
                !online ||
                sending.busy ||
                state.changingFiles ||
                Boolean(pending) ||
                state.conflict ||
                Boolean(visibleBlock) ||
                (!state.message.trim() && !visibleFiles.length))
            }
            {...sendActivation}
          >
            <SendIcon />
          </button>
        </div>
        {tools.emoji && (
          <ComposerEmojiPicker
            account={emojiAccount}
            anchor={tools.emoji.anchor}
            keyboard={tools.emoji.keyboard}
            language={language}
            close={tools.closeEmoji}
            online={online}
          />
        )}
      </div>
      {!isMobile && typingLine}
      <DraftCommandResponse
        place={editor.location}
        revision={
          pending && !state.conflict && !sending.runningCommand
            ? state.stored.revision
            : textRevision
        }
        pending={Boolean(pending)}
        known={answer?.kind === "answered"}
        interrupted={answer?.kind === "unconfirmed"}
        language={language}
        message={state.stored.message}
        online={online}
        busy={sending.busy}
        tooLong={tooLong}
        sendAsText={(revision) => submit(undefined, revision)}
        resolve={sending.resolveAttempt}
      />
      <span className="draft-announcement" role="status">
        {sending.runningCommand && copy.runningCommand}
      </span>
      <span className="draft-announcement" role="status">
        {announcement}
      </span>
      {attachments && (
        <span className="draft-announcement" role="status">
          {fileAnnouncement && (
            <span key={fileAnnouncement.turn}>{fileAnnouncement.message}</span>
          )}
        </span>
      )}
    </div>
  );
}

type SendMouseEvent = MouseEvent & {
  pointerType?: string;
  sourceCapabilities?: { firesTouchEvents: boolean } | null;
};

function pressSource(event: SendMouseEvent) {
  if (event.pointerType === "pen") return "pen";
  return event.pointerType === "touch" ||
    event.sourceCapabilities?.firesTouchEvents
    ? "touch"
    : "mouse";
}

// A release may follow the end of the read. A concurrent input cannot unlock that press.
function useSendActivation(
  checking: boolean,
  announce: () => void,
  submit: () => void,
): DOMAttributes<HTMLButtonElement> {
  const blocked = useRef({ mouse: false, touch: false, pen: false });
  // Only legacy WebViews need touchstart and mousedown. On newer engines
  // they may follow the same press's pointerdown after the check completes.
  const legacyInput = typeof window.PointerEvent !== "function";
  function trackPress(event: PointerEvent<HTMLButtonElement>) {
    // When another mouse button is held, a left press arrives as pointermove.
    if (event.isPrimary && event.button === 0 && (event.buttons & 1) !== 0)
      blocked.current[pressSource(event.nativeEvent)] = checking;
  }
  return {
    onKeyDown(event) {
      if (event.defaultPrevented) return;
      // Space activates on release, possibly after the current check ends.
      guardButtonActivation(event, checking);
      if (
        checking &&
        !event.repeat &&
        (event.key === "Enter" || event.key === " ")
      )
        announce();
    },
    onPointerDown: trackPress,
    onPointerMove: trackPress,
    onTouchStart(event) {
      if (legacyInput && event.touches.length === 1)
        blocked.current.touch = checking;
    },
    onTouchEnd(event) {
      // WebKit would turn this tap into a mouse click with no touch identity.
      if (!blocked.current.touch || !event.cancelable) return;
      event.preventDefault();
      if (checking) announce();
    },
    onMouseDown(event) {
      if (!legacyInput) return;
      const { sourceCapabilities } = event.nativeEvent as SendMouseEvent;
      if (event.button === 0 && sourceCapabilities?.firesTouchEvents === false)
        blocked.current.mouse = checking;
    },
    onClick(event) {
      if (
        event.detail > 0 &&
        !checking &&
        blocked.current[pressSource(event.nativeEvent)]
      )
        return;
      submit();
    },
  };
}

function SendIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d="M3 4L21 12L3 20L6 12Z M6 12H20" />
    </svg>
  );
}

const noFiles = () => null;
const ignoreFileUpdates = () => () => {};

function fileSendBlock(
  files?: ReturnType<ComposerDraftFiles["snapshot"]> | null,
) {
  if (files?.syncFailed) return files.syncFailed;
  if (
    (files?.busy && !files.refreshing) ||
    files?.files.some(isFileTransferring)
  )
    return "waiting";
  if (
    files?.files.some(
      (file) =>
        file.upload.kind === "failed" || file.upload.kind === "selected",
    )
  )
    return "failed";
  // A local read still gates submission, but it doesn't start an upload.
  return files?.refreshing ? "checking" : null;
}
