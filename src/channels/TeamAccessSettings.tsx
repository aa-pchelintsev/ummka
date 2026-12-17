import {
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { StableActionLabel } from "../controls/StableActionLabel.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import {
  isClosingTeamAccess,
  type TeamAccessVerification,
} from "../entry/team-settings-verifications.ts";
import type {
  TeamAccessSettings as StoredAccess,
  TeamAccessDraft,
} from "../mattermost/team-access.ts";
import { revealInForm } from "./reveal-in-form.ts";
import { teamAccessSettingsCopy } from "./team-access-settings-copy.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

export type TeamAccessAccount = Pick<
  WorkspaceConnection,
  "readTeamAccess" | "patchTeamAccess"
>;

type Editor = { original: StoredAccess; draft: TeamAccessDraft };

function sameAccess(left: TeamAccessDraft, right: TeamAccessDraft) {
  return (
    left.allowOpenInvite === right.allowOpenInvite &&
    left.allowedDomains === right.allowedDomains
  );
}

export function TeamAccessSettings({
  account,
  verifications,
  teamId,
  language,
  online,
  blocked,
  closingBlocked,
  scrollArea,
  children,
  visible,
  onDirty,
  onWorking,
  observedInvitation,
  linkChanged,
  sessionIssue,
}: {
  account: TeamAccessAccount;
  verifications: Map<string, TeamAccessVerification>;
  teamId: string;
  language: EntryLanguage;
  online: boolean;
  blocked: boolean;
  closingBlocked: boolean;
  scrollArea: RefObject<HTMLDivElement | null>;
  children: ReactNode;
  visible: boolean;
  onDirty: (dirty: boolean) => void;
  onWorking: (working: boolean) => void;
  observedInvitation: () => string | undefined;
  linkChanged: (
    verification: TeamAccessVerification,
    replacement?: string,
  ) => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const text = teamAccessSettingsCopy[language];
  const id = useId();
  const request = useRef<AbortController | null>(null);
  const revealResult = useRef(false);
  const primary = useRef<HTMLButtonElement>(null);
  const domainInput = useRef<HTMLInputElement>(null);
  const domainHint = useRef<HTMLElement>(null);
  const [editor, setEditor] = useState<Editor>();
  const [pending, setPending] = useState(() => verifications.get(teamId));
  const [working, setWorking] = useState<"reading" | "saving">();
  const [message, setMessage] = useState(() => (pending ? text.unknown : ""));
  const [unavailable, setUnavailable] = useState(false);
  const [domainIssue, setDomainIssue] = useState<
    "domainsInvalid" | "domainsNotAllowed"
  >();
  const feedback = useRef<HTMLParagraphElement>(null);
  const status = unavailable
    ? text.denied
    : !online
      ? text.offline
      : working
        ? text[working]
        : message;
  const immutable = blocked || Boolean(working) || Boolean(pending) || !online;
  const draft = editor && {
    allowOpenInvite: editor.original.policyEnforced
      ? editor.original.allowOpenInvite
      : editor.draft.allowOpenInvite,
    allowedDomains:
      editor.draft.allowedDomains === editor.original.allowedDomains
        ? editor.original.allowedDomains
        : editor.draft.allowedDomains.trim(),
  };
  const dirty = Boolean(
    !pending &&
      !unavailable &&
      editor &&
      !editor.original.groupConstrained &&
      draft &&
      !sameAccess(editor.original, draft),
  );
  useLayoutEffect(() => onDirty(dirty), [dirty, onDirty]);
  const disabled =
    !online ||
    blocked ||
    Boolean(working) ||
    unavailable ||
    Boolean(editor?.original.groupConstrained) ||
    Boolean(
      !pending &&
        closingBlocked &&
        editor?.original.allowOpenInvite &&
        draft &&
        !draft.allowOpenInvite,
    ) ||
    Boolean(!pending && editor && !dirty);

  function refuse() {
    setUnavailable(true);
  }

  async function run(
    stage: NonNullable<typeof working>,
    execute: (signal: AbortSignal) => Promise<HTMLElement | null | undefined>,
    manual = true,
  ) {
    if (!online || request.current || (manual && disabled)) return;
    const active = new AbortController();
    request.current = active;
    setWorking(stage);
    if (manual) onWorking(true);
    const { signal } = active;
    let focus: HTMLElement | null | undefined;
    try {
      focus = await execute(signal);
    } catch (error) {
      if (signal.aborted) return;
      const failure = workspaceFailure(error, "network");
      if (failure === "session" || failure === "unauthorized")
        sessionIssue(failure);
      else if (failure === "forbidden") refuse();
      else setMessage(text.readFailed);
    } finally {
      if (request.current === active) request.current = null;
      if (!signal.aborted) {
        revealResult.current = manual;
        setWorking(undefined);
        if (manual) {
          onWorking(false);
          (focus ?? primary.current)?.focus({ preventScroll: true });
        }
      }
    }
  }

  async function read(signal: AbortSignal): Promise<undefined> {
    const current = await account.readTeamAccess(teamId, signal);
    signal.throwIfAborted();
    if (!current) {
      refuse();
      return;
    }
    let restored: TeamAccessDraft = current;
    let feedback = "";
    if (pending) {
      if (isClosingTeamAccess(pending)) {
        if (
          current.allowOpenInvite &&
          !current.policyEnforced &&
          !current.groupConstrained
        ) {
          setMessage(text.checkAgain);
          return;
        }
        if (!current.allowOpenInvite)
          linkChanged(pending, current.invitationUrl);
      }
      const { original, draft } = pending;
      const changedOpen = original.allowOpenInvite !== draft.allowOpenInvite;
      const changedDomains = original.allowedDomains !== draft.allowedDomains;
      const different =
        (changedOpen && draft.allowOpenInvite !== current.allowOpenInvite) ||
        (changedDomains && draft.allowedDomains !== current.allowedDomains);
      restored = {
        allowOpenInvite:
          changedOpen && !current.policyEnforced
            ? draft.allowOpenInvite
            : current.allowOpenInvite,
        allowedDomains: changedDomains
          ? draft.allowedDomains
          : current.allowedDomains,
      };
      feedback = different ? text.different : text.saved;
    }
    setEditor({ original: current, draft: restored });
    verifications.delete(teamId);
    setPending(undefined);
    setMessage(feedback);
  }

  const start = useEffectEvent(() => {
    if (!pending) void run("reading", read, false);
  });
  const release = useEffectEvent(() => onWorking(false));
  useEffect(() => {
    start();
    return () => {
      request.current?.abort();
      request.current = null;
      release();
    };
  }, []);
  useLayoutEffect(() => {
    const body = scrollArea.current;
    if (!visible || working || !body) return;
    const field = domainInput.current;
    const hint = domainIssue ? domainHint.current : null;
    const notice = status ? feedback.current : null;
    const shouldReveal = revealResult.current || pending;
    revealResult.current = false;
    if (hint && field) revealInForm(body, hint, field);
    else if (notice && shouldReveal) revealInForm(body, notice);
    const resize = new ResizeObserver(() => {
      const focused = body.ownerDocument.activeElement;
      if (focused instanceof HTMLElement && body.contains(focused))
        revealInForm(body, focused === field && hint ? hint : focused, focused);
      else if (notice && (pending || focused === primary.current))
        revealInForm(body, notice);
    });
    resize.observe(body);
    return () => resize.disconnect();
  }, [domainIssue, pending, scrollArea, status, visible, working]);

  function activate() {
    if (disabled) return;
    if (pending || !editor || !draft) {
      void run("reading", read);
      return;
    }
    if (new TextEncoder().encode(draft.allowedDomains).length > 500) {
      setDomainIssue("domainsInvalid");
      domainInput.current?.focus({ preventScroll: true });
      return;
    }
    void run("saving", async (signal) => {
      const changingOpenness =
        editor.original.allowOpenInvite !== draft.allowOpenInvite;
      const requestedClosure =
        editor.original.allowOpenInvite && !draft.allowOpenInvite;
      let original = editor.original;
      let changes = draft;
      if (changingOpenness) {
        const current = await account.readTeamAccess(teamId, signal);
        signal.throwIfAborted();
        if (!current) {
          refuse();
          return;
        }
        const allowedDomains =
          original.allowedDomains === draft.allowedDomains
            ? current.allowedDomains
            : draft.allowedDomains;
        original = current;
        changes = { allowOpenInvite: draft.allowOpenInvite, allowedDomains };
      }
      const closesMembership =
        original.allowOpenInvite && !changes.allowOpenInvite;
      const verification: TeamAccessVerification = {
        original,
        draft: changes,
        previousInvitations: requestedClosure
          ? [
              editor.original.invitationUrl,
              ...(closesMembership
                ? [original.invitationUrl, observedInvitation()]
                : []),
            ].filter((link) => link !== undefined)
          : [],
      };
      if (requestedClosure && !original.allowOpenInvite)
        linkChanged(verification, original.invitationUrl);
      if (
        changingOpenness &&
        (original.policyEnforced || original.groupConstrained)
      ) {
        setEditor({
          original,
          draft: { ...changes, allowOpenInvite: original.allowOpenInvite },
        });
        setMessage(text.notSaved);
        return;
      }
      verifications.set(teamId, verification);
      if (closesMembership) onWorking(true);
      const result = await account.patchTeamAccess(
        teamId,
        original,
        changes,
        signal,
      );
      signal.throwIfAborted();
      if (result.kind !== "unconfirmed") verifications.delete(teamId);
      if (result.kind === "unauthorized") {
        sessionIssue("unauthorized");
      } else if (result.kind === "invalid-domains") {
        setDomainIssue("domainsNotAllowed");
        setMessage(text.notSaved);
        return domainInput.current;
      } else if (result.kind === "refused") {
        refuse();
      } else if (result.kind === "unconfirmed") {
        setPending(verification);
        setMessage(text.unknown);
      } else {
        const invitationUrl =
          result.kind === "applied"
            ? result.invitationUrl
            : original.invitationUrl;
        if (closesMembership) linkChanged(verification, invitationUrl);
        setEditor({
          original: { ...original, ...changes, invitationUrl },
          draft: changes,
        });
        setMessage(text.saved);
      }
    });
  }

  function edit(changes: Partial<TeamAccessDraft>) {
    if (changes.allowedDomains !== undefined) {
      setDomainIssue(undefined);
      setMessage("");
    } else if (!domainIssue) setMessage("");
    setEditor(
      (current) =>
        current && { ...current, draft: { ...current.draft, ...changes } },
    );
  }

  return (
    <>
      <div ref={scrollArea} className="window-form-fields">
        <div className="team-profile-fields">
          {children}
          <section className="team-access-settings" aria-labelledby={id}>
            <h3 id={id}>{text.heading}</h3>
            {!unavailable &&
              editor &&
              (editor.original.groupConstrained ? (
                <p>{text.group}</p>
              ) : (
                <>
                  {editor.original.policyEnforced ? (
                    <p>{text.policy}</p>
                  ) : (
                    <>
                      <label className="team-access-settings__checkbox">
                        <input
                          type="checkbox"
                          checked={editor.draft.allowOpenInvite}
                          disabled={
                            immutable ||
                            (closingBlocked && editor.original.allowOpenInvite)
                          }
                          aria-describedby={
                            editor.original.allowOpenInvite
                              ? `${id}-link`
                              : undefined
                          }
                          onChange={(event) =>
                            edit({ allowOpenInvite: event.target.checked })
                          }
                        />
                        {text.open}
                      </label>
                      {editor.original.allowOpenInvite && (
                        <p
                          className="team-access-settings__link-warning"
                          id={`${id}-link`}
                          hidden={editor.draft.allowOpenInvite}
                        >
                          {text.linkWarning}
                        </p>
                      )}
                    </>
                  )}
                  <label>
                    <span id={`${id}-domains-label`}>{text.domains}</span>
                    <input
                      ref={domainInput}
                      dir="ltr"
                      type="text"
                      inputMode="email"
                      autoCapitalize="off"
                      spellCheck={false}
                      placeholder="example.test, company.test"
                      value={editor.draft.allowedDomains}
                      readOnly={immutable}
                      aria-invalid={Boolean(domainIssue) || undefined}
                      aria-labelledby={`${id}-domains-label`}
                      aria-describedby={`${id}-domains`}
                      onChange={(event) =>
                        edit({ allowedDomains: event.target.value })
                      }
                      onKeyDown={(event) => {
                        if (
                          event.key !== "Enter" ||
                          event.nativeEvent.isComposing
                        )
                          return;
                        event.preventDefault();
                        if (!event.repeat) activate();
                      }}
                    />
                    <small ref={domainHint} id={`${id}-domains`}>
                      {domainIssue ? text[domainIssue] : text.domainsHint}
                    </small>
                  </label>
                </>
              ))}
          </section>
          <p
            ref={feedback}
            id={`${id}-feedback`}
            className="team-access-settings__status"
            role="status"
          >
            {status}
          </p>
        </div>
      </div>
      {!unavailable && !editor?.original.groupConstrained && (
        <footer>
          <button
            ref={primary}
            type="button"
            className="form-action"
            data-tone="primary"
            aria-disabled={disabled}
            aria-busy={Boolean(working) || undefined}
            aria-describedby={pending && status ? `${id}-feedback` : undefined}
            onClick={activate}
            onKeyDown={(event) => guardButtonActivation(event, disabled)}
          >
            <StableActionLabel labels={[text.save, text.check, text.retry]}>
              {pending
                ? text.check
                : editor || working
                  ? text.save
                  : text.retry}
            </StableActionLabel>
          </button>
        </footer>
      )}
    </>
  );
}
