import { useId, useRef } from "react";
import { useModalDialog, WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { closeConversationCopy } from "./close-conversation-copy.ts";
import { SidebarActionIcon } from "./SidebarActionMenu.tsx";
import type { CloseConversationControl } from "./use-close-conversations.ts";
import "./archive-channel-dialog.css";
import "./create-team-channel.css";
import "./close-conversation.css";

export function CloseConversationItem({
  action,
  use,
}: {
  action: CloseConversationControl;
  use: () => void;
}) {
  return (
    <button
      type="button"
      className="collection-channel-action"
      data-sidebar-menu-option="close-conversation"
      data-destructive
      aria-busy={action.pending || undefined}
      aria-disabled={action.pending || undefined}
      onClick={() => {
        if (!action.pending) use();
      }}
    >
      <SidebarActionIcon name="logout" />
      {action.label}
    </button>
  );
}

export function CloseConversationPrompt({
  language,
  unread,
  dismiss,
  cancel,
  submit,
}: {
  language: EntryLanguage;
  unread: boolean;
  dismiss: () => void;
  cancel: () => void;
  submit: () => void;
}) {
  const text = closeConversationCopy[language];
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  useModalDialog(dialog, cancelButton, { preventScroll: true });
  function finish(run: () => void) {
    dialog.current?.close();
    run();
  }
  return (
    <WindowDialog
      presentation="alert"
      ref={dialog}
      className="window-form create-channel-dialog archive-channel-dialog close-conversation-confirmation"
      aria-labelledby={id}
      aria-describedby={`${id}-detail`}
      onCancel={(event) => {
        event.preventDefault();
        finish(cancel);
      }}
    >
      <header>
        <button
          className="window-form-close"
          type="button"
          aria-label={text.back}
          onClick={() => finish(cancel)}
        >
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M5 12h14m-8-6-6 6 6 6" />
          </svg>
        </button>
        <h2 id={id}>{text.title}</h2>
        <button
          className="window-form-close"
          type="button"
          aria-label={text.dismiss}
          onClick={() => finish(dismiss)}
        >
          <svg
            viewBox="0 0 16 16"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            aria-hidden="true"
          >
            <path d="m3 3 10 10M13 3 3 13" />
          </svg>
        </button>
      </header>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          finish(submit);
        }}
      >
        <p className="archive-channel-note" id={`${id}-detail`}>
          {unread ? text.unread : text.note}
        </p>
        <footer>
          <button
            ref={cancelButton}
            type="button"
            onClick={() => finish(cancel)}
          >
            {text.cancel}
          </button>
          <button className="form-action" data-tone="danger" type="submit">
            {text.confirm}
          </button>
        </footer>
      </form>
    </WindowDialog>
  );
}
