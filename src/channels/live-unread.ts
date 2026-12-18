import type { ChannelPostChange } from "../mattermost/account-channel-events.ts";
import type {
  LiveHistoryAccess,
  LocalPost,
} from "../mattermost/local-history.ts";
import {
  type HiddenPosts,
  hidePost,
  isPostHidden,
} from "../mattermost/local-history.ts";
import { isReadingVisible } from "./timeline-viewport.ts";

type PostStamp = Pick<LocalPost, "createAt" | "rootId">;
type TimedId = Pick<LocalPost, "id" | "createAt">;
type Snapshot = {
  boundary: ReadonlyMap<string, PostStamp>;
  fresh: ReadonlyMap<string, PostStamp>;
};
const empty: Snapshot = { boundary: new Map(), fresh: new Map() };

export type LiveUnread = ReturnType<typeof createLiveUnread>;
type ReadingPosition = "away" | "following" | "inactive";
type SignedPage = {
  kind: "signed-page" | "recovered-page";
  removed?: readonly string[];
};

export function unreadViewportPosition(
  pane: HTMLElement | null | undefined,
  surface: "channel" | "thread",
): ReadingPosition {
  if (!pane?.clientHeight) return "inactive";
  if (!isReadingVisible(pane)) return "away";
  const distance = pane.scrollHeight - pane.clientHeight - pane.scrollTop;
  const atBottom = surface === "channel" ? distance <= 2 : distance < 8;
  return pane.hasAttribute("data-reading-end") && atBottom
    ? "following"
    : "away";
}

/** Update tie order only for IDs whose relative order this page confirms. */
function adoptPostOrder<T extends { createAt: number }>(
  posts: Map<string, T>,
  page: readonly TimedId[],
) {
  if (posts.size < 2 || page.length < 2) return;
  const groups = new Map<number, Map<string, T>>();
  for (const { id, createAt } of page) {
    const post = posts.get(id);
    if (!post || post.createAt !== createAt) continue;
    const group = groups.get(createAt) ?? new Map<string, T>();
    group.set(id, post);
    groups.set(createAt, group);
  }
  const replacements = new Map(
    [...groups].flatMap(([time, entries]) =>
      entries.size > 1 ? [[time, entries.entries()] as const] : [],
    ),
  );
  if (!replacements.size) return;
  const ordered = Array.from(posts, ([id, post]): [string, T] => {
    const group = groups.get(post.createAt);
    if (group?.has(id)) {
      const next = replacements.get(post.createAt)?.next().value;
      if (next) return next;
    }
    return [id, post];
  });
  posts.clear();
  for (const [id, post] of ordered) posts.set(id, post);
}

type UnreadPost = Pick<LocalPost, "id" | "userId" | "createAt" | "rootId">;
type PageChange =
  | ({ kind: "save" } & UnreadPost)
  | { kind: "remove"; id: string };

export function signedChannelPage(
  rows: readonly PageChange[],
  order?: readonly string[],
) {
  const removed: string[] = [];
  const saved = new Map<string, UnreadPost>();
  for (const row of rows) {
    if (row.kind === "remove") removed.push(row.id);
    else if (order) saved.set(row.id, row);
  }
  const forward = (order?.slice().reverse() ?? []).flatMap((id) => {
    const row = saved.get(id);
    return row ? [row] : [];
  });
  return { removed, forward };
}

/** Collect only confirmed pages from one delivery, including replies hidden in the timeline. */
export function createUnreadDelivery() {
  const committed = new Map<string, UnreadPost>();
  return {
    add(rows: readonly PageChange[], order?: readonly string[]) {
      const { removed, forward } = signedChannelPage(rows, order);
      for (const id of removed) committed.delete(id);
      for (const row of forward) committed.set(row.id, row);
      adoptPostOrder(committed, forward);
    },
    hasPosts: () => committed.size > 0,
    posts(collapsedThreads: boolean) {
      return [...committed.values()]
        .filter((row) => !collapsedThreads || !row.rootId)
        .sort((first, second) => first.createAt - second.createAt);
    },
  };
}

