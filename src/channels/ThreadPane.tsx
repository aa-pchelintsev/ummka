import {
  Component,
  type CSSProperties,
  createRef,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { targetPlatform } from "../build-platform.ts";
import type { EntryLanguage } from "../entry/language.ts";
import { eventProfileIds } from "../mattermost/channel-event-details.ts";
import { mergePostObservation } from "../mattermost/channel-post-records.ts";
import {
  type NameFormat,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import {
  type LocalPost,
  localThreadWindowLimit,
} from "../mattermost/local-history.ts";
import type {
  AccountThreadReads,
  ThreadReadVisit,
} from "../mattermost/thread-read-coordination.ts";
import type { TimelineMessage } from "./conversation-rows.ts";
import { articleKey } from "./conversation-rows.ts";
import { draftCopy } from "./draft-copy.ts";
import { HistoryPageEdge, historyPageError } from "./HistoryPageEdge.tsx";
import {
  LiveUnreadDivider,
  LiveUnreadStatus,
  TimelineEndJump,
  updateEndJump,
  useLiveUnread,
} from "./LiveUnread.tsx";
import { type LiveUnread, unreadViewportPosition } from "./live-unread.ts";
import { OutgoingRecoveryActions } from "./OutgoingRowActions.tsx";
import { OwnPostDeleteUpdates } from "./OwnPublishedPost.tsx";
import { PanelRetry, PanelState, ReadingPaneLoading } from "./PanelState.tsx";
import {
  HistoricalPrivateMessage,
  PrivateMessages,
  usePrivateMessageWindow,
} from "./PrivateSystemMessages.tsx";
import { PublishedMentionChannel } from "./PublishedMention.tsx";
import { PublishedReaderWindow } from "./PublishedReaderWindow.tsx";
import { PostActionScope } from "./post-action-scope.ts";
import { PostCentering, showPostArrival } from "./post-arrival.ts";
import {
  affectsThreadAccess,
  readSavedThread,
  type SavedThread,
  savedThreadSeed,
  type ThreadOpeningResult,
  threadHistoryAccount,
} from "./read-saved-thread.ts";
import {
  restoreDisclosurePosition,
  type TimelineLayoutScroll,
  TimelineLayoutScrollOwner,
} from "./reading-disclosure.ts";
import { ThreadActions } from "./ThreadActions.tsx";
import { ThreadFollowButton } from "./ThreadFollowButton.tsx";
import { captureTimelineDayFocus, TimelineDays } from "./TimelineDays.tsx";
import {
  formatReplyCount,
  type TimelineAuthor,
  TimelinePost,
  useTimelinePostFormat,
} from "./TimelinePost.tsx";
import { openThreadFollowControl } from "./thread-follow-control.ts";
import {
  hasNewThreadUnread,
  type ThreadReadingPlace,
  type ThreadVisitPlace,
} from "./thread-inbox.ts";
import { threadInboxCopy } from "./thread-inbox-copy.ts";
import { firstVisibleThreadReply } from "./thread-reading-place.ts";
import {
  compareReplies,
  isLatestThreadWindow,
  knownThreadEnd,
  openThreadReplyWindow,
  type RemovedThreadRoot,
  type ReplyPageObserver,
} from "./thread-reply-window.ts";
import {
  playThreadSelectionMotion,
  threadReplyEntranceY,
} from "./thread-selection-motion.ts";
import {
  captureCardFragment,
  type ReadingFragment,
  visibleCardPart,
} from "./timeline-card-fragment.ts";
import { timelinePageReach } from "./timeline-paging.ts";
import { createTimelinePostTouch } from "./timeline-post-touch.ts";
import type { ChannelHistoryAccess } from "./timeline-reader.ts";
import {
  createTimelineScrollInput,
  startsTimelineDrag,
} from "./timeline-scroll-input.ts";
import {
  appendedMessagePosition,
  isReadingVisible,
  isTimelineRangeClamp,
  isTimelineScrollPosition,
  observeTimelineContent,
  observeTimelineOffset,
  pendingTimelineMovement,
  positionTimelineTarget,
  recordTimelineScroll,
  restoreTimelineAnchor,
  setTimelineScrollTop,
  type TimelineScrollCorrection,
} from "./timeline-viewport.ts";
import { useConversationOutgoing } from "./use-conversation-outgoing.tsx";
import type { DraftSendContext } from "./use-draft-send.ts";
import { OwnPublishedPost, retainPostRows } from "./use-own-published-post.ts";
import { PublishedReactions } from "./use-published-reactions.ts";
import { useThreadPaneRead } from "./use-thread-pane-read.ts";
import { useWorkspaceProfiles } from "./use-workspace-profiles.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import type {
  ThreadInboxModel,
  ThreadInboxRow,
} from "./use-workspace-thread-inbox.ts";
import { workspaceCopy } from "./workspace-copy.ts";
import { workspaceFailure } from "./workspace-data.ts";
import "./thread-pane.css";

const copy = {
  en: {
    replies: "Replies",
    latestError: "Couldn’t load the latest replies.",
    unknownDate: "Unknown date",
    loading: "Loading replies…",
    empty: "No replies yet.",
    up: "Earlier replies haven’t been loaded.",
    down: "Later replies haven’t been loaded.",
    gap: "Replies between these messages haven’t been loaded.",
    gapError: "Couldn’t load the replies between these messages",
    more: "Show replies",
    upError: "Couldn’t load earlier replies",
    downError: "Couldn’t load later replies",
    unavailable: "This thread is no longer available.",
    limited: "This thread is outside the server’s available history.",
    noRoot: "The original message hasn’t been saved on this device.",
    viewUnconfirmed: "Couldn’t confirm the read status",
    personalWriting: "Marking the thread unread…",
    personalConfirmed: "Unread replies start at this message.",
    personalRefused: "The server refused the unread mark.",
    personalOffline: "The unread mark couldn’t be sent while offline.",
    personalLate: "An earlier read request may still mark this thread as read.",
    viewCheck: "Check read status",
    viewChecking: "Checking read status…",
    viewCheckedMissing: "Checked: you aren’t following this thread",
    viewCheckedRead: "Checked: the thread isn’t marked unread",
    viewCheckedUnread: "Checked: the thread is marked unread",
  },
  ru: {
    replies: "Ответы",
    latestError: "Не удалось загрузить последние ответы.",
    unknownDate: "Дата неизвестна",
    loading: "Загружаем ответы…",
    empty: "Пока нет ответов.",
    up: "Ответы выше ещё не загружены.",
    down: "Ответы ниже ещё не загружены.",
    gap: "Ответы между этими ещё не загружены.",
    gapError: "Ответы между этими не загрузились",
    more: "Показать ответы",
    upError: "Ответы выше не загрузились",
    downError: "Ответы ниже не загрузились",
    unavailable: "Это обсуждение больше недоступно.",
    limited: "Обсуждение за пределами доступной истории сервера.",
    noRoot: "Исходное сообщение ещё не сохранено на устройстве.",
    viewUnconfirmed: "Не удалось подтвердить отметку",
    personalWriting: "Отмечаем обсуждение непрочитанным…",
    personalConfirmed: "Непрочитанное в треде начинается с этого ответа.",
    personalRefused: "Сервер отклонил отметку.",
    personalOffline: "Ручная отметка не отправлена. Нет связи.",
    personalLate:
      "Предыдущий просмотр ещё может отметить обсуждение прочитанным.",
    viewCheck: "Проверить отметку",
    viewChecking: "Проверяем отметку…",
    viewCheckedMissing: "Проверили: вы не подписаны на этот тред",
    viewCheckedRead: "Проверили: тред не отмечен непрочитанным",
    viewCheckedUnread: "Проверили: тред отмечен непрочитанным",
  },
} as const;
type Reader = ReturnType<typeof openThreadReplyWindow>;
export type OpenThreadSession = {
  reader: Reader;
  following?: ReturnType<typeof openThreadFollowControl>;
};

type Following = ReturnType<typeof openThreadFollowControl>;
type WindowState = ReturnType<Reader["getSnapshot"]>;
type Direction = "up" | "down";
type SelectionMotion = Direction | "neutral";
type InboxWindow = {
  confirmedRoot?: LocalPost;
  replyCount?: number;
  opening?: boolean;
  selectionOffset?: number;
  restoreFocus?: boolean;
};
type ReadingWindow = {
  take?: (channelId: string, rootId: string) => ThreadVisitPlace | undefined;
  retained?: ThreadVisitPlace;
  park: (window: ThreadVisitPlace) => void;
  register: (id: string, capture: () => void) => () => void;
};
type Props = {
  localOpening?: ThreadOpeningResult;
  connection: WorkspaceConnection;
  userId: string;
  post: LocalPost | RemovedThreadRoot;
  arrivalRequest?: number;
  prepared?: Reader;
  preparedRoot?: LocalPost;
  returningToLink?: boolean;
  collapsedThreads: boolean;
  teamId: string;
  controlsHost: HTMLDivElement | null;
  confirmFollowing: (id: string, following: boolean) => void;
  locale: EntryLanguage;
  online: boolean;
  author: TimelineAuthor;
  nameFormat: NameFormat;
  sessionIssue: (issue: "session" | "unauthorized") => void;
  eventReader: RefObject<OpenThreadSession | null>;
  historyByChannel?: ReadonlyMap<string, ChannelHistoryAccess>;
  liveUnread?: LiveUnread;
  onLocalRead?: (ready: boolean) => void;
  onOpened?: () => void;
  onUnavailable?: (reason: "forbidden" | "limited" | "failed") => void;
  renderComposer: (
    rootId: string,
    reader: Reader,
    acceptedReply?: DraftSendContext["acceptedReply"],
    deletedRoot?: true,
    typingAuthor?: TimelineAuthor,
  ) => ReactNode;
  reading?: {
    compact: boolean;
    status: (text: string) => void;
    account: AccountThreadReads;
    inbox: ThreadInboxModel | null;
    initial?: ThreadInboxRow;
    messageActions?: boolean;
    visible: boolean;
  };
  inboxWindow?: InboxWindow;
  readingWindow?: ReadingWindow;
};
type HistoryListener = Parameters<
  WorkspaceConnection["subscribeToChannelHistory"]
>[1];
const noReview = () => undefined;
const noSubscription = () => () => {};

export function ThreadPane(props: Props) {
  const {
    connection,
    post,
    collapsedThreads,
    userId,
    teamId,
    prepared,
    confirmFollowing,
    eventReader,
    historyByChannel,
  } = props;
  const historyAccess = historyByChannel?.get(post.channelId);
  const menu = useContext(PostActionScope);
  const selectedWindow = props.readingWindow?.retained;
  const take = props.readingWindow?.take;
  const registerWindow = props.readingWindow?.register;
  const park = props.readingWindow?.park;
  const removedRoot = "deleted" in post ? post : undefined;
  const feed = useRef<ThreadFeed>(null);
  const composer = useRef<HTMLDivElement>(null);
  const focus = useRef<ThreadReadingPlace["focus"]>(undefined);
  const [session, setSession] = useState<{
    reader: Reader;
    following?: Following;
    restoredRoot?: LocalPost;
    retained?: ThreadVisitPlace;
  } | null>(null);
  const rootId = post.rootId ?? post.id;
  const read = useThreadPaneRead(
    props.reading?.account,
    removedRoot ? null : props.reading?.inbox,
    teamId,
    post.channelId,
    rootId,
    props.reading?.initial,
    props.online,
    props.sessionIssue,
    eventReader,
  );
  const [opening, setOpening] = useState<{
    post: Props["post"];
    retained?: ThreadVisitPlace;
    lastViewedAt?: number;
    snapshot?: SavedThread;
    removed?: ReadonlySet<string>;
    current?: () => boolean;
    handoff?: (listener: HistoryListener) => void;
  }>();
  const [openingFailure, setOpeningFailure] = useState<
    "storage" | "forbidden"
  >();
  const [readAttempt, setReadAttempt] = useState(0);
  const initialPosition = useRef({
    post,
    localOpening: props.localOpening,
    mark: read.openingMark ?? props.reading?.initial,
    confirmed: !!read.openingMark,
  });
  const publishLocalRead = useEffectEvent((ready: boolean) =>
    props.onLocalRead?.(ready),
  );
  const rejectLocalRead = useEffectEvent(() =>
    props.onUnavailable?.("forbidden"),
  );
  const openingError = useEffectEvent((error: unknown) => {
    const issue = workspaceFailure(error, "storage");
    if (issue === "session" || issue === "unauthorized")
      props.sessionIssue(issue);
    setOpeningFailure(issue === "storage" ? "storage" : "forbidden");
  });
  const markAtLeave = useEffectEvent(
    () => props.reading?.inbox?.latestMembership(rootId) ?? read.openingMark,
  );
  const deleted = !!removedRoot;
  useLayoutEffect(() => {
    const controller = new AbortController();
    const initial = initialPosition.current;
    setOpeningFailure(undefined);
    if (prepared && !deleted) {
      setOpening({ post: initial.post });
      return;
    }
    // Replay the same committed publications a mounted reader would see, in order.
    const removed = new Set<string>();
    const pending: Parameters<HistoryListener>[] = [];
    let revision = 0;
    let readingRevision = -1;
    const unwatch = connection.subscribeToChannelHistory(
      initial.post.channelId,
      (source, changes, order, dispatch, reaction, access) => {
        const relevant = changes?.filter(
          (row) =>
            row.kind === "remove" || row.id === rootId || row.rootId === rootId,
        );
        for (const change of relevant ?? []) {
          if (change.kind === "remove") removed.add(change.id);
        }
        if (relevant?.length || access?.length || reaction) {
          if (
            affectsThreadAccess(rootId, access) ||
            relevant?.some((row) =>
              row.kind === "save"
                ? !row.cachedProjection
                : row.id === rootId || row.id === initial.post.id,
            )
          )
            revision++;
          pending.push([source, relevant, order, dispatch, reaction, access]);
        }
      },
    );
    const handoff = (listener: HistoryListener) => {
      unwatch();
      for (const event of pending.splice(0)) listener(...event);
    };
    const previous = selectedWindow ?? take?.(initial.post.channelId, rootId);
    const opened = (
      { snapshot, place }: Awaited<ReturnType<typeof readSavedThread>>,
      at: number,
      updatedRoot?: LocalPost,
    ) => {
      const current = () => accept(at);
      if (!current()) return;
      if (
        removedRoot &&
        snapshot.kind === "unavailable" &&
        snapshot.reason === "deleted"
      ) {
        setOpening({ post: removedRoot, current, handoff });
        return;
      }
      if (snapshot.kind === "unavailable") {
        unwatch();
        if (snapshot.reason !== "reply") rejectLocalRead();
        setOpeningFailure("forbidden");
        return;
      }
      if (removedRoot) {
        // The signed deletion can be known before a body or an interval exists.
        setOpening({ post: removedRoot, current, handoff });
        return;
      }
      publishLocalRead(snapshot.kind === "ready");
      setOpening({
        removed,
        current,
        handoff,
        post:
          updatedRoot && !("deleted" in initial.post) && !initial.post.rootId
            ? mergePostObservation(initial.post, updatedRoot, "refresh")
            : initial.post,
        lastViewedAt: initial.mark?.unreadReplies
          ? initial.mark.lastViewedAt
          : undefined,
        ...(snapshot.kind === "ready" && {
          snapshot,
          retained: place && previous ? { ...previous, place } : undefined,
        }),
      });
    };
    function failed(error: unknown, at: number) {
      if (!accept(at)) return;
      unwatch();
      openingError(error);
    }
    function accept(at: number) {
      if (controller.signal.aborted) return false;
      if (at === revision) return true;
      if (readingRevision !== revision) load("prepare");
      return false;
    }
    function load(phase: "prepare" | "open") {
      const at = revision;
      readingRevision = at;
      const previousEvents = pending.length;
      void readSavedThread(
        connection,
        { channelId: initial.post.channelId, teamId, rootId, collapsedThreads },
        removedRoot ? undefined : previous?.place,
        !removedRoot && initial.post.rootId ? initial.post : undefined,
        removedRoot ? undefined : initial.mark,
        controller.signal,
        phase,
        initial.confirmed,
        removed,
        () => at !== revision,
      ).then(
        (result) => {
          // SQLite already applied every publication preceding this read. Keep its
          // certified cursors. A missing window still needs the in-flight events.
          if (result.snapshot.kind !== "missing")
            pending.splice(0, previousEvents);
          opened(result, at);
        },
        (error) => failed(error, at),
      );
    }
    const local = !readAttempt && !deleted && initial.localOpening;
    if (local) {
      if ("result" in local) opened(local.result, revision, local.updatedRoot);
      else failed(local.error, revision);
    } else load(deleted ? "prepare" : "open");
    return () => {
      controller.abort();
      unwatch();
    };
  }, [
    connection,
    teamId,
    rootId,
    collapsedThreads,
    prepared,
    deleted,
    readAttempt,
    selectedWindow,
    take,
    removedRoot,
  ]);
  useLayoutEffect(() => {
    if (!opening || (opening.current && !opening.current())) return;
    const { post: initialPost, retained, lastViewedAt, snapshot } = opening;
    const { channelId } = initialPost;
    const published = "deleted" in initialPost ? undefined : initialPost;
    const scope = { channelId, rootId, collapsedThreads };
    const account = threadHistoryAccount(connection, teamId);
    let reader =
      prepared ??
      openThreadReplyWindow(
        account,
        scope,
        published?.rootId && !opening.removed?.has(published.id)
          ? published
          : snapshot && lastViewedAt !== undefined
            ? { lastViewedAt, userId }
            : undefined,
        published?.rootId === null ? published : undefined,
        snapshot
          ? savedThreadSeed(
              connection,
              { ...scope, teamId },
              snapshot,
              !published?.rootId &&
                (retained && !retained.place.pendingUnread
                  ? retained.place.atEnd
                  : lastViewedAt === undefined),
            )
          : undefined,
        "deleted" in initialPost ? initialPost : undefined,
      );
    const follow = (current: Reader) =>
      collapsedThreads
        ? openThreadFollowControl(
            connection,
            teamId,
            channelId,
            rootId,
            current,
            confirmFollowing,
          )
        : undefined;
    let following = follow(reader);
    setSession({ reader, following, retained });
    eventReader.current = { reader, following };
    const apply: HistoryListener = (
      _source,
      changes,
      _order,
      _dispatch,
      reaction,
      access,
    ) => {
      if (connection.lifetime.aborted) return;
      for (const restriction of access ?? [])
        reader.restrictHistory(restriction);
      if (changes?.some((row) => row.kind === "remove" && row.id === rootId))
        reader.deleteRoot({
          kind: "deleted",
          channelId,
          postId: rootId,
          rootId: null,
        });
      const restored = changes && reader.restoredWindow(changes);
      if (restored && !historyByChannel?.get(channelId)?.revoked) {
        following?.close();
        if (reader !== prepared) reader.close();
        reader = openThreadReplyWindow(
          account,
          scope,
          undefined,
          undefined,
          restored,
        );
        following = follow(reader);
        eventReader.current = { reader, following };
        setSession({
          reader,
          following,
          restoredRoot: restored.root,
        });
      }
      if (changes) reader.confirmBodies(changes);
      if (reaction) reader.applyReactionSnapshot(reaction);
    };
    opening.handoff?.(apply);
    const unsubscribe = connection.subscribeToChannelHistory(channelId, apply);
    const unregister = registerWindow?.(rootId, () => {
      if (!park || reader === prepared) return;
      const place = feed.current?.getReadingPlace();
      if (place?.id) {
        const rows = reader.getSnapshot().replies;
        const index = rows.findIndex((row) => row.id === place.id);
        if (index >= 0) {
          place.previousId = rows[index - 1]?.id;
          place.nextId = rows[index + 1]?.id;
        }
      }
      const current = reader.getSnapshot();
      if (
        place &&
        current.root &&
        !current.unavailable &&
        (reader.hasStoredWindow || reader.hasReadPage())
      )
        park({
          rootId,
          channelId,
          rootCreatedAt: current.root.createAt,
          place: {
            ...place,
            markAtLeave: markAtLeave(),
            latestReplyAt:
              current.down.status === "end"
                ? current.replies.at(-1)?.createAt
                : undefined,
            focus: focus.current,
            composerHeight: composer.current?.getBoundingClientRect().height,
          },
        });
    });
    return () => {
      if (eventReader.current?.reader === reader) eventReader.current = null;
      unsubscribe();
      unregister?.();
      following?.close();
      if (reader !== prepared) reader.close();
    };
  }, [
    connection,
    collapsedThreads,
    opening,
    rootId,
    userId,
    prepared,
    teamId,
    confirmFollowing,
    eventReader,
    registerWindow,
    park,
    historyByChannel,
  ]);
  useLayoutEffect(() => {
    if (!session || (!read.denied && !historyAccess)) return;
    const { reader } = session;
    if (read.denied || historyAccess?.revoked) {
      reader.unavailable("forbidden");
      return;
    }
    if (!historyAccess) return;
    reader.restrictHistory(
      { kind: "cutoff", time: historyAccess.cutoff },
      post.rootId ? undefined : post.createAt,
    );
    for (const [postId, kind] of historyAccess.unavailablePosts ?? [])
      reader.restrictHistory({ kind, postId });
  }, [session, historyAccess, post, read.denied]);
  if (openingFailure)
    return (
      <PanelState
        variant="error"
        role="alert"
        message={
          openingFailure === "storage"
            ? workspaceCopy[props.locale].storage
            : copy[props.locale].unavailable
        }
        action={
          openingFailure === "storage" ? (
            <PanelRetry onClick={() => setReadAttempt((n) => n + 1)}>
              {workspaceCopy[props.locale].retry}
            </PanelRetry>
          ) : undefined
        }
      />
    );
  if (!session)
    return <ReadingPaneLoading message={copy[props.locale].loading} />;
  // Recovery creates a new history window even when this visit originally had parked replies.
  const observeBeforeOpen = Boolean(
    props.reading?.inbox &&
      !removedRoot &&
      (session.restoredRoot || (!prepared && !post.rootId)),
  );
  const preparedOpening = initialPosition.current.localOpening;
  const preparedMark =
    preparedOpening && "result" in preparedOpening
      ? preparedOpening.confirmedMark
      : undefined;
  // A prepared selection can start fetching the unread page while its independent
  // point membership check still guards read receipts and menu actions.
  const navigationMark =
    read.openingMark ??
    (read.pending &&
    preparedMark === props.reading?.inbox?.currentMembership(rootId)
      ? preparedMark
      : undefined);
  const unreadBoundary = navigationMark?.unreadReplies
    ? navigationMark.lastViewedAt
    : undefined;
  const personalUnread = collapsedThreads
    ? read.visit &&
      props.reading?.messageActions &&
      !removedRoot &&
      !read.denied
      ? {
          surface: "thread" as const,
          channelId: post.channelId,
          busy:
            read.actionState === "pending" ||
            read.manual?.status === "writing" ||
            read.manual?.status === "unknown",
          mark(target: LocalPost) {
            void read.markFromPost(target);
          },
        }
      : undefined
    : menu?.personalUnread && {
        ...menu.personalUnread,
        surface: "thread" as const,
      };
  return (
    <PostActionScope value={menu && { ...menu, personalUnread }}>
      <ThreadContent
        {...props}
        {...session}
        post={session.restoredRoot ?? post}
        inboxWindow={
          session.restoredRoot && props.inboxWindow
            ? {
                ...props.inboxWindow,
                confirmedRoot: session.restoredRoot,
              }
            : props.inboxWindow
        }
        checkingOpeningMark={observeBeforeOpen && read.pending}
        waitingForMark={observeBeforeOpen && read.pending && !navigationMark}
        newOpeningUnread={
          observeBeforeOpen &&
          !read.manual &&
          hasNewThreadUnread(session.retained?.place, navigationMark)
        }
        openingBoundary={observeBeforeOpen ? unreadBoundary : undefined}
        retryObservation={read.retryObservation}
        commandAction={read.action}
        manual={read.manual}
        lastViewedAt={unreadBoundary}
        readThrough={read.readThrough}
        lastReplyAt={read.lastReplyAt ?? navigationMark?.lastReplyAt}
        confirmView={
          props.reading?.visible && read.canAutoRead
            ? read.confirmView
            : undefined
        }
        readVisit={read.visit}
        checkView={read.checkView}
        feedRef={feed}
        focusRef={focus}
        composerRef={composer}
      />
    </PostActionScope>
  );
}

function ThreadContent({
  reader,
  following,
  controlsHost,
  reading,
  teamId,
  commandAction,
  collapsedThreads,
  connection,
  userId,
  post,
  arrivalRequest,
  returningToLink,
  preparedRoot,
  online,
  locale,
  author,
  nameFormat,
  sessionIssue,
  renderComposer,
  onOpened,
  confirmView,
  readVisit,
  checkView,
  checkingOpeningMark,
  waitingForMark,
  openingBoundary,
  newOpeningUnread,
  retryObservation,
  lastViewedAt,
  readThrough,
  lastReplyAt,
  manual,
  onUnavailable,
  inboxWindow,
  readingWindow,
  retained,
  historyByChannel,
  liveUnread,
  feedRef,
  focusRef,
  composerRef,
}: Props & {
  checkingOpeningMark: boolean;
  waitingForMark: boolean;
  openingBoundary?: number;
  newOpeningUnread: boolean;
  retryObservation?: () => void;
  commandAction?: "read" | "unread";
  lastViewedAt?: number;
  readThrough?: number;
  lastReplyAt?: number;
  manual?: ReturnType<typeof useThreadPaneRead>["manual"];
  confirmView?: ReturnType<typeof useThreadPaneRead>["confirmView"];
  readVisit?: ThreadReadVisit;
  checkView?: ReturnType<typeof useThreadPaneRead>["checkView"];
  reader: Reader;
  following?: Following;
  retained?: ThreadVisitPlace;
  feedRef: { current: ThreadFeed | null };
  focusRef: { current: ThreadReadingPlace["focus"] };
  composerRef: { current: HTMLDivElement | null };
}) {
  const restoreRetryFocus = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (button === button.ownerDocument.activeElement)
        button
          .closest<HTMLElement>(".thread-feed")
          ?.focus({ preventScroll: true });
    };
  }, []);
  const [unseenReply, setUnseenReply] = useState<{
    reader: Reader;
    id: string;
  }>();
  const announcedBy = useRef<Reader>(undefined);
  const subscribe = useCallback(
    (changed: () => void) =>
      reader.subscribe(() => {
        const incoming = reader.getSnapshot().newReply;
        if (incoming?.source === "reopened" && announcedBy.current !== reader) {
          announcedBy.current = reader;
          if (feedRef.current?.isReadingAtEnd() === false)
            setUnseenReply({ reader, id: incoming.id });
        }
        changed();
      }),
    [reader, feedRef],
  );
  const state = useSyncExternalStore(subscribe, reader.getSnapshot);
  const historyAccess = historyByChannel?.get(post.channelId);
  const review = useSyncExternalStore(
    readVisit?.subscribeAutoReview ?? noSubscription,
    readVisit?.getAutoReview ?? noReview,
  );
  const arrival = useSyncExternalStore(
    liveUnread?.subscribe ?? noSubscription,
    () =>
      liveUnread?.getLatestReply(
        state.replies,
        userId,
        reader.isReplyVerified,
        readVisit?.coversReply,
      ),
  );
  const [reached, setReached] = useState<string>();
  const last = state.replies.at(-1);
  // A permalink can land directly on the last reply. Both adjacent pages
  // exclude it, so verify that end just as we do after a scroll.
  const linkedEnd = post.rootId && last?.id === post.id;
  const reachedEnd =
    state.down.status === "end" && last && (last.id === reached || linkedEnd)
      ? last
      : undefined;
  const verifiedEnd = reachedEnd && reader.isReplyVerified(reachedEnd.id);
  // Keep each receipt in a link visit bounded to a signed row. A live
  // event can identify a different reply in the same millisecond.
  // A saved window can verify the target on its first refresh, before
  // verifyEnd is needed. Remember the boundary for this reader only.
  const [linkedReader, setLinkedReader] = useState<Reader>();
  const boundedLink =
    linkedReader === reader || Boolean(linkedEnd && reachedEnd);
  if (boundedLink && linkedReader !== reader) setLinkedReader(reader);
  const limit = boundedLink
    ? verifiedEnd
      ? reachedEnd.id
      : post.id
    : undefined;
  const liveReply =
    arrival && readThrough !== undefined && arrival.createAt > readThrough
      ? arrival
      : undefined;
  const replyToRead =
    !boundedLink && liveReply
      ? liveReply
      : verifiedEnd &&
          ((lastViewedAt !== undefined && reachedEnd.createAt > lastViewedAt) ||
            liveReply)
        ? reachedEnd
        : undefined;
  const checkingEnd = useRef<string>(undefined);
  const mark = useEffectEvent(async (signal: AbortSignal) => {
    const confirmed = await confirmView?.(
      signal,
      () => reader.readReceiptWindow(limit),
      replyToRead,
    );
    if (confirmed && readVisit)
      liveUnread?.retireCovered(readVisit.coversReply);
    return confirmed;
  });
  const [refreshed, setRefreshed] = useState<Reader>();
  const missingMembership = manual?.status === "checked" && !manual.mark;
  const observed = review?.mark;
  const boundary = observed?.lastViewedAt ?? lastViewedAt;
  const position =
    missingMembership ||
    boundary === undefined ||
    (manual?.mark ?? observed)?.unreadReplies === 0
      ? null
      : reader.getUnreadPosition({ lastViewedAt: boundary, userId });
  useEffect(() => {
    if (state.down.status === "error") checkingEnd.current = undefined;
    if (
      !online ||
      !confirmView ||
      refreshed !== reader ||
      !reachedEnd ||
      verifiedEnd ||
      lastViewedAt === undefined ||
      reachedEnd.createAt <= lastViewedAt ||
      checkingEnd.current === reachedEnd.id ||
      state.unavailable ||
      review
    )
      return;
    if (reader.verifyEnd()) checkingEnd.current = reachedEnd.id;
  }, [
    online,
    confirmView,
    refreshed,
    reader,
    reachedEnd,
    verifiedEnd,
    state.down.status,
    lastViewedAt,
    state.unavailable,
    review,
  ]);
  const canMark = Boolean(
    confirmView &&
      (lastViewedAt !== undefined || replyToRead) &&
      !review &&
      refreshed === reader &&
      reader.hasReadPage() &&
      (!linkedEnd || !reachedEnd || verifiedEnd) &&
      reader.pendingTailCursor() === undefined &&
      (post.rootId || verifiedEnd || position?.kind !== "pending") &&
      state.isFollowing !== false &&
      state.root &&
      !state.unavailable &&
      (verifiedEnd ||
        state.up.status === "ready" ||
        state.up.status === "end") &&
      (state.down.status === "end" ||
        (!replyToRead && state.down.status === "ready")),
  );
  const [failedTarget, setFailedTarget] = useState<string>();
  const [checkingVisit, setCheckingVisit] = useState<ThreadReadVisit>();
  const checking = readVisit !== undefined && checkingVisit === readVisit;
  const checkRequest = useRef<{
    visit: ThreadReadVisit;
    controller: AbortController;
    result: ReturnType<NonNullable<typeof checkView>>;
  } | null>(null);
  const readAction = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!online) {
      setCheckingVisit(undefined);
      return;
    }
    return () => {
      const pending = checkRequest.current;
      if (pending && pending.visit === readVisit) {
        pending.controller.abort();
        checkRequest.current = null;
      }
    };
  }, [readVisit, online]);
  const focusHeading = useCallback(() => {
    readAction.current
      ?.closest("aside")
      ?.querySelector<HTMLElement>(".thread-heading h2")
      ?.focus({ preventScroll: true });
  }, []);
  const recoveryWindow = useEffectEvent(() => {
    const window = reader.readReceiptWindow();
    return {
      ...window,
      atEnd: Boolean(
        window.atEnd &&
          online &&
          reading?.visible &&
          refreshed === reader &&
          !state.unavailable &&
          state.isFollowing !== false &&
          !reader.pendingTailCursor() &&
          document.hasFocus() &&
          feedRef.current?.isReadingAtEnd(),
      ),
    };
  });
  const attachReadAction = useCallback(
    (button: HTMLButtonElement | null) => {
      readAction.current = button;
      return () => {
        if (button && button === document.activeElement) focusHeading();
        readAction.current = null;
      };
    },
    [focusHeading],
  );
  async function verifyView() {
    if (!online || !checkView || !readVisit) return;
    if (checkRequest.current) return checkRequest.current.result;
    const controller = new AbortController();
    const result = checkView(
      controller.signal,
      () => {
        if (
          readAction.current
            ?.closest(".thread-window")
            ?.contains(document.activeElement)
        )
          focusHeading();
      },
      recoveryWindow,
      reader.verifyEnd,
    );
    const request = { visit: readVisit, controller, result };
    checkRequest.current = request;
    setCheckingVisit(readVisit);
    try {
      return await result;
    } finally {
      if (checkRequest.current === request) {
        checkRequest.current = null;
        setCheckingVisit(undefined);
      }
    }
  }
  const recover = useEffectEvent(verifyView);
  const uncertainty = review && readVisit?.getUncertainty();
  const wasOffline = useRef(!online);
  const visible =
    reading?.visible && refreshed === reader && !state.unavailable;
  const endId = reachedEnd?.id;
  useEffect(() => {
    const reconnect = wasOffline.current;
    wasOffline.current = !online;
    if (!online || !visible || uncertainty?.action !== "auto" || !readVisit)
      return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    let delay = 2000;
    async function check() {
      clearTimeout(timer);
      if (
        document.visibilityState !== "visible" ||
        !document.hasFocus() ||
        readVisit?.getUncertainty() !== uncertainty
      )
        return;
      // Focus, viewport and network events share the server's cooldown.
      const remaining = (uncertainty?.recovery?.checkAfter ?? 0) - Date.now();
      if (remaining > 0) {
        timer = setTimeout(check, remaining);
        return;
      }
      if ((await recover()) && !stopped) {
        clearTimeout(timer);
        timer = setTimeout(check, delay);
        delay = Math.min(30000, delay * 2);
      }
    }
    // Let the reconnect refresh reserve its inbox order before the point read.
    timer = setTimeout(check, reconnect || endId ? 0 : 1500);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [online, visible, uncertainty, readVisit, endId]);
  const retryRead = useRef<(() => void) | null>(null);
  const marked = useRef<string>(undefined);
  const readTarget = replyToRead?.id ?? "entry";
  const readFailed = canMark && failedTarget === readTarget;
  const finishMark = useEffectEvent(() => {
    if (
      !readVisit?.getAutoReview() &&
      document.activeElement === readAction.current
    )
      focusHeading();
    setFailedTarget(undefined);
  });
  useEffect(() => {
    if (!online || !canMark || marked.current === readTarget) return;
    const lifetime = new AbortController();
    let attempt: AbortController | undefined;
    function leave() {
      attempt?.abort();
      attempt = undefined;
    }
    async function read() {
      if (document.visibilityState !== "visible" || !document.hasFocus()) {
        leave();
        return;
      }
      if (attempt || lifetime.signal.aborted || marked.current === readTarget)
        return;
      const current = new AbortController();
      attempt = current;
      try {
        const confirmed = await mark(current.signal);
        if (confirmed && readVisit?.isCurrent()) {
          if (!current.signal.aborted) marked.current = readTarget;
          finishMark();
        }
      } catch {
        if (readVisit?.isCurrent()) setFailedTarget(readTarget);
      } finally {
        if (attempt === current) attempt = undefined;
      }
    }
    retryRead.current = read;
    void read();
    window.addEventListener("focus", read);
    window.addEventListener("blur", leave);
    document.addEventListener("visibilitychange", read);
    return () => {
      lifetime.abort();
      leave();
      retryRead.current = null;
      window.removeEventListener("blur", leave);
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [online, canMark, readTarget, readVisit]);
  const [localFailure, setLocalFailure] = useState<ReturnType<
    typeof workspaceFailure
  > | null>(null);
  const text = copy[locale];
  const workspace = workspaceCopy[locale];
  // Navigation needs the target in context. Receipts and unread placement
  // still wait for reader.open() to finish refreshing the window.
  const confirmedArrival =
    arrivalRequest !== undefined && reader.hasTargetContext();
  const readyReader = confirmedArrival || refreshed === reader ? reader : null;
  const reportOpen = useEffectEvent(() => {
    const current = reader.getSnapshot();
    if (current.unavailable) return;
    if (
      !confirmedArrival &&
      (current.up.status === "error" || current.down.status === "error")
    )
      onUnavailable?.("failed");
    else onOpened?.();
  });
  useEffect(() => {
    if (readyReader) reportOpen();
  }, [readyReader]);
  const observeReplyPage = useCallback<ReplyPageObserver>(
    (before, received, latest) =>
      liveUnread?.record(
        { kind: "signed-page" },
        received,
        before,
        userId,
        feedRef.current?.getUnreadReadingPosition() ?? "inactive",
        latest,
      ),
    [feedRef, liveUnread, userId],
  );
  useLayoutEffect(
    () =>
      reader.observeReadingPlace?.(
        () => feedRef.current?.getProjectionPlace() ?? retained?.place,
      ),
    [reader, feedRef, retained],
  );
  useLayoutEffect(
    () => reader.watchReplyPages(observeReplyPage),
    [reader, observeReplyPage],
  );
  const confirmedRoot = inboxWindow?.confirmedRoot;
  const hasAvailableRoot = !inboxWindow || Boolean(confirmedRoot);
  const mayOpen = !waitingForMark && hasAvailableRoot;
  useEffect(() => {
    let active = true;
    if (online && mayOpen) {
      if (confirmedRoot) reader.confirmRoot(confirmedRoot);
      void reader
        .open(
          openingBoundary === undefined
            ? undefined
            : { lastViewedAt: openingBoundary, userId },
          {
            pendingUnread: !!feedRef.current?.getReadingPlace()?.pendingUnread,
            newUnread: newOpeningUnread,
          },
        )
        .then(() => {
          if (active && !reader.getSnapshot().unavailable) setRefreshed(reader);
        });
    }
    return () => {
      active = false;
    };
  }, [
    online,
    reader,
    confirmedRoot,
    mayOpen,
    openingBoundary,
    userId,
    newOpeningUnread,
    feedRef,
  ]);
  const published = "deleted" in post ? undefined : post;
  const candidate = state.root ?? (post.rootId ? undefined : published);
  const rootCreatedAt = "deleted" in post ? post.createAt : candidate?.createAt;
  const historyCutoff = Math.max(
    historyAccess?.cutoff ?? 0,
    state.firstInaccessiblePostTime ?? 0,
  );
  const localDenial =
    localFailure === "session" ||
    localFailure === "unauthorized" ||
    localFailure === "forbidden"
      ? localFailure
      : undefined;
  const own = useContext(OwnPublishedPost);
  const menu = useContext(PostActionScope);
  const reactions = useContext(PublishedReactions);
  const readerOpener = useContext(PublishedReaderWindow)?.opener;
  const formOrigin = own?.form?.kind === "edit" ? undefined : own?.form?.origin;
  const dialogOrigin =
    readerOpener ?? formOrigin ?? menu?.anchor ?? reactions?.overlay?.anchor;
  const ownRoot = own?.readings.get(reader.rootId);
  const hidePublished = ownRoot?.kind === "unavailable";
  const inaccessible =
    localDenial ??
    (historyAccess?.revoked ? "forbidden" : undefined) ??
    (rootCreatedAt !== undefined && rootCreatedAt <= historyCutoff
      ? "limited"
      : undefined) ??
    (hidePublished ? "deleted" : state.unavailable);
  const deletedRoot = inaccessible === "deleted";
  const privateReplies = useContext(PrivateMessages);
  useLayoutEffect(() => {
    if (
      inaccessible === "forbidden" ||
      inaccessible === "limited" ||
      inaccessible === "deleted"
    )
      privateReplies?.discardPersonal(post.channelId, reader.rootId);
  }, [privateReplies, inaccessible, post.channelId, reader.rootId]);
  const personal = usePrivateMessageWindow(
    inaccessible
      ? undefined
      : { channelId: post.channelId, rootId: reader.rootId },
    state.down.status === "end" ? feedRef : undefined,
  );
  useEffect(() => {
    if (inaccessible === "session" || inaccessible === "unauthorized")
      sessionIssue(inaccessible);
    if (inaccessible === "limited" || inaccessible === "forbidden")
      onUnavailable?.(inaccessible);
  }, [sessionIssue, inaccessible, onUnavailable]);
  const { channelId, rootId: parentId } = post;
  useEffect(() => {
    if (!parentId || inaccessible || state.root) return;
    let active = true;
    void connection.readSavedPost(channelId, parentId).then(
      (row) => {
        if (active && row && !reader.getSnapshot().root)
          reader.confirmRoot(row);
      },
      (error) => {
        if (active) setLocalFailure(workspaceFailure(error, "storage"));
      },
    );
    return () => {
      active = false;
    };
  }, [connection, channelId, parentId, inaccessible, state.root, reader]);
  const root =
    !inaccessible &&
    candidate?.channelId === post.channelId &&
    candidate.id === (post.rootId ?? post.id) &&
    candidate.rootId === null
      ? candidate
      : null;
  const canReply =
    root !== null &&
    root.type !== "burn_on_read" &&
    root.type !== "system_fake_parent_deleted";
  const history = useMemo(() => [...state.replies].reverse(), [state.replies]);
  const contentRef = useRef<HTMLDivElement>(null);
  const wantedFocus = inboxWindow?.restoreFocus
    ? retained?.place.focus
    : undefined;
  useLayoutEffect(() => {
    const field = contentRef.current;
    if (!field || !wantedFocus) return;
    const target =
      wantedFocus.kind === "reply"
        ? field.querySelector<HTMLElement>(
            `[data-post-id="${CSS.escape(wantedFocus.id)}"]`,
          )
        : field.querySelector<HTMLElement>(
            wantedFocus.kind === "editor" ? "textarea" : ".thread-feed",
          );
    (target ?? field.querySelector<HTMLElement>(".thread-feed"))?.focus({
      preventScroll: true,
    });
  }, [wantedFocus]);
  const manualCheck =
    manual?.status === "unknown" || manual?.status === "checked";
  const needsCheck = Boolean(review || manualCheck);
  let statusText: string | undefined = readFailed
    ? threadInboxCopy[locale].readError
    : undefined;
  if (manual?.status === "offline") statusText = text.personalOffline;
  if (manual?.status === "refused") statusText = text.personalRefused;
  if (needsCheck) {
    const checked =
      manual?.status === "checked"
        ? manual.mark
        : review?.kind === "observed"
          ? review.mark
          : undefined;
    statusText = checking
      ? text.viewChecking
      : missingMembership
        ? text.viewCheckedMissing
        : !checked
          ? text.viewUnconfirmed
          : checked.unreadReplies
            ? text.viewCheckedUnread
            : text.viewCheckedRead;
  }
  const waitingForEarlierUnread = position?.kind === "pending";
  const openingPreview =
    waitingForEarlierUnread &&
    !post.rootId &&
    state.down.status === "loading" &&
    state.up.status !== "loading"
      ? boundary
      : undefined;
  const firstUnread =
    manual?.postId ??
    (position?.kind === "found"
      ? position.postId
      : !waitingForEarlierUnread &&
          !observed &&
          !missingMembership &&
          manual?.mark?.unreadReplies !== 0 &&
          unseenReply?.reader === reader
        ? unseenReply.id
        : undefined);
  function acceptedReply(postId: string, pendingId?: string) {
    following?.acceptedReply();
    feedRef.current?.showAcceptedReply(postId, pendingId);
  }
  const outgoing = useConversationOutgoing({
    connection,
    userId,
    channelId: post.channelId,
    rootId: post.rootId ?? post.id,
    history,
    placement:
      state.down.status === "end" ||
      (reader.pendingTailCursor() !== undefined &&
        state.down.status !== "error")
        ? "timeline"
        : "afterGap",
    locale,
    enabled: canReply,
    accepted: acceptedReply,
    sessionIssue,
  });
  // Only inline sends can be the visible end. A reply after a real gap
  // lives in afterGap, so the jump stays available there.
  const outgoingState = outgoing.messages.at(-1)?.outgoing?.state.kind;
  const liveRows =
    own && !deletedRoot
      ? retainPostRows(outgoing.messages, own.readings, {
          route: own.route,
          surface: "thread",
          channelId: post.channelId,
          rootId: reader.rootId,
        })
      : outgoing.messages;
  const messages = deletedRoot ? [] : [...liveRows, ...outgoing.afterGap];
  const query = {
    ids: inaccessible
      ? []
      : [
          ...new Set(
            [
              ...(root ? eventProfileIds(root) : []),
              ...state.replies.flatMap(eventProfileIds),
            ].filter((id) => !author(id)),
          ),
        ],
    usernames: [],
  };
  const profiles = useWorkspaceProfiles(
    connection,
    query,
    online,
    sessionIssue,
    state.savedAuthorsPrepared,
  );
  const resolve = useCallback(
    (id: string) => {
      const person = profiles.profiles[id];
      return (
        author(id) ??
        (person && {
          name: teammateName(person, nameFormat),
          profile: person,
          isBot: person.isBot,
        })
      );
    },
    [profiles.profiles, author, nameFormat],
  );
  const time = useTimelinePostFormat(locale);
  const { titleDate } = time;
  const hour12 = time.clock.resolvedOptions().hour12 === true;
  const live = useLiveUnread(liveUnread, outgoing.messages);
  const divider =
    firstUnread ?? (waitingForEarlierUnread ? undefined : live.marker);
  useLayoutEffect(() => {
    if (state.unavailable) liveUnread?.denyAccess();
  }, [liveUnread, state.unavailable]);
  const playedSelectionMotion = useRef(false);
  const offset = reader.hasStoredWindow
    ? undefined
    : inboxWindow?.selectionOffset;
  const firstReplyPageIds = state.firstReplyPageIds;
  const checkedBoundaries =
    state.up.status !== "loading" && state.down.status !== "loading";
  const freshWindow =
    online &&
    reader.hasReadPage() &&
    root !== null &&
    (firstReplyPageIds !== undefined || checkedBoundaries);
  useLayoutEffect(() => {
    const feed = feedRef.current;
    if (
      !feed ||
      !freshWindow ||
      offset === undefined ||
      playedSelectionMotion.current
    )
      return;
    playedSelectionMotion.current = true;
    if (!firstReplyPageIds) return;
    const direction = offset < 0 ? "down" : offset > 0 ? "up" : "neutral";
    return feed.playSelectionMotion(direction, firstReplyPageIds);
  }, [feedRef, freshWindow, firstReplyPageIds, offset]);
  if (inaccessible && !deletedRoot)
    return (
      <p className="timeline-empty" role="alert">
        {inaccessible === "limited" ? text.limited : text.unavailable}
      </p>
    );
  const replyCount =
    root?.threadSummary?.replyCount ??
    (post.rootId ? preparedRoot : published)?.threadSummary?.replyCount ??
    inboxWindow?.replyCount;
  const visibleReplyCount = collapsedThreads
    ? messages.filter(({ id, outgoing }) => {
        if (outgoing)
          return (
            outgoing.state.kind === "sending" ||
            outgoing.state.kind === "delivered"
          );
        const reading = own?.readings.get(id);
        return reading?.kind !== "deleted" && reading?.kind !== "unavailable";
      }).length
    : 0;
  // An earlier server page inserts above the first reply too. Keeping the
  // root pinned above its marker would immediately request the next page.
  const showStart =
    !reader.hasLocalEdge("up") &&
    (!online ||
      !state.replies.length ||
      state.up.status === "end" ||
      state.up.status === "restricted" ||
      (!reader.hasStoredWindow &&
        (!reader.hasReadPage() ||
          // A forward page can already project older rows from SQLite.
          (post.rootId && state.up.status === "loading" && state.up.initial))));
  // The summary covers unloaded replies and can lag behind visible replies.
  const shownReplyCount = Math.max(replyCount ?? 0, visibleReplyCount);
  const waitingForReplies =
    !deletedRoot &&
    online &&
    !reader.hasStoredWindow &&
    state.replies.length === 0 &&
    (waitingForMark ||
      inboxWindow?.opening ||
      state.up.status === "loading" ||
      state.down.status === "loading");
  const replyComposer =
    canReply || deletedRoot
      ? renderComposer(
          reader.rootId,
          reader,
          acceptedReply,
          deletedRoot || undefined,
          resolve,
        )
      : null;
  function renderReply(
    row: TimelineMessage,
    continuation: boolean,
    hasContinuation: boolean,
  ) {
    return (
      <div key={articleKey(row)} className="thread-reply">
        {row.id === divider && <LiveUnreadDivider language={locale} thread />}
        <TimelinePost
          post={row}
          continuation={continuation}
          hasContinuation={hasContinuation}
          addressed={row.id === post.id}
          focusable
          inThread
          threadInbox={Boolean(inboxWindow)}
          locale={locale}
          time={time.clock}
          menuDate={time}
          titleDate={titleDate}
          author={resolve}
          ownName={outgoing.ownName}
        />
      </div>
    );
  }
  return (
    <PublishedMentionChannel
      channelId={post.channelId}
      enabled={!inaccessible && !deletedRoot}
    >
      <div
        className="thread-window"
        data-hour12={hour12 || undefined}
        ref={contentRef}
        onFocusCapture={
          readingWindow
            ? ({ target }) => {
                if (!(target instanceof HTMLElement)) return;
                const id = target.closest<HTMLElement>(
                  ".thread-reply [data-post-id]",
                )?.dataset.postId;
                if (id) focusRef.current = { kind: "reply", id };
                else if (target instanceof HTMLTextAreaElement)
                  focusRef.current = { kind: "editor" };
                else if (target.matches(".thread-feed"))
                  focusRef.current = { kind: "feed" };
              }
            : undefined
        }
      >
        <ThreadFeed
          ref={feedRef}
          reader={reader}
          online={online}
          locale={locale}
          measureLinkedEnd={boundedLink && !linkedEnd}
          onEnd={
            ((lastViewedAt !== undefined || (boundedLink && liveReply)) &&
              confirmView) ||
            uncertainty?.action === "auto"
              ? setReached
              : undefined
          }
          openingPreview={openingPreview}
          membershipAt={lastReplyAt}
          outgoingTail={
            outgoingState === "sending" || outgoingState === "delivered"
          }
          timeZone={time.timeZone}
          dialogOrigin={dialogOrigin}
          focusedId={post.rootId && !returningToLink ? post.id : undefined}
          arrivalRequest={arrivalRequest}
          firstUnread={firstUnread}
          placeOpeningAtEnd={
            openingBoundary === undefined &&
            reader.opensAtEnd &&
            (reader.hasStoredWindow || reader.hasReadPage())
          }
          newOpeningUnread={newOpeningUnread}
          waitingForMark={checkingOpeningMark}
          openingAtUnread={openingBoundary !== undefined}
          liveUnread={liveUnread}
          retainedPlace={
            post.rootId || retained?.place.pendingUnread
              ? undefined
              : retained?.place
          }
          replyCount={collapsedThreads ? shownReplyCount : replyCount}
          messages={messages}
          state={state}
          label={text.replies}
        >
          {deletedRoot && (
            <div className="thread-root thread-root-deleted">
              {ownRoot?.kind === "deleted" ||
              ownRoot?.kind === "unavailable" ? (
                <TimelinePost
                  post={ownRoot.post}
                  inThread
                  threadInbox={Boolean(inboxWindow)}
                  locale={locale}
                  time={time.clock}
                  menuDate={time}
                  titleDate={titleDate}
                  author={resolve}
                />
              ) : (
                <p className="panel-text--secondary" role="status">
                  {draftCopy[locale].deletedRoot}
                </p>
              )}
            </div>
          )}
          {!deletedRoot && !online && (
            <p className="timeline-status" role="status">
              {workspace.offlineEmpty}
            </p>
          )}
          {root && showStart && (
            <div className="thread-root">
              {firstUnread === root.id && (
                <LiveUnreadDivider language={locale} thread />
              )}
              <TimelinePost
                post={root}
                inThread
                threadInbox={Boolean(inboxWindow)}
                locale={locale}
                time={time.clock}
                menuDate={time}
                titleDate={titleDate}
                author={resolve}
              />
            </div>
          )}
          {!deletedRoot && !root && !online && (
            <p className="timeline-empty">
              {localFailure === "storage" ? workspace.storage : text.noRoot}
            </p>
          )}
          {!deletedRoot &&
            showStart &&
            collapsedThreads &&
            shownReplyCount > 0 && (
              <p className="thread-count">
                {formatReplyCount(shownReplyCount, locale)}
              </p>
            )}
          {!deletedRoot && online && waitingForMark && retryObservation ? (
            <PanelState
              variant="error"
              role="alert"
              message={workspace.network}
              action={
                <PanelRetry ref={restoreRetryFocus} onClick={retryObservation}>
                  {workspace.retry}
                </PanelRetry>
              }
            />
          ) : (
            waitingForReplies && (
              <ReadingPaneLoading message={workspace.loadingHistory} />
            )
          )}
          {!waitingForReplies && (
            <ThreadEdge
              reader={reader}
              direction="up"
              hold={openingPreview !== undefined}
              edge={state.up}
              online={online && !waitingForMark}
              locale={locale}
            />
          )}
          {outgoing.localNotice}
          <OutgoingRecoveryActions value={outgoing.recoveryActions}>
            <TimelineDays
              notices={personal.feed}
              surface="thread"
              messages={messages}
              locale={locale}
              author={resolve}
              groupStarts={new Set([divider])}
              unknownDate={text.unknownDate}
              boundary={
                !waitingForReplies && !deletedRoot
                  ? {
                      index: liveRows.length,
                      node: (
                        <ThreadEdge
                          key="reply-window-boundary"
                          reader={reader}
                          direction="down"
                          edge={state.down}
                          online={online && !waitingForMark}
                          locale={locale}
                          gap={outgoing.afterGap.length > 0}
                        />
                      ),
                    }
                  : undefined
              }
            >
              {renderReply}
            </TimelineDays>
          </OutgoingRecoveryActions>
          {!deletedRoot &&
            state.root &&
            state.up.status === "end" &&
            state.down.status === "end" &&
            !outgoing.messages.length && (
              <p className="timeline-empty">{text.empty}</p>
            )}
        </ThreadFeed>
        {!inaccessible && !deletedRoot && (
          <HistoricalPrivateMessage notices={personal.nearby} locale={locale} />
        )}
        {!deletedRoot && (
          <LiveUnreadStatus language={locale} count={live.count} thread />
        )}
        {!deletedRoot && (
          <span className="post-action-announcement" role="status">
            {manual?.status === "writing"
              ? text.personalWriting
              : manual?.status === "confirmed" && manual.postId
                ? text.personalConfirmed
                : ""}
          </span>
        )}
        {!deletedRoot && statusText && (
          <div className="thread-view-status">
            <span role={needsCheck || manual ? "status" : "alert"}>
              <span>{statusText}</span>
              {review?.kind === "observed" &&
                readVisit?.getUncertainty()?.action === "auto" && (
                  <small> {text.personalLate}</small>
                )}
            </span>
            {(needsCheck || readFailed) && (
              <button
                aria-busy={checking}
                aria-disabled={checking}
                ref={attachReadAction}
                type="button"
                onClick={() => {
                  if (needsCheck) void verifyView();
                  else retryRead.current?.();
                }}
              >
                {needsCheck ? text.viewCheck : workspace.retry}
              </button>
            )}
          </div>
        )}
        {canReply &&
          hasAvailableRoot &&
          controlsHost &&
          reading &&
          createPortal(
            <ThreadActions
              placement="header"
              action={mayOpen ? commandAction : undefined}
              commands={{
                account: connection,
                reads: reading.account,
                teamId,
                sessionIssue,
              }}
              root={root}
              replyCount={replyCount}
              lastReplyAt={root.threadSummary?.lastReplyAt}
              model={reading.inbox}
              online={online}
              compact={reading.compact}
              locale={locale}
              currentLastReply={() => {
                const snapshot = reader.getSnapshot();
                return snapshot.down.status === "end"
                  ? snapshot.replies.at(-1)
                  : undefined;
              }}
              status={reading.status}
            />,
            controlsHost,
          )}
        {canReply && mayOpen && following && controlsHost && (
          <ThreadFollowButton
            control={following}
            host={controlsHost}
            locale={locale}
            online={online}
          />
        )}
        {canReply && (
          <OwnPostDeleteUpdates
            channelId={post.channelId}
            rootId={reader.rootId}
            language={locale}
          />
        )}
        {(canReply || deletedRoot) &&
          (readingWindow ? (
            <div
              className="thread-composer-frame"
              ref={composerRef}
              style={
                retained?.place.composerHeight
                  ? ({
                      "--retained-composer-height": `${retained.place.composerHeight}px`,
                    } as CSSProperties)
                  : undefined
              }
            >
              {replyComposer}
            </div>
          ) : (
            replyComposer
          ))}
      </div>
    </PublishedMentionChannel>
  );
}

function nearbyThreadEdge(pane: Element, direction: Direction) {
  const marker = pane.querySelector(`[data-thread-edge="${direction}"]`);
  return marker ? timelinePageReach(pane, direction, marker) : undefined;
}

// Keep one fully hidden reply beyond the viewport. Without that buffer a
// tall pane can intersect the opposite edge immediately after restoration.
function localWindowCapacity(
  pane: Element,
  reader: Reader,
  direction: Direction,
) {
  // Measure again at publication. The user may have moved away while
  // SQLite was reading, including after an intersection at the boundary.
  const position = nearbyThreadEdge(pane, direction);
  if (!position) return 0;
  const { atEdge } = position;
  const view = pane.getBoundingClientRect();
  const { replies } = reader.getSnapshot();
  const overlap = localThreadWindowLimit / 2;
  // Find the shortest prefix (or suffix) that covers the viewport and
  // one hidden reply. Only grow beyond the normal overlap at the edge.
  let low = overlap;
  let high = Math.max(overlap, replies.length);
  while (low < high) {
    const keep = low === overlap ? overlap : Math.floor((low + high) / 2);
    const boundary = direction === "up" ? replies[keep - 1] : replies.at(-keep);
    if (!boundary) return 0;
    const row = pane
      .querySelector(
        `.thread-reply [data-post-id="${CSS.escape(boundary.id)}"]`,
      )
      ?.closest(".thread-reply");
    if (!row) return 0;
    const box = row.getBoundingClientRect();
    if (direction === "up" ? box.top >= view.bottom : box.bottom <= view.top)
      high = keep;
    else if (!atEdge) return 0;
    else low = keep + 1;
  }
  return low + localThreadWindowLimit;
}

function approachThreadEdge(
  pane: HTMLElement,
  reader: Reader,
  direction: Direction,
  online: boolean,
) {
  if (reader.getSnapshot()[direction].status !== "ready") return;
  if (!reader.hasLocalEdge(direction)) {
    if (online && nearbyThreadEdge(pane, direction)?.remote)
      void reader.more(direction);
    return;
  }
  reader.prepareLocal(direction);
  // Only actual reader movement can advance early. Restoring an anchor may
  // put the opposite edge nearby, but it does not reverse reading direction.
  const capacity = () => localWindowCapacity(pane, reader, direction);
  if (capacity()) void reader.more(direction, capacity);
}

function ThreadEdge({
  reader,
  direction,
  edge,
  online,
  locale,
  gap = false,
  hold = false,
}: {
  hold?: boolean;
  reader: Reader;
  direction: Direction;
  edge: WindowState[Direction];
  online: boolean;
  locale: EntryLanguage;
  gap?: boolean;
}) {
  const marker = useRef<HTMLDivElement>(null);
  const [manual, setManual] = useState(false);
  const text = copy[locale];
  // The queued-reply gap replaces the silent marker with a control.
  // Observe the new element even if the local cursor is unchanged.
  const local = reader.hasLocalEdge(direction)
    ? gap
      ? "gap"
      : "contiguous"
    : undefined;
  const capacity = useCallback(() => {
    const pane = marker.current?.closest(".thread-feed");
    return pane ? localWindowCapacity(pane, reader, direction) : 0;
  }, [reader, direction]);
  const pendingTail =
    direction === "down" ? reader.pendingTailCursor() : undefined;
  useEffect(() => {
    if (online && pendingTail !== undefined) void reader.more("down");
  }, [online, pendingTail, reader]);
  // A signed opening replaces the provisional SQLite cursors. Warm the
  // only continuation once the opening settles, or on first movement.
  const warm =
    local &&
    (!online || reader.hasReadPage()) &&
    reader.getSnapshot()[direction === "up" ? "down" : "up"].status === "end";
  useEffect(() => {
    const target = marker.current;
    if (
      hold ||
      pendingTail !== undefined ||
      (!online && !local) ||
      edge.status !== "ready" ||
      !target
    )
      return;
    if (warm) reader.prepareLocal(direction);
    const root = target.closest(".thread-feed");
    let active = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!active || marker.current !== target) return;
        const last = entries.at(-1);
        if (!last) return;
        // A fresh observer reports the same visible edge after publication.
        // Only a real exit and re-entry can start another signed page here.
        // Explicit actions and scrolling toward the edge still work.
        const held = reader.holdSignedEdge(
          direction,
          entries.every((entry) => entry.isIntersecting),
        );
        setManual(held && !local);
        if (!last.isIntersecting || (held && !local)) return;
        if (!local || capacity())
          void reader.more(direction, local ? capacity : undefined);
      },
      { root },
    );
    observer.observe(target);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [
    online,
    local,
    capacity,
    edge.status,
    direction,
    reader,
    pendingTail,
    hold,
    warm,
  ]);
  if (
    edge.status === "end" ||
    edge.status === "restricted" ||
    (pendingTail !== undefined && edge.status !== "error")
  )
    return null;
  const failed = edge.status === "error";
  // A manual retry keeps its focusable edge mounted until focus can move
  // to the adjacent reply or back to the retry button.
  if (
    local === "contiguous" &&
    !failed &&
    !(edge.status === "loading" && edge.retrying)
  )
    return <div ref={marker} aria-hidden="true" data-thread-edge={direction} />;
  const loading = edge.status === "loading" && !local;
  const description = loading
    ? text.loading
    : failed
      ? historyPageError(
          locale,
          gap && pendingTail === undefined
            ? text.gapError
            : direction === "up"
              ? text.upError
              : text.downError,
          edge.reason,
        )
      : gap
        ? text.gap
        : text[direction];
  return (
    <HistoryPageEdge
      marker={marker}
      direction={direction}
      locale={locale}
      description={description}
      loading={loading}
      failed={failed}
      action={
        failed ||
        (gap && local) ||
        ((gap || (manual && !local)) && online && edge.status === "ready")
          ? {
              label: text.more,
              busy: edge.status === "loading",
              run: () => {
                if (failed)
                  void reader.retry(direction, local ? capacity : undefined);
                else void reader.more(direction, local ? capacity : undefined);
              },
            }
          : undefined
      }
    />
  );
}

