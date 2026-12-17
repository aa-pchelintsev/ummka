import {
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isMobile } from "../build-platform.ts";
import { guardButtonActivation } from "../controls/button-activation.ts";
import {
  useDialogViewport,
  useModalDialog,
  WindowDialog,
} from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import {
  type NameFormat,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import type { TeamMemberAction } from "../mattermost/team-membership-write.ts";
import { ChannelListPosition } from "./ChannelListPosition.tsx";
import { ContextPanelHeader } from "./ContextPanelHeader.tsx";
import { MemberActionDialog } from "./MemberActionDialog.tsx";
import { MemberRowAction } from "./MemberRowAction.tsx";
import { observedMemberAction } from "./member-action-result.ts";
import {
  type ProfileTriggerScope,
  useProfileTrigger,
} from "./ParticipantProfileDialog.tsx";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import { PublishedMentionProfiles } from "./PublishedMention.tsx";
import { initials } from "./profile-initials.ts";
import { SearchMark } from "./SearchMark.tsx";
import { teamMemberManagementCopy } from "./team-member-management-copy.ts";
import { useChannelListControls } from "./use-channel-list-controls.tsx";
import { useChannelListPages } from "./use-channel-list-pages.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { authorsFor } from "./warm-author-profiles.ts";
import { workspaceFailure } from "./workspace-data.ts";
import "./team-members-dialog.css";

export const teamMembersCopy = {
  en: {
    title: "Team members",
    profileUnavailable: "Profile unavailable",
    search: "Find a team member",
    placeholder: "Name or @username",
    more: "Show more",
    loading: "Loading team members…",
    denied: "You don’t have access to the team members.",
    empty: "No team members",
    noMatches: "No matches",
    admin: "Admin",
    guest: "Guest",
    close: "Close",
  },
  ru: {
    title: "Участники команды",
    profileUnavailable: "Профиль недоступен",
    search: "Найти участника",
    placeholder: "Имя или @имя пользователя",
    more: "Показать ещё",
    loading: "Загружаем участников команды…",
    denied: "У вас нет доступа к составу команды.",
    empty: "В команде пока нет участников",
    noMatches: "Совпадений нет",
    admin: "Админ",
    guest: "Гость",
    close: "Закрыть",
  },
};

type Member = Awaited<
  ReturnType<WorkspaceConnection["readTeamMemberDirectory"]>
>["members"][number];
const memberId = ({ profile }: Member) => profile.id;

type TeamManagement = {
  account: Pick<
    WorkspaceConnection,
    "changeTeamMember" | "readTeamMemberState"
  >;
  viewer: string;
  roles: boolean;
  removal: boolean;
  groupConstrained?: boolean;
  checks: Map<string, TeamMemberAction>;
};

function currentTeamProfile(
  listed: Member["profile"],
  authors: ReturnType<typeof authorsFor> | null,
) {
  const confirmed = authors?.confirmed(listed.id);
  const listedAt = listed.updateAt ?? 0;
  const confirmedAt = confirmed?.updateAt ?? 0;
  return confirmed &&
    (confirmedAt > listedAt ||
      (confirmedAt === listedAt && authors?.deniedThrough(listed.id)))
    ? confirmed
    : listed;
}

function teamMemberActions(member: Member, management?: TeamManagement) {
  const available = management && member.profile.id !== management.viewer;
  return {
    role: Boolean(
      available &&
        management.roles &&
        member.role.kind === "known" &&
        !member.role.schemeGuest &&
        !member.profile.isGuest &&
        !member.systemAdmin,
    ),
    remove: Boolean(
      available &&
        management.removal &&
        (!management.groupConstrained || member.profile.isBot),
    ),
  };
}

export function TeamMembersDialog({
  account,
  management,
  teamId,
  name,
  nameFormat,
  language,
  compact,
  online,
  opener,
  close,
  chooseConversation,
  sessionIssue,
}: {
  account: Pick<WorkspaceConnection, "readTeamMemberDirectory">;
  management?: TeamManagement;
  teamId: string;
  name: string;
  nameFormat: NameFormat;
  language: EntryLanguage;
  compact: boolean;
  online: boolean;
  opener: HTMLButtonElement;
  close: () => void;
  chooseConversation: ProfileTriggerScope["destination"]["choose"];
  sessionIssue: (reason: "session" | "unauthorized") => void;
}) {
  const text = teamMembersCopy[language];
  const memberText = teamMemberManagementCopy[language];
  const title = useId();
  const stateId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const restoreOpener = useRef(true);
  const heading = useRef<HTMLHeadingElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<{
    member: Member;
    origin: HTMLButtonElement;
  }>();
  const [pending, setPending] = useState(() => new Set<string>());
  const [feedback, setFeedback] = useState("");
  const restoreFocus = useRef<HTMLElement | null>(null);
  const checkButton = useRef<HTMLButtonElement>(null);
  const restoreCheckFocus = useCallback((button: HTMLButtonElement | null) => {
    if (
      !button &&
      checkButton.current &&
      document.activeElement === checkButton.current
    )
      heading.current?.focus({ preventScroll: true });
    checkButton.current = button;
  }, []);
  const checkRequest = useRef<AbortController | null>(null);
  const [checking, setChecking] = useState(false);
  useLayoutEffect(() => () => checkRequest.current?.abort(), []);
  const term = query.trim().replace(/^@/u, "");
  const reading = useChannelListPages({
    channelId: teamId,
    query: term,
    online,
    owner: account,
    id: memberId,
    async load(page, signal) {
      const { members, nextPage } = await account.readTeamMemberDirectory(
        teamId,
        term ? { kind: "search", term } : { kind: "page", page },
        signal,
      );
      return { page, rows: members, next: nextPage };
    },
    sessionIssue,
  });
  const scope = useContext(PublishedMentionProfiles);
  const profileScope = scope && {
    ...scope,
    destination: {
      ...scope.destination,
      choose: (
        room: Parameters<typeof chooseConversation>[0],
        origin: HTMLElement | null,
      ) => {
        restoreOpener.current = false;
        close();
        chooseConversation(room, origin);
      },
    },
  };
  const authors = scope && authorsFor(scope.account);
  const pinned = useRef(null);
  const { rows } = reading;
  useLayoutEffect(() => () => authors?.pin(pinned, []), [authors]);
  useLayoutEffect(
    () => authors?.pin(pinned, rows.map(memberId)),
    [authors, rows],
  );
  useModalDialog(dialog, isMobile ? heading : search, { preventScroll: true });
  useDialogViewport(dialog);
  useLayoutEffect(
    () => () => {
      if (restoreOpener.current) opener.focus({ preventScroll: true });
    },
    [opener],
  );
  const controls = useChannelListControls({
    reading,
    automatic: false,
    scroll,
    heading,
    search,
    online,
    language,
    copy: text,
    stateId,
    empty: { title: term ? text.noMatches : text.empty },
  });
  const denied = reading.state.status === "denied";
  const selectedId = selection?.member.profile.id;
  const rosterMember = rows.find((member) => member.profile.id === selectedId);
  const selectedMember = rosterMember
    ? {
        ...rosterMember,
        profile: currentTeamProfile(rosterMember.profile, authors),
      }
    : selection?.member;
  const actions =
    selectedMember &&
    teamMemberActions(
      selectedMember,
      rosterMember && !denied ? management : undefined,
    );
  const recovery = selectedId ? management?.checks.get(selectedId) : undefined;
  const mayCheckMissing = !denied && reading.state.pages.length > 0;
  const listedIds = new Set(rows.map(memberId));
  const missingChecks =
    mayCheckMissing && management
      ? [...management.checks].filter(([id]) => !listedIds.has(id))
      : [];
  const disableSelection = !actions?.role && !actions?.remove && !recovery;
  useLayoutEffect(() => {
    if (!selection || !disableSelection) return;
    restoreFocus.current = selection.origin;
    setSelection(undefined);
  }, [selection, disableSelection]);
  if (denied && query) setQuery("");
  useLayoutEffect(() => {
    if (pending.size && reading.state.status === "ready") setPending(new Set());
  }, [pending, reading.state.status]);
  useLayoutEffect(() => {
    if (selection || !restoreFocus.current) return;
    const target = restoreFocus.current;
    restoreFocus.current = null;
    (target.isConnected ? target : heading.current)?.focus({
      preventScroll: true,
    });
  }, [selection]);

  async function checkMissing() {
    if (!management || !online || checkRequest.current || !missingChecks.length)
      return;
    const request = new AbortController();
    const { signal } = request;
    checkRequest.current = request;
    setChecking(true);
    const resolved = new Map<string, boolean>();
    try {
      for (const [userId, action] of missingChecks) {
        try {
          const observed = await management.account.readTeamMemberState(
            { teamId, userId },
            signal,
          );
          signal.throwIfAborted();
          const result = observedMemberAction(action, observed);
          if (result !== "hidden" && management.checks.get(userId) === action)
            resolved.set(userId, result === "applied");
        } catch (error) {
          if (signal.aborted) return;
          const failure = workspaceFailure(error, "network");
          if (failure === "session" || failure === "unauthorized") {
            sessionIssue(failure);
            return;
          }
        }
      }
      const confirmed = missingChecks.filter(
        ([id, action]) =>
          resolved.has(id) && management.checks.get(id) === action,
      );
      if (
        confirmed.length === missingChecks.length &&
        document.activeElement === checkButton.current
      )
        heading.current?.focus({ preventScroll: true });
      if (confirmed.length) {
        const ids = confirmed.map(([id]) => id);
        setPending((current) => new Set([...current, ...ids]));
        for (const id of ids) management.checks.delete(id);
      }
      reading.refresh();
      const applied = confirmed.filter(([id]) => resolved.get(id)).length;
      setFeedback(
        memberText.checked(
          applied,
          confirmed.length - applied,
          missingChecks.length - confirmed.length,
        ),
      );
    } finally {
      if (checkRequest.current === request) checkRequest.current = null;
      if (!signal.aborted) setChecking(false);
    }
  }

  function finish(action?: TeamMemberAction, message?: string) {
    if (!selection) return;
    const { member, origin } = selection;
    restoreFocus.current = origin;
    setSelection(undefined);
    if (!action && !message) return;
    const id = memberId(member);
    setPending((current) => new Set([...current, id]));
    reading.refresh({
      removalId: action?.kind === "remove" ? id : undefined,
      follow: action?.kind === "role" ? { id } : undefined,
    });
    if (message) setFeedback(message);
  }

  return (
    <>
      <WindowDialog
        ref={dialog}
        presentation={compact ? "screen" : "popover"}
        className="modal-layout recipient-picker team-member-picker window-dialog--navigation-insets"
        aria-labelledby={title}
        onCancel={(event) => {
          event.preventDefault();
          close();
        }}
        onBackdropDismiss={close}
      >
        <ContextPanelHeader
          id={title}
          heading={heading}
          title={text.title}
          subtitle={name}
          status={controls.headerStatus}
          close={{ label: text.close, run: close, compact: true }}
          dialog
        />
        <label className="recipient-picker__search">
          <SearchMark />
          <input
            type="search"
            ref={search}
            value={denied ? "" : query}
            aria-label={text.search}
            placeholder={text.placeholder}
            readOnly={!online || denied}
            aria-disabled={!online || denied || undefined}
            aria-describedby={!online || denied ? stateId : undefined}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <p className="team-member-feedback" role="status">
          {feedback}
        </p>
        {missingChecks.length > 0 && (
          <button
            ref={restoreCheckFocus}
            className="channel-list-more team-member-check"
            type="button"
            aria-busy={checking || undefined}
            aria-disabled={!online || checking || undefined}
            onKeyDown={(event) =>
              guardButtonActivation(event, !online || checking)
            }
            onClick={() => void checkMissing()}
          >
            {memberText.checkActions}
          </button>
        )}
        <ChannelListPosition
          scroll={scroll}
          heading={heading}
          rows={rows}
          query={term}
          focusNeighborAfterRemoval
          focusLastReplacement={
            reading.state.status === "ready" && reading.state.recoveredPrevious
          }
          remember={reading.remember}
        >
          <div
            ref={scroll}
            className="modal-scroll recipient-picker__results"
            aria-busy={controls.loading || undefined}
          >
            {controls.top}
            {online && rows.length > 0 && (
              <ul className="channel-member-list">
                {rows.map((member) => (
                  <TeamMemberRow
                    key={member.profile.id}
                    member={member}
                    scope={profileScope}
                    language={language}
                    nameFormat={nameFormat}
                    pending={checking || pending.has(member.profile.id)}
                    management={management}
                    manage={(current, origin) => {
                      setFeedback("");
                      setSelection({ member: current, origin });
                    }}
                  />
                ))}
              </ul>
            )}
            {controls.bottom}
          </div>
        </ChannelListPosition>
      </WindowDialog>
      {selectedMember && selection && management && actions && (
        <MemberActionDialog
          copy={memberText}
          change={(action, signal) =>
            management.account.changeTeamMember(
              { teamId, userId: selectedMember.profile.id },
              action,
              signal,
            )
          }
          read={(signal) =>
            management.account.readTeamMemberState(
              { teamId, userId: selectedMember.profile.id },
              signal,
            )
          }
          name={teammateName(selectedMember.profile, nameFormat)}
          room={name}
          admin={
            selectedMember.role.kind === "known" &&
            selectedMember.role.schemeAdmin
          }
          canRole={actions.role}
          canRemove={actions.remove}
          online={online}
          language={language}
          origin={selection.origin}
          compact={compact}
          close={(action) => finish(undefined, action && memberText.hidden)}
          changed={(removed, admin) =>
            finish(
              removed
                ? { kind: "remove" }
                : { kind: "role", admin: admin === true },
              removed ? memberText.removed : memberText.roleChanged,
            )
          }
          ineligible={() => finish(undefined, memberText.notApplied)}
          departed={() => finish({ kind: "remove" }, memberText.departed)}
          hiddenResult={() => finish(undefined, memberText.hidden)}
          recovery={{
            action: recovery,
            status: memberText.hidden,
            remember(action) {
              const { id } = selectedMember.profile;
              if (action) management.checks.set(id, action);
              else management.checks.delete(id);
            },
          }}
          sessionIssue={sessionIssue}
        />
      )}
    </>
  );
}

function TeamMemberRow({
  member,
  scope,
  language,
  nameFormat,
  pending,
  management,
  manage,
}: {
  member: Member;
  scope: ProfileTriggerScope | null;
  language: EntryLanguage;
  nameFormat: NameFormat;
  pending: boolean;
  management?: TeamManagement;
  manage: (member: Member, origin: HTMLButtonElement) => void;
}) {
  const { profile: listed, role } = member;
  const authors = scope && authorsFor(scope.account);
  const profile = currentTeamProfile(listed, authors);
  const text = teamMembersCopy[language];
  const button = useRef<HTMLButtonElement>(null);
  const actionButton = useRef<HTMLButtonElement>(null);
  const retainRowFocus = useCallback((next: HTMLButtonElement | null) => {
    if (
      !next &&
      actionButton.current &&
      actionButton.current === document.activeElement
    )
      button.current?.focus({ preventScroll: true });
    actionButton.current = next;
  }, []);
  const { open, card, sourceDenied } = useProfileTrigger(
    profile.id,
    scope,
    language,
    {
      key: profile.id,
      element: button,
    },
  );
  const current = { ...member, profile };
  const eligibility = teamMemberActions(current, management);
  const canManage =
    !sourceDenied &&
    (eligibility.role ||
      eligibility.remove ||
      management?.checks.has(profile.id));
  const name = teammateName(profile, nameFormat);
  const label =
    role.kind === "known"
      ? role.schemeAdmin
        ? text.admin
        : role.schemeGuest
          ? text.guest
          : undefined
      : undefined;
  return (
    <li
      className={canManage ? "channel-member-managed-row" : undefined}
      data-channel-list-row={profile.id}
      tabIndex={-1}
    >
      <button
        type="button"
        className="channel-member-row"
        ref={button}
        aria-haspopup={sourceDenied ? undefined : "dialog"}
        aria-disabled={!open || undefined}
        tabIndex={sourceDenied ? -1 : undefined}
        onKeyDown={(event) => guardButtonActivation(event, !open)}
        onClick={(event) => open?.(event.currentTarget)}
      >
        {sourceDenied ? (
          text.profileUnavailable
        ) : (
          <>
            <span aria-hidden="true" className="timeline-avatar">
              <ProfileAvatar profile={profile}>{initials(name)}</ProfileAvatar>
            </span>
            <span>
              <span className="team-member-name">
                <strong>{name}</strong>
                {label && (
                  <small className="channel-member-guest">{label}</small>
                )}
              </span>
              <span className="channel-member-handle">@{profile.username}</span>
            </span>
          </>
        )}
      </button>
      {canManage && (
        <MemberRowAction
          ref={retainRowFocus}
          label={teamMemberManagementCopy[language].actions(name)}
          busy={pending}
          open={(origin) => manage(current, origin)}
        />
      )}
      {card}
    </li>
  );
}
