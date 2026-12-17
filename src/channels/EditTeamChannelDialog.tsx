import { useId, useLayoutEffect, useRef, useState } from "react";
import { StableActionLabel } from "../controls/StableActionLabel.tsx";
import { DialogCloseButton, WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import {
  type ChannelAddressIssue,
  channelAddressIssue,
} from "./channel-address.ts";
import {
  type ChannelProperties,
  changedChannelProperties,
  openChannelPropertyEdit,
  type PropertyField,
  propertyFields,
} from "./channel-property-edit.ts";
import { createTeamChannelCopy } from "./create-team-channel-copy.ts";
import { editTeamChannelCopy } from "./edit-team-channel-copy.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import type { WorkspaceRead } from "./workspace-data.ts";
import "./create-team-channel.css";

type Channel = TeamSidebar["data"]["channels"][number];
type Phase = "editing" | "sending" | "checking" | "verify" | "conflict";
type Issue = ChannelAddressIssue | "short" | "taken";

export function EditTeamChannelDialog({
  account,
  teamId,
  channel,
  state,
  language,
  online,
  refresh,
  dismiss,
  sessionIssue,
}: {
  account: Pick<WorkspaceConnection, "patchTeamChannel">;
  teamId: string;
  channel: Channel;
  state: WorkspaceRead<TeamSidebar>;
  language: EntryLanguage;
  online: boolean;
  refresh: () => void;
  dismiss: (reason: "closed" | "unavailable") => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const text = editTeamChannelCopy[language];
  const labels = createTeamChannelCopy[language];
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const addressInput = useRef<HTMLInputElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const operation = useRef<ReturnType<typeof openChannelPropertyEdit>>(null);
  const latest = useRef(state);
  const kind = channel.kind;
  const [initial] = useState<ChannelProperties>(channel);
  const [draft, setDraft] = useState(initial);
  const [phase, setPhase] = useState<Phase>("editing");
  const [status, setStatus] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [issue, setIssue] = useState<Issue | null>(null);
  const [conflict, setConflict] = useState<{
    current: ChannelProperties;
    different: PropertyField[];
  } | null>(null);

  useLayoutEffect(() => {
    const request = openChannelPropertyEdit(account, teamId, {
      id: channel.id,
      kind,
    });
    operation.current = request;
    const modal = dialog.current;
    modal?.showModal();
    titleInput.current?.focus({ preventScroll: true });
    return () => {
      request.close();
      operation.current = null;
      modal?.close();
    };
  }, [account, teamId, channel.id, kind]);
  useLayoutEffect(() => {
    latest.current = state;
    if (phase !== "checking") return;
    const result = operation.current?.finishRead(state);
    switch (result?.kind) {
      case "saved":
        dismiss("closed");
        break;
      case "unavailable":
        dismiss("unavailable");
        break;
      case "readFailed":
        setStatus(result.confirmed ? text.refreshFailed : text.verifyFailed);
        setPhase("verify");
        break;
      case "conflict":
        setConflict(result);
        setStatus(text.conflict);
        setPhase("conflict");
        break;
    }
  }, [state, phase, dismiss, text]);
  useLayoutEffect(() => {
    if (issue) {
      const input =
        issue === "short" ? titleInput.current : addressInput.current;
      input?.focus({ preventScroll: true });
      input?.scrollIntoView({ block: "nearest" });
    } else if (phase === "verify" || phase === "conflict") {
      submit.current?.focus({ preventScroll: true });
    }
  }, [issue, phase]);

  const addressLocked = initial.name === "town-square";
  const busy = phase === "sending" || phase === "checking";
  const frozen = busy || phase === "verify";
  const fieldLabels = {
    displayName: labels.title,
    name: labels.address,
    header: labels.header,
    purpose: labels.purpose,
  };

  function close() {
    operation.current?.close();
    dismiss("closed");
  }
  function read() {
    if (!operation.current?.beginRead(latest.current)) return;
    setPhase("checking");
    refresh();
  }
  function update(field: PropertyField, value: string) {
    setDraft((draft) => ({ ...draft, [field]: value }));
    if (field === "name" || (field === "displayName" && issue === "short"))
      setIssue(null);
  }
  async function save() {
    if (!online || busy) return;
    if (phase === "verify") {
      read();
      return;
    }
    const changes = changedChannelProperties(initial, draft, conflict?.current);
    if (!Object.keys(changes).length) {
      close();
      return;
    }
    if (changes.displayName !== undefined && changes.displayName.length < 2) {
      setIssue("short");
      return;
    }
    if (changes.name !== undefined) {
      if (issue === "taken") return;
      const problem = channelAddressIssue(changes.name);
      if (problem) {
        setIssue(problem);
        return;
      }
    }
    setIssue(null);
    setConflict(null);
    setStatus("");
    setPhase("sending");
    const result = await operation.current?.save(changes);
    switch (result?.kind) {
      case "applied":
        setConfirmed(true);
        read();
        break;
      case "unconfirmed":
        setConfirmed(false);
        setStatus(text.unknown);
        setPhase("verify");
        break;
      case "refused":
        if (
          result.refusal.code ===
          "store.sql_channel.save_channel.exists.app_error"
        )
          setIssue("taken");
        else setStatus(text.refused(result.refusal.message ?? ""));
        setPhase("editing");
        break;
      case "unauthorized":
      case "session":
        sessionIssue(result.kind);
        break;
    }
  }
  return (
    <WindowDialog
      presentation="screen"
      className="directory-join-dialog create-channel-dialog"
      ref={dialog}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header>
        <h2 id={id}>{text.edit}</h2>
        <DialogCloseButton
          className="directory-join-close"
          label={labels.close}
          onClick={close}
        />
      </header>
      <form
        noValidate
        aria-busy={busy || undefined}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="create-channel-fields">
          {propertyFields.map((field) => {
            const fieldError =
              issue &&
              (field === "displayName"
                ? issue === "short"
                : field === "name" && issue !== "short");
            const hint = conflict?.different.includes(field)
              ? text.current(conflict.current[field])
              : field === "name"
                ? addressLocked
                  ? text.fixedAddress
                  : labels.hint
                : null;
            const hintId = `${id}-${field}-hint`;
            const issueId = `${id}-${field}-error`;
            const props = {
              id: `${id}-${field}`,
              value: draft[field],
              onChange: (event: { target: { value: string } }) =>
                update(field, event.target.value),
              readOnly: frozen || (field === "name" && addressLocked),
              "aria-invalid": fieldError || undefined,
              "aria-describedby":
                [hint && hintId, fieldError && issueId]
                  .filter(Boolean)
                  .join(" ") || undefined,
            };
            return (
              <div key={field}>
                <label htmlFor={props.id}>
                  {fieldLabels[field]}
                  {field === "purpose" ? (
                    <textarea {...props} maxLength={250} />
                  ) : (
                    <input
                      {...props}
                      ref={
                        field === "name"
                          ? addressInput
                          : field === "displayName"
                            ? titleInput
                            : undefined
                      }
                      required={field !== "header"}
                      maxLength={field === "header" ? 1024 : 64}
                      autoCapitalize={field === "name" ? "none" : undefined}
                      autoComplete={field === "name" ? "off" : undefined}
                      spellCheck={field === "name" ? false : undefined}
                    />
                  )}
                </label>
                {hint && (
                  <p className="create-channel-hint" id={hintId}>
                    {hint}
                  </p>
                )}
                {fieldError && (
                  <p className="create-channel-error" id={issueId}>
                    {labels[issue]}
                  </p>
                )}
              </div>
            );
          })}
        </div>
        <footer>
          <p
            role="status"
            className="create-channel-status"
            data-problem={(Boolean(status) && !busy && online) || undefined}
          >
            {phase === "sending"
              ? text.sending
              : phase === "checking"
                ? text.checking
                : !online
                  ? text.offline
                  : status}
          </p>
          <button type="button" onClick={close}>
            <StableActionLabel labels={[labels.close, labels.cancel]}>
              {phase === "conflict" ? labels.close : labels.cancel}
            </StableActionLabel>
          </button>
          <button
            ref={submit}
            aria-disabled={busy || !online}
            aria-busy={busy || undefined}
            type="submit"
          >
            <StableActionLabel
              labels={[text.save, text.again, text.verify, text.refresh]}
            >
              {phase === "verify" || phase === "checking"
                ? confirmed
                  ? text.refresh
                  : text.verify
                : phase === "conflict"
                  ? text.again
                  : text.save}
            </StableActionLabel>
          </button>
        </footer>
      </form>
    </WindowDialog>
  );
}
