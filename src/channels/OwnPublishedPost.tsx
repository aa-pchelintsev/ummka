import {
  type ContextType,
  type Ref,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { hasDocumentPicker, isMobile } from "../build-platform.ts";
import { WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { FormattingBarContext } from "../mattermost/account-formatting-bar.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import type { ReceivedFile } from "../mattermost/received-file.ts";
import { AttachmentWindow } from "./attachment-window.ts";
import { ComposerEmojiPicker } from "./ComposerEmojiPicker.tsx";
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
import { ContextPanelHeader } from "./ContextPanelHeader.tsx";
import type { channelUploadCapability } from "./channel-upload-policy.ts";
import { composerEnter } from "./composer-enter.ts";
import {
  composerFileCopy,
  draftFileAnnouncement,
  draftFileName,
  draftFileSize,
} from "./composer-file-copy.ts";
import type { ComposerDraftFiles } from "./composer-file-workspace.ts";
import { composerPostMentions } from "./composer-mentions.ts";
import { DraftAttachmentList } from "./DraftAttachmentList.tsx";
import { DraftFileIcon } from "./DraftFileIcon.tsx";
import {
  useAccountHourCycle,
  useAccountTimeZone,
} from "./display-preferences.ts";
import { postFileIds } from "./own-post-presentation.ts";
import { ownPublishedPostCopy } from "./own-published-post-copy.ts";
import { AttachmentPreview } from "./PublishedAttachments.tsx";
import { PublishedCompactText } from "./PublishedCompactText.tsx";
import { PublishedMentionChannel } from "./PublishedMention.tsx";
import { PublishedPostBody } from "./PublishedPostBody.tsx";
import { attachmentExcerpt } from "./post-attachment-cards.ts";
import { publishedPostPreview } from "./published-post-summary.ts";
import { formatReplyCount } from "./reply-count.ts";
import {
  setTimelineScrollTop,
  trackTimelineReader,
} from "./timeline-viewport.ts";
import { useComposerFileDrop } from "./use-composer-file-drop.ts";
import { useComposerSuggestions } from "./use-composer-suggestions.tsx";
import { useComposerTools } from "./use-composer-tools.ts";
import {
  OwnPublishedPost,
  type PostForm,
  type PostVerification,
} from "./use-own-published-post.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import "./own-published-post.css";

type Actions = NonNullable<ContextType<typeof OwnPublishedPost>>;
type Upload = ReturnType<typeof channelUploadCapability>;
type EditorFiles = ComposerDraftFiles | undefined;
const nothing = () => undefined;
const unsubscribe = () => () => {};

export function PostVerificationLine({
  entry,
  language,
  check,
  checkRef,
  statusId,
}: {
  entry: PostVerification;
  language: EntryLanguage;
  check: () => void;
  checkRef?: Ref<HTMLButtonElement>;
  statusId?: string;
}) {
  const text = ownPublishedPostCopy[language];
  const generated = useId();
  const id = statusId ?? generated;
  const message =
    entry.result === "local"
      ? entry.kind === "edit"
        ? text.localEdit
        : text.localDelete
      : entry.kind === "edit"
        ? text.unknownEdit
        : text.unknownDelete;
  return (
    <div className="own-post-check">
      <p id={id} role="status">
        {message}
        {entry.failed && ` · ${text.checkFailed}`}
      </p>
      <button
        ref={checkRef}
        type="button"
        aria-describedby={id}
        aria-disabled={entry.reading || undefined}
        onClick={() => {
          if (!entry.reading) check();
        }}
      >
        {entry.reading
          ? text.checking
          : entry.result === "local"
            ? text.update
            : text.check}
      </button>
    </div>
  );
}

export function OwnPostDeleteUpdates({
  channelId,
  rootId,
  language,
}: {
  channelId?: string;
  rootId?: string;
  language: EntryLanguage;
}) {
  const actions = useContext(OwnPublishedPost);
  if (!actions || !channelId) return null;
  return [...actions.verifications.values()]
    .filter((entry) => {
      const { post, surface } = entry.opening;
      return (
        entry.kind === "delete" &&
        entry.result === "local" &&
        post.channelId === channelId &&
        actions.verificationSurface(post) === (rootId ? "thread" : "channel") &&
        (rootId
          ? rootId === (post.rootId ?? post.id)
          : surface === "channel" || !post.rootId)
      );
    })
    .map((entry) => (
      <PostVerificationLine
        key={entry.opening.post.id}
        entry={entry}
        language={language}
        check={() => void actions.check(entry.opening.post.id)}
      />
    ));
}

// A textarea has no DOM range for its caret. Only measure wrapped text when
// the reader has moved off the end and even the field no longer fits.
function editCaretBounds(
  field: HTMLTextAreaElement,
  offset: number,
  available: number,
  side: "start" | "end" | number,
) {
  const style = getComputedStyle(field);
  const mirror = document.createElement("div");
  Object.assign(mirror.style, {
    position: "fixed",
    visibility: "hidden",
    pointerEvents: "none",
    boxSizing: "border-box",
    width: `${field.clientWidth}px`,
    font: style.font,
    lineHeight: style.lineHeight,
    padding: style.padding,
    whiteSpace: style.whiteSpace,
    overflowWrap: style.overflowWrap,
    letterSpacing: style.letterSpacing,
    tabSize: style.tabSize,
  });
  // The same offset can be on either side of a soft wrap. Keep both
  // lines visible when possible, and honor End in a one-line viewport.
  const before = document.createElement("span");
  const after = document.createElement("span");
  before.textContent = field.value.slice(0, offset);
  after.textContent = field.value.slice(offset);
  mirror.append(before, after);
  field.after(mirror);
  const lines = before.getClientRects();
  const previous = lines[lines.length - 1];
  const next = after.getClientRects()[0];
  const y = mirror.getBoundingClientRect().top;
  mirror.remove();
  const wrapped =
    previous && previous.top < next.top && field.value[offset - 1] !== "\n";
  const bounds = field.getBoundingClientRect();
  const both =
    wrapped && next.bottom - previous.top <= Math.min(available, bounds.height);
  // A pointer gives the visual row in text coordinates, before the resize.
  const scale = field.currentCSSZoom ?? 1;
  const atEnd =
    side === "end" || (typeof side === "number" && side * scale < next.top - y);
  const line = wrapped && atEnd ? previous : next;
  const start = both ? previous.top : line.top;
  const height = both ? next.bottom - start : line.height;
  // The field's own scrollport can shrink independently of the timeline.
  const row = start - y;
  const offsetY = row - field.scrollTop * scale;
  if (offsetY < 0) field.scrollTop = row / scale;
  else if (offsetY + height > bounds.height)
    field.scrollTop = (row + height - bounds.height) / scale;
  const top = bounds.top + row - field.scrollTop * scale;
  return { top, bottom: top + height, height };
}

function watchEditControl(initial: HTMLTextAreaElement | HTMLButtonElement) {
  const editor = initial.form;
  const pane = initial.closest<HTMLElement>(".timeline-scroll");
  const frame = pane?.parentElement;
  if (!editor || !pane || !frame) return;
  const day = initial
    .closest(".timeline-day-group")
    ?.querySelector(".timeline-day");
  const jump = frame.querySelector(".timeline-unread-jump");
  let control: Element = initial;
  let readerStayed: (() => boolean) | undefined;
  let height = 0;
  let jumpVisible = false;
  let fieldHeight = 0;
  let fieldWidth = 0;
  let fieldScroll = 0;
  let fieldCaret: number | undefined;
  const caretOffset = (field: HTMLTextAreaElement) =>
    field.selectionDirection === "backward"
      ? field.selectionStart
      : field.selectionEnd;
  let side: "start" | "end" | number = "start";
  const rememberNavigation = (event: KeyboardEvent | PointerEvent) => {
    if (event instanceof PointerEvent) {
      const field = event.target;
      if (field instanceof HTMLTextAreaElement) {
        fieldScroll = field.scrollTop;
        fieldCaret = caretOffset(field);
        // A tap can reopen the keyboard without a new focusin after Android Back.
        if (
          document.activeElement === field &&
          !field.readOnly &&
          !field.disabled
        )
          readerStayed = trackTimelineReader(pane);
        side =
          (event.clientY - field.getBoundingClientRect().top) /
            (field.currentCSSZoom ?? 1) +
          field.scrollTop;
      }
    } else if (/^(Arrow|Home$|End$|Page)/.test(event.key))
      side =
        event.key === "End" || (event.metaKey && event.key === "ArrowRight")
          ? "end"
          : "start";
  };
  const layout = (opening = false) => {
    const viewport = pane.getBoundingClientRect();
    const unit = Number.parseFloat(
      getComputedStyle(document.documentElement).fontSize,
    );
    const short = viewport.height < 9 * unit * (pane.currentCSSZoom ?? 1);
    const compact = frame.hasAttribute("data-short-edit");
    if (short && editor.contains(document.activeElement))
      frame.setAttribute("data-short-edit", "");
    else frame.removeAttribute("data-short-edit");
    const button = jump?.getClientRects()[0];
    const visible = Boolean(button);
    const field = control instanceof HTMLTextAreaElement ? control : null;
    const nextHeight = field?.clientHeight ?? 0;
    const nextWidth = field?.clientWidth ?? 0;
    const changed =
      nextWidth !== fieldWidth ||
      nextHeight < fieldHeight ||
      viewport.height < height ||
      (visible && !jumpVisible) ||
      (compact && !short);
    fieldHeight = nextHeight;
    fieldWidth = nextWidth;
    height = viewport.height;
    jumpVisible = visible;
    if (!opening && (!changed || !readerStayed?.())) return;
    if (document.activeElement !== control) return;
    const top =
      viewport.top + (!short && day ? day.getBoundingClientRect().height : 0);
    const bottom =
      button && button.bottom > viewport.top && button.top < viewport.bottom
        ? Math.max(top, button.top)
        : viewport.bottom;
    const available = bottom - top;
    if (available <= 0) return;
    // WebKit can leave the first line showing after selection moves to the end.
    const caret = field ? caretOffset(field) : undefined;
    if (field && caret === field.value.length)
      field.scrollTop = field.scrollHeight;
    const form = editor.getBoundingClientRect();
    let target: Pick<DOMRect, "top" | "bottom" | "height"> =
      form.height <= available ? form : control.getBoundingClientRect();
    if (
      field &&
      (target.height > available || field.scrollHeight > field.clientHeight) &&
      caret !== undefined &&
      caret !== field.value.length
    ) {
      const line = editCaretBounds(field, caret, available, side);
      if (target.height > available) target = line;
    }
    fieldScroll = field?.scrollTop ?? 0;
    fieldCaret = caret;
    const shift =
      target.height > available || target.bottom > bottom
        ? target.bottom - bottom
        : Math.min(0, target.top - top);
    if (shift)
      setTimelineScrollTop(
        pane,
        pane.scrollTop + shift / (pane.currentCSSZoom ?? 1),
      );
  };
  // Keep the compact layout while editing. Only the opening correction
  // follows the keyboard, and only until the reader types or scrolls.
  const stop = () => {
    readerStayed = undefined;
  };
  const focus = (event?: FocusEvent) => {
    stop();
    const target = document.activeElement;
    const keyboard =
      !event ||
      document.documentElement.hasAttribute("data-keyboard-navigation");
    if (
      target instanceof HTMLTextAreaElement ||
      (keyboard && target instanceof HTMLButtonElement)
    ) {
      control = target;
      // A tap must finish placing the caret before the keyboard shrinks the pane.
      layout(keyboard);
      readerStayed = trackTimelineReader(pane);
    } else layout();
  };
  const blur = () => {
    stop();
    frame.removeAttribute("data-short-edit");
  };
  const resize = new ResizeObserver(() => layout());
  editor.addEventListener("keydown", rememberNavigation);
  editor.addEventListener("pointerdown", rememberNavigation);
  editor.addEventListener("focusin", focus);
  editor.addEventListener("focusout", blur);
  editor.addEventListener("input", stop);
  resize.observe(pane);
  const field = editor.querySelector("textarea");
  // A scrollbar drag may emit only scroll. Ignore our own reveal, reflow
  // and scrolling caused by moving the caret with the keyboard.
  const fieldScrolled = () => {
    if (
      field &&
      field === control &&
      field.clientWidth === fieldWidth &&
      field.clientHeight === fieldHeight &&
      field.scrollTop !== fieldScroll &&
      caretOffset(field) === fieldCaret
    )
      stop();
  };
  field?.addEventListener("scroll", fieldScrolled);
  field?.addEventListener("wheel", stop, { passive: true });
  field?.addEventListener("touchmove", stop, { passive: true });
  if (field) resize.observe(field);
  if (jump) resize.observe(jump);
  if (editor.contains(document.activeElement)) focus();
  return () => {
    resize.disconnect();
    editor.removeEventListener("keydown", rememberNavigation);
    editor.removeEventListener("pointerdown", rememberNavigation);
    editor.removeEventListener("focusin", focus);
    editor.removeEventListener("focusout", blur);
    editor.removeEventListener("input", stop);
    field?.removeEventListener("scroll", fieldScrolled);
    field?.removeEventListener("wheel", stop);
    field?.removeEventListener("touchmove", stop);
    blur();
  };
}

export function OwnPostInlineEditor({
  form,
  language,
  actions,
  formattingKey,
  files,
  upload,
  readFiles,
}: {
  form: PostForm;
  language: EntryLanguage;
  actions: Actions;
  formattingKey: FormattingBarContext;
  files: EditorFiles;
  upload: Upload;
  readFiles: WorkspaceConnection["readPostFiles"];
}) {
  const attachment = useContext(AttachmentWindow)?.backOwner;
  const text = ownPublishedPostCopy[language];
  const fileText = composerFileCopy[language];
  const field = useRef<HTMLTextAreaElement>(null);
  const save = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const check = useRef<HTMLButtonElement>(null);
  const fileCheck = useRef<HTMLButtonElement>(null);
  const help = useId();
  const description = useId();
  const [pasteError, setPasteError] = useState("");
  const [attachmentStatus, setAttachmentStatus] = useState("");
  const [message, setMessage] = useState(actions.draftText);
  const fileView = useSyncExternalStore(
    files?.subscribe ?? unsubscribe,
    files?.snapshot ?? nothing,
  );
  const held = actions.verifications.get(form.post.id);
  const remote = actions.readings.get(form.post.id);
  const unavailable =
    form.problem === "deleted" || form.problem === "unavailable";
  const locking = form.busy || Boolean(held) || unavailable;
  const blockedByFiles = Boolean(
    fileView?.busy ||
      fileView?.syncFailed ||
      fileView?.files.some(({ upload }) => upload.kind !== "ready"),
  );
  const attachmentPost = actions.controls(form.post).own
    ? form.post
    : (actions.availablePost(form.post) ?? form.post);
  const retained = fileView?.retainedFileIds ?? postFileIds(attachmentPost);
  const [fileReading, setFileReading] = useState<{
    post: LocalPost;
    files: Awaited<ReturnType<WorkspaceConnection["readPostFiles"]>>;
  }>();
  const metadata =
    fileReading?.post === attachmentPost
      ? fileReading.files
      : (attachmentPost.attachments?.files ?? []);
  const hidden = form.kind === "delete";
  const canAddFiles = !!(
    files &&
    upload.kind === "allowed" &&
    actions.online &&
    !locking &&
    !hidden &&
    !fileView?.busy &&
    !fileView?.syncFailed &&
    !fileView?.denied
  );
  const pasteBlock = canAddFiles
    ? ""
    : fileView?.denied || upload.kind === "denied"
      ? fileText.denied
      : upload.kind === "unknown"
        ? fileText.policy
        : fileText.unavailable;
  if (
    pasteError &&
    pasteError !== pasteBlock &&
    pasteError !== fileText.badSource
  )
    setPasteError("");

  const { focus, post } = form;
  const { takeEditFocus } = actions;
  const mentions = composerPostMentions(message);
  const quiet = Boolean(
    mentions.channel.length || mentions.groupCandidates.length,
  );
  const conflict = form.problem === "changed" && remote?.kind === "post";
  useLayoutEffect(() => {
    if (hidden) return;
    const control = { field, confirm: save, cancel, check }[focus.target]
      .current;
    if (!control || !takeEditFocus(focus)) return;
    control.focus({ preventScroll: true });
    if (control instanceof HTMLTextAreaElement)
      control.setSelectionRange(control.value.length, control.value.length);
  }, [focus, hidden, takeEditFocus]);
  // The timeline restores its reading anchor after child layout effects.
  useEffect(() => {
    if (hidden) return;
    const control = { field, confirm: save, cancel, check }[focus.target]
      .current;
    if (control) return watchEditControl(control);
  }, [focus, hidden]);
  useEffect(() => {
    const known = new Set(
      attachmentPost.attachments?.files?.map(({ id }) => id),
    );
    if (postFileIds(attachmentPost).every((id) => known.has(id))) return;
    const controller = new AbortController();
    void readFiles(
      attachmentPost.channelId,
      attachmentPost.id,
      controller.signal,
    ).then(
      (rows) => {
        if (!controller.signal.aborted)
          setFileReading({ post: attachmentPost, files: rows });
      },
      () => {},
    );
    return () => controller.abort();
  }, [attachmentPost, readFiles]);
  useEffect(() => {
    if (!files) return;
    function focused() {
      void files?.resync();
    }
    window.addEventListener("focus", focused);
    return () => window.removeEventListener("focus", focused);
  }, [files]);
  const limit = composerLimit(actions.maxPostSize);
  function submit(text = message): void {
    if (locking || blockedByFiles || tools.readingPaste) return;
    if (text.length > limit) {
      if (text !== message) changeMessage(text, message);
      return;
    }
    const ready =
      fileView?.files.flatMap(({ upload }) =>
        upload.kind === "ready" ? [upload.id] : [],
      ) ?? [];
    void actions.submit(form, {
      message: text.trim(),
      fileIds: [...retained, ...ready],
    });
  }
  function changeMessage(value: string, expected?: string) {
    if (expected !== undefined && actions.draftText() !== expected)
      return false;
    if (!actions.editMessage(form, value)) return false;
    setMessage(value);
    return true;
  }
  const previewFiles = [
    ...retained.map((id) => {
      const file = metadata.find((item) => item.id === id);
      return {
        id,
        name: file?.name ?? text.file,
        image: file?.mimeType?.startsWith("image/"),
      };
    }),
    ...(fileView?.files ?? []).flatMap((file) =>
      file.upload.kind === "ready"
        ? [
            {
              id: file.upload.id,
              name: draftFileName(file),
              image: file.document.mimeType?.startsWith("image/"),
            },
          ]
        : [],
    ),
  ];
  const tools = useComposerTools({
    attach: async (images, signal) => {
      if (files && upload.kind === "allowed" && canAddFiles) {
        setPasteError("");
        await files.choose(upload, { images, signal });
      } else setPasteError(pasteBlock);
    },
    unreadable: () => setPasteError(fileText.badSource),
    field,
    message,
    change: changeMessage,
    onEdit: (value, caret) => suggestions.trackEdit(value, caret),
    emojiAccount: actions.emojiAccount,
    formattingKey,
    online: actions.online,
    disabled: locking || hidden,
    readyFiles: !unavailable && previewFiles.length > 0,
    linkLabel: composerLinkLabel(language),
    submit: () => submit(),
  });
  const drop = useComposerFileDrop<HTMLFormElement>(canAddFiles, (token) => {
    if (!files || upload.kind !== "allowed") return;
    setPasteError("");
    if (tools.preview) tools.togglePreview();
    else field.current?.focus({ preventScroll: true });
    void files.choose(upload, token);
  });
  useEffect(() => {
    if (!files) return;
    return files.observe("", {
      visible: () => Boolean(field.current?.form?.getClientRects().length),
      notify: (notice) =>
        setAttachmentStatus(draftFileAnnouncement(notice, language)),
      beforeResyncPublish: () => {
        if (document.activeElement === fileCheck.current)
          (field.current?.hidden
            ? tools.previewRef.current
            : field.current
          )?.focus({
            preventScroll: true,
          });
      },
    });
  }, [files, language, tools.previewRef]);
  const previewing = tools.preview && !unavailable;
  const suggestions = useComposerSuggestions({
    mentions: actions.mentions(post),
    edited: true,
    location: { channelId: post.channelId, rootId: post.rootId ?? undefined },
    field,
    language,
    online: actions.online,
    enabled: !locking && !hidden && !previewing && !tools.emoji,
    message,
    change: changeMessage,
    sessionIssue: actions.sessionIssue,
  });
  const problems = {
    refused: text.editRefused,
    expired: text.editExpired,
    emptyDenied: text.emptyDenied,
    permission: text.editPermission,
    offline: text.editOffline,
    kept: text.kept,
    changed: "",
    otherWindow: text.changed,
    unavailable: text.unavailable,
    deleted: text.deleted,
  };
  return (
    <form
      className="own-post-editor"
      ref={drop.box}
      data-file-hover={drop.hover ? true : undefined}
      hidden={hidden}
      aria-busy={form.busy || undefined}
      onKeyDownCapture={unavailable ? undefined : tools.keyDown}
      onSubmit={(event) => {
        event.preventDefault();
        if (!tools.emoji) submit();
      }}
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.nativeEvent.isComposing ||
          event.defaultPrevented ||
          (attachment && event.currentTarget.contains(attachment.opener))
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        actions.close();
      }}
    >
      <p
        className="own-post-editor__caption"
        data-problem={
          Boolean(form.problem && problems[form.problem]) || undefined
        }
        role={
          form.busy || (form.problem && problems[form.problem])
            ? "status"
            : undefined
        }
      >
        {!form.problem && (
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            width="13"
            height="13"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M4 20l4-.8L20 7l-3-3L5 16zm10-13 3 3" />
          </svg>
        )}
        {(form.problem && problems[form.problem]) ||
          (form.busy ? text.saving : text.editing)}
      </p>
      {!unavailable && (
        <ComposerFormatRow
          language={language}
          tools={tools}
          disabled={locking}
        />
      )}
      <ComposerLengthNotice
        count={message.length}
        limit={limit}
        language={language}
        id={description + "-length"}
      />
      {pasteError && (
        <p role="alert" className="draft-submit-error">
          {pasteError}
        </p>
      )}
      {!unavailable && suggestions.panel}
      <textarea
        ref={field}
        hidden={previewing}
        rows={Math.min(12, Math.max(2, message.split("\n").length))}
        onPaste={tools.paste}
        onKeyUp={tools.endPlainPaste}
        onBlurCapture={tools.endPlainPaste}
        value={message}
        readOnly={locking}
        aria-label={text.editField}
        {...suggestions.fieldProps}
        aria-describedby={
          [
            description + "-length",
            held ? description : quiet ? help : undefined,
            suggestions.fieldProps["aria-describedby"],
          ]
            .filter(Boolean)
            .join(" ") || undefined
        }
        onChange={(event) => {
          setPasteError("");
          suggestions.type(event.currentTarget);
          changeMessage(event.currentTarget.value);
        }}
        onSelect={(event) => suggestions.select(event.currentTarget)}
        onCompositionStart={(event) =>
          suggestions.composition(event.currentTarget, true)
        }
        onCompositionEnd={(event) =>
          suggestions.composition(event.currentTarget, false)
        }
        onBlur={suggestions.blur}
        onKeyDown={(event) => {
          if (suggestions.keyDown(event)) return;
          const decision = composerEnter(event.nativeEvent, {
            message: event.currentTarget.value,
            caret: event.currentTarget.selectionStart,
            mobile: isMobile,
            preferences: actions.keys,
          });
          if (decision.kind === "native") return;
          event.preventDefault();
          if (decision.kind === "submit" && !event.repeat)
            submit(decision.message);
        }}
      />
      {previewing && (
        <ComposerPreview
          language={language}
          tools={tools}
          message={message}
          files={previewFiles}
          inThread={form.surface === "thread"}
        />
      )}
      {!unavailable && (
        <>
          {fileView?.syncFailed && (
            <div className="draft-attachment-hold">
              <span>{fileText[fileView.syncFailed]}</span>
              <button
                ref={fileCheck}
                className="draft-check-files"
                type="button"
                disabled={fileView.busy}
                onClick={() => void files?.resync()}
              >
                {fileView.busy ? fileText.checking : fileText.check}
              </button>
            </div>
          )}
          {!previewing && retained.length > 0 && (
            <ul
              className="draft-attachments"
              aria-label={fileText.messageFiles}
            >
              {retained.map((id, index) => (
                <RetainedFile
                  key={id}
                  id={id}
                  post={attachmentPost}
                  file={metadata.find((item) => item.id === id)}
                  language={language}
                  remove={
                    files
                      ? async (origin) => {
                          const owner = origin.closest("ul");
                          const active = document.activeElement === origin;
                          const adjacent =
                            retained[index + 1] ?? retained[index - 1];
                          if (
                            (await files.removeRetained(id)) &&
                            active &&
                            field.current?.isConnected
                          ) {
                            const next =
                              adjacent &&
                              owner?.querySelector<HTMLButtonElement>(
                                `[data-retained-file="${CSS.escape(adjacent)}"] button:enabled:not([aria-disabled="true"])`,
                              );
                            (next || field.current).focus({
                              preventScroll: true,
                            });
                          }
                        }
                      : undefined
                  }
                  disabled={
                    locking || Boolean(fileView?.busy || fileView?.syncFailed)
                  }
                />
              ))}
            </ul>
          )}
          {!previewing && files && fileView && (
            <DraftAttachmentList
              channelId={form.post.channelId}
              language={language}
              thread={form.surface === "thread"}
              online={
                actions.online && upload.kind === "allowed" && !fileView.denied
              }
              disabled={
                locking || fileView.busy || Boolean(fileView.syncFailed)
              }
              files={fileView.files}
              notice={fileView.notice}
              field={field}
              remove={files.remove}
              retry={(file) =>
                upload.kind === "allowed"
                  ? files.retry(file, upload)
                  : Promise.resolve(false)
              }
            />
          )}
          <ComposerFormattingStatus
            tools={tools}
            language={language}
            disabled={locking}
          />
          <div className="own-post-editor__tools">
            <ComposerToolButtons
              language={language}
              tools={tools}
              disabled={locking}
              attachment={
                hasDocumentPicker &&
                files &&
                upload.kind === "allowed" &&
                !fileView?.denied && (
                  <ComposerAttachButton
                    label={fileText.attach}
                    field={field}
                    disabled={
                      !actions.online ||
                      locking ||
                      Boolean(
                        fileView?.syncFailed || (isMobile && fileView?.busy),
                      )
                    }
                    unavailable={!isMobile && fileView?.busy}
                    choose={(onSelected) =>
                      void files.choose(upload, undefined, onSelected)
                    }
                  />
                )
              }
            />
          </div>
          {quiet && (
            <p id={help} className="own-post-quiet" role="note">
              {text.quiet}
            </p>
          )}
          <span className="draft-announcement" role="status">
            {attachmentStatus}
          </span>
        </>
      )}
      {tools.emoji && (
        <ComposerEmojiPicker
          account={actions.emojiAccount}
          anchor={tools.emoji.anchor}
          keyboard={tools.emoji.keyboard}
          language={language}
          close={tools.closeEmoji}
          online={actions.online}
        />
      )}
      {conflict && (
        <div className="own-post-server">
          <strong>{text.onServer}</strong>
          <PublishedPostBody
            message={remote.post.message}
            source={remote.post}
            locale={language}
            authorName=""
          />
        </div>
      )}
      {held && (
        <PostVerificationLine
          language={language}
          entry={held}
          checkRef={check}
          statusId={description}
          check={() => void actions.check(form.post.id)}
        />
      )}
      <div className="own-post-editor__footer">
        <button
          ref={cancel}
          type="button"
          disabled={form.busy}
          onClick={actions.close}
        >
          {unavailable ? text.close : text.cancel}
        </button>
        {!unavailable && (
          <button
            ref={save}
            type="submit"
            className="own-post-primary"
            disabled={message.length > limit}
            aria-disabled={
              locking || blockedByFiles || tools.readingPaste || undefined
            }
            aria-describedby={held ? description : undefined}
          >
            {conflict ? text.saveMine : text.save}
          </button>
        )}
      </div>
    </form>
  );
}

