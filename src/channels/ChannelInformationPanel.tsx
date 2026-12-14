import { useId, useLayoutEffect, useRef } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { StatusPerson } from "../mattermost/custom-user-status.ts";
import { desktopNotificationSound } from "../mattermost/desktop-notification-sound.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { BookmarkIcon } from "./BookmarkIcon.tsx";
import { bookmarkCopy } from "./ChannelBookmarksPanel.tsx";
import { ChannelFieldText } from "./ChannelFieldText.tsx";
import { FileIcon, filePanelCopy } from "./ChannelFilesPanel.tsx";
import { ContextPanelGroup, ContextPanelRow } from "./ContextPanelGroup.tsx";
import { ContextPanelHeader } from "./ContextPanelHeader.tsx";
import { CustomStatusDetail } from "./CustomUserStatus.tsx";
import { collectionCopy } from "./collection-copy.ts";
import { channelPanelBack } from "./context-panel-copy.ts";
import { PaneSizeToggle } from "./PaneWidthControls.tsx";
import { CollectionMark } from "./PostCollectionPane.tsx";
import { type SectionValue, useInfoRead } from "./use-info-read.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import "./channel-information.css";

const labels = {
  ru: {
    open: "Сведения о канале",
    title: "О канале",
    close: "Закрыть сведения о канале",
    name: "Название",
    status: "Статус",
    header: "Заголовок",
    purpose: "Описание",
    members: "Участники",
    notifications: "Уведомления",
    loading: "Загрузка…",
    offline: "Нет связи",
    failed: "Не удалось загрузить",
    retry: "Повторить",
    muted: "Канал приглушён",
    mutedGroup: "Беседа приглушена",
    custom: "Своя настройка канала",
    customGroup: "Своя настройка беседы",
    defaults: "Как в настройках аккаунта",
  },
  en: {
    open: "Channel info",
    title: "About this channel",
    close: "Close channel info",
    name: "Name",
    status: "Status",
    header: "Header",
    purpose: "Description",
    members: "Members",
    notifications: "Notifications",
    loading: "Loading…",
    offline: "Offline",
    failed: "Couldn’t load",
    retry: "Try again",
    muted: "Channel muted",
    mutedGroup: "Conversation muted",
    custom: "Custom channel setting",
    customGroup: "Custom conversation setting",
    defaults: "Follows your account settings",
  },
};
export function channelInformationTitle(language: EntryLanguage) {
  return labels[language].title;
}

type Room = TeamSidebar["data"]["channels"][number];
type Props = {
  panelId?: string;
  account: Pick<WorkspaceConnection, "readChannelNotifications">;
  count: { value: SectionValue<number>; retry: () => void };
  channel: Room;
  directProfile?: StatusPerson;
  name: string;
  language: EntryLanguage;
  online: boolean;
  openPins: () => void;
  openFiles?: () => void;
  openBookmarks: () => void;
  focusRow: "pins" | "members" | "files" | "bookmarks" | undefined;
  openMembers: () => void;
  notifications: ((opener: HTMLButtonElement) => void) | undefined;
  notificationRevision: number;
  denied: () => void;
  close: () => void;
  sessionIssue: (reason: "session" | "unauthorized") => void;
};
function summary(
  {
    account,
    channel: p,
  }: Awaited<ReturnType<WorkspaceConnection["readChannelNotifications"]>>,
  group: boolean,
  language: EntryLanguage,
) {
  const t = labels[language];
  if (p.markUnread === "mention") return group ? t.mutedGroup : t.muted;
  // Reply flags apply only with an own level, which already counts as custom.
  const fields = ["desktop", "push", "ignoreChannelMentions"] as const;
  const custom =
    p.channelAutoFollowThreads === "on" ||
    !desktopNotificationSound(account, p).inherited ||
    fields.some((key) => p[key] !== undefined && p[key] !== "default");
  return custom ? (group ? t.customGroup : t.custom) : t.defaults;
}
export function MembersIcon() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    >
      <circle cx="9" cy="8" r="3.25" />
      <path d="M2 20v-1.5a7 7 0 0 1 14 0V20M16 5a3.25 3.25 0 0 1 0 6M18 14a6 6 0 0 1 4 5.5" />
    </svg>
  );
}

