import {
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { isAndroid } from "../build-platform.ts";
import { isChannelJoin } from "../mattermost/channel-event-details.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import type { TimelineMessage } from "./conversation-rows.ts";
import { useAccountTimeZone } from "./display-preferences.ts";
import { OutgoingBodies, type OutgoingBody } from "./PostBodyDisclosure.tsx";
import {
  type PrivateNotice,
  PrivateSystemMessage,
} from "./PrivateSystemMessages.tsx";
import {
  captureSystemEventFocus,
  EventProfileFocus,
  type EventProfileGroup,
  type GroupedMember,
  type MemberEventGroup,
  PresentEventProfile,
  useEventProfileDialog,
} from "./SystemEvent.tsx";
import type { TimelineAuthor } from "./TimelinePost.tsx";

import {
  OwnPublishedPost,
  type PostSurface,
  timelinePostPresentation,
} from "./use-own-published-post.ts";

export function captureTimelineDayFocus(
  control?: HTMLElement,
  regrouped = true,
) {
  const eventFocus = captureSystemEventFocus(control);
  if (eventFocus)
    return (pane: Element) => eventFocus(pane)?.focus({ preventScroll: true });
  const post = control?.closest<HTMLElement>("article[data-post-id]");
  if (!regrouped && !post?.dataset.outgoing) return;
  const postId = post?.dataset.postId;
  if (!control || !post || !postId) return;
  const href = control.getAttribute("href");
  const action = control.getAttribute("data-post-focus");
  const attributes =
    href !== null
      ? (["href", "class"] as const)
      : action !== null
        ? (["data-post-focus"] as const)
        : (["aria-label", "name", "type"] as const);
  const values = attributes.map((name) => control.getAttribute(name));
  const label = control.textContent?.trim();
  const tag = CSS.escape(control.localName);
  function matchingControls(row: HTMLElement) {
    return Array.from(row.querySelectorAll<HTMLElement>(tag)).filter(
      (candidate) =>
        attributes.every(
          (name, index) => candidate.getAttribute(name) === values[index],
        ) &&
        (href !== null ||
          action !== null ||
          candidate.textContent?.trim() === label),
    );
  }
  const index = control === post ? -1 : matchingControls(post).indexOf(control);
  const selection =
    control instanceof HTMLTextAreaElement
      ? {
          start: control.selectionStart,
          end: control.selectionEnd,
          direction: control.selectionDirection,
        }
      : undefined;
  return (pane: Element) => {
    const row =
      pane.querySelector<HTMLElement>(
        `article[data-post-id="${CSS.escape(postId)}"]`,
      ) ??
      pane.querySelector<HTMLElement>(
        `article[data-local-id="${CSS.escape(postId)}"]`,
      );
    if (!row) return;
    const candidate = index < 0 ? undefined : matchingControls(row)[index];
    const target =
      candidate && !candidate.closest("[inert], [hidden], :disabled")
        ? candidate
        : row;
    target.focus({ preventScroll: true });
    if (
      !candidate &&
      control.hasAttribute("data-published-disclosure-action")
    ) {
      // The new day group measures overflow in a layout effect. Its button
      // mounts on the next commit, before the browser paints.
      queueMicrotask(() => {
        if (document.activeElement !== row || !pane.contains(row)) return;
        const button = row.querySelector<HTMLElement>(
          "[data-published-disclosure-action]",
        );
        if (button && !button.closest("[inert], [hidden], :disabled"))
          button.focus({ preventScroll: true });
      });
    }
    if (selection && target instanceof HTMLTextAreaElement)
      target.setSelectionRange(
        selection.start,
        selection.end,
        selection.direction,
      );
  };
}

function eligibleMemberEvent(post: TimelineMessage) {
  return !post.outgoing &&
    (isChannelJoin(post.type) ||
      post.type === "system_add_to_channel" ||
      post.type === "system_add_guest_to_chan") &&
    post.channelEvent?.kind === "member" &&
    !post.rootId &&
    !post.isPinned &&
    post.threadSummary?.replyCount === 0 &&
    !post.reactions?.length &&
    !post.cards?.length &&
    !post.attachments?.fileIds?.length &&
    !post.attachments?.files?.length &&
    !post.attachments?.redactedFileCount &&
    !post.editAt &&
    (!post.displayPriority || post.displayPriority === "standard")
    ? post
    : undefined;
}

type Props = {
  notices?: readonly PrivateNotice[];
  surface?: PostSurface;
  messages: readonly TimelineMessage[];
  locale: string;
  timeZone?: string;
  author: TimelineAuthor;
  boundary?: { index: number; node: ReactNode };
  groupStarts?: ReadonlySet<string | null | undefined>;
  eventJumpId?: string;
  unknownDate: string;
  separateEvents?: ReadonlySet<string | undefined>;
  children: (
    post: TimelineMessage,
    continuation: boolean,
    hasContinuation: boolean,
    group?: MemberEventGroup,
  ) => ReactNode;
};

function separatesGroup(post: Pick<LocalPost, "fromWebhook" | "type">) {
  return (
    post.fromWebhook !== false ||
    post.type.startsWith("system_") ||
    post.type === "burn_on_read"
  );
}

// A plain composer submission already has enough information to group it.
// Failed attempts retain their own heading and recovery controls.
function groupMember(row: TimelineMessage) {
  const local = row.outgoing;
  if (!local) return row;
  if (
    (local.state.kind !== "sending" && local.state.kind !== "delivered") ||
    local.publication?.priority ||
    local.publication?.props
  )
    return undefined;
  return {
    ...row,
    channelId: local.channelId,
    rootId: local.rootId,
    displayPriority: "standard",
    fromWebhook: false,
    type: "",
    aiAttribution: { kind: "none" } as const,
  };
}

function continues(
  previous: ReturnType<typeof groupMember>,
  post: ReturnType<typeof groupMember>,
  author: TimelineAuthor,
) {
  if (
    !previous ||
    !post ||
    previous.channelId !== post.channelId ||
    previous.rootId !== post.rootId ||
    previous.userId !== post.userId ||
    post.createAt < previous.createAt ||
    post.createAt - previous.createAt >= 300_000 ||
    post.editAt > 0 ||
    post.displayPriority !== "standard" ||
    previous.displayPriority === undefined ||
    separatesGroup(previous) ||
    separatesGroup(post)
  )
    return false;
  const before = previous.aiAttribution;
  const current = post.aiAttribution;
  if (
    !before ||
    !current ||
    (isAndroid && author(post.userId)?.isBot !== false)
  )
    return false;
  return current.kind === "none"
    ? before.kind === "none"
    : !current.hasUsername &&
        before.kind === "source" &&
        before.userId === current.userId;
}

function calendarDay(stamp: number, format: Intl.DateTimeFormat) {
  const date = new Date(stamp);
  return Number.isFinite(date.getTime()) ? format.format(date) : null;
}

export function TimelineDays({
  messages,
  notices: deliveries = [],
  surface = "channel",
  locale,
  timeZone: zone,
  author,
  boundary,
  separateEvents,
  groupStarts,
  eventJumpId,
  unknownDate,
  children,
}: Props) {
  const own = useContext(OwnPublishedPost);
  const accountZone = useAccountTimeZone();
  const timeZone = zone ?? accountZone;
  const [outgoingBodies] = useState(() => new Map<string, OutgoingBody>());
  const [revealedIds, setRevealedIds] = useState(() => new Set<string>());
  const remember = useCallback((ids: readonly string[]) => {
    setRevealedIds((previous) => new Set([...previous, ...ids]));
  }, []);
  const newlyVisible: string[] = [];

  const [focusGroup, setProfileGroup] = useState<EventProfileGroup | null>(
    null,
  );
  const dialog = useEventProfileDialog(messages, setProfileGroup);
  // Removing a focused button does not reliably dispatch blur. The dialog
  // holds its own group while open; only a live profile control needs this hold.
  useLayoutEffect(() => {
    if (!focusGroup || dialog.group) return;
    const profile = document.activeElement?.closest("[data-event-profile]");
    if (
      profile?.closest<HTMLElement>("article[data-system-event]")?.dataset
        .postId !== focusGroup.id
    )
      setProfileGroup(null);
  });
  const profileGroup = dialog.group ?? focusGroup;
  const formats = useMemo(
    () => ({
      key: new Intl.DateTimeFormat("sv-SE", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        timeZone,
      }),
      full: new Intl.DateTimeFormat(locale, { dateStyle: "full", timeZone }),
      label: new Intl.DateTimeFormat(locale, {
        weekday: "long",
        month: "long",
        day: "numeric",
        timeZone,
      }),
    }),
    [locale, timeZone],
  );
  const messageDays = useMemo(
    () => messages.map((post) => calendarDay(post.createAt, formats.key)),
    [messages, formats.key],
  );
  type Day = {
    key: string;
    calendar: string;
    full: string;
    label: string;
    iso?: string;
    rows: (
      | {
          post: TimelineMessage;
          continuation: boolean;
          group?: MemberEventGroup;
        }
      | { node: ReactNode }
    )[];
  };
  const days: Day[] = [];
  const occurrences = new Map<string, number>();
  let day: Day | undefined;
  let previous: ReturnType<typeof groupMember>;
  function dayFor(stamp: number, key = calendarDay(stamp, formats.key)) {
    const calendar = key ?? "unknown";
    const valid = key !== null;
    if (day?.calendar !== calendar) {
      const date = new Date(stamp);
      previous = undefined;
      const full = valid ? formats.full.format(date) : unknownDate;
      const occurrence = occurrences.get(calendar) ?? 0;
      occurrences.set(calendar, occurrence + 1);
      day = {
        key: `${calendar}-${occurrence}`,
        calendar,
        full,
        iso: valid ? date.toISOString() : undefined,
        label: valid ? formats.label.format(date) : unknownDate,
        rows: [],
      };
      days.push(day);
    }
    return { day, calendar, valid };
  }
  // Keep the store in delivery order for historical alerts.
  const notices = [...deliveries].sort(
    (a, b) =>
      a.at - b.at || (a.personal?.order ?? a.id) - (b.personal?.order ?? b.id),
  );
  let pending = 0;
  function insertNotices(before: number) {
    while (pending < notices.length && notices[pending].at < before) {
      const notice = notices[pending++];
      dayFor(notice.at).day.rows.push({
        node: (
          <PrivateSystemMessage
            key={`system-${notice.id}`}
            notice={notice}
            locale={locale === "ru" ? "ru" : "en"}
            timeZone={timeZone}
          />
        ),
      });
      previous = undefined;
    }
  }
  for (let index = 0; index < messages.length; index++) {
    const post = messages[index];
    if (index === boundary?.index) {
      day?.rows.push({ node: boundary.node });
      previous = undefined;
    }
    insertNotices(post.createAt);
    const {
      day: currentDay,
      calendar,
      valid,
    } = dayFor(post.createAt, messageDays[index]);
    const presentation = own && timelinePostPresentation(post, own, surface);
    const member = groupMember(presentation?.post ?? post);
    const reading = presentation?.reading?.kind;
    const first =
      separateEvents &&
      !separateEvents.has(post.id) &&
      valid &&
      (!profileGroup || profileGroup.id !== post.id || profileGroup.members)
        ? eligibleMemberEvent(post)
        : undefined;
    if (first && separateEvents) {
      const joined = isChannelJoin(first.type);
      const members = new Map<string, GroupedMember>();
      for (let nextIndex = index; nextIndex < messages.length; nextIndex++) {
        const next = eligibleMemberEvent(messages[nextIndex]);
        if (
          next?.channelEvent?.kind !== "member" ||
          next.type !== first.type ||
          (!joined &&
            (next.userId !== first.userId ||
              next.createAt - first.createAt >= 300_000)) ||
          next.channelId !== first.channelId ||
          (nextIndex > index &&
            (nextIndex === boundary?.index ||
              groupStarts?.has(next.id) ||
              next.id === eventJumpId)) ||
          separateEvents.has(next.id) ||
          (nextIndex > index && next.id === profileGroup?.id) ||
          (profileGroup?.id === post.id &&
            !profileGroup.members?.has(next.id)) ||
          next.createAt < first.createAt ||
          (notices[pending]?.at ?? Infinity) < next.createAt ||
          messageDays[nextIndex] !== calendar ||
          members.has(next.channelEvent.memberId)
        )
          break;
        members.set(next.channelEvent.memberId, {
          ...next.channelEvent,
          postId: next.id,
        });
      }
      if (members.size >= (joined ? 2 : 3)) {
        const participants = [...members.values()];
        const ids = participants.map((member) => member.postId);
        const expanded = ids.some((id) => revealedIds.has(id));
        if (expanded) {
          for (const id of ids) if (!revealedIds.has(id)) newlyVisible.push(id);
        }
        currentDay.rows.push({
          post,
          continuation: false,
          group: {
            members: participants,
            expanded,
            reveal: remember,
          },
        });
        index += members.size - 1;
        previous = undefined;
        continue;
      }
    }
    currentDay.rows.push({
      post,
      continuation:
        !groupStarts?.has(post.id) &&
        reading !== "deleted" &&
        reading !== "unavailable" &&
        continues(previous, member, author),
    });
    previous = valid ? member : undefined;
  }
  insertNotices(Infinity);
  // Pagination can expose new names in a revealed group. Remember them even
  // if a reply or unread divider later splits them into a different row.
  useLayoutEffect(() => {
    if (newlyVisible.length) remember(newlyVisible);
  });
  return (
    <PresentEventProfile value={separateEvents ? dialog.present : null}>
      <OutgoingBodies value={outgoingBodies}>
        <EventProfileFocus.Provider value={setProfileGroup}>
          {boundary?.index === 0 && boundary.node}
          {days.map(({ key, full, label, iso, rows }) => (
            <div key={key} className="timeline-day-group">
              <div className="timeline-day">
                {iso ? (
                  <time
                    dateTime={iso}
                    aria-description={full}
                    data-tooltip={full}
                  >
                    {label}
                  </time>
                ) : (
                  <span>{label}</span>
                )}
              </div>
              {rows.map((row, index) => {
                if ("node" in row) return row.node;
                const next = rows[index + 1];
                return children(
                  row.post,
                  row.continuation,
                  !!next && "continuation" in next && next.continuation,
                  row.group,
                );
              })}
            </div>
          ))}
          {boundary &&
            boundary.index > 0 &&
            boundary.index === messages.length &&
            boundary.node}
        </EventProfileFocus.Provider>
      </OutgoingBodies>
      {dialog.card}
    </PresentEventProfile>
  );
}
