import { useId, useLayoutEffect, useRef, useState } from "react";
import type { WorkspaceConnection } from "../channels/use-workspace-read.ts";
import { workspaceFailure } from "../channels/workspace-data.ts";
import {
  PromptDialog,
  useDialogViewport,
  useModalDialog,
  WindowDialog,
} from "../controls/WindowDialog.tsx";
import type { OwnProfileEditReceipt } from "../mattermost/account-profile-observations.ts";
import { mutationFailure } from "../mattermost/mutation-error.ts";
import type { EntryLanguage } from "./language.ts";
import { OwnProfileHeading } from "./OwnProfileHeading.tsx";
import { ownProfileCopy } from "./own-profile-copy.ts";
import {
  type ConfirmedOwnProfile,
  changedProfileFields,
  mayEditProfileField,
  type OwnProfile,
  type ProfileField,
  type ProfilePatch,
  type ProfileValues,
  profileFields,
  profileRefusal,
} from "./own-profile-edit.ts";
import { providerNames } from "./sign-in-provider-names.ts";

type Attempt = { patch: ProfilePatch; before: ProfileValues };
type Phase = "edit" | "saving" | "unknown" | "checking";
type Conflict = {
  reason?: "administrator" | "provider";
  current: string | null;
};
type Connection = Pick<
  WorkspaceConnection,
  "readOwnProfileEditability" | "patchOwnProfileFields"
>;
const editableOptions = {
  firstName: { name: "first_name", autocomplete: "given-name" },
  lastName: { name: "last_name", autocomplete: "family-name" },
  nickname: { name: "nickname", autocomplete: "nickname" },
  position: { name: "position", autocomplete: "organization-title" },
};