export function HeaderMembersButton({
  language,
  expanded,
  control,
  count,
  onClick,
}: {
  language: EntryLanguage;
  expanded: boolean;
  control: React.RefObject<HTMLButtonElement | null>;
  count: number | null;
  onClick: () => void;
}) {
  const label = labels[language].members;
  return (
    <button
      ref={control}
      type="button"
      className="channels-icon-action pane-header-action channel-member-count"
      aria-expanded={expanded}
      aria-label={count === null ? label : `${label} · ${count}`}
      data-tooltip={label}
      onClick={onClick}
    >
      <MembersIcon />
      {count !== null && <span>{count}</span>}
    </button>
  );
}
function InformationIcon() {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
    >
      <circle cx="12" cy="12" r="8.75" />
      <path d="M12 10.5v6M12 7.5v.25" strokeLinecap="round" />
    </svg>
  );
}
export function ChannelInformationButton({
  language,
  expanded,
  onClick,
  control,
}: {
  language: EntryLanguage;
  expanded: boolean;
  onClick: () => void;
  control: React.RefObject<HTMLButtonElement | null>;
}) {
  return (
    <button
      ref={control}
      type="button"
      className="channels-icon-action pane-header-action channel-information-trigger"
      data-tooltip={labels[language].open}
      aria-label={labels[language].open}
      aria-expanded={expanded}
      onClick={onClick}
    >
      <InformationIcon />
    </button>
  );
}
export function ChannelInformationPanel({
  panelId,
  account,
  count,
  channel,
  directProfile,
  name,
  language,
  online,
  openPins,
  openFiles,
  openBookmarks,
  focusRow,
  openMembers,
  notifications,
  notificationRevision,
  close,
  sessionIssue,
  denied,
}: Props) {
  const t = labels[language],
    id = useId(),
    heading = useRef<HTMLHeadingElement>(null),
    pins = useRef<HTMLButtonElement>(null),
    bookmarks = useRef<HTMLButtonElement>(null),
    files = useRef<HTMLButtonElement>(null),
    members = useRef<HTMLButtonElement>(null);
  const rule = useInfoRead(
    notifications ? channel.id : null,
    online,
    (s) => account.readChannelNotifications(channel.id, s),
    sessionIssue,
    denied,
    notificationRevision,
  );
  useLayoutEffect(() => {
    const control = focusRow
      ? { members, pins, files, bookmarks }[focusRow]
      : heading;
    (control.current ?? heading.current)?.focus({ preventScroll: true });
  }, [focusRow]);
  function status(v: SectionValue<unknown>) {
    return v.status === "failed" || v.status === "denied"
      ? t.failed
      : v.status === "offline"
        ? t.offline
        : t.loading;
  }
  return (
    <aside
      className="channels-thread channel-information channel-context-pane"
      id={panelId}
      aria-labelledby={id}
    >
      <ContextPanelHeader
        id={id}
        heading={heading}
        title={t.title}
        subtitle={name}
        icon={<InformationIcon />}
        back={{
          label: channelPanelBack[language].conversation,
          run: close,
          compactOnly: true,
        }}
        close={{ label: t.close, run: close }}
        actions={<PaneSizeToggle />}
      />
      <div data-update-content className="channel-information-body">
        {[
          [t.name, name],
          [t.header, channel.header],
          [t.purpose, channel.purpose],
        ].map(
          ([title, value]) =>
            value && (
              <section key={title}>
                <h3>{title}</h3>
                {title === t.name ? (
                  <p>{value}</p>
                ) : (
                  <ChannelFieldText
                    source={value}
                    locale={language}
                    channel={name}
                    channelId={channel.id}
                  />
                )}
              </section>
            ),
        )}
        <CustomStatusDetail
          heading={t.status}
          person={directProfile}
          language={language}
        />
        <ContextPanelGroup>
          <ContextPanelRow
            icon={<MembersIcon />}
            title={t.members}
            inlineDetail={count.value.status === "ready"}
            ref={members}
            onClick={openMembers}
            detail={
              <small role="status">
                {count.value.status === "ready"
                  ? count.value.value
                  : status(count.value)}
              </small>
            }
          />
          {count.value.status === "failed" && (
            <button type="button" onClick={count.retry}>
              {t.retry}
            </button>
          )}
          <ContextPanelRow
            ref={pins}
            icon={<CollectionMark kind="pins" />}
            title={collectionCopy[language].pins}
            onClick={openPins}
          />
          {openFiles && (
            <ContextPanelRow
              ref={files}
              icon={<FileIcon />}
              title={filePanelCopy[language].title}
              onClick={openFiles}
            />
          )}
          <ContextPanelRow
            ref={bookmarks}
            icon={<BookmarkIcon />}
            title={bookmarkCopy[language].title}
            onClick={openBookmarks}
          />
          {notifications && (
            <>
              <ContextPanelRow
                icon={
                  <svg
                    aria-hidden="true"
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M18 9a6 6 0 0 0-12 0c0 7-2.5 7.5-2.5 9h17c0-1.5-2.5-2-2.5-9ZM10 21a2.5 2.5 0 0 0 4 0" />
                  </svg>
                }
                title={t.notifications}
                onClick={(event) => notifications(event.currentTarget)}
                detail={
                  <small>
                    {rule.value.status === "ready"
                      ? summary(
                          rule.value.value,
                          channel.kind === "G",
                          language,
                        )
                      : status(rule.value)}
                  </small>
                }
              />
              {rule.value.status === "failed" && (
                <button type="button" onClick={rule.retry}>
                  {t.retry}
                </button>
              )}
            </>
          )}
        </ContextPanelGroup>
      </div>
    </aside>
  );
}
