import { useId, useLayoutEffect, useRef, useState } from "react";
import { DialogCloseButton, WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { archiveTeamChannelCopy } from "./archive-team-channel-copy.ts";
import {
  type ArchiveAction,
  openChannelArchiveChange,
} from "./channel-archive-write.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import type { WorkspaceRead } from "./workspace-data.ts";
import "./create-team-channel.css";
import "./archive-channel-dialog.css";

type Room = TeamSidebar["data"]["channels"][number];
type Phase = "confirm" | "sending" | "checking" | "verify";

export function ArchiveTeamChannelDialog({
  account,
  teamId,
  channel,
  action,
  archiveVisible,
  language,
  online,
  allowed,
  state,
  refresh,
  dismiss,
  sessionIssue,
}: {
  account: Pick<WorkspaceConnection, "changeTeamChannelArchive">;
  teamId: string;
  channel: Room;
  action: ArchiveAction;
  archiveVisible: boolean | undefined;
  language: EntryLanguage;
  online: boolean;
  allowed: boolean;
  state: WorkspaceRead<TeamSidebar>;
  refresh: () => void;
  dismiss: (reason: "cancel" | "missing" | "changed") => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const text = archiveTeamChannelCopy[language];
  const words = text[action];
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const write = useRef<ReturnType<typeof openChannelArchiveChange>>(null);
  const latest = useRef(state);
  const [phase, setPhase] = useState<Phase>("confirm");
  const [issue, setIssue] = useState("");
  const kind = channel.kind;
  const currentMember = state.value?.data.channels.find(
    ({ id }) => id === channel.id,
  );
  const changedBeforeSubmit =
    phase === "confirm" &&
    state.status === "ready" &&
    currentMember &&
    currentMember.deleteAt > 0 === (action === "archive");

  useLayoutEffect(() => {
    const operation = openChannelArchiveChange(
      account,
      teamId,
      { id: channel.id, kind },
      action,
    );
    write.current = operation;
    const modal = dialog.current;
    modal?.showModal();
    cancel.current?.focus({ preventScroll: true });
    return () => {
      operation.close();
      write.current = null;
      modal?.close();
    };
  }, [account, teamId, channel.id, kind, action]);

  useLayoutEffect(() => {
    latest.current = state;
    const result =
      phase === "checking" ? write.current?.finishRead(state) : undefined;
    if (result === "changed" || result === "missing") dismiss(result);
    else if (
      (!allowed || changedBeforeSubmit) &&
      state.status !== "session" &&
      state.status !== "unauthorized"
    ) {
      write.current?.close();
      dismiss("cancel");
    } else if (result === "unchanged" || result === "failed") {
      setIssue(result === "unchanged" ? words.unchanged : text.failed);
      setPhase(result === "unchanged" ? "confirm" : "verify");
    }
  }, [state, phase, allowed, changedBeforeSubmit, dismiss, words, text]);
  useLayoutEffect(() => {
    if (issue && (phase === "verify" || phase === "confirm"))
      submit.current?.focus({ preventScroll: true });
  }, [phase, issue]);

  function close() {
    write.current?.close();
    dismiss("cancel");
  }
  function read() {
    if (!write.current?.beginRead(latest.current)) return;
    setPhase("checking");
    refresh();
  }

  const busy = phase === "sending" || phase === "checking";
  async function change() {
    if (!online || !allowed || busy || changedBeforeSubmit) return;
    if (phase === "verify") {
      read();
      return;
    }
    setIssue("");
    setPhase("sending");
    const receipt = await write.current?.submit();
    switch (receipt?.kind) {
      case "applied":
        read();
        break;
      case "refused":
        setIssue(words.refused(receipt.refusal.message ?? ""));
        setPhase("confirm");
        break;
      case "unconfirmed":
        setIssue(text.unknown);
        setPhase("verify");
        break;
      case "session":
      case "unauthorized":
        sessionIssue(receipt.kind);
        break;
    }
  }
  const detail =
    action === "restore"
      ? text.restored
      : archiveVisible === undefined
        ? text.archiveOnly
        : archiveVisible
          ? text.visible
          : text.hidden;
  const status =
    phase === "sending"
      ? words.sending
      : phase === "checking"
        ? text.checking
        : online
          ? issue
          : text.offline;

  return (
    <WindowDialog
      presentation="alert"
      className="window-form create-channel-dialog archive-channel-dialog"
      ref={dialog}
      aria-labelledby={id}
      aria-describedby={`${id}-note`}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header>
        <h2 id={id}>{words.title(channel.displayName || channel.name)}</h2>
        <DialogCloseButton
          className="window-form-close"
          label={text.close}
          onClick={close}
        />
      </header>
      <form
        aria-busy={busy || undefined}
        onSubmit={(event) => {
          event.preventDefault();
          void change();
        }}
      >
        <p className="archive-channel-note" id={`${id}-note`}>
          {detail}
        </p>
        <footer>
          <p
            className="create-channel-status"
            role="status"
            data-problem={(Boolean(issue) && !busy && online) || undefined}
          >
            {status}
          </p>
          <button ref={cancel} type="button" onClick={close}>
            {text.cancel}
          </button>
          <button
            ref={submit}
            className={action === "archive" ? "form-action" : undefined}
            data-tone={action === "archive" ? "danger" : undefined}
            type="submit"
            aria-disabled={busy || !online || !allowed}
            aria-busy={busy || undefined}
          >
            {phase === "verify" ? text.read : words.confirm}
          </button>
        </footer>
      </form>
    </WindowDialog>
  );
}
