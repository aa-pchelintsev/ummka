import { useId, useRef } from "react";
import { PromptDialog, useModalDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { sidebarCategoryCopy } from "./sidebar-category-copy.ts";
import type { SidebarActions } from "./use-sidebar-actions.ts";

export function LeaveChannelPrompt({
  language,
  privateChannel,
  pending,
  offline,
  cancel,
  confirm,
}: {
  language: EntryLanguage;
  privateChannel: boolean;
  pending?: ReturnType<SidebarActions["blocked"]>;
  offline: boolean;
  cancel: () => void;
  confirm: (close: () => void) => void;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const safe = useRef<HTMLButtonElement>(null);
  useModalDialog(dialog, safe, { preventScroll: true });
  const text = sidebarCategoryCopy[language];
  return (
    <PromptDialog
      ref={dialog}
      presentation="alert"
      className="window-form archive-channel-dialog"
      aria-labelledby={title}
      aria-describedby={title + "-detail"}
      heading={
        <h2 id={title}>
          {privateChannel ? text.privateLeaveTitle : text.leaveTitle}
        </h2>
      }
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
      cancel={
        <button type="button" ref={safe} onClick={cancel}>
          {text.cancel}
        </button>
      }
      action={
        <button
          type="button"
          className={pending ? undefined : "form-action"}
          data-tone={pending ? undefined : "danger"}
          disabled={offline || Boolean(pending && pending.phase !== "retry")}
          onClick={() => confirm(() => dialog.current?.close())}
        >
          {pending ? text.check : text.leave}
        </button>
      }
    >
      <p id={title + "-detail"} className="archive-channel-note">
        {privateChannel ? text.privateLeave : text.publicLeave}
      </p>
    </PromptDialog>
  );
}