function RetainedFile({
  post,
  id,
  file,
  language,
  remove,
  disabled,
}: {
  id: string;
  post: LocalPost;
  file: ReceivedFile | undefined;
  language: EntryLanguage;
  remove?: (button: HTMLButtonElement) => void;
  disabled: boolean;
}) {
  const pane = useContext(AttachmentWindow);
  const row = useId();
  const close = pane?.close;
  useLayoutEffect(() => () => close?.(row), [close, row]);
  const selected = pane?.selected?.row === row ? pane.selected : undefined;
  const name = file?.name ?? ownPublishedPostCopy[language].file;
  const size =
    file?.size === undefined
      ? undefined
      : draftFileSize(String(file.size), language);
  const description = size ? `${row}-size` : undefined;
  return (
    <li
      className="draft-attachment draft-attachment--ready"
      data-retained-file={id}
    >
      <button
        type="button"
        className="draft-attachment__name"
        disabled={!pane?.canOpenFile(file ?? { id })}
        aria-describedby={description}
        dir="auto"
        onClick={(e) => pane?.open(row, id, e.currentTarget)}
      >
        <DraftFileIcon
          name={file?.mimeType?.startsWith("image/") ? "image" : "document"}
        />
        <span>{name}</span>
      </button>
      {selected && pane && (
        <AttachmentPreview
          file={file ?? { id }}
          postId={post.id}
          selection={selected}
          window={pane}
          fallback={name}
          language={language}
          read={async (signal) => {
            const files = await pane.connection.readPostFiles(
              post.channelId,
              post.id,
              signal,
            );
            const found = files.find((item) => item.id === id);
            return found ? { file: found, postId: post.id } : null;
          }}
        />
      )}
      {remove && (
        <button
          type="button"
          className="draft-attachment__remove"
          disabled={disabled}
          aria-label={composerFileCopy[language].remove(name)}
          onClick={(event) => remove(event.currentTarget)}
        >
          <DraftFileIcon name="close" />
        </button>
      )}
      {size && (
        <small id={description} className="draft-attachment__status">
          {size}
        </small>
      )}
    </li>
  );
}

