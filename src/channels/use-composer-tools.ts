import {
  type ClipboardEvent,
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { hasComposerImagePaste, targetPlatform } from "../build-platform.ts";
import type { FormattingBarContext } from "../mattermost/account-formatting-bar.ts";
import type { RecentEmoji } from "../mattermost/account-recent-emoji.ts";
import { composerTextHistory } from "../mattermost/composer-text-history.ts";
import type { ComposerEmojiHistoryAccount } from "./composer-emoji-history.ts";
import {
  type ComposerFormat,
  type ComposerSelection,
  formatComposerSelection,
} from "./composer-format.ts";
import {
  ComposerFormattingPreferences,
  formattingIsSaving,
  formattingNeedsRead,
  unknownFormatting,
} from "./composer-formatting-preferences.ts";
import { composerPasteText } from "./composer-text-paste.ts";
import { readClipboardPaste } from "./read-clipboard-paste.ts";

const noFormattingSubscription = () => () => {};

function readSelection(field: HTMLTextAreaElement): ComposerSelection {
  return [field.selectionStart, field.selectionEnd, field.selectionDirection];
}

export type EmojiInsertion = { text: string; reference: RecentEmoji };

export function useComposerFormatting(formattingKey: FormattingBarContext) {
  const preferences = useContext(ComposerFormattingPreferences);
  const snapshot = useSyncExternalStore(
    preferences?.subscribe ?? noFormattingSubscription,
    () => preferences?.snapshot(formattingKey) ?? unknownFormatting,
  );
  const hidden = formattingIsSaving(snapshot.attempt)
    ? (snapshot.attempt.queued ?? snapshot.attempt.hidden)
    : snapshot.hidden;
  return { preferences, snapshot, hidden };
}

// A formatting command can leave the selection inside the inserted markup.
// The edit ends where the unchanged suffix starts, after any closing marks.
function editEnd(previous: string, next: string) {
  let end = next.length;
  let before = previous.length;
  while (end > 0 && before > 0 && next[end - 1] === previous[before - 1]) {
    end--;
    before--;
  }
  return end;
}

export function useComposerTools({
  attach,
  unreadable,
  field,
  draft,
  message,
  change,
  onEdit,
  emojiAccount,
  formattingKey,
  online,
  disabled,
  readyFiles,
  historyAccount,
  linkLabel,
  submit,
}: {
  attach: (images: File[], signal?: AbortSignal) => void | Promise<void>;
  unreadable: () => void;
  field: RefObject<HTMLTextAreaElement | null>;
  draft?: { pendingInput: () => AbortSignal; refresh: () => Promise<void> };
  message: string;
  change: (message: string, expected?: string, recalled?: boolean) => boolean;
  onEdit: (message: string, editEnd: number) => void;
  emojiAccount: ComposerEmojiHistoryAccount;
  formattingKey: FormattingBarContext;
  online: boolean;
  disabled: boolean;
  readyFiles: boolean;
  historyAccount?: AbortSignal;
  linkLabel: string;
  submit: () => void;
}) {
  const { preferences, snapshot, hidden } =
    useComposerFormatting(formattingKey);
  const [source] = useState(() => Symbol());
  const formattingStatusId = useId();
  const formattingButton = useRef<HTMLButtonElement>(null);
  const formattingRow = useCallback((row: HTMLFieldSetElement | null) => {
    if (!row) return;
    return () => {
      if (row.contains(document.activeElement))
        formattingButton.current?.focus({ preventScroll: true });
    };
  }, []);
  const checking = snapshot.attempt?.kind === "checking";
  const formattingBusy = formattingIsSaving(snapshot.attempt) || checking;
  const formattingBlocked =
    snapshot.hidden === null ||
    checking ||
    formattingNeedsRead(snapshot.attempt);
  const plainPaste = useRef(false);
  const [clipboardReads, setClipboardReads] = useState(0);
  const pasteLifetime = useRef(new AbortController());
  useLayoutEffect(() => {
    const lifetime = new AbortController();
    pasteLifetime.current = lifetime;
    return () => lifetime.abort();
  }, []);
  const pasteHandlers = useRef({ attach, unreadable });
  useLayoutEffect(() => {
    pasteHandlers.current = { attach, unreadable };
  }, [attach, unreadable]);
  const history = useRef<{ rows: readonly string[]; index: number } | null>(
    null,
  );
  const [preview, setPreview] = useState(false);
  const closePreview = useCallback(() => setPreview(false), []);
  const [emoji, setEmoji] = useState<{
    anchor: HTMLButtonElement;
    keyboard: boolean;
    account: ComposerEmojiHistoryAccount;
    input: HTMLTextAreaElement;
    source: { text: string; range: ComposerSelection };
  } | null>(null);
  const previewRef = useRef<HTMLElement>(null);
  const selection = useRef<{ text: string; range: ComposerSelection } | null>(
    null,
  );
  const focus = useRef<"field" | "preview" | HTMLButtonElement | null>(null);
  const canPreview = Boolean(message.trim()) || readyFiles;
  const availableEmoji =
    !disabled && emoji?.account === emojiAccount ? emoji : null;
  if (emoji && !availableEmoji) setEmoji(null);
  if (!canPreview && preview) setPreview(false);

  function remember() {
    const input = field.current;
    if (input)
      selection.current = { text: input.value, range: readSelection(input) };
  }
  function focusField() {
    const input = field.current;
    if (!input || input.hidden || !input.isConnected) return;
    input.focus({ preventScroll: true });
    restoreSelection(input);
  }
  function restoreSelection(input: HTMLTextAreaElement) {
    if (selection.current?.text === input.value)
      input.setSelectionRange(...selection.current.range);
  }
  useLayoutEffect(() => {
    if (focus.current === "preview")
      previewRef.current?.focus({ preventScroll: true });
    else if (focus.current === "field") focusField();
    else if (focus.current?.isConnected) {
      focus.current.focus({ preventScroll: true });
      const input = field.current;
      if (input?.isConnected) restoreSelection(input);
    }
    focus.current = null;
  });
  function toggleFormatting(button: HTMLButtonElement) {
    if (disabled || preview || formattingBlocked) return;
    remember();
    button.focus({ preventScroll: true });
    void preferences?.toggle(formattingKey, source, online);
  }
  function verifyFormatting(button: HTMLButtonElement) {
    if (disabled || !formattingNeedsRead(snapshot.attempt)) return;
    const input = field.current;
    const shownPreview = previewRef.current;
    button.focus({ preventScroll: true });
    void preferences?.verify(formattingKey, source, online, () => {
      if (document.activeElement !== button || !button.isConnected) return;
      if (shownPreview?.isConnected) {
        shownPreview.focus({ preventScroll: true });
      } else if (
        input?.isConnected &&
        field.current === input &&
        !input.hidden
      ) {
        input.focus({ preventScroll: true });
      }
    });
  }
  function togglePreview() {
    if (!preview && (disabled || !canPreview)) return;
    if (!preview) remember();
    focus.current = preview ? "field" : "preview";
    setPreview(!preview);
  }
  function apply(
    next: { text: string; selection: ComposerSelection },
    recalled = false,
  ) {
    history.current = null;
    selection.current = { text: next.text, range: next.selection };
    if (next.text === message) focusField();
    else {
      focus.current = "field";
      if (change(next.text, undefined, recalled))
        onEdit(next.text, editEnd(message, next.text));
    }
  }
  function format(action: ComposerFormat) {
    const input = field.current;
    if (disabled || preview || !input) return;
    apply(
      formatComposerSelection(
        action,
        input.value,
        readSelection(input),
        linkLabel,
      ),
    );
  }
  function openEmoji(anchor: HTMLButtonElement, keyboard: boolean) {
    const input = field.current;
    if (
      disabled ||
      preview ||
      !input?.isConnected ||
      input.hidden ||
      input.disabled ||
      input.readOnly
    )
      return;
    const source = { text: input.value, range: readSelection(input) };
    selection.current = source;
    setEmoji({ anchor, keyboard, account: emojiAccount, input, source });
  }
  function closeEmoji(choice?: EmojiInsertion) {
    if (!availableEmoji) return false;
    setEmoji(null);
    if (!choice) {
      focus.current = availableEmoji.anchor;
      return false;
    }
    focus.current = "field";
    const input = field.current;
    const { source: saved } = availableEmoji;
    if (
      input !== availableEmoji.input ||
      !input.isConnected ||
      input.hidden ||
      input.disabled ||
      input.readOnly ||
      !input.getClientRects().length ||
      saved.text !== input.value ||
      saved.text !== message
    )
      return false;
    const [start, end] = saved.range;
    const insert =
      (start && !/\s/u.test(saved.text[start - 1]) ? " " : "") +
      choice.text +
      " ";
    const updated = saved.text.slice(0, start) + insert + saved.text.slice(end);
    const changed = updated !== saved.text;
    if (changed && !change(updated, saved.text)) return false;
    const caret = start + insert.length;
    if (changed) onEdit(updated, caret);
    selection.current = { text: updated, range: [caret, caret, "none"] };
    return changed;
  }
  function beginPasteRead(input: HTMLTextAreaElement) {
    const receiver = input.closest<HTMLElement>("form, .draft-wrap") ?? input;
    const read = new AbortController();
    const signals = [read.signal, pasteLifetime.current.signal];
    if (draft) signals.push(draft.pendingInput());
    const signal = AbortSignal.any(signals);
    receiver.addEventListener(
      "focusout",
      (event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node) || !receiver.contains(next)) read.abort();
      },
      { signal },
    );
    setClipboardReads((count) => count + 1);
    signal.addEventListener(
      "abort",
      () => setClipboardReads((count) => count - 1),
      { once: true },
    );
    const current = () =>
      !signal.aborted &&
      field.current === input &&
      receiver.contains(document.activeElement) &&
      !input.disabled &&
      !input.readOnly;
    return { read, signal, current };
  }
  function paste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (disabled || preview || plainPaste.current || event.defaultPrevented)
      return;
    const input = event.currentTarget;
    if (input.readOnly || input.disabled) return;
    if (
      targetPlatform === "linux" &&
      event.nativeEvent.isTrusted &&
      (event.clipboardData.types.length === 0 ||
        (!event.clipboardData.getData("text/plain") &&
          !Array.from(event.clipboardData.files).some((file) =>
            file.type.startsWith("image/"),
          )))
    ) {
      if (event.clipboardData.types.includes("text/html")) {
        const table = composerPasteText(
          event.clipboardData,
          input.value,
          input.selectionStart,
          input.selectionEnd,
        );
        if (table !== undefined) {
          if (document.execCommand("insertText", false, table))
            event.preventDefault();
          return;
        }
      }
      // WebKitGTK exposes image clipboard items during the user's paste command.
      // Its textarea event can be empty even when the clipboard also contains text.
      event.preventDefault();
      const original = input.value;
      const [start, end] = readSelection(input);
      const { read, signal, current } = beginPasteRead(input);
      void readClipboardPaste()
        .then(
          async (data) => {
            if (!current()) return;
            if (draft) {
              // Join any focus refresh or queued write before delivering to the saved draft.
              try {
                await draft.refresh();
              } catch {
                // The editor already displays the storage error.
                return;
              }
              if (!current()) return;
            }
            if (data.images) {
              await pasteHandlers.current.attach(data.images, signal);
            } else if (
              document.activeElement === input &&
              input.value === original &&
              input.selectionStart === start &&
              input.selectionEnd === end
            ) {
              const value =
                composerPasteText(data, original, start, end) ??
                data.getData("text/plain");
              if (value) document.execCommand("insertText", false, value);
            }
          },
          () => {
            if (current()) pasteHandlers.current.unreadable();
          },
        )
        .finally(() => read.abort());
      return;
    }
    if (
      hasComposerImagePaste &&
      !event.clipboardData.getData("text/plain").trim()
    ) {
      const images = Array.from(event.clipboardData.files).filter((file) =>
        file.type.startsWith("image/"),
      );
      if (images.length) {
        event.preventDefault();
        const { read, signal } = beginPasteRead(input);
        void (async () => {
          try {
            await attach(images, signal);
          } catch {
            unreadable();
          } finally {
            read.abort();
          }
        })();
        return;
      }
    }
    const insert = composerPasteText(
      event.clipboardData,
      input.value,
      input.selectionStart,
      input.selectionEnd,
    );
    if (
      insert !== undefined &&
      document.execCommand("insertText", false, insert)
    )
      event.preventDefault();
  }
  function keyDown(event: KeyboardEvent) {
    if (
      emoji ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229
    )
      return;
    const modifier = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    plainPaste.current =
      modifier && event.shiftKey && (key === "v" || event.code === "KeyV");
    const input = field.current;
    if (
      input &&
      input === event.target &&
      !disabled &&
      !preview &&
      !input.readOnly &&
      modifier &&
      !event.altKey &&
      !event.shiftKey
    ) {
      if (
        (key === "k" || event.code === "KeyK") &&
        input.selectionStart !== input.selectionEnd
      ) {
        event.preventDefault();
        event.stopPropagation();
        format("link");
        return;
      }
      if (historyAccount && (key === "arrowup" || key === "arrowdown")) {
        const previous = history.current;

        const browsing =
          previous &&
          input.value !== "" &&
          previous.rows[previous.index] === input.value;
        const rows = browsing
          ? previous.rows
          : composerTextHistory(historyAccount);
        if (rows?.length && (input.value === "" || browsing)) {
          const index = Math.max(
            0,
            Math.min(
              rows.length,
              (browsing ? previous.index : rows.length) +
                (key === "arrowup" ? -1 : 1),
            ),
          );
          const text = rows[index] ?? "";
          event.preventDefault();
          event.stopPropagation();
          apply({ text, selection: [text.length, text.length, "none"] }, true);
          history.current = { rows, index };
          return;
        }
      }
    }
    if (
      key === "p" &&
      ((event.metaKey && event.shiftKey) || (event.ctrlKey && event.altKey))
    ) {
      event.preventDefault();
      togglePreview();
    } else if (preview && key === "escape") {
      event.preventDefault();
      event.stopPropagation();
      togglePreview();
    } else if (preview && modifier && key === "enter") {
      event.preventDefault();
      if (!disabled && !event.repeat) submit();
    } else if (
      event.target === field.current &&
      !disabled &&
      modifier &&
      !event.altKey &&
      !event.shiftKey &&
      (key === "b" || key === "i")
    ) {
      event.preventDefault();
      format(key === "b" ? "bold" : "italic");
    }
  }
  return {
    readingPaste: clipboardReads > 0,
    paste,
    endPlainPaste: () => {
      plainPaste.current = false;
    },
    resetHistory: () => {
      history.current = null;
    },
    formatting: hidden === false && !preview,
    formattingUnknown: snapshot.hidden === null,
    formattingAttempt: snapshot.attempt,
    formattingStatusId,
    formattingButton,
    formattingRow,
    formattingResult:
      snapshot.announcement?.source === source ? snapshot.announcement : null,
    formattingAnnouncement: snapshot.attempt?.source === source,
    formattingBusy,
    formattingBlocked,
    verifyFormatting,
    preview,
    previewRef,
    canPreview,
    emoji: availableEmoji,
    toggleFormatting,
    togglePreview,
    closePreview,
    format,
    openEmoji,
    closeEmoji,
    keyDown,
  };
}
