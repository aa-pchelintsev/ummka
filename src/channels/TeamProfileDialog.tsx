import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isMobile } from "../build-platform.ts";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { StableActionLabel } from "../controls/StableActionLabel.tsx";
import {
  DialogCloseButton,
  useDialogViewport,
  useModalDialog,
  WindowDialog,
} from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import {
  invalidateTeamInvitation,
  isClosingTeamAccess,
  type TeamAccessVerification,
  type TeamIconVerification,
  type TeamInviteVerification,
} from "../entry/team-settings-verifications.ts";
import type { VerifiedTeamIcon } from "../mattermost/joined-teams.ts";
import type { TeamProfilePatch } from "../mattermost/team-profile.ts";
import { revealInForm } from "./reveal-in-form.ts";
import { SidebarActionIcon } from "./SidebarActionMenu.tsx";
import {
  type TeamAccessAccount,
  TeamAccessSettings,
} from "./TeamAccessSettings.tsx";
import {
  TeamIconEditor,
  type TeamIconEditorAccount,
} from "./TeamIconEditor.tsx";
import {
  TeamInviteRotation,
  type TeamInviteRotationAccount,
} from "./TeamInviteRotation.tsx";
import { TeamSettingsConfirmation } from "./TeamSettingsConfirmation.tsx";
import { teamProfileDialogCopy } from "./team-profile-dialog-copy.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";
import "./create-team-channel.css";
import "./team-profile-dialog.css";
import "./workspace-settings.css";

type Account = Pick<
  WorkspaceConnection,
  "readTeamProfile" | "patchTeamProfile"
>;
type Profile = NonNullable<Awaited<ReturnType<Account["readTeamProfile"]>>>;
type Field = keyof Profile;
type Section = "info" | "access";
const sections = ["info", "access"] as const;
type Editor = { initial: Profile; draft: Profile; conflict?: TeamProfilePatch };
type Pending =
  | { kind: "verify"; patch: TeamProfilePatch }
  | { kind: "refresh"; resumeEditing?: true };

function sameDescription(left: string, right: string) {
  // A textarea exposes line breaks as LF even if Mattermost stores CRLF or CR.
  return left.replace(/\r\n?/g, "\n") === right.replace(/\r\n?/g, "\n");
}