export function OwnProfileEditor({
  account,
  profile,
  known,
  language,
  online,
  readStatus,
  retry,
  sessionIssue,
  publish,
  beginSave,
  saved,
  close,
}: {
  account: Connection;
  profile: OwnProfile | null;
  known: Pick<OwnProfile, "values" | "username">;
  language: EntryLanguage;
  online: boolean;
  readStatus: "loading" | "failed" | "ready";
  retry: () => void;
  sessionIssue: (problem: "session" | "unauthorized") => void;
  publish: (profile: OwnProfile) => void;
  beginSave: () => OwnProfileEditReceipt;
  saved: (
    profile: ConfirmedOwnProfile,
    patch: ProfilePatch,
    receipt: OwnProfileEditReceipt,
  ) => void;
  close: () => void;
}) {
  const copy = ownProfileCopy[language];
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const owner = useRef<AbortController | null>(null);
  const activeField = useRef<HTMLInputElement | null>(null);
  const selection = useRef<
    | [number | null, number | null, "forward" | "backward" | "none" | null]
    | null
  >(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  useDialogViewport(dialog);
  const writing = useRef(false);
  const attempt = useRef<Attempt | null>(null);
  const [draft, setDraft] = useState<ProfilePatch>({});
  const [phase, setPhase] = useState<Phase>("edit");
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [conflicts, setConflicts] = useState<
    Partial<Record<ProfileField, Conflict>>
  >({});
  const [focusField, setFocusField] = useState<ProfileField | null>(null);
  const busy = phase === "saving" || phase === "checking";
  const patch = changedProfileFields(profile, draft);
  const dirty = profileFields.some(
    (field) =>
      draft[field] !== undefined &&
      draft[field] !== (known.values[field] ?? ""),
  );
  const disabled =
    !online || busy || (phase === "edit" && !Object.keys(patch).length);
  const username = known.username;
  const allLocked = profileFields.every(
    (field) => profile?.editability[field] === "administrator",
  );
  const namesLocked =
    profile?.editability.firstName === "provider" &&
    profile.editability.lastName === "provider";
  const provider = profile?.authService;
  const providerLabel =
    provider && Object.hasOwn(providerNames, provider)
      ? providerNames[provider as keyof typeof providerNames]
      : null;
  const groupNote = allLocked
    ? copy.allLocked
    : namesLocked
      ? providerLabel
        ? copy.namedProvider(providerLabel)
        : copy.providerNames
      : "";

  useLayoutEffect(() => {
    const controller = new AbortController();
    owner.current = controller;
    const node = dialog.current;
    node?.showModal();
    node
      ?.querySelector<HTMLInputElement>('input[name="first_name"]')
      ?.focus({ preventScroll: true });
    return () => {
      owner.current = null;
      controller.abort();
      node?.close();
    };
  }, []);
  useLayoutEffect(() => {
    if (confirm) return;
    const previous = selection.current;
    if (!previous) return;
    selection.current = null;
    const input = activeField.current;
    if (!input) {
      saveButton.current?.focus({ preventScroll: true });
      return;
    }
    input.focus({ preventScroll: true });
    if (previous[0] !== null && previous[1] !== null)
      input.setSelectionRange(
        previous[0],
        previous[1],
        previous[2] ?? undefined,
      );
    input.scrollIntoView({ block: "nearest" });
  }, [confirm]);
  useLayoutEffect(() => {
    if (!focusField) return;
    const input = dialog.current?.querySelector<HTMLInputElement>(
      `#${CSS.escape(`${id}-${focusField}`)}`,
    );
    input?.focus({ preventScroll: true });
    input?.scrollIntoView({ block: "nearest" });
    setFocusField(null);
  }, [focusField, id]);

  function exit() {
    owner.current?.abort();
    close();
  }
  function dismiss() {
    if (confirm) {
      setConfirm(false);
      return;
    }
    if (writing.current || !dirty) {
      exit();
      return;
    }
    const input = activeField.current;
    selection.current = [
      input?.selectionStart ?? null,
      input?.selectionEnd ?? null,
      input?.selectionDirection ?? null,
    ];
    setConfirm(true);
  }

  function failedRead(cause: unknown, signal: AbortSignal) {
    if (signal.aborted) return;
    const issue = workspaceFailure(cause, "network");
    if (issue === "session" || issue === "unauthorized") sessionIssue(issue);
  }
  async function inspect(
    started: Attempt,
    signal: AbortSignal,
    receipt: OwnProfileEditReceipt,
  ) {
    try {
      const current = await account.readOwnProfileEditability(signal);
      if (signal.aborted) return;
      const sent = profileFields.filter(
        (field) => started.patch[field] !== undefined,
      );
      if (sent.some((field) => current.values[field] === null)) {
        setPhase("unknown");
        setError(copy.checkFailed);
        return;
      }
      if (
        sent.every((field) => current.values[field] === started.patch[field])
      ) {
        saved(current, started.patch, receipt);
        return;
      }
      const unchanged = sent.every(
        (field) => current.values[field] === started.before[field],
      );
      publish(current);
      attempt.current = null;
      setPhase("edit");
      if (unchanged) {
        setStatus(copy.previous);
        return;
      }
      const different = sent.filter(
        (field) => current.values[field] !== started.patch[field],
      );
      setConflicts(
        Object.fromEntries(
          different.map((field) => [field, { current: current.values[field] }]),
        ),
      );
      setFocusField(different[0] ?? null);
    } catch (cause) {
      if (signal.aborted) return;
      failedRead(cause, signal);
      setError(copy.checkFailed);
      setPhase("unknown");
    }
  }
  async function rejected(
    cause: unknown,
    started: Attempt,
    signal: AbortSignal,
  ) {
    const result = await mutationFailure(cause).catch((error: unknown) => {
      failedRead(error, signal);
      return { kind: "unconfirmed" } as const;
    });
    if (signal.aborted) return;
    if (result.kind === "unauthorized") {
      sessionIssue("unauthorized");
      return;
    }
    if (result.kind === "unconfirmed") {
      setError(copy.unknown);
      setPhase("unknown");
      return;
    }
    attempt.current = null;
    const reason = profileRefusal(result.refusal);
    const fields = profileFields.filter(
      (field) => started.patch[field] !== undefined,
    );
    const field = fields.length === 1 ? fields[0] : undefined;
    if (reason !== "refusal" && field) {
      let value: string | null = null;
      try {
        const current = await account.readOwnProfileEditability(signal);
        if (signal.aborted) return;
        value = current.values[field];
        publish(current);
      } catch (error) {
        failedRead(error, signal);
      }
      if (signal.aborted) return;
      setConflicts({ [field]: { reason, current: value } });
      setFocusField(field);
    } else {
      setError(
        reason === "provider"
          ? copy.providerUnknown
          : reason === "administrator"
            ? copy.adminUnknown
            : copy.refusal,
      );
    }
    setPhase("edit");
  }
  async function submit() {
    const signal = owner.current?.signal;
    if (!signal || signal.aborted || disabled || writing.current) return;
    const checking = phase === "unknown";
    if (!checking && profile)
      attempt.current = { patch, before: profile.values };
    const started = attempt.current;
    if (!started) return;
    const receipt = beginSave();
    writing.current = true;
    setError("");
    setStatus("");
    setConflicts({});
    setPhase(checking ? "checking" : "saving");
    saveButton.current?.focus({ preventScroll: true });
    try {
      if (checking) {
        await inspect(started, signal, receipt);
        return;
      }
      const confirmed = await account.patchOwnProfileFields(
        started.patch,
        signal,
      );
      if (!signal.aborted) saved(confirmed, started.patch, receipt);
    } catch (cause) {
      if (!signal.aborted) await rejected(cause, started, signal);
    } finally {
      receipt.stop();
      writing.current = false;
    }
  }

  function fieldContent(field: ProfileField) {
    const fieldId = `${id}-${field}`;
    const value = draft[field] ?? known.values[field] ?? "";
    const decision = profile?.editability[field];
    const name = field === "firstName" || field === "lastName";
    const hint =
      !allLocked &&
      !(namesLocked && name) &&
      (decision === "provider"
        ? copy.provider
        : decision === "administrator"
          ? field === "lastName"
            ? copy.lastLocked
            : copy.administrator
          : field === "firstName" &&
              known.values.firstName === "" &&
              profile?.editability.lastName === "administrator"
            ? copy.firstOnce
            : field === "nickname" &&
                username &&
                (value.startsWith("@") ||
                  value.toLowerCase() === username.toLowerCase())
              ? copy.handle(username)
              : null);
    const conflict = conflicts[field];
    const problem =
      conflict &&
      [
        conflict.reason && copy[conflict.reason],
        conflict.current !== null && copy.current(conflict.current),
      ]
        .filter(Boolean)
        .join(". ");
    const describedBy = [
      (allLocked || (name && namesLocked)) && `${id}-names-note`,
      hint && `${fieldId}-hint`,
      problem && `${fieldId}-error`,
    ]
      .filter(Boolean)
      .join(" ");
    const readOnly = phase !== "edit" || !mayEditProfileField(profile, field);
    return (
      <div className="own-profile-field" key={field}>
        <label htmlFor={fieldId}>
          {copy[field]}
          <input
            id={fieldId}
            name={editableOptions[field].name}
            autoComplete={editableOptions[field].autocomplete}
            readOnly={readOnly}
            aria-readonly={readOnly || undefined}
            aria-invalid={Boolean(problem) || undefined}
            aria-describedby={describedBy || undefined}
            value={value}
            onFocus={(event) => {
              activeField.current = event.currentTarget;
            }}
            onChange={(event) => {
              const next = event.target.value;
              setDraft((current) => ({ ...current, [field]: next }));
              setError("");
              setStatus("");
              setConflicts((current) => ({ ...current, [field]: undefined }));
            }}
          />
        </label>
        {hint && (
          <p id={`${fieldId}-hint`} className="create-channel-hint">
            {hint}
          </p>
        )}
        {problem && (
          <p id={`${fieldId}-error`} className="create-channel-error">
            {problem}
          </p>
        )}
      </div>
    );
  }

  const notice =
    phase === "saving"
      ? copy.saving
      : phase === "checking"
        ? copy.checking
        : !online
          ? copy.offline
          : readStatus === "loading"
            ? copy.loading
            : status;
  return (
    <>
      <WindowDialog
        aria-hidden={confirm || undefined}
        inert={confirm || undefined}
        presentation="screen"
        ref={dialog}
        className="window-form own-profile-dialog modal-layout"
        aria-labelledby={id}
        onCancel={(event) => {
          event.preventDefault();
          // The profile card can remain open behind this dialog in a separate portal.
          event.stopPropagation();
          dismiss();
        }}
      >
        <OwnProfileHeading
          id={id}
          title={copy.edit}
          detail={username ? <small dir="ltr">@{username}</small> : undefined}
          back={dismiss}
          dismiss={dismiss}
          backLabel={copy.back}
          closeLabel={copy.close}
        />
        <form
          noValidate
          className="modal-form"
          aria-busy={busy || undefined}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="modal-scroll create-channel-fields own-profile-fields">
            <fieldset className="own-profile-names">
              <legend>{copy.names}</legend>
              <div className="own-profile-names-grid">
                {fieldContent("firstName")}
                {fieldContent("lastName")}
                {groupNote && (
                  <p className="create-channel-hint" id={`${id}-names-note`}>
                    {groupNote}
                  </p>
                )}
              </div>
            </fieldset>
            {fieldContent("nickname")}
            {fieldContent("position")}
          </div>
          <footer className="own-profile-footer">
            <p className="create-channel-status" role="status">
              {notice}
            </p>
            {error && (
              <p className="create-channel-error" role="alert">
                {error}
              </p>
            )}
            {online && readStatus === "failed" && phase === "edit" && (
              <p className="create-channel-error" role="status">
                {copy.failedLoad}{" "}
                <button type="button" onClick={retry}>
                  {copy.retry}
                </button>
              </p>
            )}
            <div className="own-profile-actions">
              <button className="form-action" type="button" onClick={dismiss}>
                {copy.cancel}
              </button>
              <button
                type="submit"
                className="form-action"
                data-tone="primary"
                ref={saveButton}
                aria-disabled={disabled || undefined}
              >
                {phase === "unknown" || phase === "checking"
                  ? copy.check
                  : copy.save}
              </button>
            </div>
          </footer>
        </form>
      </WindowDialog>
      {confirm && (
        <DiscardProfileChanges
          language={language}
          keep={() => setConfirm(false)}
          discard={exit}
        />
      )}
    </>
  );
}

function DiscardProfileChanges({
  language,
  keep,
  discard,
}: {
  language: EntryLanguage;
  keep: () => void;
  discard: () => void;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const safe = useRef<HTMLButtonElement>(null);
  useModalDialog(dialog, safe, { preventScroll: true });
  const copy = ownProfileCopy[language];
  return (
    <PromptDialog
      ref={dialog}
      presentation="alert"
      className="window-form own-profile-discard"
      aria-labelledby={title}
      heading={<h2 id={title}>{copy.discard}</h2>}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        keep();
      }}
      cancel={
        <button className="form-action" type="button" ref={safe} onClick={keep}>
          {copy.keep}
        </button>
      }
      action={
        <button
          type="button"
          className="form-action"
          data-tone="danger"
          onClick={discard}
        >
          {copy.drop}
        </button>
      }
    />
  );
}
