import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  CustomStatusMark,
  useCustomUserStatus,
} from "../channels/CustomUserStatus.tsx";
import { ProfileAvatar } from "../channels/ProfileAvatar";
import { firstGrapheme } from "../channels/profile-initials";
import {
  SidebarActionMenu,
  SidebarMenuItem,
} from "../channels/SidebarActionMenu";
import type { OwnPresence } from "../channels/use-own-presence.ts";
import { workspaceCopy } from "../channels/workspace-copy";
import { DialogCloseButton, WindowDialog } from "../controls/WindowDialog.tsx";
import type { ChannelProfile } from "../mattermost/channel-profiles.ts";
import type { TeamWorkspace } from "./AccountTeamWindow";
import type { EntryLanguage } from "./language";
import { OwnCustomStatusEditor, StatusFace } from "./OwnCustomStatusEditor.tsx";
import { OwnPresenceMenu, presenceMenuCopy } from "./OwnPresenceMenu.tsx";
import { OwnProfileWindow } from "./OwnProfileWindow.tsx";
import { ownProfileCopy } from "./own-profile-copy.ts";
import { ownStatusCopy } from "./own-status-copy.ts";
import { PresenceMark } from "./PresenceMark.tsx";
import { signOutText } from "./sign-out-text";
import { teamText } from "./team-text";
import "./account-exit.css";

type Page = "account" | "confirm" | "unconfirmed" | "cleanup";

// Display known native codes. Transport and storage diagnostics stay private.
function cleanupCode(cause: unknown) {
  switch (cause) {
    case "credential_storage_unavailable":
    case "history_storage_unavailable":
    case "invalid_stored_credential":
      return cause;
  }
}

