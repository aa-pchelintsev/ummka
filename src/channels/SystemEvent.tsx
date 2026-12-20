import {
  createContext,
  type Dispatch,
  Fragment,
  type ReactNode,
  type SetStateAction,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import {
  channelChangeField,
  eventProfileIds,
  isChannelJoin,
} from "../mattermost/channel-event-details.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { ChannelChange } from "./ChannelChange.tsx";
import { channelKindIconPaths } from "./channel-kind-icon-paths.ts";
import { HideGuestTags } from "./display-preferences.ts";
import {
  ParticipantProfileDialog,
  type ProfileTriggerScope,
  useProfileTrigger,
} from "./ParticipantProfileDialog.tsx";
import { RenderPostEmoticons } from "./PublishedInlineEmoji.tsx";
import {
  PersonReference,
  PublishedMentionProfiles,
} from "./PublishedMention.tsx";
import { withMentionPrefix } from "./published-mentions.ts";
import type { TimelineAuthor } from "./TimelinePost.tsx";
import "./system-event.css";

type Member = Extract<
  NonNullable<LocalPost["channelEvent"]>,
  { kind: "member" }
>;

export type GroupedMember = Member & { postId: string };

export type MemberEventGroup = {
  members: readonly GroupedMember[];
  expanded: boolean;
  reveal: (ids: readonly string[]) => void;
};

export type EventProfileGroup = { id: string; members?: ReadonlySet<string> };
export const EventProfileFocus = createContext<Dispatch<
  SetStateAction<EventProfileGroup | null>
> | null>(null);
type EventProfileRequest = {
  id: string;
  postId: string;
  group: EventProfileGroup;
  origin: HTMLButtonElement;
  scope: ProfileTriggerScope;
  locale: EntryLanguage;
};
export const PresentEventProfile = createContext<
  ((request: EventProfileRequest) => void) | null
>(null);

const groupControlSelector = "[data-event-members]";

function eventArticle(list: Element, id: string) {
  return list
    .querySelector(`[data-post-id="${CSS.escape(id)}"]`)
    ?.closest<HTMLElement>("article");
}

function profileControl(list: Element, key: string) {
  return list.querySelector<HTMLElement>(
    `[data-event-profile="${CSS.escape(key)}"]`,
  );
}

// A history update may move a participant or the disclosure into a new row.
export function captureSystemEventFocus(control?: HTMLElement) {
  const row = control?.closest<HTMLElement>("article[data-system-event]");
  const postId = row?.dataset.postId;
  if (!row || !postId || !control) return;
  const profile = control.dataset.eventProfile;
  const anchors = control.matches(groupControlSelector)
    ? Array.from(
        row.querySelectorAll<HTMLElement>(".system-event__anchor"),
        (anchor) => anchor.getAttribute("data-post-id") ?? "",
      )
    : undefined;
  return (list: Element) => {
    const article = eventArticle(list, postId);
    if (profile) return profileControl(list, profile) ?? article;
    if (anchors) {
      const current = article?.querySelector<HTMLElement>(groupControlSelector);
      if (current) return current;
      for (const id of anchors) {
        const button = eventArticle(list, id)?.querySelector<HTMLElement>(
          groupControlSelector,
        );
        if (button) return button;
      }
    }
    return article;
  };
}

export function useEventProfileDialog(
  messages: readonly Pick<LocalPost, "id" | "channelEvent" | "userId">[],
  holdFocus: (group: EventProfileGroup) => void,
) {
  const scope = useContext(PublishedMentionProfiles);
  const [opening, setOpening] = useState<
    EventProfileRequest & {
      returnControl: () => HTMLElement | null;
    }
  >();
  const post = opening && messages.find((row) => row.id === opening.postId);
  const active =
    opening &&
    scope &&
    scope.account === opening.scope.account &&
    scope.route === opening.scope.route &&
    !scope.account.lifetime.aborted &&
    post?.channelEvent &&
    eventProfileIds(post).includes(opening.id);
  useLayoutEffect(() => {
    if (opening && !active) setOpening(undefined);
  }, [opening, active]);
  function present(request: EventProfileRequest) {
    const list = request.origin.closest(".timeline-day-group")?.parentElement;
    const key = `${request.postId}/${request.id}`;
    setOpening({
      ...request,
      returnControl: () => {
        const article = list && eventArticle(list, request.postId);
        if (!article) return null;
        return (
          profileControl(article, key) ??
          article.querySelector<HTMLElement>(groupControlSelector) ??
          article
        );
      },
    });
  }
  return {
    present,
    group: active ? opening.group : undefined,
    card: active && (
      <ParticipantProfileDialog
        id={opening.id}
        origin={opening.origin}
        scope={scope}
        locale={opening.locale}
        returnControl={opening.returnControl}
        onClose={() => {
          if (opening.origin.isConnected) holdFocus(opening.group);
          setOpening(undefined);
        }}
      />
    ),
  };
}
export function useEventProfileFocus(
  id: string | undefined,
  members?: readonly GroupedMember[],
) {
  const hold = useContext(EventProfileFocus);
  return {
    onFocusCapture(event: React.FocusEvent<HTMLDivElement>) {
      if (
        !id ||
        !hold ||
        !(event.target instanceof Element) ||
        !event.target.closest('button[aria-haspopup="dialog"], dialog')
      )
        return;
      hold((current) =>
        current?.id === id
          ? current
          : {
              id,
              members:
                members && new Set(members.map((member) => member.postId)),
            },
      );
    },
    onBlurCapture(event: React.FocusEvent<HTMLDivElement>) {
      if (!hold || !id) return;
      const row = event.currentTarget;
      queueMicrotask(() => {
        if (!row.contains(row.ownerDocument.activeElement))
          hold((current) => (current?.id === id ? null : current));
      });
    },
  };
}

export function EventIcon({ type }: { type: string }) {
  const path = channelChangeField(type)
    ? "M4 20h4l10.5-10.5a2.83 2.83 0 1 0-4-4L4 16v4 M13.5 6.5l4 4"
    : /_(join|leave|add|remove)_/.test(type)
      ? channelKindIconPaths.group
      : "M3 12a9 9 0 1 0 18 0 9 9 0 0 0-18 0 M12 8h.01 M11 12h1v4h1";
  return (
    <svg
      className="system-event__icon"
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={path} />
    </svg>
  );
}

function Person({
  id,
  handle,
  author,
  locale,
  you,
  postId,
  group,
}: {
  id: string;
  handle: string;
  author: TimelineAuthor;
  locale: EntryLanguage;
  you?: boolean;
  postId: string;
  group: { id: string; members?: readonly GroupedMember[] };
}) {
  const scope = useContext(PublishedMentionProfiles);
  const present = useContext(PresentEventProfile);
  const person = author(id);
  const name = person?.name || handle;
  const label =
    you && scope?.userId === id
      ? locale === "ru"
        ? "вы"
        : "you"
      : name
        ? withMentionPrefix(name)
        : locale === "ru"
          ? "участник"
          : "member";
  const { open, card } = useProfileTrigger(person?.profile?.id, scope, locale);
  return open ? (
    <>
      <PersonReference
        data-self={scope?.userId === id || undefined}
        data-event-profile={`${postId}/${id}`}
        onClick={(event) => {
          const origin = event.currentTarget;
          open(
            origin,
            present && scope
              ? () =>
                  present({
                    id,
                    postId,
                    scope,
                    locale,
                    origin,
                    group: {
                      id: group.id,
                      members:
                        group.members &&
                        new Set(group.members.map((member) => member.postId)),
                    },
                  })
              : undefined,
          );
        }}
      >
        <bdi>{label}</bdi>
      </PersonReference>
      {card}
    </>
  ) : (
    <bdi>{label}</bdi>
  );
}

type EventProps = {
  post: LocalPost;
  author: TimelineAuthor;
  locale: EntryLanguage;
  eventGroup?: MemberEventGroup;
};

export function SystemEventText({
  timestamp,
  inThread,
  ...props
}: EventProps & {
  timestamp: ReactNode;
  inThread?: boolean;
}) {
  const { post, author, locale, eventGroup } = props;
  const data = post.channelEvent;
  if (!data) return null;
  const ru = locale === "ru";
  const person = (id: string, handle = "") => (
    <Person
      postId={post.id}
      group={{ id: post.id, members: eventGroup?.members }}
      id={id}
      handle={handle}
      author={author}
      locale={locale}
    />
  );
  if (data.kind === "conversion") {
    const members = data.memberIds;
    return (
      <>
        {ru && "Групповой чат стал закрытым каналом · Инициатор "}
        {person(post.userId)}
        {!ru && " created this private channel from a group chat"}
        {members.map((id, i) => (
          <Fragment key={id}>
            {i === 0
              ? ru
                ? " · Участники "
                : " with "
              : i < members.length - 1
                ? ", "
                : ru
                  ? " и "
                  : members.length > 2
                    ? ", and "
                    : " and "}
            {person(id)}
          </Fragment>
        ))}
        {!ru && "."} {timestamp}
      </>
    );
  }
  const actor = person(post.userId, data.actorName);
  const byline = (
    <span className="system-event__byline">
      {actor} {timestamp}
    </span>
  );
  switch (post.type) {
    case "system_leave_team":
      return ru ? (
        <>Выход из команды · {byline}</>
      ) : (
        <>
          {actor} left the team. {timestamp}
        </>
      );
    case "system_remove_from_team":
      return ru ? (
        <>Исключение из команды · {byline}</>
      ) : (
        <>
          {actor} was removed from the team. {timestamp}
        </>
      );
  }
  if (data.kind === "actor") {
    const actions: Record<string, string> = {
      system_channel_deleted: ru ? "Канал в архиве" : "Channel archived",
      system_channel_restored: ru ? "Канал восстановлен" : "Channel restored",
      system_convert_channel: ru
        ? "Канал стал закрытым"
        : "Channel made private",
    };
    return (
      <>
        {actions[post.type]} · {byline}
      </>
    );
  }
  if (data.kind === "translation") {
    const label = ru
      ? data.enabled
        ? "Автоперевод включён"
        : "Автоперевод выключен"
      : data.enabled
        ? "Auto-translation enabled"
        : "Auto-translation disabled";
    return (
      <>
        {label} · {byline}
      </>
    );
  }
  if (data.kind === "change")
    return (
      <RenderPostEmoticons value={false}>
        <ChannelChange
          key={post.id}
          post={post}
          change={data}
          locale={locale}
          authorName={author(post.userId)?.name || data.actorName}
          inThread={inThread}
        >
          {byline}
        </ChannelChange>
      </RenderPostEmoticons>
    );
  return (
    <>
      <MemberEventText {...props} data={data} actor={actor} /> {timestamp}
    </>
  );
}

function MemberEventText({
  post,
  author,
  locale,
  eventGroup,
  data,
  actor,
}: EventProps & { data: Member; actor: ReactNode }) {
  const members = eventGroup?.members;
  const expanded = eventGroup?.expanded;
  const revealed = useRef<HTMLSpanElement>(null);
  const keyboardOpening = useRef(false);
  useLayoutEffect(() => {
    const names = revealed.current;
    if (expanded && keyboardOpening.current && names)
      (names.querySelector("button") ?? names).focus();
    keyboardOpening.current = false;
  }, [expanded]);
  const self = useContext(PublishedMentionProfiles)?.userId;
  const hideGuests = useContext(HideGuestTags);
  const ru = locale === "ru";
  const group = { id: post.id, members };
  const member = (entry: Member & { postId?: string }, you = false) => (
    <Person
      postId={entry.postId ?? post.id}
      group={group}
      id={entry.memberId}
      handle={entry.memberName}
      author={author}
      locale={locale}
      you={you}
    />
  );
  switch (post.type) {
    case "system_join_team":
      return ru ? (
        <>{member(data)} теперь в команде.</>
      ) : (
        <>{member(data)} joined the team.</>
      );
    case "system_add_to_team":
      return ru ? (
        <>
          Теперь в команде {member(data, true)} · Инициатор {actor}
        </>
      ) : (
        <>
          {actor} added {member(data, true)} to the team.
        </>
      );
    case "system_leave_channel":
      return ru ? (
        <>Выход из канала · {member(data)}</>
      ) : (
        <>{member(data)} left the channel.</>
      );
    case "system_remove_from_channel":
      return ru ? (
        <>Исключение из канала · {member(data)}</>
      ) : (
        <>{member(data)} was removed from the channel.</>
      );
  }
  const joined = isChannelJoin(post.type);
  const first = joined
    ? data
    : (members?.find((p) => p.memberId === self) ?? data);
  const others = members?.filter((p) => p.memberId !== first.memberId) ?? [];
  const people = (
    <>
      {member(first, !joined)}
      {others.length === 1 ? (
        <>
          {ru ? " и " : " and "}
          {member(others[0], !joined)}
        </>
      ) : expanded ? (
        <span data-event-members ref={revealed} tabIndex={-1}>
          {others.map((p, index) => (
            <Fragment key={p.memberId}>
              {!ru && index === others.length - 1 ? ", and " : ", "}
              {member(p, !joined)}
            </Fragment>
          ))}
        </span>
      ) : (
        eventGroup &&
        others.length > 0 && (
          <>
            {" "}
            <button
              type="button"
              data-event-members
              className="system-event__link"
              aria-expanded={false}
              onClick={(event) => {
                keyboardOpening.current = event.detail === 0;
                eventGroup.reveal(
                  eventGroup.members.map((member) => member.postId),
                );
              }}
            >
              {ru ? `и ещё ${others.length}` : `and ${others.length} others`}
            </button>
          </>
        )
      )}
    </>
  );
  const guest =
    !hideGuests &&
    (post.type === "system_guest_join_channel" ||
      post.type === "system_add_guest_to_chan");
  const guestSuffix = others.length ? " as guests" : " as a guest";
  if (joined) {
    if (ru)
      return (
        <>
          {people} теперь в канале
          {guest && (others.length ? " как гости" : " как гость")}.
        </>
      );
    return (
      <>
        {people} joined the channel{guest && guestSuffix}.
      </>
    );
  }
  if (ru)
    return (
      <>
        {guest ? "Гости канала: " : "Теперь в канале "}
        {people} · Инициатор {actor}
      </>
    );
  return (
    <>
      {actor} added {people} to the channel{guest && guestSuffix}.
    </>
  );
}
