import {
  type ChannelPostChange,
  withStoredDiscussion,
} from "../mattermost/channel-post-records.ts";
import {
  applyChannelReactionPublication,
  applyReactionPublication,
  type ReactionPublication,
  retainNewestReaction,
} from "../mattermost/live-post-reactions.ts";
import type {
  LiveHistoryAccess,
  LocalChannelWindow,
  LocalPost,
} from "../mattermost/local-history.ts";
import {
  type HiddenPosts,
  hidePost,
  isPostHidden,
} from "../mattermost/local-history.ts";
import {
  type PreparedConversation,
  prepareFocusedConversation,
} from "./prepare-focused-conversation.ts";
import { timelinePageReach, timelinePreparation } from "./timeline-paging.ts";
import {
  readCommittedTimeline,
  readRevisitedTimeline,
} from "./timeline-reprojection.ts";
import {
  isReadingVisible,
  isTimelineAtEnd,
  measureTimeline,
  type ReadingPosition,
  readingPosition,
  type TimelinePlace,
  type TimelineViewport,
} from "./timeline-viewport.ts";
import {
  prepareChannelWindow,
  readVisitedSpan,
  restrictedPage,
} from "./timeline-window-span.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import {
  channelPageSize,
  type EdgeResult,
  type HistoryPageFailure,
  historyPageFailure,
  mayKeepCache,
  observeWorkspaceRead,
  readTimelineEdge,
  type StartedHistoryRead,
  timelineEdgePlan,
  type WorkspaceRead,
  workspaceFailure,
} from "./workspace-data.ts";

export type TimelineRequest =
  | {
      kind: "focus";
      requestId: number;
      rid: number;
      teamId: string;
      post: LocalPost;
      prepared?: PreparedConversation;
    }
  | { kind: "latest"; requestId: number }
  | { kind: "restore"; requestId: number; position: readonly string[] }
  | {
      kind: "return";
      requestId: number;
      rid: number;
      teamId: string;
      collapsedThreads: boolean;
      window?: RetainedChannelWindow;
    };

export type RetainedChannelWindow = {
  page: LocalChannelWindow;
  place: TimelinePlace;
  composerHeight?: number;
};

type Discussion = Pick<
  LocalPost,
  | "channelId"
  | "threadSummary"
  | "threadSummaryObservation"
  | "hasSavedEventReply"
>;
function pageObservations() {
  return {
    reactions: new Map<string, ReactionPublication>(),
    discussions: new Map<string, Discussion>(),
  };
}
type PageObservations = ReturnType<typeof pageObservations>;

function rememberDiscussions(
  changes: readonly ChannelPostChange[],
  summaries: Map<string, Discussion>,
) {
  for (const change of changes) {
    if (
      change.kind !== "save" ||
      change.rootId ||
      change.threadSummaryObservation === undefined
    )
      continue;
    const {
      id,
      channelId,
      threadSummary,
      threadSummaryObservation,
      hasSavedEventReply,
    } = change;
    const previous = summaries.get(id);
    const current = {
      channelId,
      threadSummary,
      threadSummaryObservation,
      hasSavedEventReply,
    };
    summaries.set(
      id,
      previous ? withStoredDiscussion(previous, current) : current,
    );
  }
}

function applyDiscussion(post: LocalPost, summary?: Discussion) {
  if (
    post.rootId ||
    summary?.threadSummaryObservation === undefined ||
    summary.channelId !== post.channelId
  )
    return post;
  return withStoredDiscussion(post, summary);
}

// The first frame on return comes from memory. Only project committed fields
// onto existing rows; a body or membership change needs a fresh SQLite window.
export function updateRetainedPage(
  page: LocalChannelWindow,
  changes?: readonly ChannelPostChange[],
  reaction?: ReactionPublication,
  summaries = new Map<string, Discussion>(),
) {
  if (reaction) page = applyChannelReactionPublication(page, reaction);
  if (!changes?.length) return page;
  rememberDiscussions(changes, summaries);
  if (!summaries.size) return page;
  const posts = page.posts.map((post) =>
    applyDiscussion(post, summaries.get(post.id)),
  );
  return posts.some((post, i) => post !== page.posts[i])
    ? { ...page, posts }
    : page;
}

export type ChannelHistoryAccess = {
  revoked: boolean;
  cutoff: number;
  unavailablePosts?: ReadonlyMap<string, "unavailable" | "body">;
};

export function confirmHistoryBodies(
  changes: readonly ChannelPostChange[],
  unavailable: HiddenPosts,
  cutoff: number,
) {
  for (const change of changes) {
    if (change.kind !== "save" || change.cachedProjection) continue;
    unavailable.delete(change.id);
    cutoff = Math.min(cutoff, change.createAt - 1);
  }
  return cutoff;
}
export type ChannelVisitBoundary = { userId: string; lastViewedAt: number };
export function firstChannelUnread(
  page: LocalChannelWindow | null,
  boundary?: ChannelVisitBoundary | null,
) {
  if (!page || !boundary) return null;
  for (let index = page.posts.length - 1; index >= 0; index--) {
    const post = page.posts[index];
    if (
      post.userId !== boundary.userId &&
      post.createAt > boundary.lastViewedAt
    )
      return post.id;
  }
  return null;
}

export type TimelineAccount = Pick<
  WorkspaceConnection,
  | "rid"
  | "readChannelWindow"
  | "prepareOpeningPosts"
  | "readPostAnchor"
  | "refreshChannelHistory"
  | "subscribeToChannelHistory"
>;

export type TimelineDirection = "older" | "newer";
type Edge = { direction: TimelineDirection; postId: string; intent?: "scroll" };
type Prefetch = {
  controller: AbortController;
  after?: StartedHistoryRead & { postId: string };
  shared?: boolean;
};
type EdgeRead = { postId: string } & (
  | { status: "loading" }
  | { status: "error"; reason: HistoryPageFailure }
);
export type TimelineEdgeReads = Partial<Record<string, EdgeRead>>;
type Status =
  | WorkspaceRead<LocalChannelWindow>["status"]
  | "unavailable"
  | "inaccessible"
  | "positionLost"
  | "superseded";
type Snapshot = {
  status: Status;
  notice: Status | null;
  page: LocalChannelWindow | null;
  edges: TimelineEdgeReads;
  focus: {
    requestId: number;
    anchorId: string;
    focusedReply?: LocalPost;
    detachedRootAt?: number;
  } | null;
  firstInaccessiblePostTime: number;
  latest: boolean;
  canRetry: boolean;
  savedNewer?: boolean;
  savedNewerEdge?: boolean;
};

function empty(status: Status, latest = false, canRetry = true): Snapshot {
  return {
    status,
    notice: null,
    page: null,
    edges: {},
    focus: null,
    firstInaccessiblePostTime: 0,
    latest,
    canRetry,
  };
}

function sameReading(before: ReadingPosition, after: ReadingPosition) {
  return before === "latest" || after === "latest"
    ? before === after
    : before.length === after.length &&
        before.every((id, index) => after[index] === id);
}

