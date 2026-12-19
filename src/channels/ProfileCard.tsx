import {
  type ReactNode,
  type Ref,
  type RefCallback,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AnchoredMenuLabel } from "../controls/AnchoredMenuLabel.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { ChannelProfile } from "../mattermost/channel-profiles.ts";
import { CopyMark } from "./CopyMark.tsx";
import { CustomStatusDetail } from "./CustomUserStatus.tsx";
import { HideGuestTags, useAccountHourCycle } from "./display-preferences.ts";
import { AvatarPortrait, ProfileAvatar } from "./ProfileAvatar.tsx";
import { copyToClipboard, useClipboardGrant } from "./post-action-scope.ts";
import { firstGrapheme } from "./profile-initials.ts";
import { profileLocalClock, profileTimeCopy } from "./profile-local-time.ts";
import { useMinuteClock } from "./use-minute-clock.ts";
import type { OwnPresence } from "./use-own-presence.ts";
import { workspaceCopy } from "./workspace-copy.ts";
import "./profile-card.css";

const labels = {
  en: {
    bot: "Bot",
    guest: "Guest",
    admin: "System Admin",
    copyEmail: "Copy email address",
    copied: "Email address copied",
    failed: "Couldn’t copy the email address",
    lastSeen: "Last online",
  },
  ru: {
    bot: "Бот",
    guest: "Гость",
    admin: "Сис. админ.",
    copyEmail: "Скопировать почту",
    copied: "Почта скопирована",
    failed: "Не удалось скопировать почту",
    lastSeen: "Был(а) в сети",
  },
};