export function createLiveUnread(threadRoot?: string | null) {
  let state = empty;
  // Only a posted address paired with a verified row can advance a live receipt.
  const posted = new Map<string, number>();
  let arrivalOrder = 0;
  let atEnd = true;
  let entry: string | null = null;
  let entrySettled = false;
  // Older timestamps cannot replay a settled row. Keep identity for ties.
  let knownTail = 0;
  const observed = new Map<string, number>();
  // Keep the confirmed page order, including posts still awaiting an address.
  const episodePosts = new Map<string, PostStamp>();
  // A posted address can arrive while the reader still follows the old DOM.
  const addressed = new Set<string>();
  let view:
    | { rows: readonly TimedId[]; latest: boolean; following: boolean }
    | undefined;
  const unavailable: HiddenPosts = new Map();
  let cutoff = 0;
  const listeners = new Set<() => void>();
  function publish(next: Snapshot) {
    state = next;
    for (const listener of listeners) listener();
  }

  function dismissJump(fresh = state.fresh) {
    if (!state.fresh.size) return;
    const remaining = new Map(
      [...state.fresh].filter(([id]) => !fresh.has(id)),
    );
    if (remaining.size !== state.fresh.size)
      publish({ ...state, fresh: remaining });
  }
  function remember(id: string, time: number) {
    if (time >= knownTail) observed.set(id, time);
  }
  function rememberLatest(rows: readonly TimedId[]) {
    const time = rows.reduce(
      (max, row) => Math.max(max, row.createAt),
      knownTail,
    );
    if (time > knownTail) {
      knownTail = time;
      for (const [id, at] of observed) if (at < knownTail) observed.delete(id);
    }
    for (const { id, createAt } of rows) remember(id, createAt);
  }
  function removeCandidate(id: string) {
    addressed.delete(id);
    episodePosts.delete(id);
  }
  function updateEpisode(
    readingAway: boolean,
    wasRemoved?: (id: string, post: PostStamp) => boolean,
  ) {
    const boundary = new Map(state.boundary);
    const fresh = new Map(state.fresh);
    let changed = false;
    if (wasRemoved)
      for (const [id, post] of boundary) {
        if (!wasRemoved(id, post)) continue;
        boundary.delete(id);
        fresh.delete(id);
        changed = true;
      }
    if (readingAway && addressed.size) {
      if (atEnd) {
        if (entry !== null) entrySettled = true;
        boundary.clear();
      }
      for (const [id, stamp] of episodePosts) {
        if (!addressed.has(id)) continue;
        boundary.set(id, stamp);
        fresh.set(id, stamp);
      }
      addressed.clear();
      atEnd = false;
      changed = true;
    }
    if (atEnd || boundary.size < 2) {
      if (changed) publish({ boundary, fresh });
      return;
    }
    const ordered = [
      ...[...boundary].filter(([id]) => !episodePosts.has(id)),
      ...[...episodePosts].filter(([id]) => boundary.has(id)),
    ].sort(([, first], [, second]) => first.createAt - second.createAt);
    const previous = state.boundary.keys();
    if (changed || ordered.some(([id]) => previous.next().value !== id))
      publish({
        boundary: new Map(ordered),
        fresh: new Map(ordered.filter(([id]) => fresh.has(id))),
      });
  }
  function readable(id: string, { createAt, rootId }: PostStamp) {
    return createAt > cutoff && !isPostHidden(unavailable, id, rootId);
  }

  return {
    getSnapshot: () => state,
    getLatestReply(
      rows: readonly (TimedId & Pick<LocalPost, "rootId" | "userId">)[],
      userId: string,
      verified: (id: string) => boolean,
      covered?: (id: string) => boolean,
    ) {
      if (!posted.size) return;
      let latest: (typeof rows)[number] | undefined;
      let order = 0;
      for (const row of rows) {
        const arrival = posted.get(row.id);
        if (
          !arrival ||
          row.rootId !== threadRoot ||
          row.userId === userId ||
          !verified(row.id) ||
          !readable(row.id, row) ||
          covered?.(row.id)
        )
          continue;
        if (
          !latest ||
          row.createAt > latest.createAt ||
          (row.createAt === latest.createAt && arrival > order)
        ) {
          latest = row;
          order = arrival;
        }
      }
      return latest;
    },
    retireCovered(covered: (id: string) => boolean) {
      const priorSize = posted.size;
      for (const id of posted.keys()) if (covered(id)) posted.delete(id);
      if (posted.size !== priorSize)
        for (const listener of listeners) listener();
    },
    positionEntry(post: Pick<LocalPost, "id" | "rootId" | "createAt"> | null) {
      if (entrySettled || (post?.id ?? null) === entry) return;
      const boundary = new Map(state.boundary);
      if (entry && !state.fresh.has(entry)) boundary.delete(entry);
      entry = post?.id ?? null;
      if (post && readable(post.id, post)) {
        boundary.set(post.id, { rootId: post.rootId, createAt: post.createAt });
        if (!view?.latest || !view.following) atEnd = false;
      }
      publish({ ...state, boundary });
    },
    observeView(rows: readonly TimedId[], latest: boolean, following: boolean) {
      if (
        view?.rows === rows &&
        view.latest === latest &&
        view.following === following
      )
        return;
      view = { rows, latest, following };
      if (latest) rememberLatest(rows);
      if (!latest || !following) {
        if (addressed.size) updateEpisode(true);
        return;
      }
      if (!episodePosts.size) {
        atEnd = true;
        return;
      }
      if (!rows.length) return;
      // Only the mounted end can settle a candidate. At the same timestamp,
      // the exact ID must already be in this projection.
      const end = rows.reduce((time, row) => Math.max(time, row.createAt), 0);
      const ids = new Set(
        rows.filter((row) => row.createAt === end).map((row) => row.id),
      );
      const read = new Map<string, PostStamp>();
      for (const [id, post] of episodePosts) {
        if (post.createAt > end || (post.createAt === end && !ids.has(id)))
          continue;
        read.set(id, post);
        removeCandidate(id);
      }
      const boundary = new Map(
        [...state.boundary].filter(([id]) => episodePosts.has(id)),
      );
      if (!boundary.size) atEnd = true;
      if (boundary.size && boundary.size < state.boundary.size) {
        publish({
          boundary,
          fresh: new Map([...state.fresh].filter(([id]) => boundary.has(id))),
        });
      } else dismissJump(read);
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    restrict(access: LiveHistoryAccess) {
      if (access.kind === "cutoff") cutoff = Math.max(cutoff, access.time);
      else hidePost(unavailable, access);
      for (const [id, post] of episodePosts)
        if (!readable(id, post)) removeCandidate(id);
      const boundary = new Map(
        [...state.boundary].filter(([id, post]) => readable(id, post)),
      );
      if (threadRoot) {
        for (const id of posted.keys())
          if (isPostHidden(unavailable, id, threadRoot)) posted.delete(id);
      }
      if (boundary.size === state.boundary.size) {
        if (threadRoot) for (const listener of listeners) listener();
        return;
      }
      publish({
        boundary,
        fresh: new Map([...state.fresh].filter(([id]) => boundary.has(id))),
      });
    },
    record(
      source: readonly ChannelPostChange[] | SignedPage,
      received: readonly UnreadPost[],
      before: readonly TimedId[],
      userId: string,
      position: ReadingPosition,
      latest: boolean,
    ) {
      const readingAway = position === "away";
      const signed = "kind" in source;
      const addresses = signed ? [] : source;
      const removed = new Set(signed ? source.removed : undefined);
      for (const row of addresses)
        if (row.kind === "deleted") removed.add(row.postId);
      for (const id of removed)
        remember(
          id,
          episodePosts.get(id)?.createAt ?? observed.get(id) ?? knownTail,
        );
      const wasRemoved = (id: string, { rootId }: Pick<PostStamp, "rootId">) =>
        removed.has(id) || (rootId !== null && removed.has(rootId));
      const created = new Map(
        addresses
          .filter((row) => row.kind === "created")
          .map((row) => [row.postId, row.rootId]),
      );
      // After bounded history recovery the server's signed page stands in for
      // lost creation addresses. The author, known tail and removals still gate the jump.
      if (signed && source.kind === "recovered-page")
        for (const row of received) created.set(row.id, row.rootId);
      if (latest) rememberLatest(before);
      else for (const { id, createAt } of before) remember(id, createAt);
      if (removed.size)
        for (const [id, post] of episodePosts) {
          if (!wasRemoved(id, post)) continue;
          removeCandidate(id);
          remember(id, post.createAt);
        }
      const awaitingAddress = (id: string) =>
        episodePosts.has(id) && !addressed.has(id) && !state.boundary.has(id);
      type Received = (typeof received)[number];
      const eligible = (row: Received) =>
        position !== "inactive" &&
        !wasRemoved(row.id, row) &&
        readable(row.id, row) &&
        (awaitingAddress(row.id) ||
          (!observed.has(row.id) && row.createAt >= knownTail));
      if (threadRoot) {
        const priorSize = posted.size;
        const priorOrder = arrivalOrder;
        if (removed.has(threadRoot)) posted.clear();
        else for (const id of removed) posted.delete(id);
        const reserve = (id: string, rootId: string | null) => {
          if (
            rootId === threadRoot &&
            !posted.has(id) &&
            !wasRemoved(id, { rootId }) &&
            !isPostHidden(unavailable, id, rootId)
          )
            posted.set(id, ++arrivalOrder);
        };
        if (!signed) for (const [id, rootId] of created) reserve(id, rootId);
        else if (source.kind === "recovered-page" && latest)
          for (const row of received)
            if (row.userId !== userId && eligible(row))
              reserve(row.id, row.rootId);
        if (posted.size !== priorSize || arrivalOrder !== priorOrder)
          for (const listener of listeners) listener();
      }
      const firstAddress = received.findIndex(
        (row) => created.has(row.id) && eligible(row),
      );
      const hasLatestTail = latest && (signed || created.size > 0);
      const pageIds = new Set(received.map(({ id }) => id));
      for (const [id, stamp] of episodePosts) {
        if (!awaitingAddress(id) || !created.has(id) || pageIds.has(id))
          continue;
        remember(id, stamp.createAt);
        // A signed address can arrive after its already committed row leaves
        // the latest page. The saved stamp supplies its author check and order.
        if (
          position !== "inactive" &&
          stamp.rootId === created.get(id) &&
          readable(id, stamp)
        )
          addressed.add(id);
        else removeCandidate(id);
      }
      for (const [index, row] of received.entries()) {
        const foreign = row.userId !== userId && eligible(row);
        const { id, rootId, createAt } = row;
        if (created.has(row.id)) {
          remember(id, createAt);
          if (foreign) {
            const stamp = { rootId, createAt };
            episodePosts.set(id, stamp);
            addressed.add(id);
          } else if (awaitingAddress(id)) removeCandidate(id);
        } else if (
          foreign &&
          ((firstAddress >= 0 && index > firstAddress) ||
            (hasLatestTail && createAt >= knownTail))
        ) {
          // A signed refresh can commit the new tail before its posted notices.
          // Keep the candidates until their own notices confirm the episode.
          episodePosts.set(id, { rootId, createAt });
        }
      }
      adoptPostOrder(episodePosts, received);
      if (signed && latest && position !== "inactive") rememberLatest(received);
      updateEpisode(readingAway, removed.size ? wasRemoved : undefined);
    },
    denyAccess() {
      entry = null;
      posted.clear();
      addressed.clear();
      episodePosts.clear();
      atEnd = true;
      publish(empty);
    },
    dismissJump,
  };
}
