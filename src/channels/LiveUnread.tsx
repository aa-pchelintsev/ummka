import { type Ref, useSyncExternalStore } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { TimelineMessage } from "./conversation-rows.ts";
import type { LiveUnread } from "./live-unread.ts";
import { setTimelineScrollTop } from "./timeline-viewport.ts";

const labels = {
  en: {
    jump: "New messages",
    latest: "Jump to latest message",
    latestReply: "Jump to latest reply",
    savedReply: "Jump to last saved reply",
    saved: "Jump to last saved message",
    channel: "Unread messages",
    thread: "Unread replies",
    newPost: "New message below.",
    newPosts: "New messages below.",
    newReply: "New reply below.",
    newReplies: "New replies below.",
  },
  ru: {
    jump: "Новые сообщения",
    latest: "К последнему сообщению",
    latestReply: "К последнему ответу",
    savedReply: "К последнему сохранённому ответу",
    saved: "К последнему сохранённому сообщению",
    channel: "Непрочитанные сообщения",
    thread: "Непрочитанные ответы",
    newPost: "Новое сообщение ниже.",
    newPosts: "Новые сообщения ниже.",
    newReply: "Новый ответ ниже.",
    newReplies: "Новые ответы ниже.",
  },
};
const noSubscribe = () => () => {};
const noSnapshot = () => null;

export function useLiveUnread(
  unread: LiveUnread | undefined,
  rows: readonly TimelineMessage[],
) {
  const state = useSyncExternalStore(
    unread?.subscribe ?? noSubscribe,
    unread?.getSnapshot ?? noSnapshot,
  );
  const marker = state?.boundary.size
    ? rows.find((row) => !row.outgoing && state.boundary.has(row.id))?.id
    : undefined;
  return {
    marker,
    first: state?.fresh.keys().next().value,
    count: state?.fresh.size ?? 0,
  };
}

export function LiveUnreadDivider({
  language,
  thread,
}: {
  language: EntryLanguage;
  thread?: boolean;
}) {
  const label = labels[language][thread ? "thread" : "channel"];
  return (
    <div className="timeline-unread-divider" data-live-unread>
      <hr className="timeline-unread-status" aria-label={label} />
      <span aria-hidden="true">{label}</span>
    </div>
  );
}

export function LiveUnreadStatus({
  language,
  count,
  thread,
}: {
  language: EntryLanguage;
  count: number;
  thread?: boolean;
}) {
  return (
    <span
      aria-live="polite"
      aria-atomic="true"
      className="timeline-unread-status"
    >
      {count
        ? labels[language][
            thread
              ? count === 1
                ? "newReply"
                : "newReplies"
              : count === 1
                ? "newPost"
                : "newPosts"
          ]
        : ""}
    </span>
  );
}

export function updateEndJump(
  pane: HTMLElement,
  jump?: HTMLButtonElement | null,
) {
  if (!jump) return;
  const hide =
    jump.hasAttribute("data-only-away") &&
    pane.scrollHeight - pane.clientHeight - pane.scrollTop < 180;
  if (hide && document.activeElement === jump)
    pane.focus({ preventScroll: true });
  jump.hidden = hide;
}

export function TimelineEndJump({
  language,
  jump,
  mode,
  pending,
  onlyAway,
  buttonRef,
}: {
  language: EntryLanguage;
  jump: () => void;
  mode: "jump" | "latest" | "saved" | "latestReply" | "savedReply";
  pending: boolean;
  onlyAway: boolean;
  buttonRef: Ref<HTMLButtonElement>;
}) {
  const fresh = mode === "jump";
  const label = labels[language][mode];
  return (
    <button
      className="timeline-unread-jump"
      type="button"
      data-fresh={fresh || undefined}
      data-only-away={onlyAway || undefined}
      aria-label={fresh ? undefined : label}
      data-tooltip={fresh ? undefined : label}
      aria-busy={pending || undefined}
      aria-disabled={pending || undefined}
      ref={buttonRef}
      onClick={pending ? undefined : jump}
    >
      {pending ? (
        <span className="timeline-jump-progress" aria-hidden="true" />
      ) : (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 5v14m6-6-6 6-6-6" />
        </svg>
      )}
      {fresh && label}
    </button>
  );
}

export function focusLiveUnread(
  pane: HTMLElement,
  first: string,
  loaded = false,
) {
  const article = pane.querySelector<HTMLElement>(
    `article[data-post-id="${CSS.escape(first)}"]`,
  );
  const divider = pane.querySelector<HTMLElement>("[data-live-unread]");
  const marked = divider?.nextElementSibling;
  const top = pane.getBoundingClientRect().top;
  const jumpToDivider =
    divider &&
    (loaded ? marked === article : divider.getBoundingClientRect().top >= top);
  const row = jumpToDivider ? marked : article;
  if (!(row instanceof HTMLElement)) return false;
  const offset = Math.min(95, pane.clientHeight * 0.17);
  const target = jumpToDivider ? divider : row;
  setTimelineScrollTop(
    pane,
    Math.max(
      loaded ? 0 : pane.scrollTop,
      pane.scrollTop + target.getBoundingClientRect().top - top - offset,
    ),
  );
  row.focus({ preventScroll: true });
  return true;
}
