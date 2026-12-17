import { ResponseError } from "../../vendor/mattermost/index.js";
import { forkAbortSignal, releaseAbortSignal } from "../device/abort-signal.ts";
import type { accountFollowedThreads } from "../mattermost/account-followed-threads.ts";
import type { createChannelHistoryChanges } from "../mattermost/channel-history-changes.ts";
import {
  type ChannelPostChange,
  mergePostObservation,
} from "../mattermost/channel-post-records.ts";
import {
  applyReactionPublication,
  type ReactionPublication,
} from "../mattermost/live-post-reactions.ts";
import type {
  LiveHistoryAccess,
  LocalPost,
} from "../mattermost/local-history.ts";
import type { RemovedThreadRoot } from "./thread-reply-window.ts";
import { mayKeepCache, workspaceFailure } from "./workspace-data.ts";

type ReadPreview = { id: string; through: number; verifiedEnd?: true };

export function hasThreadReadPreview(
  previews: readonly ReadPreview[],
  rootId: string,
  lastReplyAt: number,
) {
  return previews.some(
    (preview) =>
      preview.id === rootId &&
      (lastReplyAt > 0
        ? preview.through >= lastReplyAt
        : preview.verifiedEnd === true),
  );
}

type Account = ReturnType<typeof accountFollowedThreads>;
type PageRead = Account["readFollowedThreads"];
type Reader = Pick<Account, "readFollowedThreadTotals"> & {
  publishFollowedThreads(
    query: Parameters<PageRead>[0],
    signal: AbortSignal,
    publish: (rows: Awaited<ReturnType<PageRead>>["items"]) => void,
  ): ReturnType<PageRead>;
};
type Row = Awaited<ReturnType<PageRead>>["items"][number] & {
  removedRoot?: RemovedThreadRoot;
  limitedChannel?: string;
};
type Read = Awaited<ReturnType<Account["markFollowedThreadRead"]>>;
type Totals = Awaited<ReturnType<Reader["readFollowedThreadTotals"]>>;
type ThreadInboxTab = "followed" | "unread";
export type ThreadInboxPlace = {
  tab: ThreadInboxTab;
  id: string;
  index: number;
  restoreRowLimit: number;
  position: { top: number; id?: string; offset: number };
};
export type ThreadOpeningMark = Pick<
  Read,
  "unreadReplies" | "lastViewedAt" | "lastReplyAt"
>;

export function hasNewThreadUnread(
  place: ThreadReadingPlace | undefined,
  next: ThreadOpeningMark | undefined,
) {
  if (!place || !next?.unreadReplies) return false;
  const previous = place.markAtLeave;
  const tail = Math.max(previous?.lastReplyAt ?? 0, place.latestReplyAt ?? 0);
  if (tail && next.lastReplyAt !== undefined && next.lastReplyAt > tail)
    return true;
  return (
    !!previous &&
    (previous.unreadReplies === 0 ||
      next.lastViewedAt < previous.lastViewedAt ||
      (next.lastViewedAt === previous.lastViewedAt &&
        next.unreadReplies > previous.unreadReplies))
  );
}

export type ThreadReadingPlace = {
  markAtLeave?: ThreadOpeningMark;
  latestReplyAt?: number;
  pendingUnread?: boolean;
  top: number;
  id?: string;
  offset?: number;
  atEnd: boolean;
  previousId?: string;
  nextId?: string;
  composerHeight?: number;
  focus?: { kind: "reply"; id: string } | { kind: "feed" | "editor" };
};
export type ThreadVisitPlace = {
  channelId: string;
  rootId: string;
  rootCreatedAt: number;
  place: ThreadReadingPlace;
};
type Key = ThreadInboxTab | "totals";
type Status =
  | "idle"
  | "loading"
  | "ready"
  | ReturnType<typeof workspaceFailure>;
type Page = {
  status: Status;
  rows: Row[] | null;
  nextBefore: string | null;
  refreshing?: boolean;
  earlierThan?: number;
};
type Counts = { status: Status; value: Totals | null; serverError?: boolean };

const tabs = ["followed", "unread"] as const;
const blank = (status: Status = "idle"): Page => ({
  status,
  rows: null,
  nextBefore: null,
});

type Root = NonNullable<Row["post"]>;

function sameRead(a: Read, b: Read) {
  return (
    a.lastViewedAt === b.lastViewedAt &&
    a.unreadReplies === b.unreadReplies &&
    a.unreadMentions === b.unreadMentions
  );
}

function withMembership(row: Row, mark: Read | undefined): Row {
  if (
    !mark ||
    mark === row ||
    (sameRead(row, mark) &&
      (mark.lastReplyAt === undefined || row.lastReplyAt === mark.lastReplyAt))
  )
    return row;
  return {
    ...row,
    lastReplyAt: mark.lastReplyAt ?? row.lastReplyAt,
    lastViewedAt: mark.lastViewedAt,
    unreadReplies: mark.unreadReplies,
    unreadMentions: mark.unreadMentions,
  };
}

function withKnownFileNames(post: Root, prior?: Root | null): Root {
  const files = post.attachments;
  if (
    !files?.fileIds?.length ||
    !prior?.attachments?.files?.length ||
    prior.channelId !== post.channelId
  )
    return post;
  const observed = new Set(files.files?.map(({ id }) => id));
  const known = new Map(
    prior.attachments.files.map((file) => [file.id, file.name]),
  );
  const extra = files.fileIds.flatMap((id) => {
    const name = known.get(id);
    return !observed.has(id) && name ? [{ id, name }] : [];
  });
  return extra.length
    ? {
        ...post,
        attachments: { ...files, files: [...(files.files ?? []), ...extra] },
      }
    : post;
}

function updatedPost(
  prior: LocalPost,
  change: ChannelPostChange | undefined,
  allowEqualReactions: boolean,
) {
  if (
    change?.kind !== "save" ||
    change.rootId !== prior.rootId ||
    change.updateAt < prior.updateAt
  )
    return prior;
  if (change.updateAt === prior.updateAt) {
    const { reactions } = change;
    return allowEqualReactions &&
      prior.reactionObservation === undefined &&
      reactions !== undefined &&
      reactions !== prior.reactions
      ? { ...prior, reactions }
      : prior;
  }
  const { kind: _kind, ...post } = change;
  const next = mergePostObservation(prior, post, "keep");
  return prior.reactionObservation === undefined
    ? next
    : {
        ...next,
        reactions: prior.reactions,
        reactionObservation: prior.reactionObservation,
      };
}