type FeedProps = {
  reader: Reader;
  online: boolean;
  locale: EntryLanguage;
  measureLinkedEnd?: boolean;
  onEnd?: (id: string | undefined) => void;
  openingPreview?: number;
  membershipAt?: number;
  outgoingTail: boolean;
  messages: readonly TimelineMessage[];
  timeZone?: string;
  state: WindowState;
  focusedId?: string;
  dialogOrigin?: HTMLElement;
  arrivalRequest?: number;
  firstUnread?: string;
  placeOpeningAtEnd: boolean;
  newOpeningUnread: boolean;
  waitingForMark: boolean;
  openingAtUnread: boolean;
  liveUnread?: LiveUnread;
  retainedPlace?: ThreadReadingPlace;
  replyCount?: number;
  label: string;
  children: ReactNode;
};
type FeedPlace = ThreadReadingPlace & { fragment?: ReadingFragment };
type FeedSnapshot = {
  jumpFocused: boolean;
  rootFocused: boolean;
  followsReply: boolean;
  openingAnchor?: { id: string; offset: number };
  place: FeedPlace;
  edge?: Direction;
  postFocus?: ReturnType<typeof captureTimelineDayFocus>;
};

type JumpState = { jump: "idle" | "loading" | "failed" };

function atThreadEnd(pane: HTMLElement) {
  return (
    pane.hasAttribute("data-reading-end") &&
    isReadingVisible(pane) &&
    pane.scrollHeight - pane.clientHeight - pane.scrollTop < 8
  );
}

