import { useId, useRef } from "react";
import { PromptDialog, useModalDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { sidebarCategoryCopy } from "./sidebar-category-copy.ts";

export const bulkReadCopy = {
  en: {
    team: "Mark all discussions as read",
    teamQuestion: "Mark all discussions as read?",
    teamScope: (team: string) =>
      `This will mark discussions in “${team}” and discussions in direct and group messages across all teams as read.`,
    confirm: "Mark as read",
    cancel: "Cancel",
    writing: "Marking as read…",
    checking: "Checking read status…",
    unknown: "Couldn’t confirm the read status.",
    check: "Check read status",
    partial: (confirmed: number, requested: number) =>
      `Confirmed ${confirmed} of ${requested} channels.`,
    forbidden: "You no longer have permission to change this read status.",
  },
  ru: {
    team: "Отметить все обсуждения прочитанными",
    teamQuestion: "Отметить все обсуждения прочитанными?",
    teamScope: (team: string) =>
      `Прочитанными станут обсуждения команды «${team}» и обсуждения в личных и групповых беседах во всех командах.`,
    confirm: "Отметить",
    cancel: "Отмена",
    writing: "Отмечаем прочитанными…",
    checking: "Проверяем отметку…",
    unknown: "Не удалось проверить отметку.",
    check: "Проверить отметку",
    partial: (confirmed: number, requested: number) =>
      `Подтверждена отметка для ${confirmed} из ${requested} каналов.`,
    forbidden: "У вас больше нет прав изменить эту отметку.",
  },
};

export function bulkReadStatus(
  phase: string | undefined,
  language: EntryLanguage,
) {
  const text = bulkReadCopy[language];
  switch (phase) {
    case "writing":
      return text.writing;
    case "checking":
      return text.checking;
    case "unknown":
      return text.unknown;
    case "forbidden":
      return text.forbidden;
    default:
      return "";
  }
}

export function BulkReadConfirmation({
  language,
  opener,
  title,
  description,
  cancel,
  confirm,
}: {
  language: EntryLanguage;
  opener: HTMLButtonElement;
  title: string;
  description: string;
  cancel: () => void;
  confirm: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  useModalDialog(dialog, cancelButton, { preventScroll: true });
  function finish(action: () => void) {
    dialog.current?.close();
    opener.focus({ preventScroll: true });
    action();
  }
  const text = bulkReadCopy[language];
  return (
    <PromptDialog
      ref={dialog}
      className="directory-join-dialog bulk-read-dialog"
      aria-labelledby={id}
      aria-describedby={id + "-scope"}
      onCancel={(event) => {
        event.preventDefault();
        finish(cancel);
      }}
      heading={<h2 id={id}>{title}</h2>}
      close={
        <button
          type="button"
          className="directory-join-close"
          aria-label={sidebarCategoryCopy[language].close}
          onClick={() => finish(cancel)}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      }
      cancel={
        <button type="button" ref={cancelButton} onClick={() => finish(cancel)}>
          {text.cancel}
        </button>
      }
      action={
        <button
          type="button"
          className="primary"
          onClick={() => finish(confirm)}
        >
          {text.confirm}
        </button>
      }
    >
      <div className="directory-join-body modal-scroll">
        <p id={id + "-scope"}>{description}</p>
      </div>
    </PromptDialog>
  );
}