export function AccountSessionWindow({
  workspace,
  language,
  accountName,
  address,
  anchor,
  compact,
  currentPresence,
  ownProfile,
  onAccountAnnouncement,
  onDismiss,
}: {
  workspace: TeamWorkspace;
  language: EntryLanguage;
  accountName: string;
  address: string;
  anchor: () => HTMLButtonElement | null;
  compact: boolean;
  currentPresence?: OwnPresence;
  ownProfile?: ChannelProfile;
  onAccountAnnouncement: (value: string, tone?: "success" | "error") => void;
  onDismiss: () => void;
}) {
  const [child, setChild] = useState<"presence" | "profile" | "custom" | null>(
    null,
  );
  const returning = useRef<typeof child>(null);
  const [page, setPage] = useState<Page>("account");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const working = useRef(false);
  const mounted = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const neutral = useRef<HTMLButtonElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const text = signOutText[language];
  const { cleanup, run } = workspace.exit;
  const code = cleanupCode(cleanup?.cause);
  const isMenu = page === "account";
  const presenceAllowed =
    workspace.policy.server.value?.userStatusesEnabled === true;
  const customAllowed =
    workspace.policy.server.value?.customUserStatusesEnabled === true;
  const custom = useCustomUserStatus(ownProfile, language);
  const statusText = ownStatusCopy[language];
  const availablePresence =
    presenceAllowed && workspace.online ? currentPresence : undefined;

  useLayoutEffect(() => {
    if (child || isMenu) return;
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, [child, isMenu]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    if (!child && !isMenu)
      (page === "cleanup" ? primary.current : neutral.current)?.focus({
        preventScroll: true,
      });
  }, [page, child, isMenu]);

  async function signOut() {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const next = await run(page === "confirm" ? "server" : "device");
      if (mounted.current && next) setPage(next);
    } catch {
      if (mounted.current) setFailed(true);
    } finally {
      if (mounted.current) {
        working.current = false;
        setBusy(false);
      }
    }
  }

  const actions = {
    confirm: {
      secondary: text.cancel,
      primary: text.signOut,
      busy: text.pending,
      progress: text.pendingExplanation,
    },
    unconfirmed: {
      secondary: text.stay,
      primary: text.localOnly,
      busy: text.pendingLocal,
      progress: text.pendingLocalExplanation,
    },
    cleanup: {
      secondary: text.later,
      primary: text.retryLocal,
      busy: text.cleaning,
      progress: text.cleaningExplanation,
    },
  };
  function backFromChild() {
    returning.current = child;
    setChild(null);
  }
  if (child === "custom")
    return (
      <OwnCustomStatusEditor
        cached={custom}
        workspace={workspace}
        language={language}
        profileTimeZone={ownProfile?.timeZone}
        back={backFromChild}
        close={onDismiss}
        announce={(message) => onAccountAnnouncement(message, "error")}
        completed={(cleared, detached) => {
          onAccountAnnouncement(
            cleared ? statusText.cleared : statusText.saved,
            "success",
          );
          if (!detached) onDismiss();
        }}
      />
    );
  if (child === "presence")
    return (
      <OwnPresenceMenu
        anchor={anchor}
        compact={compact}
        accountName={accountName || address}
        current={availablePresence}
        ownerId={workspace.userId}
        connected={workspace.online && presenceAllowed}
        observer={workspace.connection.presence}
        language={language}
        announce={onAccountAnnouncement}
        close={onDismiss}
        back={backFromChild}
      />
    );
  if (child === "profile")
    return (
      <OwnProfileWindow
        workspace={workspace}
        cached={ownProfile}
        language={language}
        back={backFromChild}
        saved={() => {
          onAccountAnnouncement(ownProfileCopy[language].saved, "success");
          onDismiss();
        }}
      />
    );
  if (isMenu)
    return (
      <SidebarActionMenu
        id="workspace-account-menu"
        align="right"
        title={accountName || address}
        subtitle={
          ownProfile?.isGuest
            ? language === "ru"
              ? "Гостевой аккаунт"
              : "Guest account"
            : undefined
        }
        closeLabel={workspaceCopy[language].close}
        icon="user"
        mark={
          accountName ? (
            <span className="account-menu-avatar">
              <ProfileAvatar profile={ownProfile}>
                {firstGrapheme(accountName.toLocaleUpperCase())}
              </ProfileAvatar>
            </span>
          ) : undefined
        }
        anchor={anchor}
        language={language}
        compact={compact}
        dismiss={onDismiss}
        focus={
          returning.current === "custom" && !customAllowed
            ? "profile"
            : (returning.current ?? "profile")
        }
      >
        <SidebarMenuItem
          icon="user"
          option="profile"
          label={ownProfileCopy[language].mine}
          onClick={() => setChild("profile")}
        />
        {presenceAllowed && (
          <SidebarMenuItem
            icon={<PresenceMark status={availablePresence} />}
            option="presence"
            label={language === "ru" ? "Статус" : "Status"}
            detail={
              currentPresence
                ? workspaceCopy[language].presence[currentPresence]
                : presenceMenuCopy[language].unavailable
            }
            onClick={() => setChild("presence")}
          />
        )}
        {customAllowed && (
          <SidebarMenuItem
            icon={
              custom ? (
                <CustomStatusMark status={custom} inControl />
              ) : (
                <StatusFace />
              )
            }
            option="custom"
            label={
              custom
                ? custom.text || custom.until || statusText.edit
                : statusText.set
            }
            detail={custom?.text ? custom.until : undefined}
            actionDescription={
              custom
                ? [
                    !custom.text && custom.emojiName,
                    custom.hint && statusText.edit,
                  ]
                    .filter(Boolean)
                    .join(". ")
                : undefined
            }
            onClick={() => setChild("custom")}
          />
        )}
        {workspace.directoryNotice && (
          <p role="status">
            {teamText[language][workspace.directoryNotice]}{" "}
            {workspace.directoryCode}
          </p>
        )}
        <SidebarMenuItem
          icon="logout"
          label={text.signOut}
          description={address}
          onClick={() => setPage(cleanup ? "cleanup" : "confirm")}
        />
      </SidebarActionMenu>
    );
  return (
    <WindowDialog
      presentation="alert"
      ref={dialog}
      className="account-exit-window modal-layout"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!working.current) onDismiss();
      }}
    >
      <header>
        <h1 id={titleId} tabIndex={-1} ref={heading}>
          {text[page]}
        </h1>
        <DialogCloseButton
          className="directory-join-close"
          label={text.close}
          disabled={busy}
          onClick={onDismiss}
        />
      </header>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users scroll this region even when it contains only text. */}
      <section className="modal-scroll" aria-labelledby={titleId} tabIndex={0}>
        <p className="account-exit-who">
          {accountName || text.account} · <bdi>{workspace.serverUrl}</bdi>
        </p>
        {page === "confirm" && <p>{text.consequence}</p>}
        {page === "unconfirmed" && (
          <>
            <p>{text.sessionRemains}</p>
            <p>{text.choice}</p>
          </>
        )}
        {page === "cleanup" && (
          <>
            <p>
              {cleanup?.confirmed && `${text.serverEnded} `}
              {text.remaining}
            </p>
            {code && (
              <p className="account-exit-code">{text.errorCode(code)}</p>
            )}
          </>
        )}
        {failed && (
          <p className="entry-error" role="alert">
            {text.error}
          </p>
        )}
        {busy && <p role="status">{actions[page].progress}</p>}
      </section>
      <footer className="entry-session-actions">
        <button
          ref={neutral}
          className="form-action"
          type="button"
          disabled={busy}
          onClick={onDismiss}
        >
          {actions[page].secondary}
        </button>
        <button
          ref={primary}
          className="form-action"
          data-tone={page === "cleanup" ? "primary" : "danger"}
          type="button"
          aria-disabled={busy}
          onClick={() => void signOut()}
        >
          {busy ? actions[page].busy : actions[page].primary}
        </button>
      </footer>
    </WindowDialog>
  );
}