class ThreadFeed extends Component<FeedProps, JumpState> {
  state: JumpState = { jump: "idle" };

  static getDerivedStateFromProps(
    { state, membershipAt }: FeedProps,
    { jump }: JumpState,
  ): JumpState | null {
    // Background paging can reach the same destination after a jump fails.
    return jump === "failed" &&
      isLatestThreadWindow(state, knownThreadEnd(state, membershipAt))
      ? { jump: "idle" }
      : null;
  }

  private readonly jumpButton = createRef<HTMLButtonElement>();
  private jumping?: AbortController;
  private lastSavedReply?: string;
  private moveToEnd = () => {
    const pane = this.pane.current;
    if (!pane) return;
    setTimelineScrollTop(pane, pane.scrollHeight);
    if (document.activeElement === this.jumpButton.current)
      pane.focus({ preventScroll: true });
    this.rememberPlace();
    this.observeUnread();
  };
  private get lastReplyAt() {
    return knownThreadEnd(this.props.state, this.props.membershipAt);
  }
  private jumpToLatest = async () => {
    if (this.jumping) return;
    this.markUserScroll();
    const { state, reader, online } = this.props;
    const last = state.replies.at(-1);
    if (
      last &&
      isLatestThreadWindow(state, this.lastReplyAt) &&
      (!online || reader.isReplyVerified(last.id))
    ) {
      this.moveToEnd();
      return;
    }
    const current = new AbortController();
    this.jumping = current;
    this.setState({ jump: "loading" });
    const loaded = await reader.jumpToLatest(
      current.signal,
      online,
      () => this.props.membershipAt,
    );
    if (this.jumping !== current) return;
    this.jumping = undefined;
    const cancelled = current.signal.aborted || reader !== this.props.reader;
    if (loaded && !cancelled && !online)
      this.lastSavedReply = reader.getSnapshot().replies.at(-1)?.id;
    this.setState(
      { jump: loaded || cancelled ? "idle" : "failed" },
      loaded && !cancelled ? this.moveToEnd : undefined,
    );
  };
  private readonly frame = createRef<HTMLDivElement>();
  private readonly postTouch = createTimelinePostTouch();
  private readonly scrollInput = createTimelineScrollInput(
    () => this.markUserScroll(),
    (pane, input) =>
      this.centering.watchGesture(pane, input, this.markUserScroll),
  );
  private resize?: ResizeObserver;
  private observedBlocks = new Set<Element>();
  private readingPlace?: FeedPlace;
  private lastViewport?: ReturnType<typeof recordTimelineScroll>;

