import type {
  GetPostsForChannelRequest,
  Post,
  PostList,
  PostsApi,
} from "../../vendor/mattermost/index.js";
import { channelHistoryPage, historyPageSize } from "./channel-history-page.ts";
import {
  attachCommittedPostFields,
  type ChannelMentionSnapshots,
  type ChannelPostChange,
  type ThreadSummarySnapshots,
} from "./channel-post-records.ts";
import {
  assembleFocusedHistory,
  readFocusedNeighbors,
} from "./focused-history.ts";
import type { CardSnapshot } from "./integration-cards.ts";
import type { ReactionPublication } from "./live-post-reactions.ts";
import { type LiveHistoryAccess, withheldBodies } from "./local-history.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";

export type ChannelRefreshRequest = {
  channelId: string;
  collapsedThreads: boolean;
  collapsedThreadsExtended?: boolean;
  skipFetchThreads?: boolean;
} & (
  | { kind: "latest"; perPage?: number }
  | { kind: "unread"; newer: number; older: number }
  | { kind: "focused"; postId: string; parentId?: string; perPage?: number }
  | { kind: "before" | "after"; postId: string; perPage?: number }
  | { kind: "since"; since: number }
);

export type ChannelRefreshResult =
  | { kind: "applied"; firstInaccessiblePostTime?: number }
  | { kind: "superseded"; retainedOrder?: string[] }
  | {
      kind: "inaccessible";
      firstInaccessiblePostTime: number;
      channelCutoff?: number;
    };

export type HistoryPageReceipt = {
  order: string[];
  changes: {
    id: string;
    rootId: string;
    version: number;
    createAt: number;
    deleted?: boolean;
  }[];
  updated: number;
  oldest: number;
  limited: boolean;
};

export type ChannelReactionUpdates = { postIds: string[]; observation: string };

export function committedPageReactions(
  changes: readonly ChannelPostChange[],
  updates: ChannelReactionUpdates,
): ReactionPublication[] {
  const updated = new Set(updates.postIds);
  return changes.flatMap((change) =>
    change.kind === "save" &&
    updated.has(change.id) &&
    change.reactions !== undefined
      ? [
          {
            channelId: change.channelId,
            postId: change.id,
            reactions: change.reactions,
            observation: updates.observation,
          },
        ]
      : [],
  );
}

export type PageCommit = {
  confirmed: string[];
  reactionUpdates?: ChannelReactionUpdates;
  withheld?: string[];
  channelMentionSnapshots?: ChannelMentionSnapshots;
  threadSummarySnapshots?: ThreadSummarySnapshots;
  cardSnapshots?: Record<string, CardSnapshot>;
};

interface ChannelHistoryWriter {
  publishAfterCommit<T>(operation: () => Promise<T>): Promise<T>;
  begin(channelId: string): Promise<number>;
  store(
    load: number,
    page: ReturnType<typeof channelHistoryPage>,
  ): Promise<ChannelRefreshResult & PageCommit>;
  cancel(load: number): Promise<void>;
}

function checkRequest(request: ChannelRefreshRequest) {
  if (
    !isMattermostId(request.channelId) ||
    typeof request.collapsedThreads !== "boolean" ||
    [request.skipFetchThreads, request.collapsedThreadsExtended].some(
      (flag) => flag !== undefined && typeof flag !== "boolean",
    )
  )
    throw new TypeError("Invalid Mattermost channel or thread mode.");
  if (request.kind === "unread") {
    const { older, newer } = request;
    if (
      ![older, newer].every((n) => Number.isInteger(n) && n >= 0) ||
      1 + older + newer > 200
    )
      throw new RangeError("Expected an unread window of at most 200 posts.");
    return;
  }
  if (request.kind === "since") {
    if (!isMattermostTime(request.since, 1))
      throw new RangeError("Invalid history update time.");
    return;
  }
  if (!["latest", "focused", "before", "after"].includes(request.kind))
    throw new TypeError("Invalid history operation.");
  if (request.kind !== "latest" && !isMattermostId(request.postId))
    throw new TypeError("Invalid history anchor.");
  if (
    request.kind === "focused" &&
    request.parentId !== undefined &&
    (!isMattermostId(request.parentId) || request.parentId === request.postId)
  )
    throw new TypeError("Invalid parent of focused reply.");
  const size = request.perPage ?? historyPageSize;
  if (!Number.isInteger(size) || size < 1 || size > 200)
    throw new RangeError("Expected a channel page size between 1 and 200.");
}