export function ProfileCard({
  name,
  profile,
  title,
  username,
  note,
  language,
  presence,
  lastActiveTime,
  lastActivityAt,
  description,
  timeZone,
  readerZone,
  className,
  body,
  refreshing,
  children,
}: {
  name?: string;
  profile?: ChannelProfile;
  title: string;
  username?: string;
  note?: string;
  language: EntryLanguage;
  presence?: OwnPresence;
  lastActiveTime?: boolean;
  lastActivityAt?: number;
  description?: string | null;
  timeZone?: string;
  readerZone?: string;
  className?: string;
  body?: Ref<HTMLDivElement>;
  refreshing?: boolean;
  children: ReactNode;
}) {
  const text = labels[language];
  const heading = useRef<HTMLHeadingElement>(null);
  const retainFocus = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    return () => {
      if (node.contains(document.activeElement))
        heading.current?.focus({ preventScroll: true });
    };
  }, []);
  const hourCycle = useAccountHourCycle();
  const lastSeen =
    lastActiveTime &&
    lastActivityAt &&
    lastActivityAt > 0 &&
    lastActivityAt < Date.now() - 60_000
      ? new Intl.DateTimeFormat(language, {
          dateStyle: "medium",
          timeStyle: "short",
          hourCycle,
        }).format(lastActivityAt)
      : undefined;
  const activity = lastSeen || presence;
  const reservedRows = profile?.isBot
    ? undefined
    : Number(Boolean(activity)) + Number(Boolean(timeZone));
  const hideGuests = useContext(HideGuestTags);
  const badges = [];
  if (name && profile?.isBot) badges.push(text.bot);
  if (name && profile?.isGuest && !hideGuests) badges.push(text.guest);
  const admin = name && profile?.cardDetails?.systemAdmin;
  const email = name && profile?.cardDetails?.email;
  const waiting = refreshing && name && !profile?.isBot && !email;
  const showDescription = description?.trim() && (
    <p className="profile-card-description">{description}</p>
  );
  return (
    <div
      className={
        className ? `profile-card-body ${className}` : "profile-card-body"
      }
      ref={body}
    >
      <div className="profile-card-identity">
        <AvatarPortrait className="profile-card-portrait" presence={presence}>
          <span
            className="timeline-avatar profile-card-avatar"
            aria-hidden="true"
            data-empty={!name || undefined}
          >
            <ProfileAvatar profile={name ? profile : undefined}>
              {name && firstGrapheme(name)}
            </ProfileAvatar>
          </span>
        </AvatarPortrait>
        <div>
          <h3
            ref={heading}
            tabIndex={-1}
            title={title}
            aria-label={
              badges.length ? [title, ...badges].join(" ") : undefined
            }
          >
            {title}
          </h3>
          {(username || badges.length > 0 || admin) && (
            <p
              className="profile-card-username"
              title={username && `@${username}`}
            >
              {username && <bdi>@{username}</bdi>}
              {badges.map((badge) => (
                <span
                  key={badge}
                  className="profile-card-badge"
                  aria-hidden="true"
                >
                  {badge}
                </span>
              ))}
              {admin && <span className="profile-card-role">{text.admin}</span>}
            </p>
          )}
        </div>
      </div>
      <div className="profile-card-details">
        {!profile?.isBot && showDescription}
        {name && <CustomStatusDetail person={profile} language={language} />}
        {profile?.isBot && showDescription}
        {note && !waiting && <p role="status">{note}</p>}
        {children}
        {(activity || timeZone || email || waiting) && (
          <div className="profile-card-facts" data-rows={reservedRows}>
            {activity && (
              <p className="profile-card-last-active">
                {lastSeen ? (
                  <span>
                    {text.lastSeen}{" "}
                    <time
                      dateTime={new Date(lastActivityAt ?? 0).toISOString()}
                    >
                      {lastSeen}
                    </time>
                  </span>
                ) : (
                  presence && workspaceCopy[language].presence[presence]
                )}
              </p>
            )}
            {timeZone && (
              <ProfileLocalTime
                language={language}
                timeZone={timeZone}
                readerZone={readerZone}
              />
            )}
            {waiting ? (
              <span className="profile-card-pending" role="status">
                {note}
              </span>
            ) : (
              email && (
                <ProfileEmail
                  key={email}
                  retainFocus={retainFocus}
                  address={email}
                  language={language}
                />
              )
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function ProfileEmail({
  retainFocus,
  address,
  language,
}: {
  retainFocus: RefCallback<HTMLElement>;
  address: string;
  language: EntryLanguage;
}) {
  const { allowed, clipboardGrant } = useClipboardGrant();
  const [status, setStatus] = useState<"ready" | "copied" | "failed">("ready");
  const text = labels[language];
  useEffect(() => {
    if (status === "ready") return;
    const timer = setTimeout(() => setStatus("ready"), 2500);
    return () => clearTimeout(timer);
  }, [status]);
  async function copy(button: HTMLButtonElement) {
    const grant = clipboardGrant.current;
    const current = () =>
      grant !== null && clipboardGrant.current === grant && button.isConnected;
    try {
      if (await copyToClipboard(address, current)) {
        if (current()) setStatus("copied");
      }
    } catch {
      if (current()) setStatus("failed");
    }
  }
  return (
    <div className="profile-card-email" ref={retainFocus}>
      <svg
        aria-hidden="true"
        width="14"
        height="14"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      >
        <rect x="1.5" y="4" width="17" height="12" rx="2" />
        <path d="m2 5 8 6 8-6" />
      </svg>
      <AnchoredMenuLabel as="bdi" text={address} />
      {allowed && (
        <button
          type="button"
          ref={retainFocus}
          className="post-code-copy-button"
          title={text.copyEmail}
          aria-label={text.copyEmail}
          onClick={(event) => void copy(event.currentTarget)}
        >
          <CopyMark status={status} />
        </button>
      )}
      <span role="status" className="profile-card-clock-description">
        {status === "ready" ? "" : text[status]}
      </span>
    </div>
  );
}

function ProfileLocalTime({
  language,
  timeZone,
  readerZone,
}: {
  language: EntryLanguage;
  timeZone: string;
  readerZone?: string;
}) {
  const hourCycle = useAccountHourCycle();
  const format = useMemo(
    () => profileLocalClock(language, timeZone, readerZone, hourCycle),
    [language, timeZone, readerZone, hourCycle],
  );
  const now = useMinuteClock();
  const { clock, difference } = format(now);
  const text = profileTimeCopy[language];
  return (
    <p className="profile-card-local-time">
      <svg
        aria-hidden="true"
        width="14"
        height="14"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      >
        <circle cx="10" cy="10" r="7.25" />
        <path d="M10 6v4l2.75 1.75" />
      </svg>
      <span>
        {text.title} <time dateTime={new Date(now).toISOString()}>{clock}</time>
      </span>
      {difference && (
        <span>
          <bdi aria-hidden="true">({difference})</bdi>
          <span className="profile-card-clock-description">
            {text.difference} {difference}
          </span>
        </span>
      )}
    </p>
  );
}
