import {
  type RefObject,
  useCallback,
  useContext,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isMobile } from "../build-platform.ts";
import { guardButtonActivation } from "../controls/button-activation.ts";
import type { EntryLanguage } from "../entry/language.ts";
import {
  type NameFormat,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import { MembersIcon } from "./ChannelInformationPanel.tsx";
import { ChannelListPosition } from "./ChannelListPosition.tsx";
import { ChannelMemberPicker } from "./ChannelMemberPicker.tsx";
import { ContextPanelHeader } from "./ContextPanelHeader.tsx";
import { CustomStatusName } from "./CustomUserStatus.tsx";
import type { Member, PageReading } from "./channel-list-reading.ts";
import { channelMemberManagementCopy } from "./channel-member-management-copy.ts";
import { channelPanelBack } from "./context-panel-copy.ts";
import { MemberActionDialog } from "./MemberActionDialog.tsx";
import { MemberRowAction } from "./MemberRowAction.tsx";
import { PaneSizeToggle } from "./PaneWidthControls.tsx";
import { useProfileTrigger } from "./ParticipantProfileDialog.tsx";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import { PublishedMentionProfiles } from "./PublishedMention.tsx";
import { initials } from "./profile-initials.ts";
import { useChannelListControls } from "./use-channel-list-controls.tsx";
import { useChannelListPages } from "./use-channel-list-pages.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import type { ReportWorkspaceFeedback } from "./WorkspaceFeedback.tsx";
import { authorsFor } from "./warm-author-profiles.ts";

const copy = {
  en: {
    title: "Members",
    close: "Close members",
    search: "Find a member",
    guest: "Guest",
    loading: "Loading members…",
    empty: "No members",
    noMatches: (term: string) => `No members match “${term}”`,
    hint: "Check the spelling or clear the field",
    denied: "No access to channel members",
    more: "Show more members",
  },
  ru: {
    title: "Участники",
    close: "Закрыть участников",
    search: "Найти участника",
    guest: "Гость",
    loading: "Загружаем участников…",
    empty: "Участников нет",
    noMatches: (term: string) => `Никого по запросу «${term}»`,
    hint: "Проверьте написание или очистите поле",
    denied: "Нет доступа к участникам",
    more: "Показать ещё участников",
  },
};
type Management = {
  account: Pick<
    WorkspaceConnection,
    | "readChannelMemberCandidates"
    | "readChannelMemberState"
    | "changeChannelMember"
  >;
  teamId: string;
  viewer: string;
  members: boolean;
  roles: boolean;
  report: ReportWorkspaceFeedback;
  membershipChanged: () => void;
  defaultChannel?: boolean;
  groupConstrained?: boolean;
};
type Props = {
  account: Pick<WorkspaceConnection, "readChannelMemberDirectory">;
  channelId: string;
  management?: Management;
  history?: Map<string, PageReading<Member>>;
  name: string;
  language: EntryLanguage;
  nameFormat: NameFormat;
  online: boolean;
  compact?: boolean;
  back?: () => void;
  refreshMembers?: RefObject<((id: string) => void) | null>;
  manageBack?: RefObject<(() => void) | null>;
  direct?: boolean;
  close: () => void;
  sessionIssue: (reason: "session" | "unauthorized") => void;
};
const memberId = (row: Member) => row.profile.id;

export function ChannelMembersPanel({
  account,
  channelId,
  management,
  history,
  language,
  nameFormat,
  sessionIssue,
  online,
  compact = false,
  back,
  refreshMembers,
  manageBack,
  close,
  name,
  direct,
}: Props) {
  const [query, setQuery] = useState(
    () => history?.get(channelId)?.query ?? "",
  );
  const term = query.trim();
  const t = copy[language];
  const title = useId();
  const stateId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const manageButton = useRef<HTMLButtonElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const reading = useChannelListPages({
    history,
    channelId,
    query: term,
    online,
    id: memberId,
    async load(page, signal) {
      const result = await account.readChannelMemberDirectory(
        channelId,
        term ? { kind: "search", term } : { kind: "page", page },
        signal,
      );
      return { page, rows: result.members, next: result.nextPage };
    },
    sessionIssue,
  });
  useImperativeHandle(refreshMembers, () => (id: string) => {
    if (channelId === id && online) reading.refresh();
  });
  const { state, rows } = reading;
  const profileScope = useContext(PublishedMentionProfiles);
  const authors = profileScope && authorsFor(profileScope.account);
  const visibleMembers = useRef(null);
  useLayoutEffect(() => () => authors?.pin(visibleMembers, []), [authors]);
  useLayoutEffect(
    () => authors?.pin(visibleMembers, rows.map(memberId)),
    [authors, rows],
  );
  const denied = state.status === "denied";
  if (denied && query) setQuery("");
  const [canFilter, setCanFilter] = useState(Boolean(term || rows.length));
  if ((!online || denied) && canFilter) setCanFilter(false);
  else if (
    online &&
    !denied &&
    !canFilter &&
    (rows.length || (term && state.pages.length))
  )
    setCanFilter(true);
  const memberText = channelMemberManagementCopy[language];
  const [managing, setManaging] = useState(false);
  const [picker, setPicker] = useState<HTMLButtonElement>();
  const [selection, setSelection] = useState<{
    row: Member;
    origin: HTMLButtonElement;
  }>();
  const [reconciling, setReconciling] = useState(() => new Set<string>());
  useLayoutEffect(() => {
    if (reconciling.size && state.status === "ready") setReconciling(new Set());
  }, [reconciling, state.status]);
  const focusAfterDialog = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (picker || selection || !focusAfterDialog.current) return;
    const target = focusAfterDialog.current;
    focusAfterDialog.current = null;
    (target.isConnected ? target : heading.current)?.focus({
      preventScroll: true,
    });
  }, [picker, selection]);
  function closePicker(refresh?: boolean) {
    focusAfterDialog.current = picker ?? null;
    setPicker(undefined);
    if (refresh) reading.refresh();
  }
  function closeSelection(removed = false) {
    if (!selection) return;
    const item = selection.origin.closest("li");
    focusAfterDialog.current = removed
      ? ((item?.nextElementSibling as HTMLElement | null) ??
        (item?.previousElementSibling as HTMLElement | null) ??
        selection.origin)
      : selection.origin;
    setSelection(undefined);
  }
  function changeRoster(message?: string) {
    management?.membershipChanged();
    reading.refresh();
    if (message) management?.report(message, { tone: "success" });
  }
  function refreshSelection({
    removal,
    message,
    admin,
    tone = "success",
  }: {
    removal?: "confirmed" | "unconfirmed";
    message?: string;
    admin?: boolean;
    tone?: "success" | "info";
  }) {
    if (!selection) return;
    const id = selection.row.profile.id;
    history?.delete(channelId);
    setReconciling((current) => new Set([...current, id]));
    closeSelection(removal === "confirmed");
    if (removal === "confirmed") management?.membershipChanged();
    reading.refresh({
      removalId: removal === undefined ? undefined : id,
      follow:
        admin === undefined
          ? undefined
          : { id, direction: term ? undefined : admin ? "earlier" : "later" },
    });
    if (message) management?.report(message, { tone });
  }
  function canRemove(row: Member) {
    return Boolean(
      management?.members &&
        (!management.defaultChannel || row.profile.isGuest) &&
        (!management.groupConstrained || row.profile.isBot),
    );
  }
  const canManage = Boolean(
    !denied && (management?.members || management?.roles),
  );
  const activeManagement = canManage && managing;
  const finishManaging = useCallback(() => {
    setManaging(false);
    manageButton.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    if (!manageBack || !activeManagement) return;
    manageBack.current = finishManaging;
    return () => {
      manageBack.current = null;
    };
  }, [manageBack, activeManagement, finishManaging]);
  const fieldLocked = !online || !canFilter;
  const controls = useChannelListControls({
    reading,
    scroll,
    heading,
    search,
    online,
    language,
    copy: t,
    stateId,
    empty: {
      title: term ? t.noMatches(term) : t.empty,
      message: term ? t.hint : undefined,
    },
  });
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <aside
      className="channels-thread channel-information channel-context-pane channel-members-panel"
      data-mobile={isMobile || undefined}
      aria-labelledby={title}
    >
      <ContextPanelHeader
        id={title}
        heading={heading}
        icon={<MembersIcon />}
        title={t.title}
        subtitle={name}
        status={controls.headerStatus}
        back={{
          label: activeManagement
            ? memberText.done
            : channelPanelBack[language][
                direct || !back ? "conversation" : "info"
              ],
          run: activeManagement ? finishManaging : (back ?? close),
          compactOnly: direct || !back,
        }}
        close={{ label: t.close, run: close }}
        actions={<PaneSizeToggle />}
      />
      <div
        className="channel-member-body"
        aria-busy={controls.loading || undefined}
      >
        {canManage && (
          <div className="channel-member-management">
            {management?.members && (
              <button
                type="button"
                disabled={!online}
                onKeyDown={(event) => guardButtonActivation(event)}
                onClick={(event) => {
                  setPicker(event.currentTarget);
                }}
              >
                {memberText.add}
              </button>
            )}
            <button
              type="button"
              ref={manageButton}
              aria-pressed={activeManagement}
              onKeyDown={(event) => guardButtonActivation(event)}
              onClick={() => setManaging(!activeManagement)}
            >
              {activeManagement ? memberText.done : memberText.manage}
            </button>
          </div>
        )}
        {(!controls.empty || term) && (
          <label className="channel-member-search">
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              aria-hidden="true"
            >
              <circle cx="10" cy="10" r="6.5" />
              <path d="m15 15 6 6" />
            </svg>
            <input
              type="search"
              className="panel-text--body"
              ref={search}
              value={denied ? "" : query}
              readOnly={fieldLocked}
              aria-disabled={fieldLocked || undefined}
              aria-describedby={
                fieldLocked && controls.notice ? stateId : undefined
              }
              aria-label={t.search}
              placeholder={t.search}
              onChange={(e) => {
                if (fieldLocked) return;
                const value = e.currentTarget.value;
                setQuery(value);
                if (value.trim() !== term) history?.delete(channelId);
              }}
            />
          </label>
        )}
        <ChannelListPosition
          scroll={scroll}
          heading={heading}
          rows={rows}
          query={term}
          focusNeighborAfterRemoval
          focusLastReplacement={
            state.status === "ready" && state.recoveredPrevious
          }
          revealFocusedRow={
            state.status === "ready" ? state.request.follow?.id : undefined
          }
          remember={(place) => {
            if (!reconciling.size) reading.remember(place);
          }}
          start={reading.start}
        >
          <div
            data-update-content
            className="channel-member-results"
            ref={scroll}
          >
            {controls.top}
            {online && rows.length > 0 && (
              <ul className="channel-member-list">
                {rows.map((row) => (
                  <MemberRow
                    key={row.profile.id}
                    row={row}
                    language={language}
                    nameFormat={nameFormat}
                    reconciling={reconciling.has(row.profile.id)}
                    onManage={
                      activeManagement &&
                      row.profile.id !== management?.viewer &&
                      !row.isRemote &&
                      (canRemove(row) ||
                        (management?.roles &&
                          !row.schemeGuest &&
                          !row.profile.isGuest))
                        ? (origin) => setSelection({ row, origin })
                        : undefined
                    }
                  />
                ))}
              </ul>
            )}
            {controls.bottom}
          </div>
        </ChannelListPosition>
      </div>
      {picker && management && (
        <ChannelMemberPicker
          account={management.account}
          channelId={channelId}
          teamId={management.teamId}
          language={language}
          nameFormat={nameFormat}
          allowed={!denied && management.members}
          online={online}
          close={closePicker}
          changed={changeRoster}
          sessionIssue={sessionIssue}
        />
      )}
      {selection && management && (
        <MemberActionDialog
          copy={memberText}
          change={(action, signal) =>
            management.account.changeChannelMember(
              { channelId, userId: selection.row.profile.id },
              action,
              signal,
            )
          }
          read={(signal) =>
            management.account.readChannelMemberState(
              { channelId, userId: selection.row.profile.id },
              signal,
            )
          }
          name={teammateName(selection.row.profile, nameFormat)}
          room={name}
          admin={selection.row.schemeAdmin}
          canRole={
            !denied &&
            management.roles &&
            !selection.row.schemeGuest &&
            !selection.row.profile.isGuest
          }
          canRemove={!denied && canRemove(selection.row)}
          online={online}
          language={language}
          origin={selection.origin}
          compact={compact}
          close={(refresh) => {
            if (refresh)
              refreshSelection({
                removal: refresh.kind === "remove" ? "unconfirmed" : undefined,
                admin: refresh.kind === "role" ? refresh.admin : undefined,
              });
            else closeSelection();
          }}
          changed={(removed, admin) => {
            refreshSelection({
              removal: removed ? "confirmed" : undefined,
              message: memberText.changed,
              admin,
            });
          }}
          ineligible={() => {
            refreshSelection({ message: memberText.notApplied, tone: "info" });
          }}
          departed={() => {
            refreshSelection({
              removal: "confirmed",
              message: memberText.departed,
              tone: "info",
            });
          }}
          sessionIssue={sessionIssue}
        />
      )}
    </aside>
  );
}