async function fetchPage(
  api: PostsApi,
  request: ChannelRefreshRequest,
  signal: AbortSignal,
) {
  const {
    channelId,
    collapsedThreads,
    collapsedThreadsExtended = false,
    // Flat latest/since need this flag to return counts. Around an anchor, the
    // server counts either way and the full response also keeps related posts.
    skipFetchThreads = !collapsedThreads &&
      (request.kind === "latest" || request.kind === "since"),
  } = request;
  const mode = { collapsedThreads, collapsedThreadsExtended, skipFetchThreads };
  if (request.kind === "unread") {
    const query = {
      userId: "me",
      channelId,
      ...mode,
      limitBefore: request.older,
      limitAfter: request.newer + 1,
    };
    const response = await api.getPostsAroundLastUnread(query, { signal });
    return { page: channelHistoryPage(query, response), source: [response] };
  }
  if (request.kind === "focused") {
    const anchorId = request.postId;
    const [neighbors, thread] = await Promise.all([
      readFocusedNeighbors(
        api,
        { channelId, anchorId, ...mode, perPage: request.perPage ?? 30 },
        signal,
      ),
      api.getPostThread(
        {
          postId: anchorId,
          ...mode,
          direction: "down",
          perPage: historyPageSize,
        },
        { signal },
      ),
    ]);
    const page = assembleFocusedHistory({
      channelId,
      collapsedThreads,
      anchorId,
      parentId: request.parentId,
      thread,
      ...neighbors,
    });
    return { page, source: [neighbors.after, thread, neighbors.before] };
  }
  const query: GetPostsForChannelRequest = { channelId, ...mode };
  if (request.kind === "since") {
    query.since = request.since;
  } else {
    query.page = 0;
    query.perPage = request.perPage ?? historyPageSize;
    if (request.kind === "before" || request.kind === "after")
      query[request.kind] = request.postId;
  }
  const response = await api.getPostsForChannel(query, { signal });
  return { page: channelHistoryPage(query, response), source: [response] };
}

