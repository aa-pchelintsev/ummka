import {
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { ChannelEventNotice } from "../mattermost/account-channel-events.ts";
import {
  type IntegrationCard,
  receivedAttachmentCards,
} from "../mattermost/integration-cards.ts";
import type { DraftLocation } from "../mattermost/native-rest.ts";
import { MessageAuthorAvatar } from "./MessageAuthorAvatar.tsx";
import { type Invitation, OutsideMention } from "./OutsideMention.tsx";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import { PublishedPostBody } from "./PublishedPostBody.tsx";
import { PublishedPostCards } from "./PublishedPostCards.tsx";
import { initials } from "./profile-initials.ts";
import {
  type PublishedBlock,
  publishedInlineText,
} from "./published-post-document.ts";
import {
  integrationCardBody,
  integrationCardFields,
  integrationCardHeading,
  visibleMessageBlocks,
} from "./published-post-summary.ts";
import { useTimelinePostFormat } from "./TimelinePost.tsx";

import { isTimelineAtEnd } from "./timeline-viewport.ts";

export type PrivateNotice = {
  id: number;
  at: number;
  text: string;
  dismiss?: () => void;
  controls?: ReactNode;
  focus: { target?: number | string };
  group?: string | symbol;
  personal?: {
    postId: string;
    channelId: string;
    revision: number;
    commands?: ReturnType<
      typeof import("../mattermost/personal-card-actions.ts").takePersonalActions
    >;
    order: number;
    updatedAt: number;
    username: string | null;
    cards: readonly IntegrationCard[];
    invitation?: Invitation;
  };
};
const empty: readonly PrivateNotice[] = [];
const key = (place: DraftLocation) =>
  JSON.stringify([place.channelId, place.rootId ?? null]);

// An image without alt text only contributes a generated fallback link.
// Temporary replies have no persisted source for an image preview.
function hasPersonalContent(blocks: readonly PublishedBlock[]): boolean {
  return blocks.some((block) => {
    if ("children" in block)
      return Boolean(publishedInlineText(block.children).trim());
    if (block.kind === "quote") return hasPersonalContent(block.blocks);
    if (block.kind === "list")
      return block.items.some(
        (item) => item.taskMarker || hasPersonalContent(item.blocks),
      );
    if (block.kind === "table")
      return [block.header, ...block.rows].some((row) =>
        row.some((cell) => publishedInlineText(cell).trim()),
      );
    return true;
  });
}

export function privateMessages() {
  const conversations = new Map<string, PrivateNotice[]>();
  const listeners = new Set<() => void>();
  const seen = new Map<string, number>();
  const acknowledged = new Map<string, string>();
  let id = 0;
  // A repeated creation must not undo a dismissal. Keep only the ID after removal.
  const places = new Map<
    string,
    { room: string; at: number; order: number; lastEdit: number } | null
  >();
  function publish(room: string, next: PrivateNotice[]) {
    if (next.length) conversations.set(room, next);
    else conversations.delete(room);
    for (const notify of listeners) notify();
  }
  function dismiss(postId: string) {
    const room = places.get(postId)?.room;
    places.set(postId, null);
    if (room)
      conversations
        .get(room)
        ?.find((row) => row.personal?.postId === postId)
        ?.personal?.commands?.retire();
    if (room)
      publish(
        room,
        (conversations.get(room) ?? []).filter(
          (row) => row.personal?.postId !== postId,
        ),
      );
  }
  return {
    receive(event: Extract<ChannelEventNotice, { kind: "personalPost" }>) {
      const { postId } = event;
      if (event.change === "deleted") return dismiss(postId);
      const room = key({
        channelId: event.channelId,
        rootId: event.rootId ?? undefined,
      });
      const rows = conversations.get(room) ?? [];
      const location = places.get(postId);
      const previous = rows.find((row) => row.personal?.postId === postId);
      if (
        event.change === "created"
          ? places.has(postId)
          : location?.room !== room || event.at < location.lastEdit
      ) {
        if (event.commands !== previous?.personal?.commands)
          event.commands?.retire();
        return;
      }
      event.commands?.accept();
      previous?.personal?.commands?.retire();
      const at = location?.at ?? event.at;
      // Transient cards have no persisted source for the protected image reader.
      const cards = receivedAttachmentCards(event.attachments).filter(
        (card) =>
          card.authorName?.trim() ||
          integrationCardHeading(card).text ||
          hasPersonalContent(integrationCardBody(card).blocks) ||
          hasPersonalContent(visibleMessageBlocks(card.pretext)) ||
          card.footer?.trim() ||
          (event.commands && card.actions?.length) ||
          integrationCardFields(card).some(
            (field) => field.title.trim() || hasPersonalContent(field.blocks),
          ),
      );

      // A hidden reply keeps its original place in the live timeline. A
      // new presentation ID lets a later visible edit alert a historical view.
      const presentation = previous?.id ?? ++id;
      const order = location?.order ?? presentation;
      // Creation can have a plugin-supplied timestamp. Only edits use the server clock.
      places.set(postId, {
        room,
        at,
        order,
        lastEdit: event.change === "edited" ? event.at : 0,
      });
      if (
        !cards.length &&
        !hasPersonalContent(visibleMessageBlocks(event.message))
      ) {
        event.commands?.retire();
        if (previous)
          publish(
            room,
            rows.filter((row) => row !== previous),
          );
        return;
      }
      const existing = previous?.personal?.invitation;
      const mentions = event.outsideMentions;
      const unchanged =
        existing &&
        mentions &&
        (["userIds", "usernames", "restrictedUsernames"] as const).every(
          (key) =>
            JSON.stringify(existing[key]) === JSON.stringify(mentions[key]),
        );
      const row: PrivateNotice = {
        id: presentation,
        at,
        focus: previous?.focus ?? {},
        text: event.message,
        dismiss: () => dismiss(postId),
        personal: {
          postId,
          channelId: event.channelId,
          revision: (previous?.personal?.revision ?? 0) + 1,
          commands: event.commands,
          order,
          updatedAt: event.at,
          username: event.username,
          invitation: unchanged
            ? existing
            : mentions && {
                ...mentions,
                channelId: event.channelId,
                rootId: event.rootId ?? undefined,
                added: [],
                checking: new Set(),
                busy: false,
                status: "",
              },
          cards,
        },
      };
      publish(
        room,
        previous ? rows.map((r) => (r === previous ? row : r)) : [...rows, row],
      );
    },
    // Only the displayed version may start or complete a membership change.
    updateInvitation(current: Invitation, next: Invitation) {
      const room = key(current);
      const rows = conversations.get(room);
      if (!rows?.some((row) => row.personal?.invitation === current))
        return false;
      publish(
        room,
        rows.map((row) =>
          row.personal?.invitation === current
            ? { ...row, personal: { ...row.personal, invitation: next } }
            : row,
        ),
      );
      return true;
    },
    hasPersonal(channelId: string) {
      for (const place of places.values())
        if (place && JSON.parse(place.room)[0] === channelId) return true;
      return false;
    },
    discardPersonal(channelId?: string, rootId?: string) {
      const thread =
        channelId && rootId ? key({ channelId, rootId }) : undefined;
      const matches = (room: string) =>
        thread
          ? room === thread
          : !channelId || JSON.parse(room)[0] === channelId;
      for (const [postId, place] of places)
        if (place && matches(place.room)) places.set(postId, null);
      for (const [room, rows] of conversations) {
        if (!matches(room)) continue;
        const kept = rows.filter((row) => !row.personal);
        if (kept.length === rows.length) continue;
        for (const row of rows) row.personal?.commands?.retire();
        publish(room, kept);
      }
    },
    add(
      place: DraftLocation,
      text: string,
      dismissible = false,
      group?: string | symbol,
    ) {
      const room = key(place);
      const noticeId = ++id;
      const remove = () => {
        const rows = conversations.get(room);
        if (rows?.some((notice) => notice.id === noticeId))
          publish(
            room,
            rows.filter((notice) => notice.id !== noticeId),
          );
      };
      publish(room, [
        ...(conversations.get(room) ?? []),
        {
          id: noticeId,
          at: Date.now(),
          focus: {},
          text,
          group,
          ...(dismissible && { dismiss: remove }),
        },
      ]);
      return {
        remove,
        update(text: string, controls: ReactNode) {
          const rows = conversations.get(room);
          if (rows?.some((notice) => notice.id === noticeId))
            publish(
              room,
              rows.map((notice) =>
                notice.id === noticeId ? { ...notice, text, controls } : notice,
              ),
            );
        },
      };
    },
    seenThrough(room: string) {
      return seen.get(room);
    },
    markSeen(room: string, id: number) {
      seen.set(room, Math.max(id, seen.get(room) ?? 0));
    },
    acknowledge(place: DraftLocation, revision: string) {
      const room = key(place);
      if (acknowledged.get(room) === revision) return;
      acknowledged.set(room, revision);
      for (const listener of listeners) listener();
    },
    acknowledgedRevision(place: DraftLocation) {
      return acknowledged.get(key(place));
    },
    read(place: DraftLocation) {
      return conversations.get(key(place)) ?? empty;
    },
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
}

export const PrivateMessages = createContext<ReturnType<
  typeof privateMessages
> | null>(null);
const noop = () => () => {};
export function usePrivateMessages(place?: DraftLocation) {
  const store = useContext(PrivateMessages);
  return useSyncExternalStore(store?.subscribe ?? noop, () =>
    store && place ? store.read(place) : empty,
  );
}
export function usePrivateMessageWindow(
  place: DraftLocation | undefined,
  liveFeed?: RefObject<{ getScrollPane(): HTMLElement | null } | null>,
) {
  const messages = usePrivateMessages(place);
  const latest = messages.at(-1);
  const room = place && key(place);
  const store = useContext(PrivateMessages);
  const saved = room ? store?.seenThrough(room) : undefined;
  // A server event can reach an unopened room. Local messages predating
  // the first visit keep their existing behavior.
  const baseline = { room, id: saved ?? latest?.id ?? 0, personal: saved ?? 0 };
  const seen = useRef(baseline);
  const threshold = seen.current.room === room ? seen.current : baseline;
  const [atEnd, setAtEnd] = useState(true);
  useLayoutEffect(() => {
    if (!room || !store) return;
    seen.current = threshold;
    store.markSeen(room, seen.current.id);
    if (!latest) return;
    const pane = liveFeed?.current?.getScrollPane();
    const update = () => {
      const end = Boolean(pane && isTimelineAtEnd(pane));
      if (end) {
        seen.current.id = latest.id;
        seen.current.personal = latest.id;
        store.markSeen(room, latest.id);
      }
      setAtEnd(end);
    };
    update();
    pane?.addEventListener("scroll", update, { passive: true });
    return () => pane?.removeEventListener("scroll", update);
  }, [latest, room, liveFeed, store, threshold]);
  const receipt = messages
    .filter(
      (notice) =>
        !notice.personal && notice.text !== "" && notice.controls == null,
    )
    .at(-1);
  const fresh = receipt && receipt.id > threshold.id ? receipt : undefined;
  const active = messages.find((notice) => notice.controls != null);
  const nearby =
    liveFeed && atEnd
      ? empty
      : messages.filter(
          (notice) =>
            (notice.personal && notice.id > threshold.personal) ||
            notice === fresh ||
            notice === active ||
            (notice.group !== undefined &&
              (notice.group === fresh?.group ||
                notice.group === active?.group)),
        );
  const lastNearby = nearby.at(-1)?.id;
  useLayoutEffect(() => {
    if (room && lastNearby !== undefined) store?.markSeen(room, lastNearby);
  }, [store, room, lastNearby]);
  if (!nearby.length)
    return { feed: liveFeed ? messages : empty, nearby: empty };
  return {
    feed: liveFeed
      ? messages.filter(
          (notice) =>
            (!notice.controls && !notice.dismiss) || !nearby.includes(notice),
        )
      : empty,
    nearby,
  };
}

export function PrivateMessagesWithoutHistory({
  channelId,
  locale,
}: {
  channelId: string;
  locale: EntryLanguage;
}) {
  const personal = usePrivateMessageWindow({ channelId });
  return <HistoricalPrivateMessage notices={personal.nearby} locale={locale} />;
}

export function HistoricalPrivateMessage({
  notices,
  locale,
  timeZone,
}: {
  notices: readonly PrivateNotice[];
  locale: EntryLanguage;
  timeZone?: string;
}) {
  return notices.length ? (
    <section
      aria-label={locale === "ru" ? "Личные ответы" : "Private responses"}
      className="historical-private-message"
      onFocus={(event) => {
        const tray = event.currentTarget;
        const bounds = tray.getBoundingClientRect();
        const item = event.target.getBoundingClientRect();
        if (item.top < bounds.top) tray.scrollTop += item.top - bounds.top;
        else if (item.bottom > bounds.bottom)
          tray.scrollTop += item.bottom - bounds.bottom;
      }}
    >
      {notices.map((notice) => (
        <PrivateSystemMessage
          key={notice.id}
          notice={notice}
          locale={locale}
          timeZone={timeZone}
        />
      ))}
    </section>
  ) : null;
}

function replyFocusTarget(element: HTMLElement) {
  const pane = element.closest(".channels-thread, .channels-conversation");
  return (
    pane?.querySelector<HTMLElement>(
      ".draft-box > textarea:not([hidden]):not(:disabled):not([readonly])",
    ) ??
    pane?.querySelector<HTMLElement>(
      ".channels-pane-head h1[tabindex], .channels-pane-head h2[tabindex], .channels-pane-head button:not(:disabled)",
    )
  );
}

function replyControls(node: HTMLElement) {
  return Array.from(
    node.querySelectorAll<HTMLElement>("button, a[href], [tabindex]"),
  );
}

function captureReplyFocus(
  node: HTMLElement | null,
  focus: PrivateNotice["focus"],
) {
  if (!node) return;

  const current = document.activeElement;
  if (!(current instanceof HTMLElement)) return;
  // A portal trigger can own the dialog itself or the listbox inside it.
  if (!node.contains(current) && !current.closest("dialog")) return;
  const candidates = replyControls(node);
  const index = candidates.findIndex((control) => {
    if (control === current) return true;
    const id = control.getAttribute("aria-controls");
    return id && document.getElementById(id)?.contains(current);
  });
  if (index >= 0) {
    focus.target = candidates[index].dataset.commandFocus ?? index;
    const fallback = replyFocusTarget(node);
    const pane = node.closest(".timeline-scroll");
    // Transfer focus during this commit only, including the channel scroller's fallback.
    queueMicrotask(() => {
      if (
        focus.target !== undefined &&
        (document.activeElement === document.body ||
          document.activeElement === pane) &&
        fallback?.isConnected
      )
        fallback.focus({ preventScroll: true });
      delete focus.target;
    });
  }
}

// Reset only the bot controls on an edit. The adjacent invitation can
// still own a confirmation dialog or a pending membership check.
function PrivateCards({
  article,
  notice,
  locale,
  authorName,
}: {
  article: RefObject<HTMLElement | null>;
  notice: PrivateNotice;
  locale: EntryLanguage;
  authorName: string;
}) {
  const { focus, personal } = notice;
  useLayoutEffect(
    () => () => captureReplyFocus(article.current, focus),
    [article, focus],
  );
  return personal ? (
    <PublishedPostCards
      personal={personal}
      cards={personal.cards}
      locale={locale}
      authorName={authorName}
    />
  ) : null;
}

export function PrivateSystemMessage({
  notice,
  locale,
  timeZone,
}: {
  notice: PrivateNotice;
  locale: EntryLanguage;
  timeZone?: string;
}) {
  const article = useRef<HTMLElement>(null);
  const { focus } = notice;
  useLayoutEffect(() => {
    const node = article.current;
    if (node) return () => captureReplyFocus(node, focus);
  }, [focus]);
  useLayoutEffect(() => {
    const node = article.current;
    if (!node) return;
    if (
      focus.target !== undefined &&
      (document.activeElement === document.body ||
        document.activeElement ===
          node.closest(".channel-timeline")?.querySelector(".timeline-scroll"))
    ) {
      const actions = replyControls(node);
      const target =
        typeof focus.target === "string"
          ? actions.find(
              (control) => control.dataset.commandFocus === focus.target,
            )
          : actions[focus.target];
      const next =
        target ??
        actions.find((control) => control.hasAttribute("data-command-focus")) ??
        actions[0] ??
        replyFocusTarget(node);
      next?.focus({
        preventScroll: true,
      });
    }
    delete focus.target;
  });
  const store = useContext(PrivateMessages);
  const bot = notice.personal?.username;
  const system = bot || (locale === "ru" ? "Система" : "System");
  const visibility =
    locale === "ru" ? "Видно только вам" : "Only visible to you";
  const { clock } = useTimelinePostFormat(locale, timeZone);
  const date = new Date(notice.at);
  const valid = Number.isFinite(date.getTime());
  const time = valid
    ? clock.format(date)
    : locale === "ru"
      ? "Дата неизвестна"
      : "Unknown date";
  return (
    <article
      ref={article}
      className="timeline-post private-system-message"
      data-dismissible={notice.dismiss ? true : undefined}
      aria-label={`${system}, ${time}, ${visibility}`}
    >
      {bot ? (
        <MessageAuthorAvatar className="timeline-avatar" language={locale}>
          <ProfileAvatar>{initials(bot)}</ProfileAvatar>
        </MessageAuthorAvatar>
      ) : (
        <svg
          aria-hidden="true"
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.65"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v6m0-10v1" />
        </svg>
      )}
      <div className="timeline-post-body">
        <header>
          <strong>{system}</strong>
          {bot && (
            <span className="timeline-bot">
              {locale === "ru" ? "Бот" : "Bot"}
            </span>
          )}
          <time dateTime={valid ? date.toISOString() : undefined}>{time}</time>
          <small>{visibility}</small>
          {notice.dismiss && (
            <button
              type="button"
              className="private-notice-dismiss"
              aria-label={
                locale === "ru"
                  ? "Убрать личный ответ"
                  : "Dismiss private response"
              }
              onClick={(event) => {
                const target = replyFocusTarget(event.currentTarget);
                notice.dismiss?.();
                target?.focus({ preventScroll: true });
              }}
            >
              ×
            </button>
          )}
        </header>
        {notice.personal?.invitation && store ? (
          <OutsideMention
            invitation={notice.personal.invitation}
            update={store.updateInvitation}
            locale={locale}
          />
        ) : (
          notice.text && (
            <PublishedPostBody
              message={notice.text}
              locale={locale}
              authorName={system}
              inlineBlocks
            />
          )
        )}
        {notice.personal?.cards.length ? (
          <PrivateCards
            key={notice.personal.revision}
            article={article}
            notice={notice}
            locale={locale}
            authorName={system}
          />
        ) : null}
        {notice.controls}
      </div>
    </article>
  );
}