  private followOnReturn = false;

  private rememberPlace = () => {
    const pane = this.pane.current;
    if (!pane?.clientHeight || !isReadingVisible(pane)) return;
    this.lastViewport = recordTimelineScroll(
      pane,
      this.lastCorrection?.clamped && this.lastCorrection.top === pane.scrollTop
        ? this.lastViewport?.withinFollowDistance
        : undefined,
    );
    this.followOnReturn =
      this.props.state.down.status === "end" &&
      this.lastViewport.withinFollowDistance;
    if (this.lastCorrection?.top === pane.scrollTop) return;
    this.lastCorrection = undefined;
    this.readingPlace = this.capturePlace() ?? undefined;
  };

  private watchContent(pane: HTMLElement) {
    if (this.resize)
      this.observedBlocks = observeTimelineContent(
        this.resize,
        this.observedBlocks,
        pane,
        ".thread-reply, [data-published-card]",
      );
  }
  private restoreLayout = (size?: DOMRectReadOnly, retained?: FeedPlace) => {
    const pane = this.pane.current;
    if (!pane) return;
    const place = retained ?? this.currentPlace();
    if (size?.width && size.height) {
      pane.style.width = `${size.width}px`;
      pane.style.height = `${size.height}px`;
    }
    if (!pane.clientHeight || !isReadingVisible(pane)) return;
    if (place)
      this.restorePlace(
        pane,
        place,
        place.atEnd && this.props.state.down.status === "end",
      );
    this.rememberPlace();
    this.observeUnread();
  };
  private onVisibilityChange = () => {
    const pane = this.pane.current;
    if (pane && isReadingVisible(pane))
      this.restoreLayout(
        this.frame.current?.getBoundingClientRect(),
        this.readingPlace,
      );
  };
  private readonly layoutScroll: TimelineLayoutScroll = {
    disclosure: (place) => {
      if (place.pane !== this.pane.current) return;
      restoreDisclosurePosition(place);
      this.lastCorrection = undefined;
      this.rememberPlace();
    },
  };
  private readonly pane = createRef<HTMLElement>();
  getScrollPane() {
    return this.pane.current;
  }
  private readonly centering = new PostCentering();
  private clearArrival?: () => void;
  private lastArrival?: number;
  private lastCorrection?: TimelineScrollCorrection;

