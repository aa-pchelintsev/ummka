import {
  type Post,
  type Reaction,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import { withAbortSignals } from "../device/abort-signal.ts";
import type { ChannelPostChange } from "../mattermost/account-channel-events.ts";
import { eventProfileIds } from "../mattermost/channel-event-details.ts";
import {
  channelPostChange,
  type ChannelPostChange as HistoryChange,
  mergePostChannelMentions,
  mergePostObservation,
  mergePostReminder,
  newerStoredChannelMentions,
  newerStoredReminder,
  type StoredChannelMentions,
  type StoredPostReminder,
  withStoredDiscussion,
} from "../mattermost/channel-post-records.ts";
import {
  type CardRevision,
  compareCardRevisions,
  type IntegrationCard,
} from "../mattermost/integration-cards.ts";
import {
  applyReactionPublication,
  type ReactionPublication,
  retainNewestReaction,
} from "../mattermost/live-post-reactions.ts";
import type {
  LiveHistoryAccess,
  LocalPost,
  ThreadWindowEdge,
} from "../mattermost/local-history.ts";
import { localThreadWindowLimit } from "../mattermost/local-history.ts";
import { retryPostObservation } from "../mattermost/message-anchors.ts";
import {
  isMattermostId,
  isMattermostTime,
} from "../mattermost/model-fields.ts";
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import { hasOpeningQuotes } from "../mattermost/saved-permalink-quotes.ts";
import type { ThreadPageRequest } from "../mattermost/thread-page.ts";
import { timelinePreparation } from "./timeline-paging.ts";
import { prepareSavedAuthors } from "./warm-author-profiles.ts";
import {
  type HistoryPageFailure,
  historyPageFailure,
  workspaceFailure,
} from "./workspace-data.ts";

type NativeAccount = Awaited<ReturnType<typeof openAccountRestConnection>>;
type NativeThreadPage = Awaited<ReturnType<NativeAccount["readThreadPage"]>>;
type SavedRefusal = Extract<
  import("../mattermost/local-history.ts").LocalThreadWindow,
  { kind: "unavailable" }
>;
export type ThreadPage =
  | (NativeThreadPage & {
      stored?: StoredThreadSeed;
      signedReplyIds?: ReadonlySet<string>;
      continuation?: Cursor;
      recheckAccess?: () => Promise<ThreadPage>;
      recheckPlace?: () => Promise<ThreadPage> | undefined;
    })
  | { kind: "unavailable"; reason: Exclude<SavedRefusal["reason"], "reply"> }
  | { kind: "unavailable"; reason: "reply"; cursor: Cursor };
export type ThreadViewPageRequest = ThreadPageRequest & { verifyTail?: true };
type Account = Pick<
  NativeAccount,
  "lifetime" | "readSavedProfiles" | "prepareOpeningPosts"
> & {
  readLatestThreadWindow?: ReturnType<
    typeof import("./read-saved-thread.ts").threadHistoryAccount
  >["readLatestThreadWindow"];
  observeReadingPlace?: ReturnType<
    typeof import("./read-saved-thread.ts").threadHistoryAccount
  >["observeReadingPlace"];
  readThreadPage(
    query: ThreadViewPageRequest,
    signal?: AbortSignal,
    keepPlace?: boolean | "openingUnread",
  ): Promise<ThreadPage>;
};
export type ReplyPageObserver = (
  before: readonly LocalPost[],
  received: readonly LocalPost[],
  extendsKnownTail: boolean,
  removed: readonly string[],
) => void;
type Scope = Pick<
  ThreadPageRequest,
  "channelId" | "rootId" | "collapsedThreads"
>;
export type RemovedThreadRoot = Pick<
  LocalPost,
  "id" | "channelId" | "createAt"
> & { rootId: null; deleted: true };
type Direction = ThreadPageRequest["direction"];
type ReadKind = "initial" | "retained" | "edge";
type Cursor = NonNullable<ThreadPageRequest["cursor"]>;
type Edge =
  | { status: "ready" | "end" | "restricted" }
  | { status: "loading"; initial?: true; retrying?: true }
  | { status: "error"; error: unknown; reason: HistoryPageFailure };

interface ReplyWindow {
  supersededEnd?: { membershipAt: number; replyId?: string };
  isFollowing?: boolean;
  followingChecked?: boolean;
  savedAuthorsPrepared?: boolean;
  unavailable?:
    | "deleted"
    | "archived"
    | "forbidden"
    | "unauthorized"
    | "session"
    | "limited";
  firstInaccessiblePostTime?: number;
  newReply?: { id: string; source: "reopened" | "event" };
  firstReplyPageIds?: readonly string[];
  root: LocalPost | null;
  replies: readonly LocalPost[];
  up: Edge;
  down: Edge;
}

// An end is relative to the observation which produced the window.
// A root and the inbox membership are observed independently.
export function knownThreadEnd(
  window: Pick<ReplyWindow, "root" | "replies" | "supersededEnd">,
  membershipAt = 0,
) {
  const rootAt = window.root?.threadSummary?.lastReplyAt ?? 0;
  // Deleting the last reply can move the server end backwards. Only
  // supersede the inbox observation that preceded this exact destination.
  return window.supersededEnd?.membershipAt === membershipAt &&
    window.supersededEnd.replyId === window.replies.at(-1)?.id
    ? rootAt
    : Math.max(membershipAt, rootAt);
}

export function isLatestThreadWindow(
  window: Pick<ReplyWindow, "down" | "replies">,
  lastReplyAt = 0,
) {
  return (
    window.down.status === "end" &&
    (window.replies.at(-1)?.createAt ?? 0) >= lastReplyAt
  );
}

type RetainedEdge = {
  pendingTail?: true;
  fromCreateAt?: number;
  local?: ReadLocalEdge;
  status: "ready" | "end" | "restricted";
  cursor?: Cursor;
};
export type StoredThreadSeed = {
  opensAtEnd?: boolean;
  root: LocalPost;
  replies: readonly LocalPost[];
  isFollowing?: boolean;
  savedAuthorsPrepared?: boolean;
  up: RetainedEdge;
  down: RetainedEdge;
};
type ReadLocalEdge = (
  direction: Direction,
  cursor: Cursor,
  signal: AbortSignal,
) => Promise<import("../mattermost/local-history.ts").LocalThreadWindow>;
function localEdge(side: ThreadWindowEdge, read: ReadLocalEdge): RetainedEdge {
  if (side.kind === "pendingTail")
    return {
      status: "ready",
      pendingTail: true,
      cursor: side.cursor ?? undefined,
    };
  return side.kind === "end" || side.kind === "restricted"
    ? { status: side.kind }
    : {
        status: "ready",
        ...("cursor" in side && { cursor: side.cursor }),
        ...(side.kind === "time" && { fromCreateAt: side.fromCreateAt }),
        local: side.kind === "local" ? read : undefined,
      };
}
export function threadHistorySeed(
  window: import("./read-saved-thread.ts").SavedThread,
  read: ReadLocalEdge,
  opensAtEnd = false,
): StoredThreadSeed {
  return {
    opensAtEnd,
    root: window.root,
    replies: window.replies,
    up: localEdge(window.up, read),
    down: localEdge(window.down, read),
  };
}
const cursorFor = ({ id, createAt }: Cursor): Cursor => ({ id, createAt });

type ThreadPost = Post & {
  id: string;
  storedBody?: LocalPost;
  reactions?: readonly Reaction[];
  reactionObservation?: string;
  cards?: readonly IntegrationCard[];
  cardRevision?: CardRevision;
  acknowledgements?: LocalPost["acknowledgements"];
  channelMentions?: LocalPost["channelMentions"];
  channelMentionsObservation?: LocalPost["channelMentionsObservation"];
  reminderTarget?: LocalPost["reminderTarget"];
  reminderObservation?: LocalPost["reminderObservation"];
  reminderUpdateAt?: number;
};

type PostCards = Pick<LocalPost, "cards" | "cardRevision">;

function withNewerCards<T extends LocalPost>(row: T, edit?: PostCards) {
  return edit && compareCardRevisions(edit.cardRevision, row.cardRevision) > 0
    ? { ...row, cards: edit.cards, cardRevision: edit.cardRevision }
    : row;
}

function visibleRow(
  channelId: string,
  post: ThreadPost,
  collapsedThreads = false,
) {
  if (post.storedBody)
    return {
      ...withNewerCards(post.storedBody, post),
      reactionObservation:
        post.storedBody.reactionObservation ?? post.reactionObservation,
    };
  const change = channelPostChange(channelId, post.id, post, {
    cardObservation: post,
    collapsedThreads,
  });
  if (change.kind !== "save")
    throw new TypeError("Expected a visible thread post.");
  const { kind: _kind, ...row } = change;
  return {
    ...row,
    ...(post.reactions !== undefined && { reactions: post.reactions }),
    ...(post.acknowledgements !== undefined && {
      acknowledgements: post.acknowledgements,
    }),
    ...(post.channelMentions !== undefined && {
      channelMentions: post.channelMentions,
      channelMentionsObservation: post.channelMentionsObservation,
    }),
    ...(post.reminderTarget !== undefined && {
      reminderTarget: post.reminderTarget,
      reminderObservation: post.reminderObservation,
      reminderUpdateAt: post.reminderUpdateAt,
    }),
    cardRevision: post.cardRevision,
    reactionObservation: post.reactionObservation,
  };
}

export function compareReplies(
  a: Pick<LocalPost, "id" | "createAt">,
  b: Pick<LocalPost, "id" | "createAt">,
) {
  return a.createAt - b.createAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

type RestoredThread = {
  root: LocalPost;
  replies: LocalPost[];
  awaitingBody: string[];
};

type ReadBoundary = { lastViewedAt: number; userId: string };

function boundaryEdges(time: number) {
  return {
    up: { status: time > 0 ? "ready" : "end" },
    down: { status: time === Number.MAX_SAFE_INTEGER ? "end" : "ready" },
  } as const;
}

function validBoundary(mark: ReadBoundary) {
  return isMattermostTime(mark.lastViewedAt, 0) && isMattermostId(mark.userId);
}

export function openThreadReplyWindow(
  account: Account,
  scope: Scope,
  start?: LocalPost | ReadBoundary,
  initialRoot?: LocalPost,
  saved?: StoredThreadSeed | RestoredThread,
  removedRoot?: RemovedThreadRoot,
) {
  const { channelId, rootId, collapsedThreads } = scope;
  const parked = saved && "up" in saved ? saved : undefined;
  const retained = parked;
  const restored = saved && "awaitingBody" in saved ? saved : undefined;
  const hasRestoredBodies = Boolean(restored);
  let unread = start && "lastViewedAt" in start ? { ...start } : undefined;
  const focused = start && "id" in start ? start : undefined;
  if (
    !isMattermostId(channelId) ||
    !isMattermostId(rootId) ||
    typeof collapsedThreads !== "boolean" ||
    (removedRoot &&
      (removedRoot.id !== rootId ||
        removedRoot.channelId !== channelId ||
        !isMattermostTime(removedRoot.createAt, 1))) ||
    (saved &&
      (saved.root.id !== rootId || saved.root.channelId !== channelId)) ||
    (unread && !validBoundary(unread)) ||
    (focused &&
      (focused.channelId !== channelId ||
        focused.rootId !== rootId ||
        !isMattermostId(focused.id) ||
        focused.id === rootId ||
        !isMattermostTime(focused.createAt, 1)))
  ) {
    throw new TypeError("Invalid Mattermost thread window.");
  }
  let opensAtEnd =
    start === undefined && (!retained || retained.opensAtEnd === true);
  const focus = focused && { ...focused };
  const anchor = focus && { id: focus.id, createAt: focus.createAt };
  const storedTarget =
    focus && parked?.replies.some((row) => row.id === focus.id);
  const cursors: Record<Direction, ThreadPageRequest["cursor"]> = {
    up: retained?.up.cursor ?? anchor,
    down:
      retained?.down.fromCreateAt !== undefined
        ? undefined
        : retained?.replies.length
          ? cursorFor(retained.replies[retained.replies.length - 1])
          : (retained?.down.cursor ?? anchor),
  };
  const localEdges: Partial<Record<Direction, RetainedEdge>> = {
    ...(parked && { up: parked.up, down: parked.down }),
  };
  const requests: Partial<Record<Direction, Promise<void>>> = {};
  // The marker can remount inside a different day on each page. Remember
  // a served edge for this visit until the marker actually leaves the pane.
  const servedEdges = new Set<Direction>();
  // Keep reaction publications with their read until the selected posts are
  // published. The IDs are unknown only while SQLite is reading the page.
  function startLocal(
    direction: Direction,
    cursor: Cursor,
    readLocal: ReadLocalEdge,
  ) {
    const controller = new AbortController();
    const reactions = new Map<string, ReactionPublication>();
    let replies: readonly LocalPost[] | undefined;
    const result = withAbortSignals(
      [pageReads.signal, controller.signal],
      (signal) => readLocal(direction, cursor, signal),
    );
    // A speculative failure is reported only if the reader reaches this edge.
    void result.then(
      (part) => {
        replies = part.kind === "ready" ? part.replies : [];
      },
      () => {
        replies = [];
      },
    );
    return {
      direction,
      cursor,
      controller,
      result,
      reactions,
      observe(publication: ReactionPublication) {
        if (replies && !replies.some((row) => row.id === publication.postId))
          return;
        retainNewestReaction(reactions, publication);
      },
    };
  }
  const pendingLocal = new Map<Direction, ReturnType<typeof startLocal>>();
  const ahead = timelinePreparation<ReturnType<typeof startLocal>>();
  function prepareLocal(direction: Direction) {
    const edge = localEdges[direction];
    const cursor = cursors[direction];
    if (
      lifetime.signal.aborted ||
      requests[direction] ||
      state[direction].status !== "ready" ||
      !edge?.local ||
      !cursor
    )
      return;
    const local = edge.local;
    ahead.prepare(direction, cursor, () =>
      startLocal(direction, cursor, local),
    );
  }
  function setLocalEdge(direction: Direction, edge?: RetainedEdge) {
    if (localEdges[direction] !== edge) {
      if (ahead.current?.direction === direction) ahead.cancel();
      pendingLocal.get(direction)?.controller.abort();
    }
    if (edge) localEdges[direction] = edge;
    else delete localEdges[direction];
  }
  const lifetime = new AbortController();
  const listeners = new Set<() => void>();
  let pageReads = new AbortController();
  let opened: Promise<void> | undefined;
  let readReplies = false;
  let readForwardPage = false;
  let openingAtUnread = false;
  const edges = unread && boundaryEdges(unread.lastViewedAt);
  let state: ReplyWindow = {
    root: saved?.root ?? initialRoot ?? null,
    replies: saved?.replies ?? (focus ? [focus] : []),
    up: { status: retained?.up.status ?? edges?.up.status ?? "ready" },
    down: {
      status:
        retained?.down.status ??
        edges?.down.status ??
        (opensAtEnd ? "end" : "ready"),
    },
    ...(parked && { isFollowing: parked.isFollowing }),
    ...(parked?.savedAuthorsPrepared && { savedAuthorsPrepared: true }),
  };
  const seen = new Set(state.replies.map(({ id }) => id));
  const verified = new Set<string>();
  const awaitingBody = new Set(restored?.awaitingBody);
  const archived = new Map<string, LocalPost | null>();
  let observation = 0;
  let observeReplyPage: ReplyPageObserver | undefined;
  let followingStamp = 0;
  let followingRemembered = false;
  const priorityByPost = new Map<string, number>();
  const reactionsByPost = new Map<string, number>();
  // A committed edit can arrive while a signed page is still preparing its authors.
  const reminderEdits = new Map<
    string,
    StoredPostReminder & Pick<LocalPost, "createAt" | "updateAt">
  >();
  const channelMentionEdits = new Map<
    string,
    StoredChannelMentions & Pick<LocalPost, "createAt" | "message" | "updateAt">
  >();
  const cardEdits = new Map<string, Pick<LocalPost, "createAt"> & PostCards>();
  // Only overlapping page reads can still admit a stale body. Keep full
  // confirmations until those reads finish, including author preparation.
  const pendingBodies = new Map<string, LocalPost>();
  let activeReads = 0;
  function trackRead<T>(read: Promise<T>) {
    activeReads++;
    return read.finally(() => {
      if (--activeReads === 0) pendingBodies.clear();
    });
  }
  const committedEdits = [
    reminderEdits,
    channelMentionEdits,
    cardEdits,
    pendingBodies,
  ];
  const storedReactions = new Map<string, bigint>();
  for (const row of [state.root, ...state.replies])
    if (row?.reactionObservation !== undefined)
      storedReactions.set(row.id, BigInt(row.reactionObservation));
  const deleted = new Set<string>();
  const withheld = new Set<string>();
  const confirmedBelowCutoff = new Set<string>();
  let accessRevision = 0;
  let cutoff = 0;
  let inaccessibleRootAt = removedRoot?.createAt;
  let observedUnavailable:
    | "missing"
    | "deleted"
    | "archived"
    | "limited"
    | undefined;
  const hasAccess = (post: Pick<LocalPost, "id" | "createAt">) =>
    (post.createAt > cutoff || confirmedBelowCutoff.has(post.id)) &&
    !withheld.has(post.id) &&
    !awaitingBody.has(post.id);
  const canShow = (post: Pick<LocalPost, "id" | "createAt">) =>
    hasAccess(post) && !deleted.has(post.id);

  function preparePageAuthors(
    root: LocalPost,
    rows: readonly LocalPost[],
    signal: AbortSignal,
  ) {
    return prepareSavedAuthors(
      account,
      () => {
        if (!canShow(root)) return [];
        const page = state.savedAuthorsPrepared
          ? rows
          : [...state.replies, ...rows];
        return [
          ...new Set(
            [
              mergePostObservation<LocalPost>(state.root, root, "refresh"),
              ...page.filter(canShow),
            ].flatMap(eventProfileIds),
          ),
        ];
      },
      signal,
    );
  }
  function publish(next: ReplyWindow) {
    state = next;
    for (const listener of listeners) listener();
  }
  function observedFollowing(value: boolean | undefined, stamp: number) {
    if (
      !collapsedThreads ||
      followingRemembered ||
      typeof value !== "boolean" ||
      stamp <= followingStamp
    )
      return state.isFollowing;
    followingStamp = stamp;
    return value;
  }
  function finish(direction: Direction, next = state) {
    delete requests[direction];
    pendingLocal.delete(direction);
    if (
      collapsedThreads &&
      !requests.up &&
      !requests.down &&
      next.isFollowing === undefined &&
      !next.followingChecked
    )
      publish({ ...next, followingChecked: true });
    else if (next !== state) publish(next);
  }
  function stop(
    reason?: ReplyWindow["unavailable"] | "missing",
    firstInaccessiblePostTime?: number,
  ) {
    const boundary = Math.max(cutoff, state.firstInaccessiblePostTime ?? 0);
    const deletedWhileHidden =
      reason === "deleted" &&
      boundary > 0 &&
      (state.root?.createAt ?? inaccessibleRootAt ?? 0) <= boundary;
    const unavailable = deletedWhileHidden ? "limited" : reason;
    if (deletedWhileHidden) firstInaccessiblePostTime = boundary;
    if (
      lifetime.signal.aborted &&
      (!observedUnavailable ||
        unavailable === "missing" ||
        (unavailable === observedUnavailable && !deletedWhileHidden))
    )
      return;
    const recoverable =
      (unavailable === "archived" || unavailable === "limited") &&
      observedUnavailable !== "deleted" &&
      !deletedWhileHidden;
    observedUnavailable =
      recoverable || unavailable === "missing" || unavailable === "deleted"
        ? unavailable
        : undefined;
    if (observedUnavailable) inaccessibleRootAt ??= state.root?.createAt;
    if (recoverable) {
      // A cutoff and an exact denial may cover the same root in one refresh.
      for (const id of awaitingBody) archived.set(id, null);
      for (const id of seen) archived.set(id, null);
    } else archived.clear();
    lifetime.abort();
    ahead.cancel();
    pageReads.abort();
    awaitingBody.clear();
    seen.clear();
    verified.clear();
    priorityByPost.clear();
    reactionsByPost.clear();
    storedReactions.clear();
    for (const edits of committedEdits) edits.clear();
    deleted.clear();
    publish({
      unavailable: unavailable === "missing" ? "forbidden" : unavailable,
      ...(firstInaccessiblePostTime && { firstInaccessiblePostTime }),
      root: null,
      replies: [],
      up: { status: "end" },
      down: { status: "end" },
    });
    if (!observedUnavailable) listeners.clear();
  }
  function stopOnReadRefusal(error: unknown) {
    const failure = workspaceFailure(error, "network");
    if (failure === "forbidden") {
      // Exact GET can overtake the signed deletion. Hide everything immediately,
      // but keep this visit listening for its own deletion and access restrictions.
      stop(
        error instanceof ResponseError && error.response.status === 404
          ? "missing"
          : failure,
      );
    } else if (failure === "session" || failure === "unauthorized")
      stop(failure);
    return failure;
  }
  function acceptRoot(root: LocalPost) {
    if (canShow(root)) return true;
    stop("limited", cutoff);
    return false;
  }
  function restrictReply(direction: Direction, cursor: Cursor) {
    // The local cursor lost access while this page was being read. Keep the
    // permitted side of the window and keep observing the root.
    if (!withheld.has(cursor.id)) accessRevision++;
    withheld.add(cursor.id);
    verified.delete(cursor.id);
    setLocalEdge(direction);
    cursors[direction] = undefined;
    publish({
      ...state,
      replies: state.replies.filter((row) =>
        direction === "up"
          ? compareReplies(row, cursor) > 0
          : compareReplies(row, cursor) < 0,
      ),
      [direction]: { status: "restricted" },
    });
  }
  function acceptsContinuation(
    page: Extract<ThreadPage, { kind: "page" }>,
    direction: Direction,
  ) {
    if (!page.continuation || hasAccess(page.continuation)) return true;
    restrictReply(direction, page.continuation);
    return false;
  }
  function visiblePage(page: ThreadPage, direction: Direction) {
    if (page.kind === "unavailable") {
      if (page.reason === "reply") restrictReply(direction, page.cursor);
      else stop(page.reason === "deleted" ? "deleted" : "forbidden");
      return;
    }
    if (page.kind === "inaccessible") {
      // getPostThread omits all posts when the thread is outside the history limit.
      stop("limited", page.firstInaccessiblePostTime);
      return;
    }
    const root = visibleRow(channelId, page.root, collapsedThreads);
    if (!acceptRoot(root)) return;
    const replies = page.replies
      .filter(canShow)
      .map((post) => visibleRow(channelId, post));
    return { page, root, replies };
  }
  async function prepareVisiblePage(
    page: ThreadPage,
    direction: Direction,
    signal: AbortSignal,
    revision: number,
    skipReplies?: (
      visible: NonNullable<ReturnType<typeof visiblePage>>,
    ) => boolean,
  ) {
    for (;;) {
      const visible = visiblePage(page, direction);
      if (!visible) return;
      const { stored } = visible.page;
      const recheckPage = () =>
        revision !== accessRevision && visible.page.recheckAccess
          ? visible.page.recheckAccess()
          : visible.page.recheckPlace?.();
      let recheck: Promise<ThreadPage> | undefined;
      let rootPrepared = false;
      const byId = new Map<string, PostCards>();
      // Local paging can connect a detached refresh during either lookup.
      // In that case prepare the newly selected replies once, retaining the root.
      for (;;) {
        const detached = !rootPrepared && Boolean(skipReplies?.(visible));
        const replies = detached
          ? []
          : (stored?.replies ?? visible.replies).filter(canShow);
        const labels = preparePageAuthors(visible.root, replies, signal);
        if (labels) await labels;
        signal.throwIfAborted();
        recheck = recheckPage();
        if (recheck) break;
        if (
          !stored ||
          (visible.page.continuation && !hasAccess(visible.page.continuation))
        )
          return { ...visible, detached };
        const rows = rootPrepared ? replies : [stored.root, ...replies];
        if (hasOpeningQuotes(rows)) {
          const prepared = await account.prepareOpeningPosts(rows, signal);
          signal.throwIfAborted();
          recheck = recheckPage();
          if (recheck) break;
          for (const row of prepared) byId.set(row.id, row);
        }
        if (detached && !skipReplies?.(visible)) {
          rootPrepared = true;
          continue;
        }
        if (!byId.size) return { ...visible, detached };
        // Prepared quotes belong to the exact card revision we read.
        const withCards = <T extends LocalPost>(row: T) => {
          const prepared = byId.get(row.id);
          return prepared &&
            compareCardRevisions(prepared.cardRevision, row.cardRevision) === 0
            ? { ...row, cards: prepared.cards }
            : row;
        };
        return {
          detached,
          page: {
            ...visible.page,
            stored: {
              ...stored,
              root: withCards(stored.root),
              replies: stored.replies.map(withCards),
            },
          },
          root: withCards(visible.root),
          replies: visible.replies.map(withCards),
        };
      }
      revision = accessRevision;
      page = await recheck;
      signal.throwIfAborted();
    }
  }
  function deleteRoot(row: ChannelPostChange) {
    if (
      row.kind !== "deleted" ||
      row.channelId !== channelId ||
      row.postId !== rootId ||
      row.rootId !== null
    )
      return false;
    stop("deleted");
    return observedUnavailable === "deleted";
  }
  // An edit may precede the reply's admission. It never grants membership
  // in the window or supplies a body for a hidden post.
  function rememberCards({ id, createAt, cards, cardRevision }: LocalPost) {
    if (
      compareCardRevisions(cardRevision, cardEdits.get(id)?.cardRevision) <= 0
    )
      return false;
    cardEdits.set(id, { createAt, cards, cardRevision });
    return true;
  }
  function withCommittedCards(row: LocalPost) {
    return withNewerCards(row, cardEdits.get(row.id));
  }
  function rememberChannelMentions(post: LocalPost) {
    const { channelMentions, channelMentionsObservation } = post;
    const prior = channelMentionEdits.get(post.id);
    if (
      channelMentions === undefined ||
      channelMentionsObservation === undefined ||
      (prior && !newerStoredChannelMentions(prior, post))
    )
      return false;
    channelMentionEdits.set(post.id, {
      createAt: post.createAt,
      message: post.message,
      updateAt: post.updateAt,
      channelMentions,
      channelMentionsObservation,
    });
    return true;
  }
  function withCommittedChannelMentions(row: LocalPost) {
    const mentions = channelMentionEdits.get(row.id);
    return mentions?.updateAt === row.updateAt
      ? mergePostChannelMentions(row, row, mentions, false)
      : row;
  }
  function withCommittedEdits(row: LocalPost) {
    const saved = pendingBodies.get(row.id);
    const body =
      saved && saved.updateAt > row.updateAt
        ? mergePostObservation(row, saved, "keep", {
            allowEqualReactions: false,
          })
        : row;
    const current = withCommittedCards(withCommittedChannelMentions(body));
    const edit = reminderEdits.get(row.id);
    return edit ? mergePostReminder(current, current, edit) : current;
  }
  function merge(
    prior: LocalPost | null | undefined,
    { reactionObservation, ...row }: LocalPost,
    equal: "keep" | "refresh",
    stamp: number,
  ) {
    const allowEqualPriority = (priorityByPost.get(row.id) ?? 0) < stamp;
    if (
      row.displayPriority !== undefined &&
      (!prior ||
        row.updateAt > prior.updateAt ||
        (row.updateAt === prior.updateAt && allowEqualPriority))
    )
      priorityByPost.set(row.id, stamp);
    // A complete reaction list can correct an equal-version partial post.
    // Concurrent signed pages with that same version keep their dispatch order.
    const allowEqualReactions = (reactionsByPost.get(row.id) ?? 0) < stamp;
    if (
      row.reactions !== undefined &&
      (!prior ||
        row.updateAt > prior.updateAt ||
        (row.updateAt === prior.updateAt && allowEqualReactions))
    )
      reactionsByPost.set(row.id, stamp);
    const merged = withCommittedEdits(
      mergePostObservation<LocalPost>(prior, row, equal, {
        allowEqualPriority,
        allowEqualReactions,
      }),
    );
    const priorReactions = storedReactions.get(row.id);
    const nextReactions =
      reactionObservation === undefined
        ? undefined
        : BigInt(reactionObservation);
    const latestReactions =
      nextReactions !== undefined &&
      (priorReactions === undefined || nextReactions > priorReactions);
    if (latestReactions) storedReactions.set(row.id, nextReactions);
    const reactions = latestReactions
      ? row.reactions
      : priorReactions === undefined
        ? merged.reactions
        : prior?.reactions;
    const acceptedReactionObservation = storedReactions.get(row.id)?.toString();
    return merged.reactions === reactions &&
      merged.reactionObservation === acceptedReactionObservation
      ? merged
      : {
          ...merged,
          reactions,
          reactionObservation: acceptedReactionObservation,
        };
  }
  function storedView(
    seed: StoredThreadSeed,
    source: Direction | "live" | "jump",
    observed: LocalPost,
    projected: readonly LocalPost[],
  ) {
    const other = source === "up" ? "down" : "up";
    const opposite = state[other];
    // Live reads start at the tail. They cannot retire an in-flight older
    // request, but can replace a failed edge with a new signed boundary.
    const preserve =
      source !== "jump" &&
      ((opposite.status === "loading" && !pendingLocal.has(other)) ||
        (opposite.status === "error" && source !== "live"));
    for (const side of ["up", "down"] as const) {
      if (side === other && preserve) continue;
      setLocalEdge(side, seed[side]);
      cursors[side] = seed[side].cursor;
    }
    const byId = new Map(projected.map((row) => [row.id, row]));
    const replies = seed.replies.filter(canShow).map((row) => {
      seen.add(row.id);
      return withCommittedEdits(
        mergePostObservation(row, byId.get(row.id) ?? row, "refresh"),
      );
    });
    // Signed paging excludes its anchor. A confirmed permalink remains visible
    // while the first adjacent pages establish its local window.
    if (
      focus &&
      canShow(focus) &&
      !replies.some((row) => row.id === focus.id) &&
      state.replies.some((row) => row.id === focus.id) &&
      (seed.up.cursor?.id === focus.id ||
        seed.down.cursor?.id === focus.id ||
        (replies[0] &&
          compareReplies(replies[0], focus) < 0 &&
          compareReplies(replies[replies.length - 1], focus) > 0))
    ) {
      replies.push(withCommittedEdits(byId.get(focus.id) ?? focus));
      replies.sort(compareReplies);
    }
    return {
      root: withCommittedEdits(
        mergePostObservation(seed.root, observed, "refresh"),
      ),
      replies,
      up: { status: seed.up.status },
      down: { status: seed.down.status },
      ...(preserve && { [other]: opposite }),
    };
  }
  const failedReads: Partial<
    Record<Direction, { kind: ReadKind; query?: ThreadViewPageRequest }>
  > = {};
  async function read(
    signal: AbortSignal,
    direction: Direction,
    kind: ReadKind,
    query?: ThreadViewPageRequest,
    recheckTail = true,
    windowCapacity?: () => number,
  ): Promise<void> {
    const quietly = kind === "retained";
    const savedEdge = localEdges[direction];
    const cursor = cursors[direction];
    function discardLocal() {
      if (!pendingLocal.has(direction)) return false;
      if (localEdges[direction] === savedEdge) {
        if (!cursor || hasAccess(cursor)) return false;
        restrictReply(direction, cursor);
      }
      finish(direction);
      return true;
    }
    try {
      signal.throwIfAborted();
      // Full observations of the same post version are ordered by dispatch, not completion.
      const stamp = ++observation;
      if (!query && kind === "edge" && savedEdge?.local && cursor) {
        const local =
          ahead.take(direction, cursor) ??
          startLocal(direction, cursor, savedEdge.local);
        pendingLocal.set(direction, local);
        const part = await local.result;
        signal.throwIfAborted();
        if (
          (part.kind !== "unavailable" || part.reason === "reply") &&
          discardLocal()
        )
          return;
        if (part.kind === "unavailable") {
          if (part.reason === "reply") {
            restrictReply(direction, cursor);
            finish(direction);
          } else stop(part.reason === "deleted" ? "deleted" : "forbidden");
          return;
        }
        if (part.kind === "ready") {
          const adjacent =
            direction === "up" ? [...part.replies].reverse() : part.replies;
          function select() {
            const blocked = adjacent.findIndex((row) => !hasAccess(row));
            const rows = (
              blocked < 0 ? adjacent : adjacent.slice(0, blocked)
            ).filter((row) => !deleted.has(row.id));
            return { rows, blocked };
          }
          const active = AbortSignal.any([signal, local.controller.signal]);
          // A confirmed body can extend the accessible prefix while an earlier
          // quote is pending. Only newly eligible rows need a lookup.
          const prepared = new Map<string, LocalPost>();
          let selected = select();
          for (;;) {
            const fresh = selected.rows.filter((row) => !prepared.has(row.id));
            if (!fresh.length) break;
            const labels = preparePageAuthors(part.root, fresh, active);
            if (labels) await labels;
            active.throwIfAborted();
            selected = select();
            const allowed = new Set(selected.rows.map((row) => row.id));
            const batch = fresh.filter((row) => allowed.has(row.id));
            const rows = hasOpeningQuotes(batch)
              ? await account.prepareOpeningPosts(batch, active)
              : batch;
            active.throwIfAborted();
            for (const [index, row] of batch.entries()) {
              const projected = rows[index];
              if (projected?.id !== row.id)
                throw new TypeError(
                  "Quote projection changed the reply order.",
                );
              prepared.set(row.id, projected);
            }
            selected = select();
          }
          if (discardLocal()) return;
          // A fast reversal while SQLite or the author lookup was pending can
          // put the reader in the half that this swap would remove.
          const capacity = windowCapacity?.() ?? localThreadWindowLimit;
          if (!capacity) {
            finish(direction, { ...state, [direction]: { status: "ready" } });
            return;
          }
          const visibleRows = selected.rows.map((row) => {
            const post = prepared.get(row.id);
            if (!post) throw new TypeError("Missing selected reply.");
            const reaction = local.reactions.get(post.id);
            return reaction ? applyReactionPublication(post, reaction) : post;
          });
          const next: ThreadWindowEdge =
            selected.blocked < 0 ? part[direction] : { kind: "restricted" };
          const edge = localEdge(next, savedEdge.local);
          setLocalEdge(direction, edge);
          cursors[direction] = edge.cursor;
          const rows = new Map(state.replies.map((r) => [r.id, r]));
          for (const row of visibleRows) {
            const merged = withCommittedEdits(
              mergePostObservation(rows.get(row.id), row, "keep"),
            );
            rows.set(row.id, merged);
            if (merged.reactionObservation !== undefined)
              storedReactions.set(row.id, BigInt(merged.reactionObservation));
            seen.add(row.id);
          }
          const ordered = [...rows.values()].sort(compareReplies);
          const trimmed = ordered.length > capacity;
          const replies = trimmed
            ? direction === "up"
              ? ordered.slice(0, capacity)
              : ordered.slice(-capacity)
            : ordered;
          const opposite = direction === "up" ? "down" : "up";
          if (trimmed) {
            const row =
              direction === "up" ? replies[replies.length - 1] : replies[0];
            const cursor = cursorFor(row);
            setLocalEdge(opposite, {
              status: "ready",
              cursor,
              local: savedEdge.local,
            });
            cursors[opposite] = cursor;
          }
          finish(direction, {
            ...state,
            replies,
            savedAuthorsPrepared: true,
            ...(trimmed && { [opposite]: { status: "ready" } }),
            [direction]: { status: edge.status },
          });
          if (windowCapacity) prepareLocal(direction);
          return;
        }
        // A missing saved interval changes the kind of edge. A fresh
        // intersection or user movement owns the signed request.
        servedEdges.add(direction);
        setLocalEdge(direction, { status: "ready", cursor });
        finish(direction, { ...state, [direction]: { status: "ready" } });
        return;
      }
      pendingLocal.delete(direction);
      const time = savedEdge?.pendingTail ? undefined : unread?.lastViewedAt;
      // The strict upper query from t + 1 includes replies at t. Zero is unbounded.
      const fromCreateAt =
        direction === "down"
          ? time || undefined
          : time !== undefined && time < Number.MAX_SAFE_INTEGER
            ? time + 1
            : undefined;
      // Forward pages exclude their cursor. Recheck the terminal reply itself
      // so an unchanged thread can provide a read receipt for this visit.
      if (quietly && direction === "down" && savedEdge?.status === "end") {
        const previous = state.replies.at(-2);
        // An isolated end has no predecessor to overlap. Ask for the
        // newest page, keeping the check owned by the lower edge.
        query ??=
          !previous && state.replies.length && state.up.status !== "end"
            ? { ...scope, direction: "up", verifyTail: true }
            : {
                ...scope,
                direction,
                cursor: previous && cursorFor(previous),
                verifyTail: true,
              };
      }
      query ??= {
        channelId,
        rootId,
        collapsedThreads,
        direction,
        ...(cursors[direction] ||
        (savedEdge?.fromCreateAt ?? fromCreateAt) === undefined
          ? { cursor: cursors[direction] }
          : { fromCreateAt: savedEdge?.fromCreateAt ?? fromCreateAt }),
      };
      const request = query;
      const keepPlace =
        kind === "initial" &&
        openingAtUnread &&
        (retained || state.replies.length)
          ? "openingUnread"
          : quietly || kind === "edge" || Boolean(savedEdge?.pendingTail);
      const visible = await retryPostObservation(async () => {
        const revision = accessRevision;
        const page = await account.readThreadPage(request, signal, keepPlace);
        signal.throwIfAborted();
        return prepareVisiblePage(page, direction, signal, revision);
      }, signal);
      if (!visible || !acceptsContinuation(visible.page, direction)) {
        if (!signal.aborted) finish(direction);
        return;
      }
      const { root, replies: candidates } = visible;
      if (signal.aborted || !acceptRoot(root)) return;
      const received = candidates.filter(canShow);
      if (request.direction === "up") received.reverse();
      const priorEnd = state.replies.at(-1);
      const newReply =
        quietly && retained?.down.status === "end"
          ? received.find(
              (row) =>
                !seen.has(row.id) &&
                (request.direction === direction ||
                  !priorEnd ||
                  compareReplies(row, priorEnd) > 0),
            )
          : undefined;
      let replies: LocalPost[];
      if (hasRestoredBodies || received.some((row) => seen.has(row.id))) {
        // Restored bodies can fall beyond either page. Imported timestamps can also change.
        const latest = new Map(state.replies.map((row) => [row.id, row]));
        for (const row of received) {
          latest.set(row.id, merge(latest.get(row.id), row, "keep", stamp));
        }
        replies = [...latest.values()].sort(compareReplies);
      } else {
        const appended = received.map((row) => merge(null, row, "keep", stamp));
        replies =
          direction === "up"
            ? [...appended, ...state.replies]
            : [...state.replies, ...appended];
      }
      // Every signed page may supply a row whose posted address arrived first.
      // Only a forward extension also establishes new tail order for the divider.
      observeReplyPage?.(
        state.replies,
        received,
        direction === "down" && kind !== "initial",
        [],
      );
      for (const row of received) {
        seen.add(row.id);
        verified.add(row.id);
      }
      readReplies = true;
      if (direction === "down") readForwardPage = true;
      setLocalEdge(direction);
      cursors[direction] = visible.page.next ?? undefined;
      const observedRoot = merge(state.root, root, "refresh", stamp);
      const next: ReplyWindow = {
        ...state,
        savedAuthorsPrepared: true,
        ...(!retained &&
          !state.firstReplyPageIds &&
          received.length > 0 && {
            firstReplyPageIds: received.map(({ id }) => id),
          }),
        ...(newReply && { newReply: { id: newReply.id, source: "reopened" } }),
        isFollowing: observedFollowing(visible.page.root.isFollowing, stamp),
        root: observedRoot,
        replies,
        [direction]: { status: visible.page.next ? "ready" : "end" },
        ...(visible.page.stored &&
          storedView(visible.page.stored, direction, observedRoot, replies)),
      };
      // A newer reply observation can outlive an empty page that was already
      // in flight. Check again with a request dispatched after that observation.
      const tail = visible.page.stored?.down;
      if (
        direction === "down" &&
        savedEdge?.pendingTail &&
        tail?.pendingTail &&
        savedEdge.cursor?.id === tail.cursor?.id
      ) {
        if (recheckTail) {
          publish({ ...next, down: { status: "loading" } });
          return read(signal, "down", "edge", undefined, false);
        }
        failedReads.down = { kind: "edge" };
        next.down = {
          status: "error",
          reason: "unknown",
          error: new Error("Thread tail is still unverified"),
        };
      }
      if (kind === "edge" && !savedEdge?.pendingTail)
        servedEdges.add(direction);
      finish(direction, next);
    } catch (error) {
      if (signal.aborted) return;
      stopOnReadRefusal(error);
      if (lifetime.signal.aborted || discardLocal()) return;
      failedReads[direction] = { kind, query };
      if (quietly) opened = undefined;
      finish(direction, {
        ...state,
        [direction]: {
          status: "error",
          error,
          reason: historyPageFailure(error, navigator.onLine),
        },
      });
    }
  }
  function load(
    direction: Direction,
    status: Edge["status"],
    kind: ReadKind = "edge",
    windowCapacity?: () => number,
  ) {
    if (lifetime.signal.aborted) return Promise.resolve();
    if (requests[direction]) return requests[direction];
    if (state[direction].status !== status) return Promise.resolve();
    const failed = status === "error" ? failedReads[direction] : undefined;
    delete failedReads[direction];
    const { signal } = pageReads;
    const pending = trackRead(
      Promise.resolve().then(() =>
        read(
          signal,
          direction,
          failed?.kind ?? kind,
          failed?.query,
          true,
          windowCapacity,
        ),
      ),
    );
    requests[direction] = pending;
    if (kind !== "retained")
      publish({
        ...state,
        [direction]: {
          status: "loading",
          ...(kind === "initial" && { initial: true }),
          ...(failed && { retrying: true }),
        },
      });
    return pending;
  }
  function removeReply(id: string) {
    if (!deleted.has(id)) accessRevision++;
    deleted.add(id);
    for (const edits of committedEdits) edits.delete(id);
  }
  async function refreshEvents(
    reconcile: boolean,
    addresses: readonly ChannelPostChange[],
    changes: readonly HistoryChange[],
    attempt: AbortSignal,
    firstVisible?: string,
    onPage?: ReplyPageObserver,
  ) {
    attempt.throwIfAborted();
    if (lifetime.signal.aborted) return;
    const relevant = addresses.filter(
      (row) =>
        row.channelId === channelId &&
        (row.postId === rootId || row.rootId === rootId),
    );
    if (reconcile || relevant.length || changes.length) ahead.cancel();
    if (relevant.some(deleteRoot)) return;
    const changed = new Map(changes.map((row) => [row.id, row]));
    for (const row of relevant) {
      if (row.kind === "deleted") {
        removeReply(row.postId);
        continue;
      }
      const change = changed.get(row.postId);
      if (
        change?.kind !== "save" ||
        change.channelId !== channelId ||
        change.rootId !== (change.id === rootId ? null : rootId) ||
        !canShow(change)
      )
        continue;
      rememberCards(change);
      rememberChannelMentions(change);
      if (
        change.reminderTarget === undefined ||
        change.reminderObservation === undefined
      )
        continue;
      const previous = reminderEdits.get(row.postId);
      if (
        !previous ||
        newerStoredReminder(previous, {
          reminderObservation: change.reminderObservation,
          reminderUpdateAt: change.reminderUpdateAt,
        })
      ) {
        reminderEdits.set(row.postId, {
          createAt: change.createAt,
          updateAt: change.updateAt,
          reminderTarget: change.reminderTarget,
          reminderObservation: change.reminderObservation,
          reminderUpdateAt: change.reminderUpdateAt,
        });
      }
    }
    const updated = (row: LocalPost) => {
      const change = changed.get(row.id);
      if (
        change?.kind !== "save" ||
        change.channelId !== channelId ||
        change.rootId !== row.rootId
      )
        return row;
      const next =
        change.updateAt > row.updateAt
          ? {
              ...row,
              ...change,
              ...(storedReactions.has(row.id) && { reactions: row.reactions }),
            }
          : row;
      return mergePostReminder(
        withCommittedCards(mergePostChannelMentions(next, row, change, true)),
        row,
        change,
      );
    };
    const replies = state.replies
      .filter((row) => !deleted.has(row.id))
      .map(updated);
    if (changed.size)
      publish({ ...state, root: state.root && updated(state.root), replies });
    if (!reconcile && !relevant.some((row) => row.kind === "created")) return;
    // Preserve the open reply boundary. A reader before a gap reaches new replies
    // through the existing forward page control.
    const initialRead =
      opensAtEnd && !readReplies ? requests.up : requests.down;
    if (initialRead) await initialRead;
    attempt.throwIfAborted();
    if (
      lifetime.signal.aborted ||
      (opensAtEnd && !readReplies) ||
      (!reconcile && state.down.status !== "end")
    )
      return;
    const signal = AbortSignal.any([attempt, lifetime.signal]);
    const prior = state.replies;
    const first = prior.findIndex((row) => row.id === firstVisible);
    const cursor = reconcile
      ? first > 0
        ? prior[first - 1]
        : state.up.status === "end"
          ? undefined
          : prior[0]
      : undefined;
    const stamp = ++observation;
    let visible: Awaited<ReturnType<typeof prepareVisiblePage>>;
    const last = prior.at(-1);
    const lacksOverlap = (v: NonNullable<ReturnType<typeof visiblePage>>) =>
      Boolean(
        !reconcile &&
          v.page.next &&
          last &&
          !(v.page.signedReplyIds
            ? [...v.page.signedReplyIds].some((id) => seen.has(id))
            : v.replies.some((row) => canShow(row) && seen.has(row.id))),
      );

    try {
      const revision = accessRevision;
      const page = await retryPostObservation(
        () =>
          account.readThreadPage(
            {
              ...scope,
              direction: reconcile ? "down" : "up",
              cursor: cursor && { id: cursor.id, createAt: cursor.createAt },
            },
            signal,
            true,
          ),
        signal,
      );
      attempt.throwIfAborted();
      if (lifetime.signal.aborted) return;
      visible = await prepareVisiblePage(
        page,
        reconcile ? "down" : "up",
        signal,
        revision,
        lacksOverlap,
      );
      if (!visible) return;
    } catch (error) {
      attempt.throwIfAborted();
      if (lifetime.signal.aborted) return;
      if (stopOnReadRefusal(error) === "forbidden" || lifetime.signal.aborted)
        return;
      throw error;
    }
    attempt.throwIfAborted();
    const { page, root, replies: candidates } = visible;
    if (
      lifetime.signal.aborted ||
      !acceptRoot(root) ||
      !acceptsContinuation(page, reconcile ? "down" : "up")
    )
      return;
    const received = candidates.filter(canShow);
    const isFollowing = observedFollowing(page.root.isFollowing, stamp);
    const newestRoot = merge(state.root, root, "refresh", stamp);
    if (last && (visible.detached || lacksOverlap(visible))) {
      // No overlap between the fresh end and the previous end. Leave the gap
      // on the existing forward control; the unread tail is not contiguous.
      setLocalEdge("down");
      cursors.down = { id: last.id, createAt: last.createAt };
      publish({
        ...state,
        savedAuthorsPrepared: true,
        isFollowing,
        root: newestRoot,
        down: { status: "ready" },
      });
      return;
    }
    const merged = new Map(state.replies.map((row) => [row.id, row]));
    const removed: string[] = [];
    if (reconcile) {
      const returned =
        page.signedReplyIds ?? new Set(page.replies.map((row) => row.id));
      for (const row of prior) {
        if (
          (!cursor || compareReplies(row, cursor) > 0) &&
          (!page.next || compareReplies(row, page.next) <= 0) &&
          !returned.has(row.id)
        ) {
          merged.delete(row.id);
          seen.delete(row.id);
          verified.delete(row.id);
          removed.push(row.id);
        }
      }
    }
    const newReply = !reconcile && received.find(({ id }) => !seen.has(id));
    for (const row of received) {
      merged.set(row.id, merge(merged.get(row.id), row, "keep", stamp));
      seen.add(row.id);
      verified.add(row.id);
    }
    const rows = [...merged.values()].sort(compareReplies);
    // A refresh of visible replies can advance the forward cursor only if
    // its page touches the range already loaded from the opening boundary.
    const hasGap = hasRestoredBodies && state.down.status !== "end";
    const coveredEnd = hasGap ? cursors.down : last;
    const coversOpening =
      reconcile &&
      (!cursor || (unread && cursor.createAt <= unread.lastViewedAt)) &&
      (!page.next || !unread || page.next.createAt >= unread.lastViewedAt);
    const startsBeyondGap =
      hasGap &&
      cursor &&
      (coveredEnd ? compareReplies(cursor, coveredEnd) > 0 : !coversOpening);
    const extendsEnd =
      !reconcile ||
      (!startsBeyondGap &&
        (!coveredEnd ||
          !page.next ||
          compareReplies(page.next, coveredEnd) >= 0));
    if (extendsEnd) {
      cursors.down = reconcile ? (page.next ?? undefined) : undefined;
      if (coversOpening) {
        readReplies = true;
        readForwardPage = true;
      }
    }
    const restoredFromStart =
      hasRestoredBodies && reconcile && !cursor && !page.next;
    if (restoredFromStart) cursors.up = undefined;
    if (!reconcile && !prior.length) cursors.up = page.next ?? undefined;
    // Every signed forward extension can supply pending posted addresses,
    // including the next partial page while a newer cursor is still open.
    onPage?.(prior, received, extendsEnd, removed);
    publish({
      ...state,
      savedAuthorsPrepared: true,
      isFollowing,
      root: newestRoot,
      replies: rows,
      ...(newReply && { newReply: { id: newReply.id, source: "event" } }),
      up: restoredFromStart
        ? { status: "end" }
        : !reconcile && !prior.length
          ? { status: page.next ? "ready" : "end" }
          : state.up,
      down: extendsEnd
        ? { status: reconcile && page.next ? "ready" : "end" }
        : state.down,
      ...(page.stored &&
        storedView(page.stored, reconcile ? "down" : "live", newestRoot, rows)),
    });
  }
  function cancelPages() {
    servedEdges.clear();
    ahead.cancel();
    pageReads.abort();
    pageReads = new AbortController();
    for (const side of ["up", "down"] as const) {
      delete requests[side];
      delete failedReads[side];
    }
    pendingLocal.clear();
  }

  // A jump replaces the displayed slice only once its destination is ready.
  // A row outside the current slice does not imply a gap in saved history.
  async function jumpToLatest(
    attempt: AbortSignal,
    online: boolean,
    readMembershipAt?: () => number | undefined,
  ) {
    const signal = AbortSignal.any([attempt, lifetime.signal]);
    if (signal.aborted) return false;
    const stamp = ++observation;
    try {
      let seed: StoredThreadSeed;
      let membershipAt: number | undefined;
      let signed: Awaited<ReturnType<typeof prepareVisiblePage>>;
      if (!online) {
        const revision = accessRevision;
        const local = await account.readLatestThreadWindow?.(scope, signal);
        signal.throwIfAborted();
        if (revision !== accessRevision) return false;
        if (local?.kind === "unavailable") {
          if (local.reason === "reply") return false;
          stop(local.reason === "deleted" ? "deleted" : "forbidden");
          return false;
        }
        // Latest compares saved windows across gaps. The current slice
        // can already contain the newest accessible reply.
        const current = state.replies.at(-1);
        const latest =
          local?.kind === "ready" ? local.seed.replies.at(-1) : undefined;
        if (current && (!latest || compareReplies(latest, current) <= 0))
          return true;
        if (local?.kind !== "ready") return false;
        seed = local.seed;
        await preparePageAuthors(seed.root, seed.replies, signal);
        signal.throwIfAborted();
        if (revision !== accessRevision) return false;
      } else {
        // Inbox and saved history can both lag by several pages. Only a
        // cursorless request reaches the newest page in one jump.
        membershipAt = readMembershipAt?.();
        const visible = await retryPostObservation(async () => {
          const at = accessRevision;
          const page = await account.readThreadPage(
            { ...scope, direction: "up" },
            signal,
          );
          signal.throwIfAborted();
          return prepareVisiblePage(page, "up", signal, at);
        }, signal);
        signal.throwIfAborted();
        if (!visible?.page.stored) return false;
        seed = visible.page.stored;
        signed = visible;
      }
      const empty =
        !seed.replies.length &&
        seed.up.status === "end" &&
        seed.down.status === "end";
      if (!acceptRoot(seed.root) || (!empty && !seed.replies.some(canShow)))
        return false;
      cancelPages();
      // Keep edits received while preparing the destination. Only the new
      // window determines membership, including a confirmed empty thread.
      const current = new Map(state.replies.map((row) => [row.id, row]));
      let root = state.root ?? seed.root;
      if (signed) {
        readReplies = true;
        root = merge(state.root, signed.root, "refresh", stamp);
        for (const row of signed.replies.filter(canShow)) {
          verified.add(row.id);
          current.set(row.id, merge(current.get(row.id), row, "keep", stamp));
        }
      }
      const view = storedView(seed, "jump", root, [...current.values()]);
      const end = view.replies.at(-1);
      const supersededEnd =
        signed &&
        membershipAt !== undefined &&
        membershipAt === readMembershipAt?.() &&
        membershipAt > (end?.createAt ?? 0) &&
        view.down.status === "end" &&
        (empty || signed.replies.some((row) => row.id === end?.id))
          ? { membershipAt, replyId: end?.id }
          : undefined;
      publish({
        ...state,
        ...view,
        supersededEnd,
        isFollowing: observedFollowing(signed?.page.root.isFollowing, stamp),
        savedAuthorsPrepared: true,
      });
      return true;
    } catch (error) {
      if (!signal.aborted) stopOnReadRefusal(error);
      return false;
    }
  }
  if (removedRoot) stop("deleted");
  function getUnreadPosition(boundary = unread) {
    if (!boundary || lifetime.signal.aborted) return null;
    // Both a parked slice and a previous opening page can start after the new mark.
    if (
      (retained ||
        opensAtEnd ||
        (unread && boundary.lastViewedAt < unread.lastViewedAt)) &&
      state.up.status !== "end" &&
      !(
        localEdges.up?.fromCreateAt !== undefined &&
        localEdges.up.fromCreateAt - 1 <= boundary.lastViewedAt
      ) &&
      (!state.replies.length ||
        state.replies[0].createAt > boundary.lastViewedAt)
    )
      return { kind: "pending" as const };
    const first = state.replies.find(
      (row) =>
        row.createAt > boundary.lastViewedAt && row.userId !== boundary.userId,
    );
    // Restored replies can be visible beyond the contiguous signed page.
    if (
      (hasRestoredBodies || openingAtUnread) &&
      boundary.lastViewedAt < Number.MAX_SAFE_INTEGER &&
      (!readForwardPage ||
        (first && cursors.down && compareReplies(first, cursors.down) > 0))
    )
      return { kind: "pending" as const };
    if (first) return { kind: "found" as const, postId: first.id };
    return state.down.status === "end"
      ? { kind: "none" as const }
      : { kind: "pending" as const };
  }
  return {
    channelId,
    rootId,
    get opensAtEnd() {
      return opensAtEnd;
    },
    signal: lifetime.signal,
    refreshEvents: (...args: Parameters<typeof refreshEvents>) =>
      trackRead(refreshEvents(...args)),
    applyReactionSnapshot(publication: ReactionPublication) {
      if (lifetime.signal.aborted || publication.channelId !== channelId)
        return;
      ahead.current?.observe(publication);
      for (const local of pendingLocal.values()) local.observe(publication);
      const { postId } = publication;
      const row =
        state.root?.id === postId
          ? state.root
          : state.replies.find(({ id }) => id === postId);
      if (!row || !canShow(row)) return;
      const updated = applyReactionPublication(
        row,
        publication,
        storedReactions.get(postId),
      );
      if (updated === row) return;
      storedReactions.set(postId, BigInt(publication.observation));
      publish(
        row === state.root
          ? { ...state, root: updated }
          : {
              ...state,
              replies: state.replies.map((entry) =>
                entry === row ? updated : entry,
              ),
            },
      );
    },
    deleteRoot,
    restrictHistory(access: LiveHistoryAccess, rootCreatedAt?: number) {
      ahead.cancel();
      if (lifetime.signal.aborted && !observedUnavailable) return;
      if (access.kind === "cutoff") {
        if (
          (access.rootId && access.rootId !== rootId) ||
          access.time <= cutoff
        )
          return;
        accessRevision++;
        cutoff = access.time;
        for (const [id, row] of archived)
          if (row && row.createAt <= cutoff) archived.set(id, null);
        confirmedBelowCutoff.clear();
        for (const edits of committedEdits)
          for (const [id, edit] of edits)
            if (edit.createAt <= cutoff) edits.delete(id);
        inaccessibleRootAt =
          state.root?.createAt ?? inaccessibleRootAt ?? rootCreatedAt;
        if (
          inaccessibleRootAt === undefined
            ? observedUnavailable !== undefined
            : inaccessibleRootAt <= cutoff
        ) {
          stop("limited", cutoff);
          return;
        }
      } else {
        if (access.postId === rootId) {
          if (access.kind === "body" && observedUnavailable === "deleted")
            return;
          stop(access.kind === "body" ? "archived" : "forbidden");
          return;
        }
        if (archived.has(access.postId)) archived.set(access.postId, null);
        if (!withheld.has(access.postId)) accessRevision++;
        withheld.add(access.postId);
        for (const edits of committedEdits) edits.delete(access.postId);
      }
      if (lifetime.signal.aborted) return;
      for (const direction of ["up", "down"] as const) {
        const cursor = cursors[direction];
        if (localEdges[direction]?.local && cursor && !hasAccess(cursor))
          restrictReply(direction, cursor);
      }
      const replies = state.replies.filter(canShow);
      if (access.kind === "cutoff" || replies.length !== state.replies.length)
        publish({ ...state, replies, firstInaccessiblePostTime: cutoff });
    },
    restoredWindow(
      changes: readonly HistoryChange[],
    ): RestoredThread | undefined {
      // A linked reply may open before its root is known. Its first signed body
      // identifies which side of an earlier cutoff the root belongs to.
      if (!state.root && !lifetime.signal.aborted && cutoff > 0) {
        const root = changes.find(
          (row) =>
            row.kind === "save" &&
            !row.cachedProjection &&
            row.channelId === channelId &&
            row.id === rootId &&
            row.rootId === null &&
            row.createAt <= cutoff,
        );
        if (root) stop("limited", cutoff);
      }
      if (
        observedUnavailable !== "archived" &&
        observedUnavailable !== "limited"
      )
        return;
      let root: LocalPost | undefined;
      for (const change of changes) {
        if (
          change.channelId !== channelId ||
          (change.kind === "save" && change.cachedProjection)
        )
          continue;
        if (change.kind === "remove") {
          if (change.id === rootId) {
            stop("deleted");
            return;
          }
          archived.delete(change.id);
        } else if (change.id === rootId && change.rootId === null) {
          root = change;
        } else if (change.rootId === rootId && archived.has(change.id)) {
          archived.set(change.id, change);
        }
      }
      if (!root) return;
      const replies: LocalPost[] = [];
      const awaitingBody: string[] = [];
      for (const [id, row] of archived) {
        if (row) replies.push(row);
        else awaitingBody.push(id);
      }
      return { root, replies: replies.sort(compareReplies), awaitingBody };
    },
    confirmBodies(changes: readonly HistoryChange[]) {
      if (lifetime.signal.aborted) return;
      if (changes.length) ahead.cancel();
      const restored = [];
      const bodies = activeReads ? pendingBodies : new Map<string, LocalPost>();
      let fieldsChanged = false;
      let removed = false;
      let root = state.root;
      for (const change of changes) {
        if (change.kind === "remove") {
          if (
            change.channelId === channelId &&
            change.id !== rootId &&
            !deleted.has(change.id)
          ) {
            removeReply(change.id);
            removed ||= seen.has(change.id);
          }
          continue;
        }
        if (
          change.channelId !== channelId ||
          change.rootId !== (change.id === rootId ? null : rootId) ||
          deleted.has(change.id)
        )
          continue;
        if (
          change.id === rootId &&
          root &&
          change.threadSummaryObservation !== undefined
        )
          root = withStoredDiscussion(root, change);
        if (change.cachedProjection) {
          if (canShow(change) && rememberCards(change)) fieldsChanged = true;
          continue;
        }
        // The card may already be visible from an anchor projection while
        // the complete body is still waiting for its own confirmation.
        rememberCards(change);
        const previous = bodies.get(change.id);
        if (
          cardEdits.has(change.id) &&
          (!previous || previous.updateAt < change.updateAt)
        )
          bodies.set(change.id, change);
        fieldsChanged = rememberChannelMentions(change) || fieldsChanged;
        if (change.id === rootId) continue;
        verified.add(change.id);
        const wasHidden = !canShow(change);
        withheld.delete(change.id);
        if (change.createAt <= cutoff) confirmedBelowCutoff.add(change.id);
        const needsBody =
          awaitingBody.delete(change.id) && !seen.has(change.id);
        if (needsBody || (wasHidden && seen.has(change.id))) {
          seen.add(change.id);
          restored.push(withCommittedEdits(change));
        }
      }
      if (
        !bodies.size &&
        !restored.length &&
        !removed &&
        !fieldsChanged &&
        root === state.root
      )
        return;
      // A command reread commits through normal history, even without a
      // socket edit. Only project into rows this window can already display.
      const project = (row: LocalPost) => {
        const saved = bodies.get(row.id);
        // A card revision does not advance the page order of reactions or priority.
        return saved &&
          (saved.updateAt > row.updateAt ||
            compareCardRevisions(saved.cardRevision, row.cardRevision) > 0)
          ? merge(row, saved, "keep", 0)
          : withCommittedEdits(row);
      };
      if (root) root = project(root);
      const replies = (
        removed
          ? state.replies.filter((row) => !deleted.has(row.id))
          : state.replies
      ).map(project);
      if (
        removed ||
        restored.length ||
        root !== state.root ||
        replies.some((reply, index) => reply !== state.replies[index])
      )
        publish({
          ...state,
          root,
          replies: restored.length
            ? [...replies, ...restored].sort(compareReplies)
            : replies,
        });
    },
    pendingTailCursor: () =>
      localEdges.down?.pendingTail
        ? (localEdges.down.cursor?.id ?? "")
        : undefined,
    hasStoredWindow: Boolean(parked),
    // A standalone post lookup provides the body but no thread interval.
    // Either adjacent page can establish context, even with no neighbours.
    hasTargetContext: () => Boolean(storedTarget || readReplies),
    holdSignedEdge(direction: Direction, stayedVisible: boolean) {
      if (!stayedVisible) servedEdges.delete(direction);
      return servedEdges.has(direction);
    },
    hasLocalEdge: (direction: Direction) =>
      Boolean(localEdges[direction]?.local),
    getSnapshot: () => state,
    isReplyVerified: (id: string) => verified.has(id),
    readReceiptWindow(throughId?: string) {
      const end = throughId
        ? state.replies.findIndex((row) => row.id === throughId) + 1
        : state.replies.length;
      // Mattermost stores a timestamp, not a cursor. Never cut a group
      // of replies from the same millisecond in half.
      const next = state.replies[end];
      const rows = state.replies.filter(
        (row, index) =>
          index < end &&
          (!next || row.createAt < next.createAt) &&
          verified.has(row.id),
      );
      const through = rows.at(-1)?.createAt ?? 0;
      return {
        ...(throughId && { readAt: through }),
        ...(next && verified.has(next.id) && { nextReplyAt: next.createAt }),
        // The timestamp limit and coverage of the signed end are independent.
        atEnd:
          state.down.status === "end" &&
          rows.at(-1)?.id === state.replies.at(-1)?.id,
        rows,
        hasEarlier: state.up.status === "ready",
        through,
      };
    },
    hasReadPage: () => readReplies,
    jumpToLatest: (...args: Parameters<typeof jumpToLatest>) =>
      trackRead(jumpToLatest(...args)),
    verifyEnd() {
      if (
        requests.down ||
        state.down.status !== "end" ||
        lifetime.signal.aborted
      )
        return;
      return load("down", "end", "retained");
    },
    rememberFollowing(value: boolean | undefined) {
      if (!collapsedThreads || lifetime.signal.aborted) return;
      // Keep the control's explicit confirmation (or uncertainty) for this visit.
      // The next reader can refresh it from its own signed page.
      followingRemembered = true;
      if (state.isFollowing !== value)
        publish({ ...state, isFollowing: value });
    },
    confirmRoot(root: LocalPost) {
      if (
        lifetime.signal.aborted ||
        root.id !== rootId ||
        root.channelId !== channelId ||
        root.rootId !== null ||
        !acceptRoot(root)
      )
        return;
      const previous = state.root;
      const update = storedReactions.has(root.id)
        ? {
            ...root,
            reactions: previous?.reactions,
            reactionObservation: previous?.reactionObservation,
          }
        : root;
      const projected = withCommittedEdits(
        mergePostObservation(previous, update, "refresh"),
      );
      if (projected.reactionObservation !== undefined)
        storedReactions.set(root.id, BigInt(projected.reactionObservation));
      if (projected !== previous) publish({ ...state, root: projected });
    },
    getUnreadPosition,
    subscribe(listener: () => void) {
      if (!lifetime.signal.aborted || observedUnavailable)
        listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    unavailable: (
      reason: Exclude<ReplyWindow["unavailable"], "deleted" | undefined>,
      time?: number,
    ) => stop(reason, time),
    observeReadingPlace: account.observeReadingPlace,
    watchReplyPages(observer: ReplyPageObserver) {
      observeReplyPage = observer;
      return () => {
        if (observeReplyPage === observer) observeReplyPage = undefined;
      };
    },
    open(
      boundary?: ReadBoundary,
      placement?: { pendingUnread: boolean; newUnread?: boolean },
    ) {
      if (boundary && !validBoundary(boundary))
        throw new TypeError("Invalid Mattermost thread boundary.");
      const replace =
        opened &&
        boundary &&
        !focused &&
        placement?.pendingUnread &&
        boundary.lastViewedAt !== unread?.lastViewedAt &&
        getUnreadPosition(boundary)?.kind === "pending";
      const beforeRetained =
        boundary &&
        state.up.status !== "end" &&
        (!state.replies.length ||
          state.replies[0].createAt > boundary.lastViewedAt);
      const startAtUnread =
        !opened &&
        !readReplies &&
        (opensAtEnd ||
          (retained &&
            !focused &&
            ((placement?.pendingUnread && placement.newUnread) ||
              beforeRetained)));
      if (boundary && !lifetime.signal.aborted && (replace || startAtUnread)) {
        if (replace) {
          cancelPages();
          opened = undefined;
          readReplies = readForwardPage = false;
        }
        unread = { ...boundary };
        openingAtUnread = true;
        opensAtEnd = false;
        cursors.up = cursors.down = undefined;
        setLocalEdge("up");
        setLocalEdge("down");
        state = { ...state, ...boundaryEdges(boundary.lastViewedAt) };
      }
      const refreshSide =
        retained && !retained.replies.length && retained.down.status === "end"
          ? "up"
          : "down";
      opened ??=
        retained && (localEdges.up || localEdges.down)
          ? load(refreshSide, state[refreshSide].status, "retained")
          : opensAtEnd
            ? load("up", "ready", "initial")
            : Promise.all([
                load("up", "ready", "initial"),
                load("down", "ready", "initial"),
              ]).then(() => {});
      return opened;
    },
    prepareLocal,
    more: (direction: Direction, windowCapacity?: () => number) =>
      load(direction, "ready", "edge", windowCapacity),
    retry: (direction: Direction, windowCapacity?: () => number) =>
      load(direction, "error", "edge", windowCapacity),
    close() {
      observeReplyPage = undefined;
      listeners.clear();
      observedUnavailable = undefined;
      archived.clear();
      stop();
    },
  };
}