// One reader owns one route and one position command. All publications belong to its current operation.
export function createTimelineReader(
  account: TimelineAccount,
  teamId: string,
  channelId: string | null,
  collapsedThreads: boolean | null,
  request?: TimelineRequest,
  rememberedAccess?: ChannelHistoryAccess,
  visit?: ChannelVisitBoundary,
) {
  const boundary = !request ? visit : undefined;
  const prefetchOnVisit = Boolean(
    boundary || request?.kind === "restore" || request?.kind === "return",
  );
  let target = request?.kind === "focus" ? request : undefined;
  let prepared = target?.prepared;
  let restored = request?.kind === "restore" ? request.position : undefined;
  const returning = request?.kind === "return" ? request : undefined;
  const eligible =
    (!target ||
      (target.rid === account.rid &&
        target.teamId === teamId &&
        target.post.channelId === channelId)) &&
    (!returning ||
      (returning.rid === account.rid &&
        returning.teamId === teamId &&
        returning.collapsedThreads === collapsedThreads &&
        returning.window?.page.posts.every(
          (post) => post.channelId === channelId,
        ) === true));
  let needsProof = !target && rememberedAccess?.revoked === true;
  const retained = eligible && !needsProof ? returning?.window : undefined;
  let returnPlace = retained?.place;
  let confirmedCutoff = Math.max(
    retained?.page.firstInaccessiblePostTime ?? 0,
    !target ? (rememberedAccess?.cutoff ?? 0) : 0,
  );
  const unavailable = new Map(rememberedAccess?.unavailablePosts);
  // Keep just the affected visible snapshot rows shielded from local reads
  // already in flight. The next committed projection replaces this snapshot.
  const removedWhileHidden = new Set<string>();
  function hides({ id, rootId }: LocalPost) {
    return (
      isPostHidden(unavailable, id, rootId) ||
      removedWhileHidden.has(id) ||
      (rootId !== null && removedWhileHidden.has(rootId))
    );
  }
  function permittedPage(page: LocalChannelWindow) {
    return restrictedPage(
      page,
      confirmedCutoff,
      unavailable.size || removedWhileHidden.size ? hides : undefined,
    );
  }
  async function preparePage(
    page: LocalChannelWindow,
    signal: AbortSignal,
    accepts: (selected: LocalChannelWindow) => boolean = (selected) =>
      selected.posts.length > 0,
  ) {
    const selected = permittedPage(page);
    const prepared = await prepareChannelWindow(account, selected, signal, () =>
      accepts(permittedPage(selected)),
    );
    if (selected === page) return prepared;
    // Access can expand while SQLite looks up a quote. Always reselect from
    // the original window and only project each newly permitted row once.
    const byId = new Map(prepared.posts.map((row) => [row.id, row]));
    for (;;) {
      signal.throwIfAborted();
      const current = permittedPage(page);
      if (!accepts(current)) return current;
      const posts = current.posts.filter((row) => !byId.has(row.id));
      if (!posts.length)
        return {
          ...current,
          posts: current.posts.map((row) => {
            const ready = byId.get(row.id);
            if (!ready) throw new TypeError("Missing selected channel post.");
            return ready;
          }),
        };
      const batch = await prepareChannelWindow(
        account,
        { ...current, posts },
        signal,
        () => accepts(permittedPage(current)),
      );
      for (const [index, row] of posts.entries()) {
        const projected = batch.posts[index];
        if (projected?.id !== row.id)
          throw new TypeError("Quote projection changed the post order.");
        byId.set(row.id, projected);
      }
    }
  }
  let state = empty(
    eligible ? "loading" : "unavailable",
    !target && !!channelId,
    eligible,
  );
  if (needsProof) state = { ...state, notice: "forbidden" };
  if (retained) {
    const page = permittedPage(retained.page);
    state = {
      ...state,
      page,
      latest: page.newer.kind === "end",
      firstInaccessiblePostTime: page.firstInaccessiblePostTime,
    };
  }
  const listeners = new Set<() => void>();
  let online: boolean | undefined;
  let visible = false;
  let prefetchFailed = false;
  let prefetchedEnd = false;
  let prefetch: Prefetch | undefined;
  let pending:
    | {
        controller: AbortController;
        request: "channel" | "unread" | "latest" | Edge;
        observations: PageObservations;
      }
    | undefined;
  let savedEndCheck: AbortController | undefined;
  let checkingSavedCounts: AbortController | undefined;
  let paged = false;
  let pane: HTMLElement | null = null;
  let resize: ResizeObserver | undefined;
  const viewport: TimelineViewport = {
    get current() {
      return pane;
    },
    set current(next) {
      resize?.disconnect();
      resize = undefined;
      pane = next;
      if (changed && next) queueMicrotask(readChanges);
    },
  };
  let projection:
    | {
        controller: AbortController;
        observations: PageObservations;
      }
    | undefined;
  let changed = false;
  let deferredBookmark = false;
  let historyRevision = 0;
  let retryChange = false;

  function startAdjacent(
    page: LocalChannelWindow,
    id: string,
    collapsed: boolean,
    direction: TimelineDirection,
    cursor: string,
  ) {
    const controller = new AbortController();
    const plan = timelineEdgePlan(id, collapsed, page, direction, cursor);
    const result = plan
      ? plan.readSaved(account, controller.signal)
      : Promise.resolve(null);
    // Keep an error for the normal edge action. Speculation has no UI.
    const ready = result.then(
      (value) => value !== null,
      () => false,
    );
    return { direction, cursor, controller, result, ready };
  }
  const adjacent = timelinePreparation<ReturnType<typeof startAdjacent>>();
  function prepareEdge(direction: TimelineDirection, cursor: string) {
    const { page } = state;
    const edge = page?.[direction];
    if (
      !page ||
      !channelId ||
      collapsedThreads === null ||
      !visible ||
      online === undefined ||
      !state.canRetry ||
      pending ||
      changed ||
      projection ||
      edge?.kind !== "more" ||
      edge.postId !== cursor ||
      state.edges[direction]
    )
      return;
    const read = adjacent.prepare(direction, cursor, () =>
      startAdjacent(page, channelId, collapsedThreads, direction, cursor),
    );
    return read.ready.then((saved) => {
      if (!saved || adjacent.current !== read) return;
      // A history commit can invalidate the result between promise delivery
      // and the scroll callback. Only this preparation permits early paging.
      return () => {
        if (adjacent.current === read)
          return requestEdge({ direction, postId: cursor, intent: "scroll" });
      };
    });
  }

  function checkSavedEnd() {
    savedEndCheck?.abort();
    const post = state.page?.posts[0];
    if (
      !post ||
      !visible ||
      online !== false ||
      !channelId ||
      collapsedThreads === null ||
      state.page?.newer.kind === "end" ||
      !state.canRetry
    )
      return;
    const scope = { channelId, collapsedThreads };
    const operation = new AbortController();
    savedEndCheck = operation;
    async function check(postId: string) {
      try {
        const [near, saved] = await Promise.all([
          account.readChannelWindow(
            {
              ...scope,
              kind: "around",
              postId,
              newer: 1,
              older: 0,
            },
            { signal: operation.signal },
          ),
          account.readChannelWindow(
            {
              ...scope,
              kind: "latest",
              limit: 1,
              includeHistorical: true,
            },
            { signal: operation.signal },
          ),
        ]);
        if (operation.signal.aborted) return;
        const savedNewerEdge =
          !!near && near.posts.length > 1 && near.posts.at(-1)?.id === postId;
        const other = saved?.posts[0]?.id;
        const savedNewer =
          savedNewerEdge ||
          Boolean(
            other &&
              other !== postId &&
              (
                await account.readChannelWindow(
                  {
                    ...scope,
                    kind: "aroundFirst",
                    candidates: [postId, other],
                    newestFirst: true,
                    newer: 0,
                    older: 0,
                  },
                  { signal: operation.signal },
                )
              )?.posts[0]?.id === other,
          );
        if (
          !operation.signal.aborted &&
          (savedNewer !== Boolean(state.savedNewer) ||
            savedNewerEdge !== Boolean(state.savedNewerEdge))
        )
          publish({ ...state, savedNewer, savedNewerEdge });
      } catch {
        // The current page remains usable if probing its saved edge fails.
      } finally {
        if (savedEndCheck === operation) savedEndCheck = undefined;
      }
    }
    void check(post.id);
  }

  function interruptPrefetch(postId?: string) {
    if (!prefetch || prefetch.controller.signal.aborted) return;
    if (prefetch.after && prefetch.after.postId === postId) {
      prefetch.shared = true;
      return prefetch.after;
    }
    prefetch.controller.abort();
  }

  function withholdPrefetchedHistory(
    status: "inaccessible" | "forbidden" | "session" | "unauthorized",
    cutoff?: number,
  ) {
    changed = false;
    projection?.controller.abort();
    checkingSavedCounts?.abort();
    pending?.controller.abort();
    pending = undefined;
    clearPage(status, cutoff);
  }

  function startPrefetch() {
    const anchor = state.page?.posts[0]?.id;
    if (
      !prefetchOnVisit ||
      !visible ||
      !online ||
      !anchor ||
      !channelId ||
      collapsedThreads === null ||
      pending ||
      checkingSavedCounts ||
      prefetch ||
      prefetchFailed ||
      prefetchedEnd ||
      needsProof ||
      !state.canRetry ||
      state.status !== "ready" ||
      state.page?.newer.kind !== "more"
    )
      return;
    const scope = { channelId, collapsedThreads };
    const operation: Prefetch = {
      controller: new AbortController(),
    };
    prefetch = operation;
    const { signal } = operation.controller;
    // Walk the same confirmed neighbors as foreground paging, with one
    // bounded SQLite read at a time and without publishing a reading window.
    async function fill(first: string) {
      let postId = first;
      let requested = false;
      try {
        while (!signal.aborted && !pending && visible) {
          const page = await account.readChannelWindow(
            {
              ...scope,
              kind: "around",
              postId,
              newer: channelPageSize,
              older: 0,
            },
            { signal },
          );
          if (signal.aborted || pending || !visible) return;
          if (!page || page.posts.at(-1)?.id !== postId) {
            prefetchFailed = true;
            return;
          }
          if (page.newer.kind === "end") {
            prefetchedEnd = true;
            return;
          }
          const newest = page.posts[0].id;
          if (newest !== postId) {
            postId = newest;
            requested = false;
            continue;
          }
          if (page.newer.kind !== "more" || requested) {
            prefetchFailed = true;
            return;
          }
          requested = true;
          const confirmedCounts = new Set<string>();
          const result = account.refreshChannelHistory(
            { ...scope, kind: "after", postId, perPage: channelPageSize },
            signal,
            (id) => confirmedCounts.add(id),
          );
          operation.after = { postId, result, confirmedCounts };
          const confirmation = await result;
          operation.after = undefined;
          if (signal.aborted) return;
          if (confirmation.kind === "inaccessible") {
            withholdPrefetchedHistory(
              "inaccessible",
              confirmation.firstInaccessiblePostTime,
            );
            return;
          }
          if (operation.shared) return;
        }
      } catch (error) {
        if (signal.aborted) return;
        prefetchFailed = true;
        const failure = workspaceFailure(error, "network");
        if (
          failure === "forbidden" ||
          failure === "session" ||
          failure === "unauthorized"
        )
          withholdPrefetchedHistory(failure);
      } finally {
        prefetch = undefined;
        startPrefetch();
      }
    }
    void fill(anchor);
  }

  function position(
    visible: HTMLElement,
    purpose: "bookmark" | "commit" = "bookmark",
  ): ReadingPosition {
    const page = state.page;
    const latest = !page || page.newer.kind === "end";
    if (
      !target &&
      !page?.posts.length &&
      (latest || confirmedCutoff || unavailable.size)
    )
      return "latest";
    return readingPosition(visible, latest, purpose);
  }

  function canShowEdge(page: LocalChannelWindow, before?: TimelinePlace) {
    if (!before) return true;
    if (!pane?.clientHeight) return false;
    const current = measureTimeline(pane);
    if (
      !before.atBottom &&
      current.atBottom &&
      state.latest &&
      page.newer.kind !== "end"
    )
      return false;
    const ids = new Set(page.posts.map((row) => row.id));
    return current.anchors.every(
      (anchor) => !anchor.published || ids.has(anchor.id),
    );
  }

  function deferBookmark() {
    deferredBookmark = true;
    changed = true;
  }

  async function readChanges(extend?: TimelineDirection) {
    if (
      !changed ||
      needsProof ||
      projection ||
      pending ||
      online === undefined ||
      !channelId ||
      collapsedThreads === null ||
      (!state.canRetry && !(state.status === "inaccessible" && !target)) ||
      !pane
    )
      return;
    if (!pane.clientHeight) {
      if (!resize) {
        resize = new ResizeObserver(() => {
          if (pane?.clientHeight) {
            resize?.disconnect();
            resize = undefined;
            void readChanges();
          }
        });
        resize.observe(pane);
      }
      return;
    }
    changed = false;
    const operation = new AbortController();
    const observations = pageObservations();
    projection = { controller: operation, observations };
    // A covered opening still restores a bookmark. Only live updates
    // should follow the end from within the wider follow distance.
    const purpose =
      returnPlace && (deferredBookmark || checkingSavedCounts)
        ? "bookmark"
        : "commit";
    const before = position(pane, purpose);
    const wasLatestEnd =
      before !== "latest" &&
      !target &&
      state.page?.newer.kind === "end" &&
      isTimelineAtEnd(pane);
    const scope = { channelId, collapsedThreads };
    try {
      let read = before;
      const entry =
        !extend &&
        read !== "latest" &&
        boundary &&
        !paged &&
        state.page?.gapsBefore?.length
          ? await account.readChannelWindow(
              {
                ...scope,
                kind: "unread",
                lastViewedAt: boundary.lastViewedAt,
                newer: channelPageSize / 2,
                older: channelPageSize / 2,
              },
              { signal: operation.signal },
            )
          : null;
      const keepsPlace =
        entry &&
        read !== "latest" &&
        read.some((id) => entry.posts.some((post) => post.id === id));
      let result = keepsPlace
        ? {
            page: await readVisitedSpan(
              account,
              scope,
              entry,
              state.page ?? undefined,
              operation.signal,
            ),
            positionLost: false,
          }
        : await readCommittedTimeline(
            account,
            scope,
            read,
            operation.signal,
            state.page ?? undefined,
            extend,
          );
      if (operation.signal.aborted || changed) return;
      if (!pane?.clientHeight) {
        changed = true;
        return;
      }
      if (
        result.positionLost &&
        wasLatestEnd &&
        isTimelineAtEnd(pane) &&
        sameReading(before, position(pane, purpose))
      ) {
        // A minimized reader keeps its visible anchors while they exist. If
        // they all disappear at the end, the same saved latest window remains usable.
        read = "latest";
        result = await readCommittedTimeline(
          account,
          scope,
          read,
          operation.signal,
          state.page ?? undefined,
        );
        if (operation.signal.aborted || changed) return;
      }
      const moved = () =>
        !pane?.clientHeight ||
        !sameReading(before, position(pane, purpose)) ||
        (read !== before && !isTimelineAtEnd(pane));
      if (moved()) {
        changed = true;
        return;
      }
      const page =
        result.page &&
        (await prepareChannelWindow(
          account,
          // A committed read replaces the hidden snapshot, including its
          // temporary removal list. Confirmed restrictions still apply.
          restrictedPage(
            result.page,
            confirmedCutoff,
            unavailable.size
              ? (row) => isPostHidden(unavailable, row.id, row.rootId)
              : undefined,
          ),
          operation.signal,
        ));
      if (operation.signal.aborted || changed) return;
      if (moved()) {
        changed = true;
        return;
      }
      deferredBookmark = false;
      removedWhileHidden.clear();
      if (result.positionLost) {
        clearPage("positionLost");
      } else {
        paged ||=
          !keepsPlace &&
          (read !== "latest" || Boolean(page?.gapsBefore?.length));
        publish(
          {
            ...state,
            page,
            status: online ? "ready" : "offline",
            notice: null,
            focus: page?.posts.some((post) => post.id === state.focus?.anchorId)
              ? state.focus
              : null,
            latest: page?.newer.kind === "end",
            firstInaccessiblePostTime: page?.firstInaccessiblePostTime ?? 0,
          },
          observations,
        );
      }
      retryChange = false;
    } catch (error) {
      if (!operation.signal.aborted && !changed) {
        const failure = workspaceFailure(error, "storage");
        if (failure === "storage") {
          retryChange = true;
          publish({ ...state, notice: failure });
        } else clearPage(failure);
      }
    } finally {
      if (projection?.controller === operation) projection = undefined;
      if (changed) void readChanges(extend);
    }
  }

  function preserveReactions(post: LocalPost, previous?: LocalPost) {
    if (
      !previous?.reactionObservation ||
      BigInt(post.reactionObservation ?? "0") >=
        BigInt(previous.reactionObservation)
    )
      return post;
    return {
      ...post,
      reactionObservation: previous.reactionObservation,
      reactions: previous.reactions,
    };
  }

  function notify() {
    for (const listener of listeners) listener();
  }

  function publish(next: Snapshot, observations = pending?.observations) {
    // A channel-only recovery replaces the channel window, even while the
    // thread pane is still reading the linked reply.
    const detached =
      state.focus?.detachedRootAt !== undefined ? state.focus : null;
    if (
      detached &&
      !next.focus &&
      [
        "positionLost",
        "loading",
        "refreshing",
        "ready",
        "offline",
        "network",
        "storage",
        "superseded",
      ].includes(next.status) &&
      next.notice !== "forbidden"
    )
      next = { ...next, focus: detached };
    // A late page may carry a new body and older reactions or discussion data.
    if (next.page && (state.page || observations) && next.page !== state.page) {
      const previous = new Map(
        state.page?.posts.map((post) => [post.id, post]),
      );
      const incoming = next.page.posts;
      const posts = incoming.map((post) => {
        const prior = previous.get(post.id);
        // Visibility is computed from the replies in this SQLite window.
        // Preserve only the versioned fields from the previous window.
        const body = applyDiscussion(post, prior);
        const current =
          body.hasSavedEventReply === post.hasSavedEventReply
            ? body
            : { ...body, hasSavedEventReply: post.hasSavedEventReply };
        const notice = observations?.discussions.get(post.id);
        const latest =
          notice &&
          notice.threadSummaryObservation !== post.threadSummaryObservation
            ? applyDiscussion(current, notice)
            : current;
        const row = preserveReactions(latest, prior);
        const reaction = observations?.reactions.get(post.id);
        return reaction ? applyReactionPublication(row, reaction) : row;
      });
      if (posts.some((post, index) => post !== incoming[index]))
        next = { ...next, page: { ...next.page, posts } };
    }
    const nextReply = next.focus?.focusedReply;
    const reply = state.focus?.focusedReply;
    if (
      next.focus &&
      nextReply &&
      nextReply !== reply &&
      nextReply.id === reply?.id
    )
      next = {
        ...next,
        focus: {
          ...next.focus,
          focusedReply: preserveReactions(nextReply, reply),
        },
      };
    const exclusions = unavailable.size || removedWhileHidden.size;
    const focus = next.focus;
    if (focus?.detachedRootAt !== undefined && focus.focusedReply) {
      const cutoff = Math.max(
        confirmedCutoff,
        next.firstInaccessiblePostTime,
        next.page?.firstInaccessiblePostTime ?? 0,
      );
      if (
        focus.detachedRootAt <= cutoff ||
        unavailable.has(focus.anchorId) ||
        removedWhileHidden.has(focus.anchorId) ||
        focus.focusedReply.createAt <= cutoff ||
        hides(focus.focusedReply)
      )
        next = { ...next, focus: null };
    }
    if (next.page && (confirmedCutoff || exclusions)) {
      const page = permittedPage(next.page);
      if (!page.posts.length && confirmedCutoff) {
        clearPage("inaccessible", confirmedCutoff);
        return;
      }
      const focus = next.focus;
      const reply = focus?.focusedReply;
      next = {
        ...next,
        page,
        firstInaccessiblePostTime: page.firstInaccessiblePostTime,
        focus:
          focus &&
          (focus.detachedRootAt !== undefined ||
            page.posts.some((row) => row.id === focus.anchorId)) &&
          (!reply || (reply.createAt > confirmedCutoff && !hides(reply)))
            ? focus
            : null,
      };
    }
    // A publication can replace a boundary even when this reader did not request it.
    const edges = { ...next.edges };
    for (const [key, read] of Object.entries(edges)) {
      if (key === "older" || key === "newer") {
        const boundary = next.page?.[key];
        if (boundary?.kind !== "more" || boundary.postId !== read?.postId)
          delete edges[key];
      } else if (!next.page?.gapsBefore?.includes(key)) delete edges[key];
    }
    const pageChanged = next.page !== state.page;
    state = {
      ...next,
      edges,
      savedNewer: !pageChanged && next.savedNewer,
      savedNewerEdge: !pageChanged && next.savedNewerEdge,
    };
    notify();
    if (pageChanged) {
      adjacent.cancel();
      checkSavedEnd();
    }
  }

  // A field commit cannot change membership, cursors or access. Keep the
  // offline edge probe and its result until a window actually replaces them.
  function applyFields(
    changes?: readonly ChannelPostChange[],
    reaction?: ReactionPublication,
  ) {
    const observations = pending?.observations ?? projection?.observations;
    if (reaction && observations)
      retainNewestReaction(observations.reactions, reaction);
    const { page, focus } = state;
    if (!page && changes && observations)
      rememberDiscussions(changes, observations.discussions);
    const updatedPage =
      page &&
      updateRetainedPage(page, changes, reaction, observations?.discussions);
    const reply = focus?.focusedReply;
    const updatedReply =
      reply && reaction ? applyReactionPublication(reply, reaction) : reply;
    if (updatedPage === page && updatedReply === reply) return;
    state = {
      ...state,
      page: updatedPage,
      focus:
        focus && updatedReply !== reply
          ? { ...focus, focusedReply: updatedReply }
          : focus,
    };
    notify();
  }

  function clearPage(status: Status, cutoff = 0) {
    returnPlace = undefined;
    publish({
      ...empty(status),
      // A denied or missing destination needs a newly resolved position. A local retry might resurrect its cached row.
      canRetry:
        status === "offline" ||
        status === "superseded" ||
        status === "storage" ||
        status === "network",
      firstInaccessiblePostTime: cutoff,
      notice: needsProof
        ? "forbidden"
        : status === "superseded" ||
            status === "offline" ||
            status === "unavailable"
          ? status
          : null,
    });
  }

  function edgeKey({ direction, postId }: Edge) {
    return state.page?.gapsBefore?.includes(postId) ? postId : direction;
  }
  function failEdge(edge: Edge, reason: HistoryPageFailure) {
    if (edge.direction === "newer") prefetchFailed = true;
    publish({
      ...state,
      edges: {
        ...state.edges,
        [edgeKey(edge)]: { postId: edge.postId, status: "error", reason },
      },
    });
  }

  async function read(edge?: Edge) {
    if (
      !state.canRetry ||
      !channelId ||
      collapsedThreads === null ||
      online === undefined
    )
      return;
    const preparedEdge = edge && adjacent.take(edge.direction, edge.postId);
    adjacent.cancel();
    const resumesPrefetch = edge?.direction === "newer" && prefetchFailed;
    const after = interruptPrefetch(
      edge?.direction === "newer" ? state.page?.posts[0]?.id : undefined,
    );
    checkingSavedCounts?.abort();
    pending?.controller.abort();
    // Paging can interrupt the SQLite projection of an unrelated live commit.
    // Reconcile it at the current anchors when the edge read settles.
    if (edge && projection) changed = true;
    retryChange = false;
    projection?.controller.abort();
    const operation = new AbortController();
    // Any new window can gain observations outside the mounted rows.
    const observations = pageObservations();
    pending = {
      controller: operation,
      request: edge ?? "channel",
      observations,
    };
    const { signal } = operation;
    const scope = { channelId, collapsedThreads };
    if (preparedEdge)
      signal.addEventListener("abort", () => preparedEdge.controller.abort(), {
        once: true,
      });
    const before =
      edge && pane?.clientHeight ? measureTimeline(pane) : undefined;
    // A scroll can reverse during SQLite, extent or quote reads. Check
    // the relevant reach immediately before dispatch and publication.
    // After a signed request the committed result only needs to preserve
    // the visible anchors. Distance limits saved delivery and new dispatch.
    let projectionSource: "saved" | "signed" = "saved";
    function leftRange(source: "local" | "remote" = "local") {
      if (
        projectionSource === "signed" ||
        edge?.intent !== "scroll" ||
        !before ||
        state.page?.gapsBefore?.includes(edge.postId)
      )
        return false;
      const reach = pane?.clientHeight
        ? timelinePageReach(pane, edge.direction)
        : undefined;
      return source === "remote" ? !reach?.remote : !reach;
    }
    // A prepared snapshot survived until the handoff. A miss starts a new
    // SQLite read after the server response, including intervening commits.
    let snapshotRevision = historyRevision;
    let readCommittedEdge: (() => Promise<EdgeResult>) | undefined;
    function canPublish(candidate: LocalChannelWindow) {
      return (
        !signal.aborted &&
        (!edge || snapshotRevision === historyRevision) &&
        !leftRange() &&
        (!edge || canShowEdge(candidate, before))
      );
    }
    function showPage(page: LocalChannelWindow) {
      const edges = { ...state.edges };
      if (edge) delete edges[edgeKey(edge)];
      paged = true;
      publish(
        {
          ...state,
          page,
          edges,
          latest: page.newer.kind === "end",
          status: "ready",
          notice: null,
          firstInaccessiblePostTime: page.firstInaccessiblePostTime,
        },
        observations,
      );
    }
    let recoverEdge: TimelineDirection | undefined;
    let savedWasShown = false;
    const revisit = {
      restrict: restrictHistory,
      canRequest: () => !leftRange("remote"),
      onProjection(
        source: "saved" | "signed",
        read: () => Promise<EdgeResult>,
      ) {
        projectionSource = source;
        readCommittedEdge = read;
        snapshotRevision = historyRevision;
      },
      async showSaved(saved: LocalChannelWindow, moved?: () => boolean) {
        const eligible = (candidate: LocalChannelWindow) => {
          if (needsProof || !canPublish(candidate)) return false;
          if (!moved?.()) return true;
          // Even if the event recount fails, revisit the current anchors.
          deferBookmark();
          return false;
        };
        if (!eligible(saved)) return false;
        const page = await preparePage(saved, signal, eligible);
        if (!eligible(page)) return false;
        // Once the saved page is visible, the count request no longer owns navigation.
        pending = undefined;
        checkingSavedCounts = operation;
        savedWasShown = true;
        showPage(page);
        return true;
      },
    };
    function reprojectVisiblePage() {
      if (!savedWasShown || !pane?.clientHeight) return false;
      // The reader can scroll or open another row during the count request.
      // Let the ordinary committed-history observer resolve its current anchors.
      changed = true;
      return true;
    }
    try {
      if (edge && state.page) {
        const page = state.page;
        const { direction, postId } = edge;
        publish({
          ...state,
          edges: {
            ...state.edges,
            [edgeKey(edge)]: { postId, status: "loading" },
          },
        });
        let result = await readTimelineEdge(
          account,
          channelId,
          collapsedThreads,
          page,
          direction,
          postId,
          online,
          signal,
          revisit,
          before?.anchors.filter((row) => row.published).map((row) => row.id),
          after,
          preparedEdge?.result,
        );
        let selected: LocalChannelWindow | null = null;
        while (result.status === "ready" || result.status === "deferred") {
          if (signal.aborted || reprojectVisiblePage()) return;
          if (resumesPrefetch && result.status === "ready")
            prefetchFailed = false;
          selected =
            result.status === "ready" && canPublish(result.page)
              ? await preparePage(result.page, signal, canPublish)
              : null;
          if (signal.aborted || reprojectVisiblePage()) return;
          if (
            !readCommittedEdge ||
            snapshotRevision === historyRevision ||
            leftRange() ||
            !canShowEdge(result.page, before)
          )
            break;
          // Preserve the requested extent across a concurrent edit. The
          // page is already durable. Only repeat its SQLite projection.
          snapshotRevision = historyRevision;
          result = await readCommittedEdge();
        }
        if (signal.aborted) return;
        if (result.status === "ready" || result.status === "deferred") {
          if (!selected || !canPublish(selected)) {
            if (
              result.page.firstInaccessiblePostTime >
              page.firstInaccessiblePostTime
            )
              restrictHistory({
                kind: "cutoff",
                time: result.page.firstInaccessiblePostTime,
              });
            // A reversal leaves the mounted window intact. Reproject only
            // if we still need the edge but would evict a visible anchor.
            if (result.page !== page && !leftRange()) changed = true;
            const edges = { ...state.edges };
            delete edges[edgeKey(edge)];
            publish({ ...state, edges });
            return;
          }
          showPage(selected);
        } else if (result.status === "inaccessible") {
          clearPage(result.status, result.firstInaccessiblePostTime);
        } else if (result.status === "missing") {
          // A background count read may outlive its paging cursor. The
          // displayed window now follows the ordinary live reading position.
          if (
            savedWasShown ||
            page.gapsBefore?.includes(postId) ||
            before?.anchors.some((row) => row.published)
          ) {
            // A deleted boundary need not be the row being read. Resolve the
            // surviving anchors with room for the already committed page.
            if (
              !savedWasShown &&
              !leftRange() &&
              !page.gapsBefore?.includes(postId)
            )
              recoverEdge = direction;
            changed = true;
            const edges = { ...state.edges };
            delete edges[edgeKey(edge)];
            publish({ ...state, edges });
          } else clearPage(target ? "unavailable" : "positionLost");
        } else {
          failEdge(edge, result.status === "offline" ? "offline" : "unknown");
        }
      } else if (target) {
        const result =
          prepared ??
          (await prepareFocusedConversation(
            account,
            target.post,
            collapsedThreads,
            signal,
            online,
            undefined,
            permittedPage,
          ));
        prepared = undefined;
        if (signal.aborted) return;
        if (result.status === "ready") {
          const { page, anchorId, focusedReply } = result;
          publish({
            page,
            edges: state.edges,
            canRetry: true,
            focus: {
              requestId: target.requestId,
              anchorId,
              ...(focusedReply && { focusedReply }),
            },
            status: "ready",
            notice: null,
            latest: page.newer.kind === "end",
            firstInaccessiblePostTime: page.firstInaccessiblePostTime,
          });
        } else {
          clearPage(
            result.status,
            result.status === "inaccessible"
              ? result.firstInaccessiblePostTime
              : 0,
          );
        }
      } else if (returnPlace || needsProof || confirmedCutoff) {
        if (needsProof && !online) {
          publish({ ...empty("offline"), notice: "forbidden" });
          return;
        }
        // A background sync can have advanced SQLite beyond the parked end.
        // Check the local page without delaying the signed refresh.
        let refresh:
          | Awaited<ReturnType<TimelineAccount["refreshChannelHistory"]>>
          | undefined;
        if (online) {
          const previewCutoff = confirmedCutoff;
          // An offline return already projected SQLite before reconnecting.
          const preview =
            returnPlace?.atBottom &&
            state.latest &&
            state.status === "loading" &&
            !needsProof
              ? new AbortController()
              : undefined;
          let previewRead: Promise<void> | undefined;
          const cancelPreview = () => preview?.abort();
          if (preview) {
            signal.addEventListener("abort", cancelPreview, { once: true });
            const active = preview.signal;
            const current = () =>
              !active.aborted &&
              snapshotRevision === historyRevision &&
              confirmedCutoff === previewCutoff &&
              Boolean(
                pane?.clientHeight &&
                  isReadingVisible(pane) &&
                  isTimelineAtEnd(pane),
              );
            previewRead = readCommittedTimeline(
              account,
              scope,
              "latest",
              active,
            )
              .then(async ({ page }) => {
                if (page?.newer.kind !== "end" || !current()) return;
                const prepared = await preparePage(page, active, current);
                if (!current()) return;
                confirmedCutoff = prepared.firstInaccessiblePostTime;
                publish(
                  {
                    ...state,
                    page: prepared,
                    firstInaccessiblePostTime: confirmedCutoff,
                  },
                  observations,
                );
              })
              .catch((error) => {
                const failure = workspaceFailure(error, "storage");
                if (active.aborted || mayKeepCache(failure)) return;
                operation.abort();
                clearPage(failure);
              });
          }
          try {
            refresh = await account.refreshChannelHistory(
              { ...scope, kind: "latest", perPage: channelPageSize },
              signal,
            );
          } catch (error) {
            // A temporary failure leaves SQLite as the freshest usable page.
            if (
              !signal.aborted &&
              mayKeepCache(workspaceFailure(error, "network"))
            )
              await previewRead;
            throw error;
          } finally {
            signal.removeEventListener("abort", cancelPreview);
            cancelPreview();
          }
        }
        if (signal.aborted) return;
        if (needsProof && refresh?.kind === "superseded") {
          clearPage("superseded", confirmedCutoff);
          return;
        }
        if (refresh?.kind === "applied" || refresh?.kind === "inaccessible") {
          needsProof = false;
          const cutoff = refresh.firstInaccessiblePostTime ?? 0;
          if (cutoff > confirmedCutoff) {
            confirmedCutoff = cutoff;
            publish(state);
            if (!state.canRetry) return;
          }
        }
        const place = returnPlace;
        // A compact thread can cover a channel scrolled away from its
        // parked end. Reproject at the real anchors once it is measurable.
        const covered = () => place?.atBottom && pane && !pane.clientHeight;
        if (covered()) return deferBookmark();
        const saved: ReadingPosition =
          !place || (place.atBottom && state.latest)
            ? "latest"
            : place.anchors
                .filter(({ published }) => published)
                .map(({ id }) => id);
        const before = place && pane?.clientHeight ? position(pane) : saved;
        const moved = () =>
          Boolean(
            covered() ||
              (place &&
                pane?.clientHeight &&
                !sameReading(before, position(pane))),
          );
        const result = await readRevisitedTimeline(
          account,
          scope,
          before,
          signal,
          online,
          {
            restrict: revisit.restrict,
            showSaved: (page) => revisit.showSaved(page, moved),
          },
        );
        if (signal.aborted || reprojectVisiblePage()) return;
        if (moved()) return deferBookmark();
        if (result.positionLost || !result.page) clearPage("positionLost");
        else {
          const page = await preparePage(result.page, signal);
          if (signal.aborted || reprojectVisiblePage()) return;
          if (moved()) return deferBookmark();
          confirmedCutoff = Math.max(
            confirmedCutoff,
            page.firstInaccessiblePostTime,
          );
          paged = before !== "latest";
          publish(
            {
              ...empty(online ? "ready" : "offline", page.newer.kind === "end"),
              page,
              edges: state.edges,
              firstInaccessiblePostTime: page.firstInaccessiblePostTime,
            },
            observations,
          );
        }
      } else if (restored) {
        const result = await readRevisitedTimeline(
          account,
          scope,
          restored,
          signal,
          online,
          revisit,
        );
        if (signal.aborted || reprojectVisiblePage()) return;
        if (result.positionLost || !result.page) clearPage("positionLost");
        else {
          const page = await preparePage(result.page, signal);
          if (signal.aborted || reprojectVisiblePage()) return;
          paged = true;
          publish({
            ...empty(online ? "ready" : "offline", page.newer.kind === "end"),
            page,
            edges: state.edges,
            firstInaccessiblePostTime: page.firstInaccessiblePostTime,
          });
        }
      } else {
        const size = { newer: channelPageSize / 2, older: channelPageSize / 2 };
        await observeWorkspaceRead({
          online,
          signal,
          read: async () => {
            const unread =
              boundary &&
              (await account.readChannelWindow(
                {
                  ...scope,
                  kind: "unread",
                  ...size,
                  lastViewedAt: boundary.lastViewedAt,
                },
                { signal },
              ));
            signal.throwIfAborted();
            const previous = state.page ?? undefined;
            if (unread)
              return preparePage(
                await readVisitedSpan(account, scope, unread, previous, signal),
                signal,
              );
            const latest = await readCommittedTimeline(
              account,
              scope,
              "latest",
              signal,
              previous,
            );
            return latest.page && preparePage(latest.page, signal);
          },
          refresh: (signal) =>
            account.refreshChannelHistory(
              boundary
                ? { ...scope, kind: "unread", ...size }
                : { ...scope, kind: "latest", perPage: channelPageSize },
              signal,
            ),
          publish: ({ value, status }, confirmation) => {
            if (confirmation?.kind === "inaccessible") {
              confirmedCutoff = Math.max(
                confirmedCutoff,
                confirmation.firstInaccessiblePostTime,
              );
            }
            publish({
              ...empty(
                status,
                boundary && value
                  ? value.newer.kind === "end"
                  : status !== "forbidden" &&
                      status !== "session" &&
                      status !== "unauthorized",
              ),
              page: value,
              edges: state.edges,
              firstInaccessiblePostTime: Math.max(
                value?.firstInaccessiblePostTime ?? 0,
                confirmedCutoff,
              ),
            });
          },
        });
      }
    } catch (error) {
      if (signal.aborted) return;
      const failure = workspaceFailure(error, "network");
      if (failure === "network" || failure === "storage") {
        // The parallel SQLite read may have confirmed a stricter cutoff.
        if (state.status === "inaccessible") return;
        if (edge) failEdge(edge, historyPageFailure(error, online));
        else if (returnPlace || savedWasShown)
          publish({ ...state, notice: failure });
        else clearPage(failure);
      } else clearPage(failure);
    } finally {
      if (checkingSavedCounts === operation) {
        // The intermediate event page was ready before the recount. If the
        // pane was covered, its deferred read still restores the bookmark.
        if (
          !edge &&
          returnPlace &&
          !signal.aborted &&
          (changed || projection || retryChange)
        )
          deferredBookmark = true;
        checkingSavedCounts = undefined;
      }
      if (pending?.controller === operation) {
        pending = undefined;
      }
      if (changed) void readChanges(recoverEdge);
      startPrefetch();
    }
  }

  function restrictHistory(access: LiveHistoryAccess) {
    if (access.kind === "cutoff") {
      if (access.rootId || access.time <= confirmedCutoff) return;
      confirmedCutoff = access.time;
    } else {
      if (!hidePost(unavailable, access)) return;
    }
    adjacent.cancel();
    publish({ ...state, firstInaccessiblePostTime: confirmedCutoff });
    changed = true;
    void readChanges();
  }
  async function requestEdge(edge: Edge) {
    const { direction, postId } = edge;
    const boundary = state.page?.[direction];
    if (
      online === undefined ||
      ((boundary?.kind !== "more" || boundary.postId !== postId) &&
        !(
          online &&
          direction === "older" &&
          state.page?.gapsBefore?.includes(postId)
        )) ||
      (pending && pending.request !== "channel")
    )
      return;
    await read(edge);
  }

  return {
    viewport,
    prepareEdge,
    watchChanges() {
      if (!channelId || !eligible || collapsedThreads === null) return;
      return account.subscribeToChannelHistory(
        channelId,
        (source, posts, _order, _dispatch, reaction, access) => {
          adjacent.cancel();
          for (const restriction of access ?? []) restrictHistory(restriction);
          if (posts)
            confirmedCutoff = confirmHistoryBodies(
              posts,
              unavailable,
              confirmedCutoff,
            );
          if (posts?.length || reaction) applyFields(posts, reaction);
          if (reaction) return;
          // A catch-up commit can touch an entering row even when none of
          // the mounted rows need reprojection. Invalidate before filtering.
          historyRevision++;
          if (source) {
            const ownRead = pending?.controller.signal === source;
            if (ownRead && pending?.request !== "latest") return;
            if (
              (ownRead || prefetch?.controller.signal === source) &&
              !posts?.some((post) =>
                state.page?.posts.some(
                  (row) =>
                    row.id === post.id ||
                    (post.kind === "remove" && row.rootId === post.id),
                ),
              )
            )
              return;
          }
          // The phone keeps the timeline mounted underneath the thread. A fresh
          // reading position needs visible geometry, but SQLite has already
          // removed these rows and they must not appear when Back reveals it.
          if (!pane?.clientHeight && state.page && posts) {
            const before = removedWhileHidden.size;
            const reply = state.focus?.focusedReply;
            for (const change of posts)
              if (
                change.kind === "remove" &&
                (state.page.posts.some(
                  (post) => post.id === change.id || post.rootId === change.id,
                ) ||
                  (state.focus?.detachedRootAt === undefined &&
                    reply?.id === change.id) ||
                  reply?.rootId === change.id)
              )
                removedWhileHidden.add(change.id);
            if (removedWhileHidden.size !== before) publish(state);
          }
          changed = true;
          void readChanges();
        },
      );
    },
    get initialUnreadId() {
      return firstChannelUnread(state.page, boundary);
    },
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setVisible(next: boolean) {
      if (visible === next) return;
      if (!next) adjacent.cancel();
      visible = next;
      checkSavedEnd();
      if (next) startPrefetch();
      // The foreground edge owns a shared page even when the thread covers it.
      else if (!prefetch?.shared) interruptPrefetch();
    },
    setOnline(next: boolean) {
      const first = online === undefined;
      if (online === next) return;
      adjacent.cancel();
      online = next;
      if (!next) {
        checkingSavedCounts?.abort();
        interruptPrefetch();
      } else prefetchFailed = false;
      checkSavedEnd();
      if (pending?.request === "latest") {
        if (!next) pending.controller.abort();
        if (state.page)
          publish({ ...state, status: next ? "ready" : "offline" });
        return;
      }
      const activeEdge = pending?.request;
      if (typeof activeEdge === "object") {
        if (!next) {
          pending?.controller.abort();
          pending = undefined;
          failEdge(activeEdge, "offline");
          if (changed) void readChanges();
        }
        return;
      }
      if (
        !first &&
        next &&
        !pending &&
        paged &&
        !returnPlace &&
        state.page &&
        state.status === "offline"
      ) {
        publish({ ...state, status: "ready" });
        startPrefetch();
        return;
      }
      if (
        first ||
        pending ||
        state.notice === "offline" ||
        state.status === "offline"
      )
        void read();
      else if (
        !next &&
        (state.status === "network" ||
          (!target && !paged && state.status === "ready"))
      )
        publish({ ...state, status: "offline" });
      else if (next) startPrefetch();
    },
    stop() {
      adjacent.cancel();
      online = undefined;
      interruptPrefetch();
      savedEndCheck?.abort();
      changed = false;
      resize?.disconnect();
      resize = undefined;
      projection?.controller.abort();
      checkingSavedCounts?.abort();
      pending?.controller.abort();
      pending = undefined;
    },
    denyAccess() {
      adjacent.cancel();
      interruptPrefetch();
      savedEndCheck?.abort();
      changed = false;
      retryChange = false;
      projection?.controller.abort();
      checkingSavedCounts?.abort();
      pending?.controller.abort();
      pending = undefined;
      clearPage("forbidden");
    },
    restrictHistory,
    retry() {
      if (typeof pending?.request === "object") return;
      if (!retryChange) return read();
      changed = true;
      return readChanges();
    },
    showLatest() {
      if (state.status !== "positionLost") return;
      target = undefined;
      restored = undefined;
      returnPlace = undefined;
      paged = false;
      publish(empty("loading", true));
      return read();
    },
    async loadLatest(request: AbortSignal): Promise<string | null> {
      if (
        !state.page ||
        !state.canRetry ||
        !channelId ||
        collapsedThreads === null ||
        online === undefined ||
        request.aborted ||
        pending?.request === "latest"
      )
        return null;
      adjacent.cancel();
      const verifyOnline = online;
      interruptPrefetch();
      checkingSavedCounts?.abort();
      pending?.controller.abort();
      projection?.controller.abort();
      const operation = new AbortController();
      const cancel = () => {
        operation.abort();
        if (pending?.controller === operation) pending = undefined;
      };
      request.addEventListener("abort", cancel, { once: true });
      pending = {
        controller: operation,
        request: "latest",
        observations: pageObservations(),
      };
      const { signal } = operation;
      const scope = { channelId, collapsedThreads };
      if (Object.keys(state.edges).length || state.status === "refreshing")
        publish({ ...state, edges: {}, status: online ? "ready" : "offline" });
      try {
        if (verifyOnline && !prefetchedEnd) {
          const result = await account.refreshChannelHistory(
            { ...scope, kind: "latest", perPage: channelPageSize },
            signal,
          );
          signal.throwIfAborted();
          if (result.kind === "inaccessible") {
            clearPage("inaccessible", result.firstInaccessiblePostTime);
            return null;
          }
          if (result.kind === "applied" && result.firstInaccessiblePostTime)
            restrictHistory({
              kind: "cutoff",
              time: result.firstInaccessiblePostTime,
            });
        }
        const stored = await account.readChannelWindow(
          {
            ...scope,
            kind: "latest",
            limit: channelPageSize,
            ...(!verifyOnline && { includeHistorical: true }),
          },
          { signal },
        );
        signal.throwIfAborted();
        if (
          !stored?.posts.length ||
          (verifyOnline && stored.newer.kind !== "end")
        )
          return null;
        const page = permittedPage(await preparePage(stored, signal));
        signal.throwIfAborted();
        if (!page.posts.length) return null;
        // The route may still have a Back destination. Release only this
        // reader's focused window so late refreshes cannot land on it again.
        target = undefined;
        restored = undefined;
        returnPlace = undefined;
        paged = true;
        prefetchedEnd ||= verifyOnline;
        // The channel leaves the permalink; its open reply still belongs to this route.
        const focus = state.focus;
        const rootAt =
          focus?.detachedRootAt ??
          state.page?.posts.find((post) => post.id === focus?.anchorId)
            ?.createAt;
        publish({
          ...state,
          status: online ? "ready" : "offline",
          page,
          focus:
            focus?.focusedReply && rootAt !== undefined
              ? { ...focus, detachedRootAt: rootAt }
              : null,
          latest: page.newer.kind === "end",
          notice: null,
          firstInaccessiblePostTime: page.firstInaccessiblePostTime,
        });
        return state.page?.posts[0]?.id ?? null;
      } catch (error) {
        if (!signal.aborted) {
          const failure = workspaceFailure(error, "network");
          if (
            failure === "forbidden" ||
            failure === "session" ||
            failure === "unauthorized"
          )
            clearPage(failure);
        }
        return null;
      } finally {
        request.removeEventListener("abort", cancel);
        if (pending?.controller === operation) pending = undefined;
        if (changed) void readChanges();
        startPrefetch();
      }
    },
    async loadUnread(candidates: readonly string[]) {
      if (
        !channelId ||
        collapsedThreads === null ||
        !state.page ||
        (pending && typeof pending.request !== "object") ||
        !candidates.length
      )
        return false;
      adjacent.cancel();
      interruptPrefetch();
      checkingSavedCounts?.abort();
      const operation = new AbortController();
      const interrupted = pending?.request;
      pending?.controller.abort();
      pending = {
        controller: operation,
        request: "unread",
        observations: pageObservations(),
      };
      projection?.controller.abort();
      if (typeof interrupted === "object") {
        const edges = { ...state.edges };
        delete edges[edgeKey(interrupted)];
        publish({ ...state, edges });
      }
      try {
        const result = await account.readChannelWindow(
          {
            kind: "aroundFirst",
            channelId,
            collapsedThreads,
            candidates,
            newer: channelPageSize / 2,
            older: channelPageSize / 2,
          },
          { signal: operation.signal },
        );
        if (operation.signal.aborted || !result) return false;
        const selected = permittedPage(result);
        const visibleCandidates = new Set(candidates);
        const hasTarget = (page: LocalChannelWindow) =>
          page.posts.some((row) => visibleCandidates.has(row.id));
        if (!hasTarget(selected)) return false;
        const page = permittedPage(
          await preparePage(result, operation.signal, hasTarget),
        );
        operation.signal.throwIfAborted();
        if (!hasTarget(page)) return false;
        target = undefined;
        restored = undefined;
        returnPlace = undefined;
        paged = true;
        publish({
          ...state,
          page,
          focus: null,
          notice: null,
          latest: page.newer.kind === "end",
          firstInaccessiblePostTime: page.firstInaccessiblePostTime,
        });
        return true;
      } catch (error) {
        if (!operation.signal.aborted) {
          const failure = workspaceFailure(error, "storage");
          if (failure === "storage") publish({ ...state, notice: failure });
          else clearPage(failure);
        }
        return false;
      } finally {
        if (pending?.controller === operation) pending = undefined;
        if (changed) void readChanges();
        startPrefetch();
      }
    },
    loadEdge(direction: TimelineDirection, postId: string, intent?: "scroll") {
      return requestEdge({ direction, postId, intent });
    },
  };
}