  private positionOpeningReply = true;
  private placedUnread = false;
  private acceptedReply?: { postId: string; pendingId?: string };
  private userNavigated = false;
  private markUserScroll = () => {
    this.centering.cancel();
    this.userNavigated = true;
    this.jumping?.abort();
    this.positionOpeningReply = false;
    this.acceptedReply = undefined;
  };

  playSelectionMotion(direction: SelectionMotion, replyIds: readonly string[]) {
    const pane = this.pane.current;
    if (pane)
      return playThreadSelectionMotion(pane, {
        kind: "replies",
        direction,
        replyIds,
      });
  }

  componentDidMount() {
    const frame = this.frame.current;
    const pane = this.pane.current;
    if (frame && pane) {
      observeTimelineOffset(pane);
      this.restoreLayout(frame.getBoundingClientRect());
      pane.ownerDocument.addEventListener(
        "visibilitychange",
        this.onVisibilityChange,
      );
      this.resize = new ResizeObserver((entries) => {
        this.restoreLayout(
          entries.find((entry) => entry.target === frame)?.contentRect,
        );
      });
      this.resize.observe(frame);
      this.watchContent(pane);
    }
    if (pane && this.props.retainedPlace) {
      const place = this.props.retainedPlace;
      this.restorePlace(
        pane,
        place,
        place.atEnd &&
          this.props.state.down.status === "end" &&
          isReadingVisible(pane),
      );
      this.placeUnread();
    } else {
      this.centerOpeningReply(true);
      this.placeOpeningEnd();
      this.placeUnread();
    }
    this.rememberPlace();
    this.observeUnread();
  }