export function OwnPostDialogs({
  language,
  connection,
  hasDraftFiles,
}: {
  language: EntryLanguage;
  connection: Pick<WorkspaceConnection, "readDraft">;
  hasDraftFiles: (post: LocalPost) => boolean;
}) {
  const actions = useContext(OwnPublishedPost);
  const form = actions?.form;
  if (!actions || !form || form.kind === "edit") return null;
  return (
    <PublishedMentionChannel channelId={form.post.channelId}>
      <OwnPostDialog
        key={form.key}
        actions={actions}
        form={form}
        language={language}
        connection={connection}
        hasDraftFiles={hasDraftFiles}
      />
    </PublishedMentionChannel>
  );
}

function OwnPostDialog({
  actions,
  form,
  language,
  connection,
  hasDraftFiles,
}: {
  actions: Actions;
  form: PostForm;
  language: EntryLanguage;
  connection: Pick<WorkspaceConnection, "readDraft">;
  hasDraftFiles: (post: LocalPost) => boolean;
}) {
  const text = ownPublishedPostCopy[language];
  const title = useId();
  const description = useId();
  const modal = useRef<HTMLDialogElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const check = useRef<HTMLButtonElement>(null);
  const historyRetry = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState(false);
  const { post, kind, focus } = form;
  const heading = useRef<HTMLHeadingElement>(null);
  const root = post.rootId === null;
  const versions = kind === "history";
  const held = actions.verifications.get(post.id);
  const remote = actions.readings.get(post.id);
  const unavailable =
    form.problem === "unavailable" || form.problem === "deleted";
  const rights = actions.controls(post);
  const allowDelete = !versions && !unavailable && rights.remove;
  const subjectAuthor =
    unavailable || rights.own ? undefined : form.subjectAuthor;
  useLayoutEffect(() => {
    const target = modal.current;
    target?.showModal();
    return () => target?.close();
  }, []);
  useLayoutEffect(() => {
    const field =
      focus.target === "check"
        ? check
        : focus.target === "confirm"
          ? confirm
          : cancel;
    (versions ? heading.current : field.current)?.focus({
      preventScroll: true,
    });
  }, [focus, versions]);
  useLayoutEffect(() => {
    if (versions && form.problem)
      historyRetry.current?.focus({ preventScroll: true });
  }, [form.problem, versions]);
  useEffect(() => {
    if (!root || versions) return;
    let active = true;
    void connection
      .readDraft({ channelId: post.channelId, rootId: post.id })
      .then(
        (reading) => {
          if (active) setDraft(Boolean(reading.message.trim()));
        },
        () => {},
      );
    return () => {
      active = false;
    };
  }, [connection, post.channelId, post.id, root, versions]);
  const latest = remote?.kind === "post" ? remote.post : post;
  const preview =
    unavailable || versions ? undefined : publishedPostPreview(latest);
  const excerpt =
    unavailable || versions
      ? ""
      : (
          preview?.text ?? attachmentExcerpt(latest.attachments, language)
        ).slice(0, 160);
  const count = latest.threadSummary?.replyCount ?? form.deletionReplyCount;
  const checkingCount =
    root &&
    allowDelete &&
    !rights.own &&
    count === undefined &&
    !form.busy &&
    !held;
  const countRevision = form.deletionReplyRevision ?? 0;
  const [failedRevision, setFailedRevision] = useState<number | null>(null);
  const countFailed = failedRevision === countRevision;
  const readCount = useEffectEvent((signal: AbortSignal) =>
    actions.readDeletionReplyCount(form, signal),
  );
  useEffect(() => {
    if (!checkingCount || !actions.online || countFailed) return;
    const controller = new AbortController();
    void readCount(controller.signal).then((success) => {
      if (success === false && !controller.signal.aborted)
        setFailedRevision(countRevision);
    });
    return () => controller.abort();
  }, [checkingCount, actions.online, countFailed, countRevision]);
  const note = unavailable
    ? ""
    : [
        root &&
          count !== undefined &&
          count > 0 &&
          text.repliesWillGo(formatReplyCount(count, language)),
        root && (draft || hasDraftFiles(post)) && text.draftWillGo,
      ]
        .filter(Boolean)
        .join(" ");
  function dismiss() {
    if (versions) actions.close();
    else actions.cancelDelete();
  }
  function remove() {
    if (form.busy || held || !allowDelete || checkingCount) return;
    if (root && actions.currentDeletionReplyCount(form) !== count) return;
    void actions.submit(form);
  }
  const problems = {
    refused: text.deleteRefused,
    expired: text.deleteRefused,
    emptyDenied: text.deleteRefused,
    permission: text.deletePermission,
    offline: text.deleteOffline,
    kept: text.keptDelete,
    changed: text.changedDelete,
    otherWindow: text.changedDelete,
    unavailable: text.unavailable,
    deleted: text.alreadyDeleted,
  };
  const hourCycle = useAccountHourCycle();
  const date = new Intl.DateTimeFormat(language, {
    dateStyle: "short",
    timeStyle: "short",
    hourCycle,
    timeZone: useAccountTimeZone(),
  });
  return createPortal(
    <WindowDialog
      presentation={versions ? "screen" : "alert"}
      className="own-post-dialog"
      ref={modal}
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onKeyDown={(event) => {
        if (event.repeat && (event.key === "Enter" || event.key === " "))
          event.preventDefault();
      }}
    >
      <ContextPanelHeader
        id={title}
        heading={versions ? heading : undefined}
        dialog
        title={
          versions
            ? text.history
            : form.problem === "unavailable"
              ? text.unavailableTitle
              : root
                ? text.deletePost
                : text.deleteReply
        }
        back={{ label: text.back, run: dismiss }}
        close={{ label: text.close, run: dismiss, compact: true }}
      />
      <div className="own-post-dialog__body">
        {versions ? (
          <>
            {form.busy && (
              <p className="own-post-dialog__wait" role="status">
                {text.loadingHistory}
              </p>
            )}
            {form.problem && (
              <div role="alert">
                <p>
                  {form.problem === "refused"
                    ? text.historyRefused
                    : text.historyOffline}
                </p>
                <button
                  type="button"
                  ref={historyRetry}
                  onClick={() => void actions.readVersions(form)}
                >
                  {text.retry}
                </button>
              </div>
            )}
            {form.versions && (
              <ol>
                <li className="own-post-version-current">
                  <small>
                    {text.currentVersion} {date.format(post.editAt)}
                  </small>
                  <PublishedPostBody
                    message={post.message}
                    locale={language}
                    authorName=""
                  />
                </li>
                {form.versions.map((version) => (
                  <li key={version.id}>
                    <time dateTime={new Date(version.timestamp).toISOString()}>
                      {date.format(version.timestamp)}
                    </time>
                    <PublishedPostBody
                      message={version.message}
                      locale={language}
                      authorName=""
                    />
                    {version.fileIds.length > 0 && (
                      <p>
                        {composerFileCopy[language].messageFiles} ·{" "}
                        {version.fileIds.length}
                      </p>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </>
        ) : (
          <>
            {(excerpt || note || subjectAuthor) && (
              <p className="own-post-dialog__note" dir="auto">
                {subjectAuthor && <bdi>{subjectAuthor}</bdi>}
                {subjectAuthor && (excerpt || note) && " · "}
                {preview ? (
                  <PublishedCompactText
                    content={preview}
                    end={160}
                    resolveMentions={false}
                  />
                ) : (
                  excerpt
                )}
                {excerpt && note && " "}
                {note}
              </p>
            )}
            {(form.problem || (!allowDelete && !unavailable)) && (
              <p className="own-post-dialog__problem" role="status">
                {form.problem ? problems[form.problem] : text.deletePermission}
              </p>
            )}
            {checkingCount && (
              <div className="own-post-check">
                <p id={description} role="status">
                  {countFailed || !actions.online
                    ? text.replyCountUnavailable
                    : text.checkingReplyCount}
                </p>
                {countFailed && actions.online && (
                  <button type="button" onClick={() => setFailedRevision(null)}>
                    {text.retry}
                  </button>
                )}
              </div>
            )}
            {held && (
              <PostVerificationLine
                entry={held}
                language={language}
                checkRef={check}
                statusId={description}
                check={() => void actions.check(post.id)}
              />
            )}
          </>
        )}
      </div>
      {!versions && (
        <div className="own-post-dialog__footer">
          <button
            ref={cancel}
            type="button"
            aria-disabled={(form.busy && !versions) || undefined}
            onClick={dismiss}
          >
            {unavailable ? text.close : text.cancel}
          </button>
          {allowDelete && (
            <button
              className="own-post-danger"
              ref={confirm}
              type="button"
              aria-disabled={
                Boolean(form.busy || held || checkingCount) || undefined
              }
              aria-describedby={held || checkingCount ? description : undefined}
              onClick={remove}
            >
              {form.busy ? text.deleting : text.remove}
            </button>
          )}
        </div>
      )}
    </WindowDialog>,
    document.body,
  );
}
