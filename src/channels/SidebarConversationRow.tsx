import type { KeyboardEvent, MouseEvent } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { conversationRow } from "../mattermost/sidebar-rows.ts";
import { CustomStatusMark, useCustomUserStatus } from "./CustomUserStatus.tsx";
import { channelKindIconPaths } from "./channel-kind-icon-paths.ts";
import { AvatarPortrait, ProfileAvatar } from "./ProfileAvatar.tsx";
import { firstGrapheme } from "./profile-initials.ts";
import { useVisibleAvatarPresence } from "./use-visible-avatar-presence.ts";
import { workspaceCopy } from "./workspace-copy.ts";
import "./sidebar-conversation-row.css";

export function directInitial(name: string, language: EntryLanguage) {
  return firstGrapheme(
    firstGrapheme(name.trimStart()).toLocaleUpperCase(language),
  );
}

function RowIcon({
  name,
  title,
}: {
  name: keyof typeof channelKindIconPaths;
  title?: string;
}) {
  return (
    <svg
      className="sidebar-conversation-row__icon"
      aria-hidden="true"
      data-tooltip={title}
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={channelKindIconPaths[name]} />
    </svg>
  );
}

export function SidebarConversationRow({
  row,
  language,
  choose,
  picked,
  pick,
  moveHandle,
}: {
  row: ReturnType<typeof conversationRow>;
  language: EntryLanguage;
  choose: (id: string, event: MouseEvent<HTMLButtonElement>) => void;
  picked?: boolean;
  pick?: (event: KeyboardEvent<HTMLButtonElement>) => void;
  moveHandle?: boolean;
}) {
  const text = workspaceCopy[language];
  const profile = row.kind === "D" && !row.archived ? row.profile : undefined;
  const customStatus = useCustomUserStatus(profile, language);
  const { badge, setTarget } = useVisibleAvatarPresence(profile);
  const description = [badge && text.presence[badge], customStatus?.description]
    .filter(Boolean)
    .join(". ");
  const hasMentions = row.mentions > 0;
  const activity = hasMentions
    ? text.formatMentions(row.mentions)
    : row.unread
      ? text.unread
      : "";
  const name = [
    row.title,
    row.archived && text.archived,
    row.muted && text.muted,
    activity,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button
      className="sidebar-conversation-row"
      type="button"
      aria-label={name}
      aria-description={
        row.kind === "P" ? text.privateChannel : description || undefined
      }
      data-tooltip={row.title}
      data-tooltip-overflow=".sidebar-conversation-row__label"
      aria-current={row.current ? "page" : undefined}
      data-surface={row.current ? "selected-navigation" : undefined}
      data-unread={row.unread || undefined}
      data-muted={row.muted || undefined}
      aria-pressed={picked || undefined}
      data-picked={picked || undefined}
      data-sidebar-room-id={moveHandle ? row.id : undefined}
      onClick={(event) => choose(row.id, event)}
      onKeyDown={pick}
    >
      {row.archived ? (
        <RowIcon name="archive" title={text.archived} />
      ) : row.kind === "D" ? (
        <AvatarPortrait
          className="sidebar-conversation-row__initial"
          ref={setTarget}
          presence={badge}
          aria-hidden="true"
        >
          <ProfileAvatar profile={profile}>
            {directInitial(row.displayName, language)}
          </ProfileAvatar>
        </AvatarPortrait>
      ) : (
        <RowIcon
          name={row.kind === "P" ? "lock" : row.kind === "G" ? "group" : "hash"}
        />
      )}
      {customStatus ? (
        <span className="custom-user-status-name">
          <span className="sidebar-conversation-row__label">{row.title}</span>
          <CustomStatusMark status={customStatus} />
        </span>
      ) : (
        <span className="sidebar-conversation-row__label">{row.title}</span>
      )}
      {hasMentions ? (
        <span className="sidebar-conversation-row__count" aria-hidden="true">
          {row.mentions}
        </span>
      ) : (
        row.unread && (
          <span className="sidebar-conversation-row__dot" aria-hidden="true" />
        )
      )}
    </button>
  );
}