  getUnreadReadingPosition() {
    return unreadViewportPosition(this.pane.current, "thread");
  }

  private observeUnread = () => {
    const { state, liveUnread } = this.props;
    const pane = this.pane.current;
    if (pane) {
      updateEndJump(pane, this.jumpButton.current);
      const last = state.replies.at(-1);
      if (
        this.props.onEnd &&
        !this.jumping &&
        last &&
        (this.userNavigated ||
          (this.props.measureLinkedEnd && pane.clientHeight > 0)) &&
        // At high zoom a few CSS pixels can exceed Android's physical
        // follow distance. A receipt must not pull the reader back down.
        this.lastViewport?.withinFollowDistance !== false &&
        isLatestThreadWindow(state, this.lastReplyAt) &&
        this.isReadingAtEnd()
      )
        this.props.onEnd(last.id);
    }
    if (!liveUnread) return;
    const position = this.getUnreadReadingPosition();
    if (position !== "inactive")
      liveUnread.observeView(
        state.replies,
        state.down.status === "end",
        position === "following",
      );
  };

  showAcceptedReply(postId: string, pendingId?: string) {
    this.centering.cancel();
    this.acceptedReply = { postId, pendingId };
    this.placeAcceptedReply();
  }

  private placeAcceptedReply() {
    const pane = this.pane.current;
    const reply = this.acceptedReply;
    if (!pane || !reply) return;
    const post = `[data-post-id="${CSS.escape(reply.postId)}"]`;
    const pending = reply.pendingId
      ? `,[data-post-id="${CSS.escape(reply.pendingId)}"]`
      : "";
    if (!pane.querySelector(post + pending)) return;
    this.acceptedReply = undefined;
    this.positionOpeningReply = false;
    this.lastCorrection = undefined;
    setTimelineScrollTop(pane, pane.scrollHeight);
  }

