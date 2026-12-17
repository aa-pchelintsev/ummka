import { useId, useLayoutEffect, useRef, useState } from "react";
import { StableActionLabel } from "../controls/StableActionLabel.tsx";
import { DialogCloseButton, WindowDialog } from "../controls/WindowDialog.tsx";
import { WindowSelect } from "../controls/WindowSelect.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import {
  type ChannelAddressIssue,
  channelAddressIssue,
  suggestChannelAddress,
} from "./channel-address.ts";
import { openChannelManagementWrite } from "./channel-management-write.ts";
import { createTeamChannelCopy } from "./create-team-channel-copy.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import type { WorkspaceRead } from "./workspace-data.ts";
import "./create-team-channel.css";

type Props = {
  account: Pick<WorkspaceConnection, "createTeamChannel">;
  teamId: string;
  language: EntryLanguage;
  online: boolean;
  createPublic: boolean;
  createPrivate: boolean;
  state: WorkspaceRead<TeamSidebar>;
  refresh: () => void;
  choose: (id: string) => void;
  dismiss: (reason: "cancel" | "revoked" | "directory") => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
};
type Kind = "O" | "P";
type Phase = "editing" | "sending" | "checking" | "known" | "unknown";
type Issue = ChannelAddressIssue | "short" | "taken";

