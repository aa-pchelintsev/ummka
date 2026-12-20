import {
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { isMobile } from "../build-platform.ts";
import type { EntryLanguage } from "../entry/language.ts";
import { isChannelSystemEvent } from "../mattermost/channel-event-details.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import type { ActivePostAttempt } from "../mattermost/post-activity.ts";
import { CustomStatusMark, useCustomUserStatus } from "./CustomUserStatus.tsx";
import type { TimelineMessage } from "./conversation-rows.ts";
import {
  DisplayPreferences,
  useAccountHourCycle,
  useAccountTimeZone,
} from "./display-preferences.ts";
import { MessageAuthorAvatar } from "./MessageAuthorAvatar.tsx";
import { OutgoingRecovery } from "./OutgoingRowActions.tsx";
import {
  OwnPostInlineEditor,
  PostVerificationLine,
} from "./OwnPublishedPost.tsx";
import { outgoingCopy } from "./outgoing-copy.ts";
import { ownPublishedPostCopy } from "./own-published-post-copy.ts";
import { useProfileTrigger } from "./ParticipantProfileDialog.tsx";
import { PostBodyDisclosure } from "./PostBodyDisclosure.tsx";
import { MessageFilesDisclosure } from "./PostImageDisclosure.tsx";
import { PostTimestamp } from "./PostTimestamp.tsx";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import { PublishedAttachments } from "./PublishedAttachments.tsx";
import {
  type MentionProfiles,
  PublishedMentionProfiles,
} from "./PublishedMention.tsx";
import { PublishedPostActions } from "./PublishedPostActions.tsx";
import { PublishedPostBody } from "./PublishedPostBody.tsx";
import { PublishedPostCards } from "./PublishedPostCards.tsx";
import { PublishedPostReactions } from "./PublishedPostReactions.tsx";
import {
  canUsePublishedPostActions,
  PostActionScope,
} from "./post-action-scope.ts";
import type { ProfileAvatarIdentity } from "./profile-avatar-store.ts";
import { ProfileCardSettings } from "./profile-card-settings.ts";
import { initials } from "./profile-initials.ts";
import { formatReplyCount } from "./reply-count.ts";
import {
  EventIcon,
  type MemberEventGroup,
  SystemEventText,
  useEventProfileFocus,
} from "./SystemEvent.tsx";
import { SearchPostHighlight } from "./search-post-highlight.ts";
import { useTimelinePostTouchLayout } from "./timeline-post-touch.ts";
import {
  OwnPublishedPost,
  timelinePostPresentation,
  timelinePostRevision,
} from "./use-own-published-post.ts";
import { PublishedReactions } from "./use-published-reactions.ts";
import "./grouped-posts.css";

const copy = {
  en: {
    unknown: "Unknown user",
    today: "today",
    edited: "edited",
    pinned: "Pinned",
    important: "Important",
    urgent: "Urgent",
    bot: "Bot",
    open: "Open thread",
    last: "Last reply",
  },
  ru: {
    unknown: "Неизвестный пользователь",
    today: "сегодня",
    edited: "изменено",
    pinned: "Закреплено",
    important: "Важно",
    urgent: "Срочно",
    bot: "Бот",
    open: "Открыть тред",
    last: "Последний ответ",
  },
} as const;
export function useTimelinePostFormat(locale: EntryLanguage, zone?: string) {
  const touch = useTimelinePostTouchLayout();
  const hourCycle = useAccountHourCycle();
  const accountZone = useAccountTimeZone();
  const timeZone = zone ?? accountZone;
  const format = useMemo(
    () => ({
      clock: new Intl.DateTimeFormat(locale, {
        hour: "numeric",
        minute: "2-digit",
        hourCycle,
        timeZone,
      }),
      date: new Intl.DateTimeFormat(locale, {
        day: "numeric",
        month: "long",
        timeZone,
      }),
      titleDate: new Intl.DateTimeFormat(locale, {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone,
      }),
      dayKey: new Intl.DateTimeFormat("sv-SE", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        timeZone,
      }),
    }),
    [hourCycle, locale, timeZone],
  );
  const today = touch ? format.dayKey.format(Date.now()) : null;
  return useMemo(
    () => ({ ...format, timeZone, today }),
    [format, timeZone, today],
  );
}