  private placeOpeningEnd() {
    const pane = this.pane.current;
    if (!pane || !this.positionOpeningReply || this.props.retainedPlace) return;
    // The older half may arrive first. Keep its newest rows in view without
    // committing the unread divider or a receipt until the forward page arrives.
    const { openingPreview, state } = this.props;
    if (openingPreview !== undefined && state.replies.length) {
      const first = state.replies.find((row) => row.createAt > openingPreview);
      const target =
        first &&
        pane.querySelector<HTMLElement>(
          `[data-post-id="${CSS.escape(first.id)}"]`,
        );
      if (target)
        positionTimelineTarget(
          pane,
          target,
          Math.min(64, pane.clientHeight / 5),
        );
      else setTimelineScrollTop(pane, pane.scrollHeight);
      return;
    }
    if (!this.props.placeOpeningAtEnd) return;
    this.positionOpeningReply = this.props.waitingForMark;
    setTimelineScrollTop(pane, pane.scrollHeight);
  }

  private placeUnread() {
    const pane = this.pane.current;
    if (
      !pane ||
      !this.positionOpeningReply ||
      this.placedUnread ||
      (this.props.retainedPlace && !this.props.newOpeningUnread) ||
      !this.props.firstUnread ||
      this.props.focusedId
    )
      return;
    const marker = pane.querySelector<HTMLElement>("[data-live-unread]");
    if (!marker) return;
    positionTimelineTarget(pane, marker, Math.min(64, pane.clientHeight / 5));
    this.placedUnread = true;
  }

  componentWillUnmount() {
    this.jumping?.abort();
    this.jumping = undefined;
    this.pane.current?.ownerDocument.removeEventListener(
      "visibilitychange",
      this.onVisibilityChange,
    );
    this.resize?.disconnect();
    this.centering.cancel();
    this.clearArrival?.();
  }

  private postRow(pane: HTMLElement, id: string) {
    return pane.querySelector<HTMLElement>(
      `[data-post-id="${CSS.escape(id)}"]`,
    );
  }

  private centerOpeningReply(focus: boolean) {
    const pane = this.pane.current;
    if (!pane || !this.props.focusedId) return;
    const row = this.postRow(pane, this.props.focusedId);
    if (row && (focus || document.activeElement === row)) {
      if (focus) {
        this.clearArrival?.();
        row.focus({ preventScroll: true });
      }
      this.centering.schedule(pane, row, () => {
        if (!focus && document.activeElement !== row) return;
        observeTimelineOffset(pane);
        this.lastCorrection = undefined;
        positionTimelineTarget(pane, row, "center", threadReplyEntranceY(row));
        this.rememberPlace();
        this.observeUnread();
      });
      if (focus) {
        this.lastArrival = this.props.arrivalRequest;
        this.clearArrival = showPostArrival(row);
      }
    }
  }
  private pageSettled(previous: FeedProps) {
    const { state } = this.props;
    return (
      (previous.state.up.status === "loading" &&
        state.up.status !== "loading") ||
      (previous.state.down.status === "loading" &&
        state.down.status !== "loading")
    );
  }

  getSnapshotBeforeUpdate(previous: FeedProps): FeedSnapshot | null {
    const pane = this.pane.current;
    const focused = document.activeElement;
    const edge =
      focused instanceof HTMLElement && pane?.contains(focused)
        ? focused.closest<HTMLElement>("[data-thread-edge]")?.dataset.threadEdge
        : undefined;
    const place = this.currentPlace(
      Boolean(edge) ||
        previous.replyCount !== this.props.replyCount ||
        previous.state.up.status === "loading",
    );
    if (!place || !pane) return null;
    const append =
      previous.state.down.status === "end" &&
      this.props.state.down.status === "end"
        ? appendedMessagePosition(
            pane,
            previous.messages,
            this.props.messages,
            compareReplies,
            targetPlatform === "darwin" ? this.followOnReturn : undefined,
          )
        : undefined;
    const reading = append ? { ...place, atEnd: append === "end" } : place;
    // A page can include an already committed tail before its live event.
    const arrival = this.props.state.newReply;
    const followsReply =
      append === "end" ||
      Boolean(
        arrival && arrival.id !== previous.state.newReply?.id && reading.atEnd,
      );
    // Keep an explicitly focused post in view before following the tail.
    // With focus in the editor or on the feed, only anchor a page arrival
    // that does not append at the verified end.
    const { focusedId } = previous;
    const opening =
      this.positionOpeningReply &&
      focusedId &&
      focusedId === this.props.focusedId &&
      (previous.state.up.status === "loading" ||
        previous.state.down.status === "loading") &&
      isReadingVisible(pane);
    // Portaled dialogs restore focus to their opener without scrolling.
    const focusOwner =
      opening && previous.dialogOrigin && focused?.closest("dialog[open]")
        ? previous.dialogOrigin
        : focused;
    let openingAnchor: FeedSnapshot["openingAnchor"];
    if (opening) {
      // The linked article receives focus automatically on entry.
      const explicitFocus =
        focusOwner &&
        focusOwner !== pane &&
        pane.contains(focusOwner) &&
        focusOwner.getAttribute("data-post-id") !== focusedId;
      const row = explicitFocus
        ? focusOwner.closest<HTMLElement>("[data-post-id]")
        : !followsReply && this.pageSettled(previous)
          ? this.postRow(pane, focusedId)
          : null;
      if (row?.dataset.postId) {
        const bounds = pane.getBoundingClientRect();
        const box = row.getBoundingClientRect();
        const offset = box.top - threadReplyEntranceY(row) - bounds.top;
        if (offset < bounds.height && offset + box.height > 0)
          openingAnchor = { id: row.dataset.postId, offset };
      }
    }
    return {
      jumpFocused: focused === this.jumpButton.current,
      rootFocused: Boolean(
        focusOwner &&
          pane.contains(focusOwner) &&
          focusOwner.closest(".thread-root"),
      ),
      openingAnchor,
      followsReply,
      place: reading,
      edge: edge === "up" || edge === "down" ? edge : undefined,
      postFocus:
        focused instanceof HTMLElement && pane.contains(focused)
          ? captureTimelineDayFocus(
              focused,
              previous.timeZone !== this.props.timeZone,
            )
          : undefined,
    };
  }

  // React commits and ResizeObserver can see the same layout change in either order.
  private savedPlaceAtOffset(pane: HTMLElement) {
    const movement = pendingTimelineMovement(pane);
    const samePosition =
      this.lastViewport && isTimelineScrollPosition(pane, this.lastViewport);
    // The browser may have applied the reader's scroll before dispatching its event.
    // Focus can reveal the row before the scheduled center. Explicit input
    // cancels centering first, so that movement still belongs to the reader.
    if (movement && !samePosition && !this.centering.pending)
      this.markUserScroll();
    return samePosition ? this.readingPlace : undefined;
  }

  private currentPlace(preserveFirstReply = false): FeedPlace | null {
    const pane = this.pane.current;
    if (!pane) return null;
    if (this.readingPlace && !isReadingVisible(pane)) return this.readingPlace;
    const saved = this.savedPlaceAtOffset(pane);
    if (!saved) return this.capturePlace(preserveFirstReply);
    if (
      preserveFirstReply &&
      !saved.id &&
      !visibleCardPart(pane, saved.fragment)
    ) {
      const first = this.capturePlace(true);
      if (first?.id) return { ...first, atEnd: saved.atEnd };
    }
    return saved;
  }