function MemberRow({
  row,
  language,
  nameFormat,
  reconciling,
  onManage,
}: {
  row: Member;
  language: EntryLanguage;
  nameFormat: NameFormat;
  reconciling: boolean;
  onManage?: (origin: HTMLButtonElement) => void;
}) {
  const scope = useContext(PublishedMentionProfiles);
  const element = useRef<HTMLButtonElement>(null);
  const item = useRef<HTMLLIElement>(null);
  const { open, card } = useProfileTrigger(row.profile.id, scope, language, {
    key: row.profile.id,
    element,
    fallback: item,
  });
  const name = teammateName(row.profile, nameFormat);
  const content = (
    <>
      <span aria-hidden="true" className="timeline-avatar">
        <ProfileAvatar profile={row.profile}>{initials(name)}</ProfileAvatar>
      </span>
      <span>
        <strong>
          <CustomStatusName person={row.profile} language={language}>
            {name}
          </CustomStatusName>
        </strong>
        {(row.schemeGuest || row.profile.isGuest) && (
          <small className="channel-member-guest">{copy[language].guest}</small>
        )}
        {row.schemeAdmin && (
          <small className="channel-member-guest">
            {channelMemberManagementCopy[language].admin}
          </small>
        )}
        <span className="channel-member-handle">@{row.profile.username}</span>
      </span>
    </>
  );
  return (
    <li
      ref={item}
      className={onManage ? "channel-member-managed-row" : undefined}
      data-channel-list-row={row.profile.id}
      tabIndex={-1}
    >
      {open ? (
        <button
          className="channel-member-row"
          type="button"
          ref={element}
          aria-haspopup="dialog"
          onClick={(event) => open(event.currentTarget)}
        >
          {content}
        </button>
      ) : (
        <span className="channel-member-row">{content}</span>
      )}
      {onManage && (
        <MemberRowAction
          label={channelMemberManagementCopy[language].actions(name)}
          busy={reconciling}
          open={onManage}
        />
      )}
      {card}
    </li>
  );
}