export type TimelineAuthor = (id: string) =>
  | {
      name: string;
      avatar?: ReactNode;
      profile?: ProfileAvatarIdentity;
      isBot?: boolean;
    }
  | undefined;

type ThreadSummary = NonNullable<LocalPost["threadSummary"]>;

export { formatReplyCount } from "./reply-count.ts";

function ReplyCount({
  summary,
  locale,
  time,
  author,
  open,
  expanded,
}: {
  summary: ThreadSummary;
  locale: EntryLanguage;
  time: Intl.DateTimeFormat;
  author: TimelineAuthor;
  open: () => void;
  expanded: boolean;
}) {
  const text = copy[locale];
  const count = formatReplyCount(summary.replyCount, locale);
  const when = new Date(summary.lastReplyAt);
  const last =
    summary.lastReplyAt > 0 && Number.isFinite(when.getTime())
      ? time.format(when)
      : null;
  const participants = Array.from(
    new Set(summary.participantIds?.slice(0, 3)),
  ).flatMap((id) => {
    const person = author(id);
    return person
      ? [
          <span className="timeline-avatar" key={id}>
            {person.avatar ?? (
              <ProfileAvatar profile={person.profile}>
                {initials(person.name)}
              </ProfileAvatar>
            )}
          </span>,
        ]
      : [];
  });
  return (
    <button
      type="button"
      className="timeline-thread-count"
      data-post-focus="thread-replies"
      aria-label={[`${text.open}, ${count}`, last && `${text.last}: ${last}`]
        .filter(Boolean)
        .join(", ")}
      aria-expanded={expanded}
      onClick={open}
    >
      {participants.length > 0 && (
        <span className="timeline-participants" aria-hidden="true">
          {participants}
        </span>
      )}
      {count}
      {last && <time dateTime={when.toISOString()}>{last}</time>}
      <svg
        width="13"
        height="13"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="m6 4 4 4-4 4"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}

function SendingClock({
  attempt,
  locale,
}: {
  attempt: ActivePostAttempt;
  locale: EntryLanguage;
}) {
  const { startedAt, finished } = attempt;
  const deadline = startedAt + 3_000;
  const subscribe = useCallback(
    (changed: () => void) => {
      if (finished.aborted) return () => {};
      const remaining = deadline - performance.now();
      const timer =
        remaining > 0
          ? window.setTimeout(changed, Math.ceil(remaining))
          : undefined;
      finished.addEventListener("abort", changed);
      return () => {
        finished.removeEventListener("abort", changed);
        window.clearTimeout(timer);
      };
    },
    [deadline, finished],
  );
  const visible = useSyncExternalStore(
    subscribe,
    () => !finished.aborted && performance.now() >= deadline,
  );
  if (!visible) return null;
  return (
    <span
      className="timeline-sending"
      role="img"
      aria-label={outgoingCopy[locale].sending}
    >
      <svg
        width="12"
        height="12"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="6" />
        <path d="M8 4v4l3 2" />
      </svg>
    </span>
  );
}

type TimelinePostProps = {
  post: TimelineMessage;
  locale: EntryLanguage;
  time: Intl.DateTimeFormat;
  menuDate?: Pick<
    ReturnType<typeof useTimelinePostFormat>,
    "date" | "dayKey" | "today"
  >;
  titleDate?: Intl.DateTimeFormat;
  author: TimelineAuthor;
  ownName?: string;
  focusable?: boolean;
  addressed?: boolean;
  continuation?: boolean;
  hasContinuation?: boolean;
  eventGroup?: MemberEventGroup;
  inThread?: boolean;
  mentionProfiles?: MentionProfiles | null;
  threadInbox?: boolean;
  collapsedThreads?: boolean;
  onOpenThread?: (post: LocalPost) => void;
  expanded?: boolean;
};

type RowProps = TimelinePostProps & {
  stored: TimelineMessage;
  editing: boolean;
  hasVerification: boolean;
  placeholder?: "removed" | "deleted" | "unavailable";
  hasCards: boolean;
  hasMenu: boolean;
  system: boolean;
  bot?: boolean;
  name: string;
  authorName?: string;
  profile?: ProfileAvatarIdentity;
  avatar: ReactNode;
  customStatus: ReturnType<typeof useCustomUserStatus>;
};

// TimelineDays rebuilds groups while checking for new boundaries. Only keep
// the previous group when both its visible names and reveal targets match.
function useEventGroup(next?: MemberEventGroup) {
  const [previous, setPrevious] = useState(next);
  if (previous === next) return previous;
  if (
    previous &&
    next &&
    previous.expanded === next.expanded &&
    previous.reveal === next.reveal &&
    previous.members.length === next.members.length &&
    previous.members.every((member, index) => {
      const current = next.members[index];
      return (
        member.postId === current.postId &&
        member.memberId === current.memberId &&
        member.memberName === current.memberName &&
        member.actorName === current.actorName
      );
    })
  )
    return previous;
  setPrevious(next);
  return next;
}

export function TimelinePost(props: TimelinePostProps) {
  const {
    post: stored,
    locale,
    author,
    inThread,
    continuation,
    ownName,
  } = props;

  const text = copy[locale];
  const eventGroup = useEventGroup(props.eventGroup);
  const actionScope = useContext(PostActionScope);
  const own = useContext(OwnPublishedPost);
  const reactionScope = useContext(PublishedReactions);
  const surface = inThread ? "thread" : "channel";
  const { body, reading, edit } = timelinePostRevision(stored, own, surface);
  const editing = Boolean(edit);
  const post = useMemo(
    () => timelinePostPresentation(stored, body, editing),
    [stored, body, editing],
  );
  const commands = actionScope?.cardCommands;
  useLayoutEffect(() => {
    if (!post.outgoing) commands?.observe(post);
  }, [commands, post]);
  const system = !post.outgoing && isChannelSystemEvent(post.type);
  const person = author(post.userId);
  const { workspace } = useContext(ProfileCardSettings);
  const webhook = !post.outgoing && post.fromWebhook === true;
  const policy = webhook ? workspace?.policy.server.value : undefined;
  const bot = webhook || person?.isBot;
  const authorName =
    (webhook &&
      policy?.allowPostUsernameOverride &&
      post.webhookAuthor?.username) ||
    person?.name;
  const customStatus = useCustomUserStatus(
    !system && !continuation && !bot ? person?.profile : undefined,
    locale,
  );
  const hasMenu = Boolean(
    actionScope &&
      (post.outgoing || canUsePublishedPostActions(post, actionScope.userId)),
  );
  const placeholder = reading?.kind === "post" ? undefined : reading?.kind;
  const accountName = person?.name || (post.outgoing && ownName);
  const userIcon = webhook ? post.webhookAuthor?.userIcon : undefined;
  const showWebhookIcon =
    webhook &&
    policy?.allowPostIconOverride &&
    userIcon !== "always" &&
    (isMobile || userIcon !== "desktop");
  const profile = person?.profile;
  const customAvatar = person?.avatar;
  const avatar = useMemo(() => {
    if (placeholder) return null;
    return showWebhookIcon ? (
      <svg
        aria-hidden="true"
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M6 17 9.75 10.5A4.5 4.5 0 1 1 16.43 7.38M12 6.6l3.75 6.5a4.5 4.5 0 1 1-.64 7.35M18 17h-7.5a4.5 4.5 0 1 1-6.04-4.23" />
        <g fill="currentColor" stroke="none">
          <circle cx="12" cy="6.6" r="1.9" />
          <circle cx="6" cy="17" r="1.9" />
          <circle cx="18" cy="17" r="1.9" />
        </g>
      </svg>
    ) : (
      (customAvatar ?? (
        <ProfileAvatar profile={profile}>
          {accountName ? initials(accountName) : "•"}
        </ProfileAvatar>
      ))
    );
  }, [placeholder, showWebhookIcon, customAvatar, profile, accountName]);
  return (
    <TimelinePostRow
      {...props}
      eventGroup={eventGroup}
      post={post}
      stored={stored}
      editing={editing}
      hasVerification={!stored.outgoing && !!own?.verifications.has(stored.id)}
      placeholder={placeholder}
      hasCards={
        !placeholder &&
        !edit &&
        !post.outgoing &&
        (Boolean(post.cards?.length) || Boolean(commands?.state(post.id)))
      }
      hasMenu={hasMenu}
      focusable={Boolean(props.focusable || reactionScope)}
      system={system}
      bot={bot}
      name={authorName || accountName || text.unknown}
      authorName={authorName}
      profile={profile}
      avatar={avatar}
      customStatus={customStatus}
    />
  );
}

function TimelineEditor({
  locale,
  inThread,
  threadInbox,
}: Pick<TimelinePostProps, "locale" | "inThread" | "threadInbox">) {
  const own = useContext(OwnPublishedPost);
  const edit = own?.form;
  if (!own || !edit) return null;
  return (
    <OwnPostInlineEditor
      key={edit.key}
      form={edit}
      language={locale}
      actions={own}
      formattingKey={inThread && !threadInbox ? "edit" : "post"}
      files={own.editFiles}
      upload={own.upload(edit.post.channelId)}
      readFiles={own.readFiles}
    />
  );
}

function TimelineVerification({
  postId,
  locale,
  surface,
}: {
  postId: string;
  locale: EntryLanguage;
  surface: "channel" | "thread";
}) {
  const own = useContext(OwnPublishedPost);
  const entry = own?.verifications.get(postId);
  if (
    !own ||
    !entry ||
    own.verificationSurface(entry.opening.post) !== surface ||
    own.form?.post.id === postId
  )
    return null;
  return (
    <PostVerificationLine
      entry={entry}
      language={locale}
      check={() => void own.check(postId)}
    />
  );
}

function PostEditLabel({
  post,
  locale,
  surface,
}: {
  post: TimelineMessage;
  locale: EntryLanguage;
  surface: "channel" | "thread";
}) {
  const text = copy[locale];
  const ownText = ownPublishedPostCopy[locale];
  const own = useContext(OwnPublishedPost);
  return (
    <small className="timeline-edited">
      {!post.outgoing && own?.controls(post).history ? (
        <button
          type="button"
          className="own-post-history-link"
          aria-description={ownText.history}
          data-tooltip={ownText.history}
          onClick={(event) =>
            own.start("history", {
              post,
              surface,
              origin: event.currentTarget,
            })
          }
        >
          {text.edited}
        </button>
      ) : (
        text.edited
      )}
    </small>
  );
}

function PostAuthor({
  post,
  postElement,
  system,
  continuation,
  profile,
  mentionProfiles,
  name,
  locale,
  customStatus,
  children,
}: Pick<
  RowProps,
  | "system"
  | "continuation"
  | "profile"
  | "mentionProfiles"
  | "name"
  | "locale"
  | "customStatus"
> & {
  post: TimelineMessage;
  postElement: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const workspaceProfiles = useContext(PublishedMentionProfiles);
  const authorElement = useRef<HTMLElement>(null);
  const rememberAuthor = useCallback((element: HTMLElement | null) => {
    authorElement.current = element;
  }, []);
  const {
    open: openProfile,
    card: authorCard,
    retainSource,
  } = useProfileTrigger(
    !system && !continuation && !post.outgoing ? profile?.id : undefined,
    mentionProfiles === undefined ? workspaceProfiles : mentionProfiles,
    locale,
    { key: post.userId, element: authorElement, fallback: postElement },
  );
  const identity = (
    <>
      {!system && (
        <strong
          ref={retainSource && !continuation ? rememberAuthor : undefined}
          tabIndex={retainSource && !continuation ? -1 : undefined}
          className={continuation ? "timeline-continuation-author" : undefined}
          data-custom-status={customStatus ? "" : undefined}
          aria-description={
            !openProfile ? customStatus?.description : undefined
          }
        >
          {openProfile ? (
            <button
              type="button"
              className="timeline-author-profile"
              aria-haspopup="dialog"
              aria-description={customStatus?.description}
              ref={rememberAuthor}
              onClick={(event) => openProfile(event.currentTarget)}
            >
              {customStatus ? <bdi>{name}</bdi> : name}
            </button>
          ) : customStatus ? (
            <bdi>{name}</bdi>
          ) : (
            name
          )}
          <CustomStatusMark status={customStatus} />
        </strong>
      )}
      {children}
    </>
  );
  // Regrouping can replace the author line while its profile is open.
  return (
    <>
      {!system && !continuation ? (
        <span className="timeline-author-line">{identity}</span>
      ) : (
        identity
      )}
      {authorCard}
    </>
  );
}

const TimelinePostRow = memo(function TimelinePostRow({
  stored,
  post,
  locale,
  time,
  menuDate,
  titleDate,
  author,
  focusable,
  addressed,
  continuation = false,
  hasContinuation = false,
  eventGroup,
  inThread,
  mentionProfiles,
  collapsedThreads,
  onOpenThread,
  expanded = false,
  editing,
  threadInbox,
  hasVerification,
  placeholder,
  hasCards,
  hasMenu,
  system,
  bot,
  name,
  authorName,
  profile,
  avatar,
  customStatus,
}: RowProps) {
  const text = copy[locale];
  const ownText = ownPublishedPostCopy[locale];
  const search = useContext(SearchPostHighlight);
  const clickToReply = useContext(DisplayPreferences)?.clickToReply;
  const surface = inThread ? "thread" : "channel";
  const eventMembers = eventGroup?.members;
  const profileFocus = useEventProfileFocus(post.id, eventMembers);
  const postElement = useRef<HTMLElement>(null);
  const createdAt = placeholder ? undefined : post.createAt;
  const { today, dayKey, date } = (hasMenu && !post.outgoing && menuDate) || {};
  const stamp = useMemo(() => {
    if (createdAt === undefined) return;
    const when = new Date(createdAt);
    if (!Number.isFinite(when.getTime())) return;
    const clock = { dateTime: when.toISOString(), label: time.format(when) };
    return {
      clock,
      description: titleDate
        ? `${titleDate.format(when)}, ${clock.label}`
        : undefined,
      postTime:
        today && dayKey && date
          ? {
              ...clock,
              dayLabel:
                dayKey.format(when) === today ? text.today : date.format(when),
            }
          : undefined,
    };
  }, [createdAt, time, titleDate, today, dayKey, date, text.today]);
  if (placeholder === "removed") return null;
  const editor = editing && (
    <TimelineEditor
      locale={locale}
      inThread={inThread}
      threadInbox={threadInbox}
    />
  );
  if (placeholder) {
    return (
      <article
        className="timeline-post own-post-unavailable"
        tabIndex={-1}
        data-post-id={stored.id}
      >
        <div className="timeline-post-body">
          <p className="own-post-removed" role="status">
            {placeholder === "deleted" ? ownText.deleted : ownText.unavailable}
          </p>
          {editor}
        </div>
      </article>
    );
  }
  const sending = post.outgoing?.state.kind === "sending" && (
    <SendingClock
      key={post.outgoing.attempt}
      attempt={post.outgoing.state.attempt}
      locale={locale}
    />
  );
  const recovery =
    post.outgoing &&
    post.outgoing.state.kind !== "sending" &&
    post.outgoing.state.kind !== "delivered";
  const priority = post.outgoing ? undefined : post.displayPriority;
  const summary =
    !post.outgoing && !post.rootId && (collapsedThreads || system)
      ? post.threadSummary
      : undefined;
  const eventPost =
    system &&
    !post.outgoing &&
    post.channelEvent &&
    !(addressed && search?.postId === post.id)
      ? post
      : undefined;
  const timestamp = stamp && (
    <PostTimestamp
      {...stamp.clock}
      postId={post.outgoing ? undefined : post.id}
      description={stamp.description}
      continuation={continuation}
    >
      {!continuation && sending}
    </PostTimestamp>
  );
  const showCount = Boolean(summary && summary.replyCount > 0);
  const knownDiscussion =
    system && !post.outgoing && !summary && post.hasSavedEventReply;
  const showDiscussion = showCount || knownDiscussion;
  const open =
    !post.outgoing &&
    (!system || showDiscussion) &&
    !eventMembers &&
    onOpenThread
      ? () => onOpenThread(post)
      : undefined;
  const quotable = !post.outgoing && !system && post.type !== "burn_on_read";
  const bodyOpensThread = Boolean(
    onOpenThread && quotable && (isMobile || clickToReply !== false),
  );
  // Reserve the same width before and after the canonical post gains its buttons.
  const toolbarButtons =
    Number(Boolean((post.outgoing ? onOpenThread : open) && !showDiscussion)) +
    (hasMenu ? (isMobile ? 1 : 2) : 0);
  const attachments = !post.outgoing && post.attachments;
  const hasAttachments =
    attachments &&
    (attachments.fileIds?.length ||
      attachments.files?.length ||
      attachments.redactedFileCount);
  const replyCount =
    open && knownDiscussion ? (
      <button
        type="button"
        className="timeline-thread-count"
        data-post-focus="thread-replies"
        aria-expanded={expanded}
        onClick={open}
      >
        {text.open}
      </button>
    ) : (
      open &&
      summary &&
      showCount && (
        <ReplyCount
          summary={summary}
          locale={locale}
          time={time}
          author={author}
          open={open}
          expanded={expanded}
        />
      )
    );
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Keyboard users open the thread with the row’s thread button.
    <article
      className="timeline-post"
      data-system-event={system || undefined}
      aria-label={
        system
          ? locale === "ru"
            ? "Системное событие"
            : "System event"
          : undefined
      }
      ref={postElement}
      data-post-id={post.id}
      data-body-opens-thread={bodyOpensThread || undefined}
      onClick={
        bodyOpensThread
          ? (event) => {
              if (event.detail === 0 && event.target === event.currentTarget)
                open?.();
            }
          : undefined
      }
      data-post-version={
        !post.outgoing && post.cards?.length ? post.updateAt : undefined
      }
      data-editing={editing || undefined}
      data-navigation-target={addressed || undefined}
      data-continuation={continuation || undefined}
      data-has-continuation={hasContinuation || undefined}
      data-local-id={stored.localId}
      data-outgoing={post.outgoing?.state.kind}
      data-toolbar-buttons={toolbarButtons || undefined}
      data-has-post-menu={hasMenu || undefined}
      tabIndex={
        focusable || post.outgoing || hasAttachments || editing ? -1 : undefined
      }
    >
      {eventMembers?.slice(1).map((member) => (
        <span
          key={member.postId}
          aria-hidden="true"
          className="system-event__anchor"
          data-post-id={member.postId}
        />
      ))}
      {system && !post.outgoing ? (
        <EventIcon type={post.type} />
      ) : continuation ? (
        <>
          {sending}
          {timestamp}
        </>
      ) : (
        <MessageAuthorAvatar
          as="div"
          className="timeline-avatar"
          post={!post.outgoing && post.fromWebhook === false ? post : undefined}
          profile={profile}
          language={locale}
        >
          {avatar}
        </MessageAuthorAvatar>
      )}
      <div className="timeline-post-body">
        <header data-custom-status={customStatus ? "" : undefined}>
          <PostAuthor
            post={post}
            postElement={postElement}
            system={system}
            continuation={continuation}
            profile={profile}
            mentionProfiles={mentionProfiles}
            name={name}
            locale={locale}
            customStatus={customStatus}
          >
            {!system && bot && !continuation && (
              <span className="timeline-bot">{text.bot}</span>
            )}
            {!continuation && !eventPost && timestamp}
          </PostAuthor>
          {post.editAt > 0 && (
            <PostEditLabel post={post} locale={locale} surface={surface} />
          )}
          {!continuation && post.isPinned && (
            <span className="timeline-pin">{text.pinned}</span>
          )}
          {post.outgoing && toolbarButtons > 0 && (
            <span className="timeline-pending-tools" aria-hidden="true">
              {onOpenThread && !showDiscussion && <span />}
              {hasMenu && !isMobile && (
                <span className="timeline-pending-save" />
              )}
              {hasMenu && <span />}
            </span>
          )}
          {!post.outgoing && (
            <div className="timeline-post-tools">
              {open && !showDiscussion && (
                <button
                  type="button"
                  className="timeline-open-thread"
                  aria-label={text.open}
                  data-tooltip={text.open}
                  aria-expanded={expanded}
                  onClick={open}
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    aria-hidden="true"
                  >
                    <path
                      d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H10l-6 2 1.6-5.3A8.5 8.5 0 1 1 21 11.5Z"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              )}
              {hasMenu && (
                <PublishedPostActions
                  canQuote={
                    quotable && !editing && Boolean(post.message.trim())
                  }
                  post={post}
                  reactionPost={stored.outgoing ? undefined : stored}
                  author={name}
                  knownAuthor={authorName}
                  avatar={avatar}
                  language={locale}
                  surface={surface}
                  openThread={inThread ? undefined : open}
                  editedLabel={post.editAt > 0 ? text.edited : undefined}
                  postTime={stamp?.postTime}
                />
              )}
            </div>
          )}
        </header>
        {continuation && post.isPinned && (
          <span className="timeline-pin">{text.pinned}</span>
        )}
        {(priority === "important" || priority === "urgent") && (
          <div className="timeline-priority">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              {priority === "urgent" ? (
                <path d="M13 3v7h6l-8 11v-7H5l8-11Z" />
              ) : (
                <>
                  <path d="M8 12a4 4 0 1 0 8 0a4 4 0 1 0-8 0" />
                  <path d="M16 12v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-5.5 8.28" />
                </>
              )}
            </svg>
            {text[priority]}
          </div>
        )}
        {eventPost ? (
          <div className="system-event__text" {...profileFocus}>
            <SystemEventText
              post={eventPost}
              author={author}
              locale={locale}
              eventGroup={eventGroup}
              timestamp={timestamp}
              inThread={inThread}
            />
          </div>
        ) : (
          editor ||
          (recovery ? (
            <p className="timeline-attempt-text">{post.message}</p>
          ) : (
            <PostBodyDisclosure
              locale={locale}
              pendingId={stored.outgoing?.pendingId ?? stored.localId}
              outgoing={Boolean(stored.outgoing)}
            >
              <PublishedPostBody
                imagePost={post.outgoing ? undefined : post}
                quoteVersion={quotable ? post.updateAt : undefined}
                message={post.message}
                source={post}
                mentionProfiles={mentionProfiles}
                highlight={
                  addressed && search?.postId === post.id
                    ? search.pattern
                    : null
                }
                locale={locale}
                authorName={name}
                inThread={inThread}
              />
            </PostBodyDisclosure>
          ))
        )}
        {!post.outgoing && hasCards && (
          <PublishedPostCards
            cards={post.cards ?? []}
            mentionProfiles={mentionProfiles}
            post={post}
            locale={locale}
            authorName={name}
            inThread={inThread}
          />
        )}
        {!editing && Boolean(hasAttachments) && !post.outgoing && (
          <MessageFilesDisclosure post={post} language={locale}>
            <PublishedAttachments
              post={post}
              authorName={name}
              language={locale}
            />
          </MessageFilesDisclosure>
        )}
        {!stored.outgoing && (
          <PublishedPostReactions post={stored} surface={surface} />
        )}
        {system && replyCount ? (
          <div className="system-event__thread">{replyCount}</div>
        ) : (
          replyCount
        )}
        {hasVerification && (
          <TimelineVerification
            postId={stored.id}
            locale={locale}
            surface={surface}
          />
        )}
        {recovery && post.outgoing && (
          <OutgoingRecovery post={post.outgoing} locale={locale} />
        )}
      </div>
    </article>
  );
});