  private capturePlace(preserveFirstReply = false): FeedPlace | null {
    const pane = this.pane.current;
    if (!pane) return null;
    const bounds = pane.getBoundingClientRect();
    const place: ThreadReadingPlace = {
      top: pane.scrollTop,
      atEnd: atThreadEnd(pane),
    };
    const root = pane.querySelector<HTMLElement>(".thread-root [data-post-id]");
    if (root) {
      const rootBounds = root.getBoundingClientRect();
      if (rootBounds.bottom > bounds.top && rootBounds.top < bounds.bottom) {
        // Keep the text above the first card at its scroll offset. A reply
        // farther down the same viewport can move independently of the text.
        return {
          ...place,
          nextId: this.props.state.replies[0]?.id,
          fragment: captureCardFragment(pane, root),
        };
      }
    }
    if (
      pane.scrollTop === 0 &&
      root &&
      !this.props.retainedPlace &&
      !this.props.focusedId &&
      !preserveFirstReply
    )
      return place;
    const first = firstVisibleThreadReply(pane, bounds);
    if (!first) return place;
    const { row, top, shift } = first;
    return {
      ...place,
      id: row.dataset.postId,
      fragment:
        top <= bounds.top ? captureCardFragment(pane, row, shift) : undefined,
      offset: top - bounds.top,
    };
  }
  isReadingAtEnd() {
    const pane = this.pane.current;
    if (!pane || !isReadingVisible(pane)) return false;
    // The scroll handler will capture the new anchor after checking the end.
    return this.savedPlaceAtOffset(pane)?.atEnd ?? atThreadEnd(pane);
  }
  // Measure only for a signed projection, never on every scroll event.
  // An anchor alone cannot tell whether the new end will clamp scrollTop.
  getProjectionPlace() {
    const place = this.getReadingPlace();
    const pane = this.pane.current;
    if (!place?.id || !pane || !isReadingVisible(pane)) return place;
    const replies = this.props.state.replies;
    const start = replies.findIndex((row) => row.id === place.id);
    if (start < 0) return place;
    if (place.atEnd) return { ...place, visibleCount: replies.length - start };
    const bottom = pane.getBoundingClientRect().bottom;
    let low = start;
    let high = replies.length;
    while (low + 1 < high) {
      const index = Math.floor((low + high) / 2);
      const row = pane.querySelector<HTMLElement>(
        `.thread-reply [data-post-id="${CSS.escape(replies[index].id)}"]`,
      );
      if (
        row &&
        row.getBoundingClientRect().top - threadReplyEntranceY(row) < bottom
      )
        low = index;
      else high = index;
    }
    return {
      ...place,
      visibleCount: high - start,
      visibleThrough: replies[low],
    };
  }
  getReadingPlace(): ThreadReadingPlace | null {
    const place = this.currentPlace();
    if (!place) return null;
    // Park only the logical position. Card nodes belong to this mount.
    const { fragment: _fragment, ...parked } = place;
    if (
      this.positionOpeningReply &&
      !this.placedUnread &&
      (!this.props.retainedPlace || this.props.newOpeningUnread) &&
      (this.props.waitingForMark || this.props.openingAtUnread)
    )
      parked.pendingUnread = true;
    return parked;
  }
  private restorePlace(pane: HTMLElement, place: FeedPlace, followEnd = false) {
    if (followEnd) {
      this.lastCorrection = undefined;
      if (pane.scrollTop < pane.scrollHeight - pane.clientHeight)
        setTimelineScrollTop(pane, pane.scrollHeight);
      return;
    }
    const row =
      place.id &&
      pane.querySelector<HTMLElement>(
        `[data-post-id="${CSS.escape(place.id)}"],[data-local-id="${CSS.escape(place.id)}"]`,
      );
    const part = visibleCardPart(pane, place.fragment);
    const anchor = part?.node ?? row;
    if (anchor) {
      this.lastCorrection = restoreTimelineAnchor(pane, anchor, {
        top: place.top,
        offset:
          (part?.offset ?? place.offset ?? 0) + threadReplyEntranceY(anchor),
      });
      // A reopened thread uses the row offset after its card changed height.
      const offset =
        part && row
          ? part.offset -
            (part.node.getBoundingClientRect().top -
              row.getBoundingClientRect().top)
          : place.offset;
      this.readingPlace = { ...place, offset, top: this.lastCorrection.top };
    } else {
      setTimelineScrollTop(pane, place.top);
      // The root can occupy the entire viewport. Keep its requested offset
      // while a smaller range prevents the browser from applying it.
      this.lastCorrection = {
        top: pane.scrollTop,
        remainder: 0,
        clamped: pane.scrollTop !== place.top,
      };
      const visible = pane.scrollTop === place.top ? this.capturePlace() : null;
      this.readingPlace =
        visible && (visible.id || visible.fragment)
          ? { ...visible, atEnd: place.atEnd }
          : place;
    }
  }

  componentDidUpdate(
    previous: FeedProps,
    _state: unknown,
    snapshot: FeedSnapshot | null,
  ) {
    if (
      previous.focusedId !== this.props.focusedId ||
      previous.arrivalRequest !== this.props.arrivalRequest
    )
      this.centering.cancel();
    const pane = this.pane.current;
    if (!pane || !snapshot) return;
    const { place, edge, postFocus } = snapshot;
    if (this.props.online) this.lastSavedReply = undefined;
    this.watchContent(pane);
    const { state } = this.props;
    const liveEnd =
      place.atEnd &&
      previous.state.down.status === "end" &&
      state.down.status === "end";
    const { openingAnchor, followsReply } = snapshot;
    // A live append can precede the older page. Only cancel this frame:
    // keyboard focus can still move before the opening finishes.
    if (followsReply && this.props.focusedId) this.centering.cancel();
    if (isReadingVisible(pane)) {
      const row = openingAnchor && this.postRow(pane, openingAnchor.id);
      if (openingAnchor && row) {
        restoreTimelineAnchor(pane, row, {
          top: place.top,
          offset: openingAnchor.offset + threadReplyEntranceY(row),
        });
        // Remeasure the actual viewport, including the verified end.
        this.lastCorrection = undefined;
      } else {
        this.restorePlace(pane, place, liveEnd || followsReply);
      }
    } else if (targetPlatform === "darwin") {
      // WebKit can suspend layout in a covered window. Apply the saved intent on return.
      if (previous.state.down.status !== "end" || state.down.status !== "end")
        this.followOnReturn = false;
      this.readingPlace = { ...place, atEnd: liveEnd };
    } else if (place.atEnd) {
      // Reflow while hidden keeps the end. A new tail remains below the reader.
      const rows = this.props.messages;
      const previousRows = previous.messages;
      const known = new Set(
        previousRows.flatMap((row) =>
          row.localId ? [row.id, row.localId] : [row.id],
        ),
      );
      const anchor = rows.findIndex(
        (row) => row.id === place.id || (place.id && row.localId === place.id),
      );
      const added = rows
        .slice(anchor + 1)
        .some(
          (row) =>
            !known.has(row.id) && !(row.localId && known.has(row.localId)),
        );
      if (added) this.readingPlace = { ...place, atEnd: false };
    }
    if (
      this.props.arrivalRequest !== undefined &&
      this.lastArrival !== this.props.arrivalRequest
    ) {
      this.positionOpeningReply = true;
      this.centerOpeningReply(true);
    }
    this.placeOpeningEnd();
    this.placeUnread();
    this.placeAcceptedReply();
    if (this.positionOpeningReply && this.pageSettled(previous)) {
      if (!followsReply) this.centerOpeningReply(false);
      if (
        this.props.focusedId &&
        state.up.status !== "loading" &&
        state.down.status !== "loading"
      )
        this.positionOpeningReply = false;
    }
    this.rememberPlace();
    this.observeUnread();
    if (document.activeElement === document.body) {
      // A page can remove a focused root or supersede a failed edge.
      if (
        (snapshot.jumpFocused && !this.jumpButton.current) ||
        (snapshot.rootFocused && !pane.querySelector(".thread-root")) ||
        (edge &&
          previous.state[edge].status === "error" &&
          state[edge].status !== "error" &&
          state[edge].status !== "loading")
      )
        pane.focus({ preventScroll: true });
      else postFocus?.(pane);
    }
    if (
      !edge ||
      previous.state[edge].status !== "loading" ||
      state[edge].status === "loading"
    )
      return;
    if (state[edge].status === "error") {
      pane
        .querySelector<HTMLButtonElement>(`[data-thread-edge="${edge}"] button`)
        ?.focus({ preventScroll: true });
      return;
    }
    // Restore keyboard focus to the reply next to the old boundary, even when
    // both page reads settle in the same render.
    const old =
      edge === "up" ? previous.state.replies[0] : previous.state.replies.at(-1);
    const oldIndex =
      old && state.replies.findIndex((post) => post.id === old.id);
    const nearest =
      oldIndex !== undefined && oldIndex >= 0
        ? (state.replies[oldIndex + (edge === "up" ? -1 : 1)] ?? old)
        : edge === "up"
          ? state.replies.at(-1)
          : state.replies[0];
    const target = nearest
      ? pane.querySelector<HTMLElement>(`[data-post-id="${nearest.id}"]`)
      : pane;
    target?.focus({ preventScroll: true });
  }
  render() {
    const { state, online, locale } = this.props;
    const pending = this.state.jump === "loading";
    const lastReplyAt = this.lastReplyAt;
    const inlineSend = this.props.outgoingTail && this.state.jump === "idle";
    const later =
      !isLatestThreadWindow(state, lastReplyAt) &&
      (state.down.status !== "restricted" ||
        lastReplyAt > (state.replies.at(-1)?.createAt ?? 0)) &&
      (online ||
        !this.lastSavedReply ||
        state.replies.at(-1)?.id !== this.lastSavedReply);
    const retryJump = this.state.jump === "failed" && later;
    return (
      <div className="timeline-frame" ref={this.frame}>
        <section
          ref={this.pane}
          onPointerDown={(event) => {
            if (startsTimelineDrag(event, this.centering.pending))
              this.markUserScroll();
          }}
          {...this.scrollInput.handlers}
          onScroll={() => {
            const pane = this.pane.current;
            if (!pane) return;
            const movement = observeTimelineOffset(pane);
            if (isTimelineRangeClamp(pane, this.lastViewport)) {
              this.lastViewport = recordTimelineScroll(
                pane,
                this.lastViewport?.withinFollowDistance,
              );
              return;
            }
            if (movement && !this.centering.pending) {
              this.markUserScroll();
              if (this.props.onEnd && !this.isReadingAtEnd())
                this.props.onEnd(undefined);
              if (this.props.openingPreview === undefined)
                approachThreadEdge(
                  pane,
                  this.props.reader,
                  movement < 0 ? "up" : "down",
                  this.props.online && !this.props.waitingForMark,
                );
            }
            if (this.lastViewport?.top !== pane.scrollTop) {
              this.lastCorrection = undefined;
              this.rememberPlace();
            }
            this.observeUnread();
          }}
          data-reading-end={this.props.state.down.status === "end" || undefined}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users can page through this independently scrollable thread.
          tabIndex={0}
          className="timeline-scroll thread-feed"
          {...this.postTouch}
          aria-label={this.props.label}
        >
          <TimelineLayoutScrollOwner value={this.layoutScroll}>
            <span aria-hidden="true" className="timeline-range-marker" />
            {this.props.children}
            <span aria-hidden="true" className="timeline-range-marker" />
          </TimelineLayoutScrollOwner>
        </section>
        {(pending ||
          retryJump ||
          this.props.messages.length > 0 ||
          (later &&
            lastReplyAt > 0 &&
            state.root &&
            state.down.status !== "loading")) &&
          !state.unavailable && (
            <TimelineEndJump
              language={locale}
              mode={online ? "latestReply" : "savedReply"}
              jump={this.jumpToLatest}
              pending={pending}
              onlyAway={(!later && !pending) || inlineSend}
              buttonRef={this.jumpButton}
            />
          )}
        {retryJump && !state.unavailable && (
          <p className="timeline-jump-error" role="alert">
            {copy[locale].latestError}
          </p>
        )}
      </div>
    );
  }
}