/** Take the account's SQLite revision before starting any HTTP work. */
export async function refreshChannelHistory(
  api: PostsApi,
  writer: ChannelHistoryWriter,
  input: ChannelRefreshRequest,
  signal?: AbortSignal,
  committed?: (
    posts: readonly ChannelPostChange[],
    forwardOrder?: readonly string[],
    access?: readonly LiveHistoryAccess[],
  ) => void,
  observePosts?: (posts: Iterable<Post>) => void,
  publishReactions?: (reactions: readonly ReactionPublication[]) => void,
  onReceipt?: (receipt: HistoryPageReceipt) => void,
): Promise<ChannelRefreshResult> {
  signal?.throwIfAborted();
  const request = { ...input };
  checkRequest(request);
  const load = await writer.begin(request.channelId);
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  let snapshot: Awaited<ReturnType<typeof fetchPage>>;
  try {
    signal?.throwIfAborted();
    snapshot = await fetchPage(api, request, controller.signal);
    signal?.throwIfAborted();
  } catch (error) {
    // For a focus request, stop the sibling reads before releasing their shared ticket.
    controller.abort(error);
    await writer.cancel(load);
    throw signal?.aborted ? signal.reason : error;
  } finally {
    signal?.removeEventListener("abort", abort);
  }
  // The host consumes a ticket before parsing the page and owns this transaction to completion.
  return writer.publishAfterCommit(async () => {
    if (signal?.aborted) {
      await writer.cancel(load);
      throw signal.reason;
    }
    const { page, source } = snapshot;
    const {
      confirmed,
      withheld,
      channelMentionSnapshots,
      threadSummarySnapshots,
      cardSnapshots,
      reactionUpdates,
      ...result
    } = await writer.store(load, page);
    const accepted = new Set(confirmed);
    const changes = page.changes
      .filter((change) => accepted.has(change.id))
      .map((change) =>
        attachCommittedPostFields(
          change,
          channelMentionSnapshots,
          threadSummarySnapshots,
          cardSnapshots?.[change.id],
        ),
      );
    if (onReceipt && result.kind === "applied") {
      const wire = source[0]?.posts ?? {};
      let updated = 0;
      let oldest = Infinity;
      const revisions: HistoryPageReceipt["changes"] = [];
      for (const id of page.order) {
        const post = wire[id];
        if (!post || post.channelId !== page.channelId)
          throw TypeError("Invalid history revision in signed page.");
        if (!accepted.has(id)) continue;
        const version = Math.max(post.updateAt ?? 0, post.deleteAt ?? 0);
        if (
          !isMattermostTime(version, 1) ||
          !isMattermostTime(post.createAt, 1)
        )
          throw TypeError("Invalid signed post revision.");
        updated = Math.max(updated, version);
        oldest = Math.min(oldest, post.createAt);
        revisions.push({
          id,
          rootId: post.rootId || id,
          version,
          createAt: post.createAt,
          ...(post.deleteAt && { deleted: true }),
        });
      }
      onReceipt({
        order: page.order,
        changes: revisions,
        updated,
        oldest,
        limited:
          !!page.firstInaccessiblePostTime ||
          revisions.length !== page.order.length ||
          (page.source.kind === "since" && page.order.length >= 1000),
      });
    }
    if (!signal?.aborted && changes.length && observePosts)
      observePosts(currentPosts(changes, source));
    const forward =
      result.kind === "applied" &&
      (page.source.kind === "latest" ||
        page.source.kind === "after" ||
        ((page.source.kind === "focused" || page.source.kind === "unread") &&
          page.nextPostId === ""));
    if (result.kind !== "superseded" || changes.length || withheld?.length) {
      const order = forward
        ? page.order.filter((id) => accepted.has(id))
        : undefined;
      const access: LiveHistoryAccess[] = withheldBodies(withheld) ?? [];
      if (result.kind !== "superseded" && page.firstInaccessiblePostTime)
        access.push({ kind: "cutoff", time: page.firstInaccessiblePostTime });
      if (
        result.kind !== "superseded" &&
        page.source.kind === "focused" &&
        page.source.threadCutoff
      ) {
        if (!page.source.threadRootId)
          throw new TypeError(
            "Focused history restriction is missing its thread root.",
          );
        access.push({
          kind: "cutoff",
          time: page.source.threadCutoff,
          rootId: page.source.threadRootId,
        });
      }
      if (access.length) committed?.(changes, order, access);
      else committed?.(changes, order);
    } else if (
      result.retainedOrder?.length ||
      page.firstInaccessiblePostTime ||
      (page.source.kind === "focused" && page.source.threadCutoff)
    ) {
      committed?.([]);
    }
    if (reactionUpdates && publishReactions)
      publishReactions(committedPageReactions(changes, reactionUpdates));
    if (
      result.kind === "inaccessible" &&
      page.source.kind === "focused" &&
      page.source.threadCutoff
    ) {
      return { ...result, channelCutoff: page.firstInaccessiblePostTime ?? 0 };
    }
    // An entirely inaccessible recent page can leave a populated window in SQLite.
    return result.kind === "applied" && page.firstInaccessiblePostTime
      ? { ...result, firstInaccessiblePostTime: page.firstInaccessiblePostTime }
      : result;
  });
}

function* currentPosts(
  changes: readonly ChannelPostChange[],
  source: PostList[],
) {
  const saved = new Map(
    changes.flatMap((row) =>
      row.kind === "save" ? [[row.id, row.updateAt]] : [],
    ),
  );
  for (const page of source)
    for (const post of Object.values(page.posts ?? {}))
      if (post.id && saved.has(post.id) && saved.get(post.id) === post.updateAt)
        yield post;
}
