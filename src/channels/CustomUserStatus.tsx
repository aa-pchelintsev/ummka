import {
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { StatusPerson } from "../mattermost/custom-user-status.ts";
import {
  type Calendar,
  dayStart,
  statusCalendar,
  statusDay,
} from "../mattermost/status-calendar.ts";
import mattermostEmoji from "./assets/mattermost.png";
import { useAccountHourCycle } from "./display-preferences.ts";
import { PublishedInlineEmoji } from "./PublishedInlineEmoji.tsx";
import { ProfileCardSettings } from "./profile-card-settings.ts";
import "./custom-user-status.css";

const wakeTimes = new Map<number, Set<() => void>>();
const dayMillis = 86_400_000;
const unsubscribe = () => {};
let timer: ReturnType<typeof setTimeout> | undefined;

function scheduleWake() {
  clearTimeout(timer);
  if (!wakeTimes.size) return;
  const next = Math.min(...wakeTimes.keys());
  timer = setTimeout(
    () => {
      const now = Date.now();
      for (const [expiry, listeners] of wakeTimes) {
        if (expiry > now) continue;
        wakeTimes.delete(expiry);
        for (const listener of listeners) listener();
      }
      scheduleWake();
    },
    Math.min(Math.max(0, next - Date.now()), 2_147_483_647),
  );
}

function watchTime(expiry: number, listener: () => void) {
  let listeners = wakeTimes.get(expiry);
  if (!listeners) {
    listeners = new Set();
    wakeTimes.set(expiry, listeners);
    scheduleWake();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size && wakeTimes.get(expiry) === listeners) {
      wakeTimes.delete(expiry);
      scheduleWake();
    }
  };
}

function statusExpiry(
  expiry: number,
  today: number,
  calendar: Calendar,
  language: EntryLanguage,
  timeZone?: string,
  hourCycle?: "h12" | "h23",
) {
  const end = dayStart(calendar, expiry);
  const days = (end - today) / dayMillis;
  const time = new Intl.DateTimeFormat(language, {
    hour:
      hourCycle === "h23" || (hourCycle === undefined && language === "ru")
        ? "2-digit"
        : "numeric",
    minute: "2-digit",
    hourCycle,
    timeZone,
  }).format(expiry);
  if (!days) return language === "ru" ? `До ${time}` : `Until ${time}`;
  const date =
    days === 1
      ? language === "ru"
        ? "завтра"
        : "Tomorrow"
      : new Intl.DateTimeFormat(language, {
          month: "long",
          day: "numeric",
          year:
            new Date(today).getUTCFullYear() === new Date(end).getUTCFullYear()
              ? undefined
              : "numeric",
          timeZone,
        }).format(expiry);
  return language === "ru" ? `До ${date}, ${time}` : `Until ${date} at ${time}`;
}

export function statusExpiryLabel(
  expiry: number,
  now: number,
  language: EntryLanguage,
  timeZone: string,
  hourCycle?: "h12" | "h23",
) {
  const calendar = statusCalendar(timeZone);
  return statusExpiry(
    expiry,
    statusDay(calendar, now).startedAt,
    calendar,
    language,
    timeZone,
    hourCycle,
  );
}

export function statusEmojiName(name: string) {
  // Mattermost also accepts names made entirely of underscores.
  return /^_+$/u.test(name) ? name : name.replace(/_+/gu, " ").trim();
}

export function useCustomUserStatus(
  person: StatusPerson | undefined,
  language: EntryLanguage,
) {
  const { statusProfiles: profiles, readerZone } =
    useContext(ProfileCardSettings);
  const hourCycle = useAccountHourCycle();
  const id = person?.id;
  const status = useSyncExternalStore(
    useCallback(
      (listener) =>
        id && profiles ? profiles.subscribeStatus(id, listener) : unsubscribe,
      [id, profiles],
    ),
    () => (person && profiles ? profiles.statusFor(person) : null),
  );
  const expiry = status?.expiresAt ?? null;
  const calendar = statusCalendar(readerZone);
  const now = Date.now();
  const nextWake =
    expiry !== null && expiry > now
      ? Math.min(expiry, statusDay(calendar, now).endsAt)
      : null;
  const today = useSyncExternalStore(
    useCallback(
      (listener) =>
        nextWake === null ? unsubscribe : watchTime(nextWake, listener),
      [nextWake],
    ),
    () => {
      const current = Date.now();
      return expiry !== null && expiry > current
        ? statusDay(calendar, current).startedAt
        : null;
    },
  );
  return useMemo(() => {
    if (!status || (expiry !== null && today === null)) return null;
    const until =
      expiry !== null && today !== null
        ? statusExpiry(expiry, today, calendar, language, readerZone, hourCycle)
        : undefined;
    const emojiName = statusEmojiName(status.emoji);
    const hint = [status.text, until].filter(Boolean).join("\n");
    const description = [status.text || emojiName, until]
      .filter(Boolean)
      .join("\n");
    return { ...status, until, emojiName, hint, description };
  }, [status, expiry, today, calendar, language, readerZone, hourCycle]);
}

type VisibleStatus = ReturnType<typeof useCustomUserStatus>;

export function StatusEmoji({ name }: { name: string }) {
  if (name.toLowerCase() === "mattermost")
    return (
      <img
        className="published-inline-emoji"
        src={mattermostEmoji}
        alt=""
        draggable={false}
      />
    );
  return <PublishedInlineEmoji name={name} literal="💬" />;
}

export function CustomStatusMark({
  status,
  inControl = false,
}: {
  status: VisibleStatus;
  inControl?: boolean;
}) {
  if (!status) return null;
  return (
    <span
      className="custom-user-status-mark"
      aria-hidden="true"
      data-tooltip={inControl ? undefined : status.hint}
      data-in-control={inControl || undefined}
    >
      <StatusEmoji name={status.emoji} />
    </span>
  );
}

export function CustomStatusName({
  person,
  language,
  children,
  descriptionId,
}: {
  person?: StatusPerson;
  language: EntryLanguage;
  children: ReactNode;
  descriptionId?: string;
}) {
  const status = useCustomUserStatus(person, language);
  if (!status) return children;
  return (
    <span className="custom-user-status-name">
      <bdi>{children}</bdi>
      <CustomStatusMark status={status} />
      <span
        className="inbox-sr"
        id={descriptionId}
        hidden={Boolean(descriptionId)}
      >
        {status.description}
      </span>
    </span>
  );
}

export function CustomStatusDetail({
  person,
  language,
  heading,
}: {
  person?: StatusPerson;
  language: EntryLanguage;
  heading?: string;
}) {
  const status = useCustomUserStatus(person, language);
  if (!status) return null;
  const detail = (
    <div className="custom-user-status-detail">
      <span
        className="custom-user-status-emoji"
        role="img"
        aria-label={status.emojiName}
      >
        <StatusEmoji name={status.emoji} />
      </span>
      {status.hint && (
        <div>
          {status.text && <bdi>{status.text}</bdi>}
          {status.expiresAt !== null && (
            <time dateTime={new Date(status.expiresAt).toISOString()}>
              {status.until}
            </time>
          )}
        </div>
      )}
    </div>
  );
  return heading ? (
    <section>
      <h3>{heading}</h3>
      {detail}
    </section>
  ) : (
    detail
  );
}
