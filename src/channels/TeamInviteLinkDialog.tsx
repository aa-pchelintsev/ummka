import { useId, useLayoutEffect, useRef } from "react";
import { isMobile } from "../build-platform.ts";
import { observeAnchoredMenu } from "../controls/anchored-menu.ts";
import { guardButtonActivation } from "../controls/button-activation.ts";
import {
  DialogCloseButton,
  PromptDialog,
  useModalDialog,
} from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { InvitationLinkBlock } from "./InvitationLinkBlock.tsx";
import { PanelState } from "./PanelState.tsx";
import { teamInviteRotationCopy } from "./team-invite-rotation-copy.ts";
import { useTeamInviteLink } from "./use-team-invite-link.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import "./team-invite-link-dialog.css";

export const teamInviteCopy = {
  en: {
    title: "Invite people",
    link: "Invite link",
    loading: "Loading the invite link…",
    unavailable: "This team has no active invite link.",
    checkingAccess: teamInviteRotationCopy.en.checkAccess,
    denied: "You don’t have permission to invite people to this team.",
    offline: "Connect to the internet to get the invite link.",
    failed: "Couldn’t load the invite link.",
    retry: "Retry",
    close: "Close",
    cancel: "Cancel",
  },
  ru: {
    title: "Пригласить людей",
    link: "Ссылка-приглашение",
    loading: "Читаем ссылку…",
    unavailable: "Для этой команды нет действующей ссылки.",
    checkingAccess: teamInviteRotationCopy.ru.checkAccess,
    denied: "У вас нет права приглашать в эту команду.",
    offline: "Подключитесь к сети, чтобы получить ссылку.",
    failed: "Не удалось прочитать ссылку.",
    retry: "Повторить",
    close: "Закрыть",
    cancel: "Отмена",
  },
};

export function TeamInviteLinkDialog({
  account,
  teamId,
  name,
  language,
  allowed,
  online,
  accessClosure,
  invalidatedUrls,
  unverifiedUrl,
  opener,
  close,
  sessionIssue,
}: {
  account: Pick<WorkspaceConnection, "readTeamInviteLink">;
  teamId: string;
  name: string;
  language: EntryLanguage;
  allowed: boolean;
  online: boolean;
  accessClosure?: boolean;
  invalidatedUrls?: ReadonlySet<string>;
  unverifiedUrl?: string;
  opener: HTMLButtonElement;
  close: () => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const text = teamInviteCopy[language];
  const title = useId();
  const teamLabel = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { shown, retry, cancel } = useTeamInviteLink({
    account,
    teamId,
    allowed,
    online,
    accessClosure,
    invalidatedUrls,
    unverifiedUrl,
    sessionIssue,
  });
  useModalDialog(dialog, heading, { preventScroll: true });
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node || isMobile) return;
    return observeAnchoredMenu(node, () => ({
      element: opener,
      align: "left",
    }));
  }, [opener]);

  function dismiss() {
    cancel();
    dialog.current?.close();
    close();
    if (opener.isConnected) opener.focus({ preventScroll: true });
  }

  return (
    <PromptDialog
      ref={dialog}
      className="team-invite-link-dialog window-dialog--navigation-insets"
      aria-labelledby={title}
      aria-describedby={teamLabel}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onBackdropDismiss={dismiss}
      onKeyDown={(event) => {
        if (event.target instanceof HTMLButtonElement)
          guardButtonActivation(event);
      }}
      heading={
        <h2 ref={heading} tabIndex={-1}>
          <span id={title}>{text.title}</span>
          <small id={teamLabel} title={name}>
            {name}
          </small>
        </h2>
      }
      close={
        !isMobile && (
          <DialogCloseButton
            className="channels-icon-action"
            label={text.close}
            onClick={dismiss}
          />
        )
      }
      cancel={
        isMobile && (
          <button type="button" className="form-action" onClick={dismiss}>
            {text.cancel}
          </button>
        )
      }
    >
      <div className="team-invite-link-content">
        <div className="team-invite-link-details">
          {shown.kind === "ready" ? (
            <InvitationLinkBlock
              url={shown.url}
              language={language}
              focusOnRemoval={heading}
            />
          ) : (
            <>
              <PanelState
                variant={
                  shown.kind === "loading"
                    ? "pending"
                    : shown.kind === "failed"
                      ? "error"
                      : "empty"
                }
                role="status"
                message={text[shown.kind]}
                quiet
              />
              {shown.kind === "failed" && (
                <button
                  className="form-action"
                  type="button"
                  onClick={() => {
                    heading.current?.focus({ preventScroll: true });
                    retry();
                  }}
                >
                  {text.retry}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </PromptDialog>
  );
}