export function TeamProfileDialog({
  account,
  teamId,
  menuName,
  allowed,
  compact = isMobile,
  online,
  language,
  icon,
  inviteRotation,
  access,
  opener,
  refresh,
  close,
  sessionIssue,
}: {
  account: Account;
  teamId: string;
  menuName: string;
  allowed: boolean;
  compact?: boolean;
  online: boolean;
  language: EntryLanguage;
  icon?: {
    account: TeamIconEditorAccount;
    name: string;
    version?: number;
    revision?: number;
    verifications: Map<string, TeamIconVerification>;
  };
  inviteRotation?: {
    account: TeamInviteRotationAccount;
    verifications: Map<string, TeamInviteVerification>;
    invalidatedLinks: Map<string, Set<string>>;
  };
  access?: {
    account: TeamAccessAccount;
    verifications: Map<string, TeamAccessVerification>;
    invalidatedLinks: Map<string, Set<string>>;
  };
  opener: HTMLButtonElement;
  refresh: (
    signal: AbortSignal,
    verifiedIcon?: VerifiedTeamIcon,
  ) => Promise<boolean>;
  close: () => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const text = teamProfileDialogCopy[language];
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const nav = useRef<HTMLElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const accessFields = useRef<HTMLDivElement>(null);
  const accessDirty = useRef(false);
  const previousCompact = useRef(compact);
  const navigationFocused = useRef(false);
  const discardNavigationOrigin = useRef<Element | null>(null);
  const focusAfterNavigation = useRef<"navigation" | "edit" | null>(null);
  const returning = useRef<Section>("info");
  const [selected, select] = useState<Section | null>(() =>
    compact
      ? null
      : access?.verifications.has(teamId) ||
          inviteRotation?.verifications.has(teamId)
        ? "access"
        : "info",
  );
  const [discard, setDiscard] = useState<Section[]>();
  const titleInput = useRef<HTMLInputElement>(null);
  const descriptionInput = useRef<HTMLTextAreaElement>(null);
  const fields = useRef<HTMLDivElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const pointerAction = useRef<HTMLButtonElement | null>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [working, setWorking] = useState<
    "reading" | "saving" | "checking" | null
  >(null);
  const previousWork = useRef(working);
  const [pending, setPending] = useState<Pending>();
  const [message, setMessage] = useState("");
  const [issue, setIssue] = useState<{ field: Field }>();
  const [unavailable, setUnavailable] = useState(false);
  const [iconWorking, setIconWorking] = useState(false);
  const [rotationWorking, setRotationWorking] = useState(false);
  const [accessWorking, setAccessWorking] = useState(false);
  const [linkRevision, setLinkRevision] = useState(0);
  const invitation = useRef<string>(undefined);
  const [accessClosure, setAccessClosure] = useState(() =>
    isClosingTeamAccess(access?.verifications.get(teamId)),
  );
  const teamActionWorking = iconWorking || rotationWorking || accessWorking;
  const locked = !allowed || unavailable;
  const hasAccess = !locked && Boolean(access || inviteRotation);
  const active = hasAccess ? (selected ?? (compact ? null : "info")) : "info";
  const profileWriting = working === "saving" || working === "checking";
  const canDismiss = !teamActionWorking && !profileWriting;
  const profileDirty = Boolean(
    editor &&
      (editor.initial.displayName !== editor.draft.displayName ||
        !sameDescription(editor.initial.description, editor.draft.description)),
  );
  const profileBlocked = locked || !online || working !== null;
  const blocked = profileBlocked || teamActionWorking;
  const status = locked
    ? text.unavailable
    : working
      ? ""
      : !online
        ? text.offline
        : message;

  useModalDialog(dialog, heading, { preventScroll: true });
  useDialogViewport(dialog);
  useLayoutEffect(() => {
    if (!compact && selected === null) select("info");
  }, [compact, selected]);
  useLayoutEffect(() => {
    const resized = previousCompact.current !== compact;
    previousCompact.current = compact;
    const destination = focusAfterNavigation.current;
    if (!destination && !(resized && navigationFocused.current)) return;
    focusAfterNavigation.current = null;
    const editor =
      destination === "edit"
        ? active === "info"
          ? fields.current
          : accessFields.current
        : null;
    const edit = editor?.querySelector<HTMLElement>("input:not(:disabled)");
    const tab = nav.current?.querySelector<HTMLElement>(
      `[data-section="${active ?? returning.current}"]`,
    );
    const control = edit ?? tab;
    const scrollArea = edit ? editor : nav.current;
    if (scrollArea && control) {
      revealInForm(scrollArea, control);
      control.focus({ preventScroll: true });
    } else {
      (compact && active ? backButton.current : heading.current)?.focus({
        preventScroll: true,
      });
    }
  });
  const hasEditor = editor !== null;
  useLayoutEffect(() => {
    const name = titleInput.current;
    const body = fields.current;
    if (
      hasEditor &&
      active === "info" &&
      !isMobile &&
      name &&
      body &&
      heading.current?.ownerDocument.activeElement === heading.current
    ) {
      const field = name.getBoundingClientRect();
      const viewport = body.getBoundingClientRect();
      if (field.top >= viewport.top && field.bottom <= viewport.bottom)
        name.focus({ preventScroll: true });
    }
  }, [active, hasEditor]);
  useLayoutEffect(() => {
    if (pending) submitButton.current?.focus({ preventScroll: true });
  }, [pending]);
  useLayoutEffect(() => {
    if (!issue) return;
    const input =
      issue.field === "displayName"
        ? titleInput.current
        : descriptionInput.current;
    input?.focus({ preventScroll: true });
  }, [issue]);
  useLayoutEffect(() => {
    const finishedWork = previousWork.current !== null && working === null;
    previousWork.current = working;
    const body = fields.current;
    if (!body || working) return;
    const input =
      issue && !profileBlocked
        ? issue.field === "displayName"
          ? titleInput.current
          : descriptionInput.current
        : null;
    const hintId = input?.getAttribute("aria-describedby");
    const target = hintId
      ? body.ownerDocument.getElementById(hintId)
      : status
        ? feedback.current
        : null;
    const reveal = (resized: boolean, preserveFocus = true) => {
      const { activeElement, body: documentBody } = body.ownerDocument;
      const active =
        activeElement === documentBody ? pointerAction.current : activeElement;
      if (
        preserveFocus &&
        active !== input &&
        active instanceof HTMLElement &&
        body.contains(active)
      ) {
        const actionStatus =
          active instanceof HTMLButtonElement
            ? active
                .closest("section")
                ?.querySelector<HTMLElement>(':scope > [role="status"]')
            : null;
        if (
          actionStatus ||
          active.matches("input:not([readonly]), textarea:not([readonly])")
        ) {
          if (resized) revealInForm(body, actionStatus ?? active, active);
          return;
        }
      }
      if (target) revealInForm(body, target, input ?? target);
    };
    reveal(false, !finishedWork);
    let bodyHeight = body.clientHeight;
    let bodyWidth = body.clientWidth;
    let targetHeight = target?.clientHeight;
    const resize = new ResizeObserver(() => {
      const height = body.clientHeight;
      const width = body.clientWidth;
      const feedbackHeight = target?.clientHeight;
      const resized = height !== bodyHeight || width !== bodyWidth;
      if (!resized && feedbackHeight === targetHeight) return;
      bodyHeight = height;
      bodyWidth = width;
      targetHeight = feedbackHeight;
      reveal(resized);
    });
    resize.observe(body);
    if (target) resize.observe(target);
    return () => resize.disconnect();
  }, [issue, profileBlocked, status, working]);

  function clearPointerAction() {
    pointerAction.current = null;
  }

  function finish() {
    dialog.current?.close();
    close();
    if (opener.isConnected) opener.focus({ preventScroll: true });
  }

  function dismiss() {
    if (!canDismiss || discard) return;
    const changed = sections.filter((section) =>
      section === "info" ? profileDirty : hasAccess && accessDirty.current,
    );
    if (changed.length) {
      discardNavigationOrigin.current = navigationFocused.current
        ? (dialog.current?.ownerDocument.activeElement ?? null)
        : null;
      setDiscard(changed);
      return;
    }
    request.current?.abort();
    finish();
  }

  function navigate(
    section: Section | null,
    focus: "navigation" | "edit" = "navigation",
  ) {
    if (focus === "navigation" && section === active) return;
    if (section) returning.current = section;
    focusAfterNavigation.current = focus;
    select(section);
  }

  function back() {
    if (!canDismiss) return;
    if (compact && hasAccess && active) {
      returning.current = active;
      navigate(null);
    } else dismiss();
  }

  function dismissDiscard() {
    const origin = discardNavigationOrigin.current;
    if (
      origin &&
      (!origin.isConnected || origin.getAttribute("aria-selected") === "false")
    )
      focusAfterNavigation.current ??= "navigation";
    discardNavigationOrigin.current = null;
    setDiscard(undefined);
  }

  function keepEditing() {
    if (discard?.length === 1) navigate(discard[0], "edit");
    dismissDiscard();
  }

  function saved() {
    setPending(undefined);
    setMessage(text.saved);
  }

  async function run(
    stage: NonNullable<typeof working>,
    task: (signal: AbortSignal) => Promise<void>,
  ) {
    if (!online || locked || request.current) return;
    const active = new AbortController();
    request.current = active;
    setWorking(stage);
    try {
      await task(active.signal);
    } catch (error) {
      if (active.signal.aborted) return;
      const failure = workspaceFailure(error, "network");
      if (failure === "unauthorized" || failure === "session")
        sessionIssue(failure);
      else if (failure === "forbidden") setUnavailable(true);
      else setMessage(text.failed);
    } finally {
      if (request.current === active) request.current = null;
      if (!active.signal.aborted) setWorking(null);
    }
  }

  async function readProfile(signal: AbortSignal) {
    const current = await account
      .readTeamProfile(teamId, signal)
      .catch((error: unknown) => {
        if (
          signal.aborted ||
          workspaceFailure(error, "network") !== "forbidden"
        )
          throw error;
        return null;
      });
    signal.throwIfAborted();
    if (!current) {
      setEditor(null);
      setPending(undefined);
      setIssue(undefined);
      setUnavailable(true);
    }
    return current;
  }

  function read() {
    return run("reading", async (signal) => {
      const current = await readProfile(signal);
      if (!current) return;
      setEditor({ initial: current, draft: current });
      setMessage("");
    });
  }

  const start = useEffectEvent(read);
  useEffect(() => {
    void start();
    return () => {
      const active = request.current;
      request.current = null;
      active?.abort();
    };
  }, []);

  async function refreshMenu(signal: AbortSignal) {
    try {
      const refreshed = await refresh(signal);
      signal.throwIfAborted();
      return refreshed;
    } catch (error) {
      const failure = workspaceFailure(error, "network");
      if (signal.aborted || failure === "session" || failure === "unauthorized")
        throw error;
      return false;
    }
  }

  async function publish(signal: AbortSignal, profile: Profile) {
    setEditor({ initial: profile, draft: profile });
    setPending({ kind: "refresh" });
    setMessage(text.refreshFailed);
    if (await refreshMenu(signal)) saved();
  }

  function resumeEditing() {
    setPending(undefined);
    setMessage(text.different);
  }

  function verify(check: Pending) {
    return run("checking", async (signal) => {
      if (check.kind === "refresh") {
        if (!(await refreshMenu(signal))) return;
        if (check.resumeEditing) resumeEditing();
        else saved();
        return;
      }
      const current = await readProfile(signal);
      if (!current) return;
      const conflict: TeamProfilePatch = {};
      const remaining: TeamProfilePatch = {};
      for (const field of ["displayName", "description"] as const) {
        const value = check.patch[field];
        if (value === undefined) continue;
        const matches =
          field === "description"
            ? sameDescription(value, current.description)
            : value === current.displayName;
        if (!matches) {
          conflict[field] = current[field];
          remaining[field] = value;
        }
      }
      if (!Object.keys(remaining).length) return publish(signal, current);
      setEditor({
        initial: current,
        draft: { ...current, ...remaining },
        conflict,
      });
      if (current.displayName !== menuName) {
        setPending({ kind: "refresh", resumeEditing: true });
        setMessage(text.checkRefreshFailed);
        if (!(await refreshMenu(signal))) return;
      }
      resumeEditing();
    });
  }

  function save(current: Editor) {
    const { displayName: typedName, description } = current.draft;
    const displayName =
      typedName === current.initial.displayName ? typedName : typedName.trim();
    const nameChanged = displayName !== current.initial.displayName;
    const descriptionChanged = !sameDescription(
      description,
      current.initial.description,
    );
    if (nameChanged && (!displayName || [...displayName].length > 64)) {
      setIssue({ field: "displayName" });
      return;
    }
    if (
      descriptionChanged &&
      new TextEncoder().encode(description).length > 255
    ) {
      setIssue({ field: "description" });
      return;
    }
    const patch: TeamProfilePatch = {
      ...(nameChanged && { displayName }),
      ...(descriptionChanged && { description }),
    };
    if (!Object.keys(patch).length) {
      setEditor({ ...current, draft: current.initial });
      return;
    }
    return run("saving", async (signal) => {
      const result = await account.patchTeamProfile(teamId, patch, signal);
      signal.throwIfAborted();
      if (result.kind === "applied") await publish(signal, result.profile);
      else if (result.kind === "unconfirmed") {
        setPending({ kind: "verify", patch });
        setEditor({
          initial: current.initial,
          draft: { displayName, description },
        });
        setMessage(text.unconfirmed);
      } else if (result.kind === "unauthorized") sessionIssue("unauthorized");
      else if (result.refusal.status === 403) setUnavailable(true);
      else setMessage(text.refused);
    });
  }

  function change(field: Field, value: string) {
    if (!editor) return;
    if (issue?.field === field) setIssue(undefined);
    setMessage("");
    setEditor({ ...editor, draft: { ...editor.draft, [field]: value } });
  }

  function submit() {
    if (blocked || (!pending && editor && !profileDirty)) return;
    if (pending) void verify(pending);
    else if (editor) void save(editor);
    else void read();
  }

  const frozen =
    locked || !online || working !== null || Boolean(pending) || !editor;
  const saveDisabled = blocked || Boolean(editor && !pending && !profileDirty);
  const action = working
    ? text[working]
    : pending?.kind === "refresh"
      ? text.refresh
      : pending
        ? text.check
        : editor
          ? text.save
          : text.retry;
  const hint = (field: Field) =>
    issue?.field === field
      ? field === "displayName"
        ? text.nameInvalid
        : text.descriptionInvalid
      : editor?.conflict?.[field] === undefined
        ? null
        : text.current(editor.conflict[field]);
  const nameHint = hint("displayName");
  const descriptionHint = hint("description");
  const invitationEditor =
    !locked && inviteRotation ? (
      <TeamInviteRotation
        key={linkRevision}
        {...inviteRotation}
        teamId={teamId}
        language={language}
        online={online}
        blocked={profileWriting || iconWorking || accessWorking}
        accessClosure={accessClosure}
        scrollArea={accessFields}
        dialogHeading={heading}
        onObservedLink={(link) => {
          invitation.current = link;
        }}
        onWorking={setRotationWorking}
        sessionIssue={sessionIssue}
      />
    ) : null;
  const panelHeading = (section: Section) =>
    hasAccess && !compact ? (
      <h3 className="team-profile-panel-heading">{text[section]}</h3>
    ) : null;
  const panelProps = (section: Section) => ({
    id: `${id}-${section}-panel`,
    role: hasAccess && !compact ? ("tabpanel" as const) : undefined,
    "aria-labelledby":
      hasAccess && !compact ? `${id}-${section}-tab` : undefined,
    "aria-hidden": active !== section || undefined,
    "data-active": active === section || undefined,
    inert: active !== section || undefined,
    className: "team-profile-panel",
  });
  return (
    <WindowDialog
      ref={dialog}
      presentation="screen"
      className="directory-join-dialog create-channel-dialog team-profile-dialog window-dialog--navigation-insets"
      data-team-icon={icon ? "true" : undefined}
      aria-labelledby={id}
      onKeyDownCapture={(event) => {
        if (event.target instanceof HTMLButtonElement)
          guardButtonActivation(event);
      }}
      onFocusCapture={(event) => {
        navigationFocused.current =
          backButton.current?.contains(event.target) === true ||
          nav.current?.contains(event.target) === true;
      }}
      onBackdropDismiss={back}
      onCancel={(event) => {
        event.preventDefault();
        back();
      }}
    >
      <header>
        {compact && hasAccess && active && (
          <button
            ref={backButton}
            className="directory-join-close team-profile-back"
            type="button"
            aria-label={text.back}
            disabled={!canDismiss}
            onClick={back}
          >
            <SidebarActionIcon name="back" />
          </button>
        )}
        <h2 ref={heading} id={id} tabIndex={-1}>
          {compact && hasAccess && active ? text[active] : text.title}
        </h2>
        <DialogCloseButton
          className="directory-join-close"
          label={text.close}
          disabled={!canDismiss}
          onClick={dismiss}
        />
      </header>
      <div
        className="team-profile-layout"
        data-compact={compact || undefined}
        data-sections={hasAccess || undefined}
      >
        {hasAccess && (!compact || !active) && (
          <nav
            ref={nav}
            className="settings-navigation"
            aria-label={text.title}
            {...(!compact
              ? { role: "tablist", "aria-orientation": "vertical" as const }
              : {})}
          >
            {sections.map((section, index) => (
              <button
                key={section}
                id={`${id}-${section}-tab`}
                data-section={section}
                className="settings-tab"
                type="button"
                disabled={!canDismiss}
                aria-label={text[section]}
                aria-describedby={
                  compact ? `${id}-${section}-summary` : undefined
                }
                tabIndex={compact || active === section ? 0 : -1}
                {...(!compact
                  ? {
                      role: "tab",
                      "aria-controls": `${id}-${section}-panel`,
                      "aria-selected": active === section,
                    }
                  : {})}
                onClick={() => navigate(section)}
                onKeyDown={(event) => {
                  if (compact) return;
                  const to = {
                    ArrowDown: 1 - index,
                    ArrowUp: 1 - index,
                    Home: 0,
                    End: 1,
                  }[event.key];
                  if (to === undefined) return;
                  event.preventDefault();
                  navigate(sections[to]);
                }}
              >
                <SidebarActionIcon
                  name={section === "info" ? "info" : "group"}
                />
                <span>
                  {text[section]}
                  {compact && (
                    <small id={`${id}-${section}-summary`}>
                      {section === "info"
                        ? text.infoSummary
                        : text.accessSummary}
                    </small>
                  )}
                </span>
              </button>
            ))}
          </nav>
        )}
        <div className="team-profile-panels" hidden={!active}>
          <form
            {...panelProps("info")}
            noValidate
            onFocusCapture={clearPointerAction}
            onPointerDownCapture={clearPointerAction}
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <div ref={fields} className="create-channel-fields">
              <div className="team-profile-fields">
                {panelHeading("info")}
                <div>
                  <label>
                    {text.name}
                    <input
                      ref={titleInput}
                      value={editor?.draft.displayName ?? ""}
                      readOnly={frozen || rotationWorking || accessWorking}
                      aria-invalid={issue?.field === "displayName" || undefined}
                      aria-describedby={
                        nameHint ? `${id}-name-hint` : undefined
                      }
                      onChange={(event) =>
                        change("displayName", event.target.value)
                      }
                      onKeyDown={(event) => {
                        if (
                          event.key === "Enter" &&
                          !event.nativeEvent.isComposing
                        )
                          guardButtonActivation(event);
                      }}
                    />
                  </label>
                  {nameHint && (
                    <span
                      id={`${id}-name-hint`}
                      className="create-channel-hint"
                    >
                      {nameHint}
                    </span>
                  )}
                </div>
                <div>
                  <label>
                    {text.description}
                    <textarea
                      ref={descriptionInput}
                      value={editor?.draft.description ?? ""}
                      readOnly={frozen || rotationWorking || accessWorking}
                      aria-invalid={issue?.field === "description" || undefined}
                      aria-describedby={
                        descriptionHint ? `${id}-description-hint` : undefined
                      }
                      onChange={(event) =>
                        change("description", event.target.value)
                      }
                    />
                  </label>
                  {descriptionHint && (
                    <span
                      id={`${id}-description-hint`}
                      className="create-channel-hint"
                    >
                      {descriptionHint}
                    </span>
                  )}
                </div>
                {icon && (
                  <TeamIconEditor
                    {...icon}
                    teamId={teamId}
                    language={language}
                    online={online}
                    scrollArea={fields}
                    pointerAction={pointerAction}
                    blocked={frozen || rotationWorking || accessWorking}
                    refresh={refresh}
                    onWorking={setIconWorking}
                    sessionIssue={sessionIssue}
                  />
                )}
                <p
                  ref={feedback}
                  role="status"
                  className="create-channel-status"
                >
                  {status}
                </p>
              </div>
            </div>
            <footer>
              <button
                ref={submitButton}
                className="form-action"
                data-tone="primary"
                aria-disabled={saveDisabled}
                aria-busy={Boolean(working) || undefined}
                onKeyDown={(event) =>
                  guardButtonActivation(event, saveDisabled)
                }
                type="submit"
              >
                <StableActionLabel
                  labels={[
                    text.save,
                    text.check,
                    text.refresh,
                    text.retry,
                    text.reading,
                    text.saving,
                    text.checking,
                  ]}
                >
                  {action}
                </StableActionLabel>
              </button>
            </footer>
          </form>
          {hasAccess && (
            <section {...panelProps("access")}>
              {access ? (
                <TeamAccessSettings
                  {...access}
                  teamId={teamId}
                  language={language}
                  online={online}
                  blocked={profileWriting || iconWorking || rotationWorking}
                  closingBlocked={
                    inviteRotation?.verifications.has(teamId) === true
                  }
                  scrollArea={accessFields}
                  visible={active === "access"}
                  onDirty={(dirty) => {
                    accessDirty.current = dirty;
                  }}
                  onWorking={(working) => {
                    setAccessWorking(working);
                    setAccessClosure(
                      isClosingTeamAccess(access.verifications.get(teamId)),
                    );
                  }}
                  observedInvitation={() => invitation.current}
                  linkChanged={(verification, replacement) => {
                    for (const link of verification.previousInvitations) {
                      if (link !== replacement)
                        invalidateTeamInvitation(
                          access.invalidatedLinks,
                          teamId,
                          link,
                        );
                    }
                    setLinkRevision((revision) => revision + 1);
                  }}
                  sessionIssue={sessionIssue}
                >
                  {panelHeading("access")}
                  {invitationEditor}
                </TeamAccessSettings>
              ) : (
                <div ref={accessFields} className="create-channel-fields">
                  <div className="team-profile-fields">
                    {panelHeading("access")}
                    {invitationEditor}
                  </div>
                </div>
              )}
            </section>
          )}
        </div>
      </div>
      {discard && (
        <TeamSettingsConfirmation
          titleText={text.discardTitle}
          description={text.discardNote(
            discard.map((section) => text[section]),
          )}
          cancelLabel={text.keepEditing}
          confirmLabel={text.discard}
          close={keepEditing}
          onDismiss={dismissDiscard}
          confirm={finish}
        />
      )}
    </WindowDialog>
  );
}