export function openThreadInbox(
  account: Reader,
  teamId: string,
  subscribeToHistory?: ReturnType<
    typeof createChannelHistoryChanges
  >["subscribe"],
) {
  let tab: ThreadInboxTab = "followed";
  let closed = false;
  let departures = 0;
  let visibility: "hidden" | "paused" | "visible" = "hidden";
  let selectedId: string | null = null;
  let retainedRead: { id: string; mark?: Read } | null = null;
  let previewReads: readonly ReadPreview[] = [];
  // Absolute team counts also include threads outside the loaded list.
  const pendingCoverage = new Set<{ id: string; through: number }>();
  const confirmedCoverage = new Map<string, number>();
  let totalsNeedRecheck = false;
  const observedDuringPreview = new Map<string, Read>();
  let previewUnread: ReadonlySet<string> = new Set();
  let counts: Counts = { status: "idle", value: null };
  const pages = { followed: blank(), unread: blank() };
  const positions: Partial<
    Record<ThreadInboxTab, ThreadInboxPlace["position"]>
  > = {};
  const refreshNeeded = new Set<ThreadInboxTab>();
  // A failed replacement can leave an older page on screen. Retry the request
  // that failed, independently of the visible page's next cursor.
  const pageRequests: Partial<
    Record<ThreadInboxTab, { before?: string; refreshing: boolean }>
  > = {};
  const requestedEarlier = new Map<
    ThreadInboxTab,
    {
      beforeTime: number;
      visibleIds: Set<string>;
    }
  >();
  const cursors = {
    followed: new Map<string, number>(),
    unread: new Map<string, number>(),
  };
  let pageReadOrder = 0;
  let totalsOrder = 0;
  const memberships = new Map<
    string,
    { order: number; mark: Read; initiallyUnread: boolean }
  >();

  function observeMembership(mark: Read, order: number) {
    const prior = memberships.get(mark.id);
    if (closed) return;
    if (prior && order < prior.order) return prior.mark;
    const covered = confirmedCoverage.get(mark.id);
    if (
      covered !== undefined &&
      mark.unreadReplies > 0 &&
      (mark.lastViewedAt < covered || (mark.lastReplyAt ?? 0) > covered)
    )
      confirmedCoverage.delete(mark.id);
    memberships.set(mark.id, {
      order,
      mark,
      initiallyUnread:
        prior && prior.order > totalsOrder
          ? prior.initiallyUnread
          : mark.unreadReplies > 0,
    });
    return mark;
  }
  function currentMembership(id: string) {
    const saved = memberships.get(id);
    return saved && saved.order >= totalsOrder ? saved.mark : undefined;
  }
  const deniedRoots = new Set<string>();
  const removedRoots = new Map<
    string,
    {
      row: Row;
      positions: Partial<Record<ThreadInboxTab, number>>;
    } | null
  >();
  const roots = new Map<
    string,
    { order: number; post: Row["post"]; limitedChannel?: string }
  >();
  const places = new Map<string, ThreadVisitPlace>();
  // A reaction list survives partial post updates and carries its read order with it.
  const reactionReadTimes = new WeakMap<
    NonNullable<LocalPost["reactions"]>,
    number
  >();
  const historySubscriptions = new Map<string, () => void>();
  const pending = new Map<
    Key,
    {
      request: Promise<void>;
      signal: AbortSignal;
      background: boolean;
      cancel: () => void;
    }
  >();
  const listeners = new Set<() => void>();
  const noUnreads = () =>
    counts.value?.totalUnreadThreads === 0 &&
    projectedTotals().value?.totalUnreadThreads === 0;
  function projectedTotals(): Counts {
    if (!counts.value) return counts;
    const boundaries = new Map(confirmedCoverage);
    for (const { id, through } of pendingCoverage)
      boundaries.set(id, Math.max(through, boundaries.get(id) ?? -1));
    let read = 0;
    for (const [id, covered] of boundaries) {
      const membership = memberships.get(id);
      const signed = currentMembership(id);
      const newer =
        (signed &&
          signed.unreadReplies > 0 &&
          (signed.lastReplyAt ?? 0) > covered) ||
        tabs.some((filter) =>
          pages[filter].rows?.some(
            (row) =>
              row.id === id &&
              row.unreadReplies > 0 &&
              row.lastReplyAt > covered,
          ),
        );
      if (
        !newer &&
        (!membership ||
          membership.order <= totalsOrder ||
          membership.initiallyUnread)
      )
        read++;
    }
    let visibleUnread = 0;
    let gainedUnread = 0;
    // A team total may already include our write. Distinct signed unread
    // memberships still contribute even when the previous baseline was zero.
    for (const [id, { order, mark, initiallyUnread }] of memberships) {
      if (order <= totalsOrder || mark.unreadReplies === 0) continue;
      const covered = boundaries.get(id);
      if (covered === undefined || (mark.lastReplyAt ?? 0) > covered) {
        visibleUnread++;
        if (!initiallyUnread) gainedUnread++;
      }
    }
    if (!boundaries.size && !gainedUnread) return counts;
    return {
      ...counts,
      value: {
        ...counts.value,
        totalUnreadThreads: Math.max(
          visibleUnread,
          counts.value.totalUnreadThreads + gainedUnread - read,
        ),
      },
    };
  }
  const emptyUnread = (filter: ThreadInboxTab) =>
    filter === "unread" && pages.unread.status === "idle" && noUnreads();
  const snapshot = () => ({
    tab,
    awaitingEarlier: requestedEarlier.has(tab),
    previewUnread,
    previewReads,
    page: emptyUnread(tab)
      ? {
          rows: withObservedRoots(pages.unread.rows ?? [], "unread"),
          nextBefore: null,
          status: "ready" as const,
        }
      : pages[tab],
    totals: projectedTotals(),
    closed,
  });
  let current = snapshot();

  function publish() {
    current = snapshot();
    for (const listener of listeners) listener();
  }
  function reset(status: Status) {
    for (const filter of tabs) {
      pages[filter] = blank(status);
      cursors[filter].clear();
      delete pageRequests[filter];
      delete positions[filter];
    }
    counts = { status, value: null };
    pendingCoverage.clear();
    confirmedCoverage.clear();
    memberships.clear();
    totalsNeedRecheck = false;
    refreshNeeded.clear();
    requestedEarlier.clear();
    retainedRead = null;
    observedDuringPreview.clear();
    roots.clear();
    deniedRoots.clear();
    removedRoots.clear();
    places.clear();
    syncHistorySubscriptions();
  }
  function withObservedRoots(rows: Row[], filter: ThreadInboxTab) {
    let current = rows;
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index];
      if (removedRoots.has(row.id)) {
        const removed = removedRoots.get(row.id)?.row;
        if (row === removed || (!removed && !row.post && !row.removedRoot))
          continue;
        if (current === rows) current = rows.slice();
        current[index] = removed ?? {
          ...row,
          post: null,
          removedRoot: undefined,
        };
        continue;
      }
      const root = roots.get(row.id);
      const retained =
        filter === "unread" && retainedRead?.id === row.id
          ? retainedRead.mark
          : undefined;
      const signed = withMembership(
        row,
        memberships.get(row.id)?.mark ?? retained,
      );
      const next =
        root && root.post !== signed.post
          ? { ...signed, post: root.post }
          : signed;
      if (next === row) continue;
      if (current === rows) current = rows.slice();
      current[index] = next;
    }
    const missing = [...removedRoots.values()].flatMap((removed) => {
      const index = removed?.positions[filter];
      return removed &&
        index !== undefined &&
        !current.some(({ id }) => id === removed.row.id)
        ? [{ index, row: removed.row }]
        : [];
    });
    // Insert in list order so a later placeholder keeps its original index.
    for (const { index, row } of missing.sort((a, b) => a.index - b.index)) {
      if (current === rows) current = rows.slice();
      current.splice(index, 0, row);
    }
    return current;
  }
  function observeRoot(id: string, post: Row["post"], order: number) {
    const prior = roots.get(id);
    if (deniedRoots.has(id) || removedRoots.has(id) || prior?.limitedChannel)
      return;
    if (prior && order < prior.order) {
      // Later visibility wins; two visible roots can also be ordered by their server revisions.
      if (!post || !prior.post || post.updateAt <= prior.post.updateAt) return;
      order = prior.order;
    }
    if (post && prior?.post) {
      if (post.updateAt < prior.post.updateAt) post = prior.post;
      else {
        post = withKnownFileNames(post, prior.post);
        if (
          post.channelId === prior.post.channelId &&
          post.reactions === undefined &&
          prior.post.reactions !== undefined
        )
          post = { ...post, reactions: prior.post.reactions };
      }
    }
    if (!post) discardRootWindow(id);
    roots.set(id, { order, post });
  }
  function acceptPreview(row: Row, order: number, refreshing: boolean) {
    if (refreshing && row.post && (roots.get(row.id)?.order ?? 0) < order)
      deniedRoots.delete(row.id);
    if (
      row.limitedChannel &&
      !deniedRoots.has(row.id) &&
      !removedRoots.has(row.id) &&
      (roots.get(row.id)?.order ?? 0) <= order
    ) {
      roots.set(row.id, {
        order,
        post: null,
        limitedChannel: row.limitedChannel,
      });
      discardRootWindow(row.id);
    } else observeRoot(row.id, row.post, order);
  }
  function discardRootWindow(id: string) {
    places.delete(id);
  }
  function denyRoot(id: string) {
    if (closed || deniedRoots.has(id)) return false;
    deniedRoots.add(id);
    if (selectedId === id) clearRetainedRead();
    if (removedRoots.has(id)) removedRoots.set(id, null);
    discardRootWindow(id);
    roots.set(id, { order: ++pageReadOrder, post: null });
    return true;
  }
  function revokeRoot(id: string) {
    if (!denyRoot(id)) return;
    updatePageRoots();
    publish();
  }
  function removeRoot(root: RemovedThreadRoot) {
    if (closed || deniedRoots.has(root.id) || removedRoots.has(root.id)) return;
    const positions: Partial<Record<ThreadInboxTab, number>> = {};
    for (const filter of tabs) {
      const index =
        pages[filter].rows?.findIndex(({ id }) => id === root.id) ?? -1;
      if (index >= 0) positions[filter] = index;
    }
    const row: Row = {
      id: root.id,
      post: null,
      removedRoot: root,
      participantIds: [],
      replyCount: 0,
      lastReplyAt: 0,
      lastViewedAt: 0,
      unreadReplies: 0,
      unreadMentions: 0,
      isUrgent: false,
    };
    removedRoots.set(root.id, { row, positions });
    roots.delete(root.id);
    discardRootWindow(root.id);
    updatePageRoots();
    publish();
  }
  function syncHistorySubscriptions() {
    if (!subscribeToHistory) return;
    const channels = new Set<string>();
    for (const root of roots.values()) {
      const channel = root.post?.channelId ?? root.limitedChannel;
      if (channel) channels.add(channel);
    }
    for (const [channelId, unsubscribe] of historySubscriptions) {
      if (channels.has(channelId)) continue;
      unsubscribe();
      historySubscriptions.delete(channelId);
    }
    for (const channelId of channels) {
      if (historySubscriptions.has(channelId)) continue;
      historySubscriptions.set(
        channelId,
        subscribeToHistory(
          channelId,
          (_source, changes, _order, signedReadStartedAt, reaction, access) => {
            if (changes?.length || access?.length || reaction)
              observePreviews(
                channelId,
                changes ?? [],
                signedReadStartedAt,
                access,
                reaction,
              );
          },
          {
            *current() {
              for (const { post } of roots.values())
                if (post?.channelId === channelId) yield post;
            },
            apply({ bodies, threadId }) {
              let changed = false;
              for (const [id, post] of Object.entries(bodies)) {
                if (threadId && threadId !== id) continue;
                const current = roots.get(id);
                if (current?.post?.channelId !== channelId) continue;
                if (post) {
                  roots.set(id, {
                    order: ++pageReadOrder,
                    post: withKnownFileNames(post, current.post),
                  });
                } else {
                  roots.set(id, {
                    order: ++pageReadOrder,
                    post: null,
                    limitedChannel: channelId,
                  });
                  discardRootWindow(id);
                }
                changed = true;
              }
              if (changed) {
                updatePageRoots();
                publish();
              }
            },
          },
        ),
      );
    }
  }
  function observePreviews(
    channelId: string,
    changes: readonly ChannelPostChange[],
    signedReadStartedAt?: number,
    access: readonly LiveHistoryAccess[] = [],
    reaction?: ReactionPublication,
  ) {
    function update(prior: LocalPost, change: ChannelPostChange | undefined) {
      if (reaction) return applyReactionPublication(prior, reaction);
      const priorRead =
        prior.reactions && reactionReadTimes.get(prior.reactions);
      const allowEqualReactions =
        priorRead === undefined ||
        (signedReadStartedAt !== undefined && signedReadStartedAt > priorRead);
      const next = updatedPost(prior, change, allowEqualReactions);
      if (
        change?.kind === "save" &&
        next !== prior &&
        signedReadStartedAt !== undefined &&
        next.reactions !== undefined &&
        next.reactions === change.reactions
      )
        reactionReadTimes.set(next.reactions, signedReadStartedAt);
      return next;
    }
    const byId = new Map(
      changes
        .filter((change) => change.channelId === channelId)
        .map((change) => [change.id, change]),
    );
    let previewsChanged = false;
    for (const rule of access) {
      if (rule.kind === "unavailable") {
        const root = roots.get(rule.postId);
        if ((root?.post?.channelId ?? root?.limitedChannel) === channelId)
          previewsChanged = denyRoot(rule.postId) || previewsChanged;
        continue;
      }
      for (const [id, root] of roots) {
        const post = root.post;
        if (
          post?.channelId !== channelId ||
          (rule.kind === "cutoff"
            ? (rule.rootId !== undefined && rule.rootId !== id) ||
              post.createAt > rule.time
            : post.id !== rule.postId)
        )
          continue;
        roots.set(id, {
          order: ++pageReadOrder,
          post: null,
          limitedChannel: channelId,
        });
        discardRootWindow(id);
        previewsChanged = true;
      }
    }
    for (const change of byId.values()) {
      if (roots.get(change.id)?.limitedChannel !== channelId) continue;
      if (change.kind === "remove") {
        previewsChanged = denyRoot(change.id) || previewsChanged;
      } else if (!change.cachedProjection && change.rootId === null) {
        roots.set(change.id, { order: ++pageReadOrder, post: change });
        previewsChanged = true;
      }
    }
    for (const [id, entry] of roots) {
      const root = entry.post;
      if (root?.channelId !== channelId) continue;
      const change = byId.get(id);
      if (change?.kind === "remove") {
        previewsChanged = denyRoot(id) || previewsChanged;
      } else {
        const next = update(root, change);
        if (next !== root) {
          observeRoot(id, next, ++pageReadOrder);
          previewsChanged = true;
        }
      }
    }
    for (const [id, visit] of places) {
      if (visit.channelId !== channelId) continue;
      if (
        byId.get(id)?.kind === "remove" ||
        access.some((rule) =>
          rule.kind === "cutoff"
            ? (!rule.rootId || rule.rootId === id) &&
              visit.rootCreatedAt <= rule.time
            : rule.postId === id,
        )
      )
        places.delete(id);
    }
    if (previewsChanged) {
      updatePageRoots();
      syncHistorySubscriptions();
      publish();
    }
  }
  function updatePageRoots() {
    for (const key of tabs) {
      const page = pages[key];
      if (!page.rows) continue;
      const rows = withObservedRoots(page.rows, key);
      if (rows !== page.rows) pages[key] = { ...page, rows };
    }
  }
  function pruneRoots() {
    // Either tab may still return a root whose newer observation must win.
    if (tabs.some((filter) => pending.has(filter))) return;
    const referenced = new Set<string>();
    if (selectedId) referenced.add(selectedId);
    for (const filter of tabs)
      for (const { id } of pages[filter].rows ?? []) referenced.add(id);
    for (const id of memberships.keys())
      if (!referenced.has(id)) memberships.delete(id);
    for (const id of roots.keys()) {
      if (referenced.has(id)) continue;
      roots.delete(id);
      deniedRoots.delete(id);
    }
    syncHistorySubscriptions();
  }
  function cancelReads() {
    for (const task of pending.values()) task.cancel();
    pending.clear();
  }
  function run(
    key: Key,
    read: (signal: AbortSignal) => Promise<(() => void) | undefined>,
    refreshing = false,
  ) {
    if (closed) return Promise.resolve();
    const existing = pending.get(key);
    if (existing) return existing.request;
    const controller = new AbortController();
    const { signal } = controller;
    const request = Promise.resolve().then(async () => {
      if (signal.aborted) return;
      try {
        const commit = await read(signal);
        if (!signal.aborted) commit?.();
      } catch (error) {
        if (signal.aborted) return;
        const status = workspaceFailure(error, "network");
        if (!mayKeepCache(status)) {
          cancelReads();
          reset(status);
          publish();
          return;
        }
        if (key === "totals")
          counts = {
            value: counts.value,
            status,
            ...(error instanceof ResponseError && { serverError: true }),
          };
        else {
          pages[key] = { ...pages[key], status };
          if (visibility !== "visible") refreshNeeded.add(key);
        }
      }
      if (!signal.aborted) {
        pending.delete(key);
        if (key !== "totals") pruneRoots();
        publish();
        if (
          key === "totals" &&
          visibility === "visible" &&
          tab === "unread" &&
          !refreshNeeded.has(tab) &&
          pages.unread.status === "idle" &&
          counts.status === "ready" &&
          counts.value?.totalUnreadThreads
        )
          void fetchPage("unread");
      }
    });
    const previous = key === "totals" ? undefined : pages[key];
    pending.set(key, {
      request,
      signal,
      background: visibility !== "visible",
      cancel() {
        controller.abort();
        if (key === "totals") counts = { ...counts, status: "idle" };
        else if (previous) {
          if (refreshing) refreshNeeded.add(key);
          pages[key] = {
            ...pages[key],
            status: previous.status,
            refreshing: previous.refreshing,
          };
        }
      },
    });
    if (key === "totals") counts = { ...counts, status: "loading" };
    else
      pages[key] = {
        ...pages[key],
        status: "loading",
        refreshing: refreshing || undefined,
      };
    publish();
    return request;
  }
  function refreshTotals() {
    return run("totals", async (signal) => {
      const value = await account.readFollowedThreadTotals(teamId, signal);
      if (signal.aborted) return;
      return () => {
        // An absolute total fetched during a write may already include that read.
        // Reconcile it after the pending receipts settle.
        if (pendingCoverage.size) {
          totalsNeedRecheck = true;
          counts = { ...counts, status: counts.value ? "ready" : "loading" };
          return;
        }
        totalsNeedRecheck = false;
        const gainedUnread =
          counts.value?.totalUnreadThreads === 0 &&
          value.totalUnreadThreads > 0;
        confirmedCoverage.clear();
        totalsOrder = ++pageReadOrder;
        counts = { status: "ready", value };
        const unread = pages.unread;
        if (
          gainedUnread &&
          unread.status === "ready" &&
          unread.rows?.every((row) => row.id === retainedRead?.id) &&
          unread.nextBefore === null
        ) {
          pages.unread = { ...unread, status: "idle" };
          cursors.unread.clear();
        }
      };
    });
  }
  function fetchPage(
    filter: ThreadInboxTab,
    before?: string,
    refreshing = false,
    transferFocus = false,
  ) {
    if (closed) return Promise.resolve();
    if (
      filter === "unread" &&
      !before &&
      !refreshing &&
      !requestedEarlier.has(filter) &&
      pages.unread.status === "idle" &&
      !pages.unread.rows?.length &&
      !pages.unread.nextBefore &&
      noUnreads()
    )
      return Promise.resolve();
    if (transferFocus && before && !requestedEarlier.has(filter)) {
      const beforeTime = cursors[filter].get(before);
      if (beforeTime === undefined)
        throw Error("Unknown Mattermost thread list cursor.");
      requestedEarlier.set(filter, {
        beforeTime,
        visibleIds: new Set(
          pages[filter].rows
            ?.filter((row) => row.post || row.removedRoot)
            .map((row) => row.id),
        ),
      });
    }
    return run(
      filter,
      async (signal) => {
        pageRequests[filter] = { before, refreshing };
        // Revalidate the entire loaded portion before replacing the visible list.
        const earlier = before ? undefined : requestedEarlier.get(filter);
        const depth = !before
          ? Math.max(
              1,
              cursors[filter].size + Number(!pages[filter].nextBefore),
            ) + Number(Boolean(earlier))
          : 1;
        const nextCursors = before
          ? new Map(cursors[filter])
          : new Map<string, number>();
        const observed = new Map<string, Row>();
        // Mattermost applies Before to LastReplyAt before limiting the page.
        // A remote read can move an older unread row into a refreshed page.
        const earlierThan = earlier?.beforeTime;
        let reachedEarlier = !earlier;
        let nextBefore = before;
        for (
          let index = 0;
          index < depth ||
          (!reachedEarlier && visibility === "visible" && tab === filter);
          index++
        ) {
          const order = ++pageReadOrder;
          const page = await account.publishFollowedThreads(
            { teamId, unread: filter === "unread", before: nextBefore },
            signal,
            (rows) => {
              if (signal.aborted) return;
              // Subscribe before the account FIFO releases the checked preview page.
              for (const row of rows) {
                observed.set(row.id, row);
                observeMembership(row, order);
                acceptPreview(row, order, refreshing);
              }
              syncHistorySubscriptions();
            },
          );
          if (signal.aborted) return;
          if (!reachedEarlier && earlier)
            reachedEarlier = withObservedRoots(page.items, filter).some(
              (row) =>
                (row.post || row.removedRoot) &&
                row.lastReplyAt < earlier.beforeTime &&
                !earlier.visibleIds.has(row.id),
            );
          nextBefore = page.nextBefore ?? undefined;
          if (!nextBefore) break;
          if (nextCursors.has(nextBefore))
            throw Error("Repeated Mattermost thread list cursor.");
          const boundary = page.items.at(-1);
          if (!boundary)
            throw Error("Missing Mattermost thread list boundary.");
          nextCursors.set(nextBefore, boundary.lastReplyAt);
        }
        // A ready page must be able to start its next read immediately, even
        // when totals publish while this request is settling.
        return () => {
          const previous = pages[filter].rows ?? [];
          const ids = new Set(previous.map((row) => row.id));
          // A point read can settle between receiving the page and publishing
          // its rows. Pagination above always uses the original server page.
          const items = Array.from(observed.values(), (row) =>
            withMembership(row, memberships.get(row.id)?.mark),
          );
          for (const row of items)
            if (previewReads.some(({ id }) => id === row.id))
              observedDuringPreview.set(row.id, row);
          const rows = before
            ? previous.concat(items.filter((row) => !ids.has(row.id)))
            : items;
          if (!before && filter === "unread" && selectedId) {
            const id = selectedId;
            if (rows.some((row) => row.id === id)) retainedRead = null;
            else if (
              !deniedRoots.has(id) &&
              !removedRoots.has(id) &&
              (retainedRead?.id === id ||
                previewReads.some((preview) => preview.id === id))
            ) {
              const index = previous.findIndex((row) => row.id === id);
              if (index >= 0) {
                const selected = previous[index];
                rows.splice(
                  index,
                  0,
                  retainedRead?.mark
                    ? withMembership(selected, retainedRead.mark)
                    : selected,
                );
                retainedRead ??= { id };
              }
            }
          }
          requestedEarlier.delete(filter);
          cursors[filter] = nextCursors;
          pages[filter] = {
            status: "ready",
            rows,
            nextBefore: nextBefore ?? null,
            ...(earlierThan !== undefined && { earlierThan }),
          };
          updatePageRoots();
        };
      },
      refreshing,
    );
  }
  function show(filter: ThreadInboxTab, revisit = false) {
    if (closed) return Promise.resolve();
    visibility = "visible";
    if (tab !== filter) {
      tab = filter;
      publish();
    }
    // A background reconciliation reads totals first. Joining it early must
    // not start a page whose membership those totals will immediately expire.
    const totals = pending.get("totals");
    if (totals?.background) {
      refreshNeeded.add(filter);
      return totals.request.then(() => {
        if (!closed && !totals.signal.aborted && tab === filter)
          return loadTab(filter);
      });
    }
    // A newer total would invalidate the membership of a warm page.
    if (
      revisit &&
      !totals &&
      !pending.has(filter) &&
      (counts.status !== "ready" ||
        refreshNeeded.has(filter) ||
        (pages[filter].status !== "ready" && !emptyUnread(filter)))
    ) {
      refreshNeeded.add(filter);
      return reconcilePages(true);
    }
    return loadTab(filter);
  }
  function loadTab(filter: ThreadInboxTab, refreshPreviews = true) {
    const page = pages[filter];
    const rows =
      pending.get(filter)?.request ??
      (refreshNeeded.delete(filter)
        ? fetchPage(
            filter,
            undefined,
            refreshPreviews && page.rows !== null && page.status !== "idle",
          )
        : page.status === "idle" || requestedEarlier.has(filter)
          ? fetchPage(filter)
          : undefined);
    const totals =
      pending.get("totals")?.request ??
      (counts.status === "idle" ? refreshTotals() : undefined);
    return Promise.all([rows, totals]).then(() => {});
  }
  function clearRetainedRead() {
    if (!retainedRead) return;
    if (pages.unread.rows)
      pages.unread = {
        ...pages.unread,
        rows: pages.unread.rows.filter((row) => row.id !== retainedRead?.id),
      };
    retainedRead = null;
  }
  function afterConfirmation(
    change: (row: Row, filter: ThreadInboxTab) => Row | null,
  ) {
    if (closed) return Promise.resolve();
    // A hidden receipt replaces the count and the last tab together, even
    // when an empty Unread tab was supplied by a signed zero alone.
    let refill = visibility !== "visible";
    // A read cannot add a row to an already empty Followed list.
    if (
      refill &&
      (tab === "unread" || pages[tab].rows?.length !== 0 || pending.has(tab))
    )
      refreshNeeded.add(tab);
    cancelReads();
    for (const filter of tabs) {
      const page = pages[filter];
      if (!page.rows) continue;
      const rows = page.rows.flatMap((row) => change(row, filter) ?? []);
      if (
        rows.length !== page.rows.length &&
        (visibility !== "visible" || page.nextBefore)
      ) {
        refreshNeeded.add(filter);
        refill ||= filter === tab;
      }
      // A receipt can change list membership, but cannot restore denied roots.
      pages[filter] = refreshNeeded.has(filter)
        ? { ...page, rows, status: "idle" }
        : { ...page, rows };
    }
    counts = { ...counts, status: "idle" };
    pruneRoots();
    publish();
    if (
      refill ||
      (tab === "unread" && retainedRead?.mark && refreshNeeded.has(tab))
    )
      return reconcilePages(true);
    return refreshNeeded.has(tab) ? refreshReadState() : reconcilePages(false);
  }
  function confirmRead(
    mark: Read,
    verifiedThrough?: number,
    owner?: ReadPreview | null,
    atDispatch?: Read,
  ) {
    const lastReply = Math.max(
      ...tabs.map(
        (filter) =>
          pages[filter].rows?.find((row) => row.id === mark.id)?.lastReplyAt ??
          0,
      ),
    );
    const fullyRead =
      mark.unreadReplies === 0 && mark.lastViewedAt >= lastReply;
    const concurrent = observedDuringPreview.get(mark.id);
    const signed = memberships.get(mark.id)?.mark;
    const bothRead =
      fullyRead &&
      concurrent?.unreadReplies === 0 &&
      concurrent.lastViewedAt >=
        Math.max(lastReply, concurrent.lastReplyAt ?? 0);
    // A remote manual unread can move the mark backwards without a new reply.
    if (
      verifiedThrough !== undefined &&
      ((concurrent &&
        !bothRead &&
        !sameRead(concurrent, mark) &&
        (!atDispatch || !sameRead(concurrent, atDispatch))) ||
        (signed?.lastReplyAt !== undefined &&
          signed.lastReplyAt > verifiedThrough &&
          signed.lastReplyAt > (mark.lastReplyAt ?? mark.lastViewedAt)))
    )
      return refreshReadState();
    if (bothRead && concurrent.lastViewedAt > mark.lastViewedAt)
      mark = concurrent;
    let covered = confirmedCoverage.has(mark.id);
    for (const entry of pendingCoverage) {
      if (
        entry.id !== mark.id ||
        (owner !== undefined && owner !== entry) ||
        (fullyRead && entry.through > mark.lastViewedAt)
      )
        continue;
      covered = true;
      pendingCoverage.delete(entry);
    }
    if (fullyRead && covered) confirmedCoverage.set(mark.id, mark.lastViewedAt);
    else confirmedCoverage.delete(mark.id);
    // A later queued write starts from this accepted receipt. Observations
    // of the preceding write have already been reconciled above.
    observedDuringPreview.delete(mark.id);
    observeMembership(mark, ++pageReadOrder);
    if (
      mark.unreadReplies > 0 &&
      pages.unread.rows &&
      !pages.unread.rows.some((row) => row.id === mark.id)
    )
      refreshNeeded.add("unread");
    return afterConfirmation((row, filter) => {
      if (row.id !== mark.id) return row;
      if (
        verifiedThrough !== undefined &&
        row.lastReplyAt > verifiedThrough &&
        (mark.unreadReplies === 0 || row.lastReplyAt > mark.lastViewedAt)
      ) {
        if (filter === "unread" && fullyRead && mark.id === selectedId)
          retainedRead = { id: mark.id, mark };
        refreshNeeded.add(filter);
        return row;
      }
      if (filter === "unread") {
        if (fullyRead) {
          if (mark.id !== selectedId) return null;
          // The selected row stays in its local slot, but no longer
          // belongs to the server page or its continuation.
          if (
            row.unreadReplies > 0 &&
            (visibility !== "visible" || pages[filter].nextBefore)
          )
            refreshNeeded.add(filter);
          retainedRead = { id: mark.id, mark };
        } else if (retainedRead?.id === mark.id) retainedRead = null;
      }
      return withMembership(row, mark);
    });
  }
  function observeRead(mark: Read) {
    const changed = tabs.some((filter) =>
      pages[filter].rows?.some(
        (row) => row.id === mark.id && !sameRead(row, mark),
      ),
    );
    if (changed) void confirmRead(mark);
    else if (mark.unreadReplies === 0) {
      // The list and the badge load independently. Even a matching row
      // cannot confirm a total requested before the point observation.
      if (visibility !== "visible" && refreshNeeded.has(tab)) {
        void refreshReadState();
        return;
      }
      pending.get("totals")?.cancel();
      pending.delete("totals");
      void refreshTotals();
    }
  }
  function refreshReadState(
    delivery?: AbortSignal,
    accountSignal?: AbortSignal,
  ) {
    if (closed || delivery?.aborted) return Promise.resolve();
    cancelReads();
    for (const filter of tabs)
      if (pages[filter].rows || tab === filter) refreshNeeded.add(filter);
    return reconcilePages(visibility !== "visible", delivery, accountSignal);
  }
  function reconcilePages(
    totalsFirst: boolean,
    delivery?: AbortSignal,
    accountSignal?: AbortSignal,
  ) {
    counts = { ...counts, status: "idle" };
    // A row can confirm the next visit only if requested after the team total.
    const startedAt = departures;
    const initial = totalsFirst ? refreshTotals() : loadTab(tab);
    const owned = new Map(pending);
    // Reconciliation belongs to the team even when it starts in Threads.
    const foreground = owned.get(tab);
    if (foreground) foreground.background = true;
    const total = owned.get("totals");
    if (total && totalsFirst) total.background = true;
    const request = initial.then(() => {
      if (
        closed ||
        owned.get("totals")?.signal.aborted ||
        delivery?.aborted ||
        counts.status === "idle" ||
        pending.has("totals")
      )
        return;
      const joined = pending.get(tab);
      if (!totalsFirst) {
        // A foreground request can finish after the reader leaves. Its
        // membership predates the parallel count. Recheck at the new order.
        const interrupted =
          pages[tab].status === "idle" && refreshNeeded.has(tab);
        const expired =
          pages[tab].status === "ready" &&
          pages[tab].rows?.some(({ id }) => !currentMembership(id));
        if (
          (visibility === "visible" && departures === startedAt) ||
          joined ||
          foreground?.signal.aborted ||
          counts.status !== "ready" ||
          (!interrupted && !expired)
        )
          return;
        refreshNeeded.add(tab);
      }
      if (!joined && !refreshNeeded.has(tab)) return;
      // A membership recheck cannot reinstate unrelated denied previews.
      const page = joined?.request ?? loadTab(tab, totalsFirst);
      const task = pending.get(tab);
      if (task) {
        task.background = true;
        owned.set(tab, task);
      }
      return page;
    });
    if (!delivery) return request;
    // A replacement delivery must not wait for an abandoned transport. Only
    // retire requests started here: a local read may already have replaced them.
    let release!: () => void;
    const retired = new Promise<void>((resolve) => {
      release = resolve;
    });
    const abort = () => {
      let changed = false;
      for (const [key, task] of owned) {
        if (pending.get(key) !== task) continue;
        pending.delete(key);
        task.cancel();
        changed = true;
      }
      if (changed) publish();
      release();
    };
    // Navigation replaces the active workspace target. A hidden page belongs
    // to the team until disconnect, team replacement or account cancellation.
    const source = accountSignal ?? delivery;
    const lifetime = forkAbortSignal(source);
    lifetime.addEventListener("abort", abort, { once: true });
    if (lifetime.aborted) abort();
    // Keep cancellation attached through the hidden continuation, but let
    // ordered workspace events proceed as soon as the team total settles.
    void Promise.race([request, retired]).finally(() => {
      lifetime.removeEventListener("abort", abort);
      if (lifetime !== source) releaseAbortSignal(lifetime);
    });
    const acknowledged = Promise.race([initial, retired]);
    if (source !== delivery) {
      delivery.addEventListener("abort", abort, { once: true });
      void acknowledged.finally(() =>
        delivery.removeEventListener("abort", abort),
      );
    }
    return acknowledged;
  }
  return {
    latestMembership: (id: string) => memberships.get(id)?.mark,
    currentMembership,
    hasCurrentMembership(row: Row) {
      const current = currentMembership(row.id);
      return Boolean(current && sameRead(current, row));
    },
    beginMembershipRead() {
      const order = ++pageReadOrder;
      return (mark: Read, reconcile = false) => {
        const winner = observeMembership(mark, order);
        if (winner === mark) {
          if (reconcile) observeRead(mark);
          if (previewReads.some(({ id }) => id === mark.id))
            observedDuringPreview.set(mark.id, mark);
          updatePageRoots();
          publish();
        }
        return winner;
      };
    },
    previewReadRow(id: string, through: number, unreadAtVerifiedEnd = false) {
      const membership = currentMembership(id);
      if (closed || !membership) return;
      const row =
        pages[tab].rows?.find((row) => row.id === id) ??
        pages[tab === "unread" ? "followed" : "unread"].rows?.find(
          (row) => row.id === id,
        );
      // A point read can already know about a reply beyond both the open
      // window and the listed row. Only a covering preview can clear its dot.
      if ((membership.lastReplyAt ?? 0) > through) return;
      const preview: ReadPreview = {
        id,
        through,
        ...(unreadAtVerifiedEnd && { verifiedEnd: true }),
      };
      if (
        membership.unreadReplies > 0 &&
        (row ? row.lastReplyAt <= through : unreadAtVerifiedEnd)
      )
        pendingCoverage.add(preview);
      previewReads = [...previewReads, preview];
      publish();
      return (mark?: Read, verifiedThrough?: number) => {
        if (!previewReads.includes(preview)) return;
        if (mark) void confirmRead(mark, verifiedThrough, preview, membership);
        previewReads = previewReads.filter(
          (candidate) => candidate !== preview,
        );
        pendingCoverage.delete(preview);
        if (!previewReads.some((entry) => entry.id === id)) {
          observedDuringPreview.delete(id);
          if (retainedRead?.id === id && !retainedRead.mark)
            clearRetainedRead();
        }
        if (!closed) {
          publish();
          if (
            totalsNeedRecheck &&
            !pending.has("totals") &&
            !pendingCoverage.size
          )
            void refreshTotals();
        }
      };
    },
    previewUnreadRow(id: string) {
      if (closed || previewUnread.has(id)) return;
      previewUnread = new Set(previewUnread).add(id);
      publish();
      return () => {
        if (!previewUnread.has(id)) return;
        const remaining = new Set(previewUnread);
        remaining.delete(id);
        previewUnread = remaining;
        if (!closed) publish();
      };
    },
    checkReadState(signal: AbortSignal) {
      if (closed || signal.aborted) return Promise.resolve(false);
      void refreshReadState(signal);
      return new Promise<boolean>((resolve) => {
        // A signed receipt can retire one read and schedule its replacement in the same turn.
        const afterPublish = () => queueMicrotask(check);
        function check() {
          if (
            !closed &&
            !signal.aborted &&
            (pending.has("totals") ||
              (totalsNeedRecheck && pendingCoverage.size > 0) ||
              (visibility === "visible" && pending.has(tab)))
          )
            return;
          listeners.delete(afterPublish);
          signal.removeEventListener("abort", check);
          resolve(
            !closed &&
              !signal.aborted &&
              counts.status === "ready" &&
              !totalsNeedRecheck &&
              (visibility !== "visible" || current.page.status === "ready"),
          );
        }
        listeners.add(afterPublish);
        signal.addEventListener("abort", check, { once: true });
        check();
      });
    },
    getSnapshot: () => current,
    listPosition: (filter: ThreadInboxTab) => positions[filter],
    rememberListPosition(
      filter: ThreadInboxTab,
      position: ThreadInboxPlace["position"],
    ) {
      if (!closed && pages[filter].rows) positions[filter] = position;
    },
    isRootDenied: (id: string) => deniedRoots.has(id),
    isRootLimited: (id: string) => Boolean(roots.get(id)?.limitedChannel),
    isRootUnavailable: (id: string) =>
      deniedRoots.has(id) ||
      removedRoots.has(id) ||
      roots.get(id)?.post === null,
    removedRoot: (id: string) => removedRoots.get(id)?.row.removedRoot,
    removeRoot,
    restrictRemovedRoots(channelId: string, cutoff = Number.POSITIVE_INFINITY) {
      for (const [id, entry] of removedRoots) {
        const root = entry?.row.removedRoot;
        if (root?.channelId === channelId && root.createAt <= cutoff)
          revokeRoot(id);
      }
    },
    restrictWindows(channelId: string, access: LiveHistoryAccess) {
      observePreviews(channelId, [], undefined, [access]);
    },
    keepChannelPlaces(joined: ReadonlySet<string>) {
      for (const [id, place] of places)
        if (!joined.has(place.channelId)) places.delete(id);
    },
    readingPlace(channelId: string, rootId: string) {
      const visit = places.get(rootId);
      return visit?.channelId === channelId ? visit : undefined;
    },
    rememberPlace(visit: ThreadVisitPlace) {
      if (
        !closed &&
        !deniedRoots.has(visit.rootId) &&
        !removedRoots.has(visit.rootId) &&
        roots.get(visit.rootId)?.post !== null &&
        counts.status !== "forbidden" &&
        counts.status !== "unauthorized" &&
        counts.status !== "session"
      )
        places.set(visit.rootId, visit);
    },
    beginRootRead() {
      const order = ++pageReadOrder;
      return (post: Root) => {
        if (closed || visibility !== "visible" || !roots.has(post.id)) return;
        observeRoot(post.id, post, order);
        updatePageRoots();
        publish();
      };
    },
    revokeRoot,
    revokeChannel(channelId: string) {
      let changed = false;
      for (const [id, { post }] of roots)
        if (post?.channelId === channelId && denyRoot(id)) changed = true;
      for (const [id, entry] of removedRoots)
        if (entry?.row.removedRoot?.channelId === channelId && denyRoot(id))
          changed = true;
      for (const [id, place] of places)
        if (place.channelId === channelId && denyRoot(id)) changed = true;
      syncHistorySubscriptions();
      if (changed) {
        updatePageRoots();
        publish();
      }
    },
    pause() {
      if (closed || visibility !== "visible") return;
      visibility = "paused";
      publish();
    },
    hide(reopenId: string | null = null) {
      if (closed || visibility === "hidden") return;
      departures++;
      visibility = "hidden";
      requestedEarlier.clear();
      for (const filter of tabs) {
        if (pending.get(filter)?.background) continue;
        const interrupted = pending.get(filter);
        interrupted?.cancel();
        pending.delete(filter);
        // An early visit can consume the pending background refresh
        // before its totals arrive. Restore it when that visit is cancelled.
        if (
          interrupted ||
          (filter === tab && pending.get("totals")?.background) ||
          (pages[filter].rows &&
            (pages[filter].status !== "ready" ||
              pages[filter].rows.some(({ id }) => !currentMembership(id))))
        )
          refreshNeeded.add(filter);
        if (!pages[filter].rows) pages[filter] = blank();
      }
      clearRetainedRead();
      selectedId = reopenId;
      pruneRoots();
      publish();
    },
    subscribe(listener: () => void) {
      if (!closed) listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    show,
    select(id: string | null) {
      if (closed || id === selectedId) return;
      selectedId = id;
      const changed = Boolean(retainedRead);
      clearRetainedRead();
      pruneRoots();
      if (changed) publish();
    },
    loadMore(transferFocus = false) {
      if (visibility !== "visible") return Promise.resolve();
      const page = pages[tab];
      const active = pending.get(tab);
      if (active) return active.request;
      if (refreshNeeded.has(tab)) return show(tab);
      return page.status === "ready" && page.nextBefore
        ? fetchPage(tab, page.nextBefore, false, transferFocus)
        : Promise.resolve();
    },
    retryPage(transferFocus = false) {
      if (visibility !== "visible") return Promise.resolve();
      const page = pages[tab];
      return page.status === "ready" ||
        page.status === "idle" ||
        page.status === "loading"
        ? Promise.resolve()
        : fetchPage(
            tab,
            pageRequests[tab]?.before,
            pageRequests[tab]?.refreshing,
            transferFocus,
          );
    },
    refreshTotals,
    refreshReadState,
    disconnect() {
      if (closed) return;
      // Local receipts can replace the request that owned the online signal.
      cancelReads();
      for (const filter of tabs)
        if (pages[filter].rows) refreshNeeded.add(filter);
      publish();
    },
    confirmRead,
    observeRead,
    observeMissingMembership(id: string) {
      if (
        tabs.some((filter) => pages[filter].rows?.some((row) => row.id === id))
      )
        void this.confirmUnfollow(id);
    },
    confirmUnfollow(id: string) {
      if (retainedRead?.id === id) retainedRead = null;
      return afterConfirmation((row) => (row.id === id ? null : row));
    },
    confirmFollow() {
      if (closed) return Promise.resolve();
      cancelReads();
      // Keep the loaded depth until the replacement commits. A follow
      // does not restore access to previously revoked roots.
      for (const filter of tabs)
        pages[filter] = { ...pages[filter], status: "idle" };
      return refreshReadState();
    },
    reload() {
      if (closed) return Promise.resolve();
      cancelReads();
      reset("idle");
      publish();
      return show(tab);
    },
    close() {
      if (closed) return;
      closed = true;
      previewReads = [];
      selectedId = null;
      cancelReads();
      reset("idle");
      publish();
      listeners.clear();
    },
  };
}