export function CreateTeamChannelDialog({
  account,
  teamId,
  language,
  online,
  createPublic,
  createPrivate,
  state,
  refresh,
  choose,
  dismiss,
  sessionIssue,
}: Props) {
  const text = createTeamChannelCopy[language];
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const addressInput = useRef<HTMLInputElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const operation = useRef<ReturnType<typeof openChannelManagementWrite>>(null);
  const submitted = useRef<Kind | null>(null);
  const latest = useRef(state);
  const [title, setTitle] = useState("");
  const [customAddress, setAddress] = useState<string | null>(null);
  const [selected, setSelected] = useState<Kind>(createPublic ? "O" : "P");
  const [header, setHeader] = useState("");
  const [purpose, setPurpose] = useState("");
  const [phase, setPhase] = useState<Phase>("editing");
  const [issue, setIssue] = useState<Issue | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const kind = selected;
  const address = customAddress ?? suggestChannelAddress(title);
  const addressError = issue && issue !== "short" ? text[issue] : undefined;
  const busy = phase === "sending" || phase === "checking";
  const frozen = phase !== "editing";
  const singleType = createPublic !== createPrivate;
  const permitted = kind === "O" ? createPublic : createPrivate;

  useLayoutEffect(() => {
    const request = openChannelManagementWrite(account, teamId);
    operation.current = request;
    const modal = dialog.current;
    modal?.showModal();
    titleInput.current?.focus({ preventScroll: true });
    return () => {
      request.close();
      operation.current = null;
      modal?.close();
    };
  }, [account, teamId]);
  useLayoutEffect(() => {
    if (permitted) return;
    operation.current?.close();
    dismiss("revoked");
  }, [permitted, dismiss]);
  useLayoutEffect(() => {
    latest.current = state;
    if (phase !== "checking" || !permitted) return;
    const result = operation.current?.finishRead(state);
    if (result?.kind === "ready") choose(result.channel.id);
    else if (result?.kind === "unauthorized" || result?.kind === "session")
      sessionIssue(result.kind);
    else if (result) setPhase("known");
  }, [state, phase, permitted, choose, sessionIssue]);
  useLayoutEffect(() => {
    const input =
      issue === "short"
        ? titleInput.current
        : issue
          ? addressInput.current
          : null;
    if (input) {
      input.focus({ preventScroll: true });
      input.scrollIntoView({ block: "nearest" });
    } else if (phase === "unknown" || phase === "known") {
      submit.current?.focus({ preventScroll: true });
    }
  }, [issue, phase]);

  function readMembership() {
    if (!operation.current?.beginRead(latest.current)) return;
    setPhase("checking");
    refresh();
  }
  function close() {
    operation.current?.close();
    dismiss("cancel");
  }
  async function create() {
    if (phase === "unknown") {
      operation.current?.close();
      refresh();
      dismiss("directory");
      return;
    }
    if (!online || busy || !permitted) return;
    if (phase === "known") {
      readMembership();
      return;
    }
    if (title.trim().length < 2) {
      setIssue("short");
      return;
    }
    const problem = channelAddressIssue(address);
    if (problem) {
      setIssue(problem);
      return;
    }
    if (issue === "taken" || submitted.current) return;
    submitted.current = kind;
    setIssue(null);
    setRefusal(null);
    setPhase("sending");
    const result = await operation.current?.submit(
      {
        displayName: title.trim(),
        name: address,
        type: kind,
        header: header.trim(),
        purpose: purpose.trim(),
      },
      online,
      permitted,
    );
    switch (result?.kind) {
      case "applied":
        readMembership();
        break;
      case "unauthorized":
      case "session":
        sessionIssue(result.kind);
        break;
      case "unconfirmed":
        setPhase("unknown");
        break;
      case "refused":
        submitted.current = null;
        if (
          result.refusal.code ===
            "store.sql_channel.save_channel.exists.app_error" ||
          result.refusal.code === "store.sql_channel.update.exists.app_error"
        )
          setIssue("taken");
        else setRefusal(result.refusal.message ?? "");
        setPhase("editing");
        break;
    }
  }
  const status =
    phase === "sending"
      ? text.sending
      : phase === "checking"
        ? text.checking
        : phase === "unknown"
          ? text.unknown
          : !online
            ? phase === "known"
              ? text.createdOffline
              : text.offline
            : phase === "known"
              ? text.failed
              : refusal === null
                ? ""
                : text.refused(refusal);
  const blocked = busy || (!online && phase !== "unknown");
  return (
    <WindowDialog
      presentation="screen"
      ref={dialog}
      className="directory-join-dialog create-channel-dialog"
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header>
        <h2 id={id}>{text.create}</h2>
        <DialogCloseButton
          className="directory-join-close"
          label={text.close}
          onClick={close}
        />
      </header>
      <form
        noValidate
        aria-busy={busy || undefined}
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <div className="create-channel-fields">
          <div>
            <label>
              {text.title}
              <input
                ref={titleInput}
                value={title}
                required
                maxLength={64}
                readOnly={frozen}
                aria-invalid={issue === "short" || undefined}
                aria-describedby={
                  issue === "short" ? `${id}-name-error` : undefined
                }
                onChange={(event) => {
                  const next = event.target.value;
                  setTitle(next);
                  if (
                    !addressError ||
                    (customAddress === null &&
                      suggestChannelAddress(next) !== address)
                  )
                    setIssue(null);
                }}
              />
            </label>
            {issue === "short" && (
              <p className="create-channel-error" id={`${id}-name-error`}>
                {text.short}
              </p>
            )}
          </div>
          <div>
            <label>
              {text.address}
              <input
                ref={addressInput}
                value={address}
                required
                maxLength={64}
                readOnly={frozen}
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={Boolean(addressError) || undefined}
                aria-describedby={
                  addressError ? `${id}-hint ${id}-address-error` : `${id}-hint`
                }
                onChange={(event) => {
                  setAddress(event.target.value);
                  setIssue(null);
                }}
              />
            </label>
            <p className="create-channel-hint" id={`${id}-hint`}>
              {!address && title ? text.empty : text.hint}
            </p>
            {addressError && (
              <p className="create-channel-error" id={`${id}-address-error`}>
                {addressError}
              </p>
            )}
          </div>
          <WindowSelect<Kind>
            label={text.access}
            value={kind}
            options={[
              ...(createPublic
                ? [{ value: "O" as const, label: text.public }]
                : []),
              ...(createPrivate
                ? [{ value: "P" as const, label: text.private }]
                : []),
            ]}
            disabled={frozen}
            disabledReason={
              singleType
                ? kind === "P"
                  ? text.privateOnly
                  : text.publicOnly
                : undefined
            }
            onChange={setSelected}
          />
          <label>
            {text.header}
            <input
              value={header}
              maxLength={1024}
              readOnly={frozen}
              onChange={(event) => setHeader(event.target.value)}
            />
          </label>
          <label>
            {text.purpose}
            <textarea
              value={purpose}
              maxLength={250}
              readOnly={frozen}
              onChange={(event) => setPurpose(event.target.value)}
            />
          </label>
        </div>
        <footer>
          <p
            role="status"
            className="create-channel-status"
            data-problem={
              (phase === "known" && online) ||
              phase === "unknown" ||
              refusal !== null ||
              undefined
            }
          >
            {status}
          </p>
          <button type="button" onClick={close}>
            {text.cancel}
          </button>
          <button
            ref={submit}
            aria-disabled={blocked}
            aria-busy={busy || undefined}
            type="submit"
          >
            <StableActionLabel labels={[text.create, text.open, text.back]}>
              {phase === "unknown"
                ? text.back
                : phase === "known" || phase === "checking"
                  ? text.open
                  : text.create}
            </StableActionLabel>
          </button>
        </footer>
      </form>
    </WindowDialog>
  );
}
