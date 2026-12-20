import {
  type Configuration,
  ThreadsApi,
  type UserThread,
} from "../../vendor/mattermost/index.js";
import { channelPostChange } from "./channel-post-records.ts";
import {
  type CardExcerptSource,
  threadCardExcerpts,
} from "./integration-cards.ts";
import type { LocalPost } from "./local-history.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";
import type { NativeRequestInit } from "./native-fetch.ts";

import { setThreadFollowing, type ThreadPost } from "./thread-following.ts";

type PageQuery = {
  teamId: string;
  unread: boolean;
  before?: string;
  perPage?: number;
};

function scope(teamId: string) {
  if (!isMattermostId(teamId))
    throw new TypeError("Invalid Mattermost thread list team.");
  return { userId: "me", teamId };
}

type ThreadRoot = LocalPost & { excerptCards?: readonly CardExcerptSource[] };

function visibleRoot(row: UserThread, id: string): ThreadRoot | null {
  const { post } = row;
  if (!post || row.deleteAt !== 0) return null;
  if (!isMattermostId(post.channelId))
    throw new TypeError("Invalid Mattermost thread root channel.");
  const projected = channelPostChange(post.channelId, id, post, {
    priority: "partial",
    embeds: "partial",
  });
  if (projected.kind === "remove") return null;
  if (projected.rootId !== null)
    throw new TypeError("Expected a root post in the Mattermost thread list.");
  const { kind: _kind, ...root } = projected;
  if (root.cards !== undefined) return root;
  const excerptCards = threadCardExcerpts(post);
  return excerptCards?.length ? { ...root, excerptCards } : root;
}

function threadReadState(row: UserThread) {
  if (
    !row ||
    !isMattermostId(row.id) ||
    !isMattermostTime(row.lastViewedAt, 0) ||
    (row.lastReplyAt !== undefined && !isMattermostTime(row.lastReplyAt, 0)) ||
    !isMattermostTime(row.unreadReplies, 0) ||
    !isMattermostTime(row.unreadMentions, 0)
  )
    throw new TypeError("Invalid Mattermost thread read state.");
  return {
    id: row.id,
    ...(row.lastReplyAt !== undefined && { lastReplyAt: row.lastReplyAt }),
    lastViewedAt: row.lastViewedAt,
    unreadReplies: row.unreadReplies,
    unreadMentions: row.unreadMentions,
  };
}

function threadRow(row: UserThread) {
  const read = threadReadState(row);
  if (
    !isMattermostTime(row.deleteAt, 0) ||
    !isMattermostTime(row.replyCount, 0) ||
    !isMattermostTime(row.lastReplyAt, 0) ||
    typeof row.isUrgent !== "boolean" ||
    !Array.isArray(row.participants)
  )
    throw new TypeError("Invalid Mattermost followed thread.");
  return {
    ...read,
    post: visibleRoot(row, read.id),
    participantIds: row.participants.map((participant) => {
      if (!isMattermostId(participant?.id))
        throw new TypeError("Invalid Mattermost thread participant.");
      return participant.id;
    }),
    replyCount: row.replyCount,
    lastReplyAt: row.lastReplyAt,
    isUrgent: row.isUrgent,
  };
}

type FollowedPage = {
  items: ReturnType<typeof threadRow>[];
  nextBefore: string | null;
};
export type FollowedPageRead = (
  query: PageQuery,
  signal?: AbortSignal,
) => Promise<FollowedPage>;

export async function publishFollowedThreads(
  this: { readFollowedThreads: FollowedPageRead },
  query: PageQuery,
  signal: AbortSignal | undefined,
  publish: (rows: FollowedPage["items"]) => void,
) {
  const page = await this.readFollowedThreads(query, signal);
  publish(page.items);
  return page;
}

export const threadBulkWaitMs = 30_000;

export type ThreadReadReceipt = {
  scope: "thread";
  threadId: string;
  timestamp: number;
  channelId?: string;
};

export function accountFollowedThreads(
  config: Configuration,
  whileOpen: <T>(read: () => Promise<T>, signal?: AbortSignal) => Promise<T>,
  onChanged?: (receipt?: ThreadReadReceipt) => void,
) {
  const api = new ThreadsApi(config);
  const writes = new Map<Promise<void>, string | null>();
  let writeRevision = 0;
  function write<T>(
    threadId: string | null,
    send: (options: NativeRequestInit, queued: boolean) => Promise<T>,
    caller?: AbortSignal,
    onNativeSend?: () => void,
    receipt?: () => ThreadReadReceipt | undefined,
  ) {
    // A team operation (null) includes personal threads from every team.
    const waiting = [...writes]
      .filter(
        ([, earlier]) =>
          threadId === null || earlier === null || earlier === threadId,
      )
      .map(([done]) => done);
    const preparation = new AbortController();
    const signal = preparation.signal;
    const ownerClosed = () => preparation.abort(caller?.reason);
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    function release() {
      caller?.removeEventListener("abort", ownerClosed);
      if (writes.delete(done) && sent) writeRevision++;
      finish();
    }
    writes.set(done, threadId);

    let sent = false;
    let interrupt!: (reason: unknown) => void;
    const interrupted = new Promise<never>((_, reject) => {
      interrupt = reject;
    });
    const abort = () => {
      if (!sent) release();
      interrupt(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    let timer = setTimeout(
      () =>
        preparation.abort(new Error("Thread write timed out before dispatch")),
      threadBulkWaitMs,
    );
    const options: NativeRequestInit = {
      signal,
      onNativeSend() {
        signal.throwIfAborted();
        sent = true;
        clearTimeout(timer);
        // A dispatched exchange keeps its place even after the UI deadline.
        if (threadId === null)
          timer = setTimeout(
            () => interrupt(new Error("Bulk thread receipt timed out")),
            threadBulkWaitMs,
          );
        onNativeSend?.();
      },
    };
    caller?.addEventListener("abort", ownerClosed, { once: true });
    if (caller?.aborted) ownerClosed();
    const start = () =>
      whileOpen(async () => {
        signal.throwIfAborted();
        return send(options, waiting.length > 0);
      }, signal);
    const request = waiting.length ? Promise.all(waiting).then(start) : start();
    void request.then(() => {
      release();
      onChanged?.(receipt?.());
    }, release);
    return Promise.race([request, interrupted]).finally(() => {
      signal.removeEventListener("abort", abort);
      clearTimeout(timer);
    });
  }
  return {
    publishFollowedThreads,
    threadWriteRevision: () => writeRevision,
    setThreadFollowing(
      teamId: string,
      post: ThreadPost,
      following: boolean,
      signal?: AbortSignal,
    ) {
      return whileOpen(async () => {
        await setThreadFollowing(api, teamId, post, following, signal);
        onChanged?.();
      }, signal);
    },
    readFollowedThreadState(
      target: { teamId: string; channelId: string; rootId: string },
      signal?: AbortSignal,
    ) {
      return whileOpen(async () => {
        signal?.throwIfAborted();
        const { teamId, channelId, rootId } = target;
        if (
          !isMattermostId(teamId) ||
          !isMattermostId(channelId) ||
          !isMattermostId(rootId)
        )
          throw new TypeError("Invalid Mattermost thread observation target.");
        const response = await api.getUserThreadRaw(
          { userId: "me", teamId, threadId: rootId },
          { signal },
        );
        const row = await response.value();
        signal?.throwIfAborted();
        const state = threadReadState(row);
        const { post } = row;
        if (
          response.raw.status !== 200 ||
          state.id !== rootId ||
          row.deleteAt !== 0 ||
          post?.id !== rootId ||
          post.channelId !== channelId ||
          post.rootId !== "" ||
          post.deleteAt !== 0
        )
          throw new TypeError(
            "Mattermost did not confirm the requested thread.",
          );
        return { ...state, following: true as const };
      }, signal);
    },
    markFollowedThreadRead(
      teamId: string,
      threadId: string,
      readAt?: number | (() => number | undefined),
      signal?: AbortSignal,
      onNativeSend?: () => void,
      checkBeforeRead?: (
        signal: AbortSignal,
        queued: boolean,
      ) => Promise<ReturnType<typeof threadReadState> | undefined>,
    ) {
      let receipt: ThreadReadReceipt | undefined;
      return write(
        threadId,
        async (options, queued) => {
          if (checkBeforeRead && options.signal) {
            const observed = await checkBeforeRead(options.signal, queued);
            options.signal.throwIfAborted();
            if (observed) return observed;
          }
          const timestamp =
            (typeof readAt === "function" ? readAt() : readAt) ?? Date.now();
          if (!isMattermostId(threadId) || !isMattermostTime(timestamp, 1))
            throw new TypeError("Invalid Mattermost thread read target.");
          const response = await api.updateThreadReadForUserRaw(
            { ...scope(teamId), threadId, timestamp },
            options,
          );
          const row = await response.value();
          const result = threadReadState(row);
          signal?.throwIfAborted();
          if (
            response.raw.status !== 200 ||
            result.id !== threadId ||
            result.lastViewedAt !== timestamp
          )
            throw new TypeError(
              "Mattermost did not confirm the requested thread read state.",
            );
          receipt = {
            scope: "thread",
            threadId,
            timestamp,
            channelId: row.post?.channelId,
          };
          return result;
        },
        signal,
        onNativeSend,
        () => receipt,
      );
    },
    markThreadUnreadFromPost(
      teamId: string,
      post: ThreadPost,
      signal?: AbortSignal,
      onNativeSend?: () => void,
    ) {
      return write(
        post?.rootId ?? post?.id ?? "",
        async (options) => {
          if (
            !isMattermostId(post?.id) ||
            (post.rootId !== null && !isMattermostId(post.rootId)) ||
            post.rootId === post.id
          )
            throw new TypeError("Invalid Mattermost thread unread target.");
          const threadId = post.rootId ?? post.id;
          const response = await api.setThreadUnreadByPostIdRaw(
            { ...scope(teamId), threadId, postId: post.id },
            options,
          );
          const result = threadReadState(await response.value());
          signal?.throwIfAborted();
          if (response.raw.status !== 200 || result.id !== threadId)
            throw new TypeError(
              "Mattermost did not confirm the requested unread thread state.",
            );
          return result;
        },
        signal,
        onNativeSend,
      );
    },
    markTeamThreadsRead(teamId: string, signal?: AbortSignal) {
      return write(
        null,
        async (options) => {
          const response = await api.updateThreadsReadForUserRaw(
            scope(teamId),
            options,
          );
          const result = await response.value();
          signal?.throwIfAborted();
          if (response.raw.status !== 200 || result?.status !== "OK")
            throw new TypeError(
              "Mattermost did not confirm team thread read state.",
            );
        },
        signal,
      );
    },
    readFollowedThreads(query: PageQuery, signal?: AbortSignal) {
      return whileOpen(async () => {
        signal?.throwIfAborted();
        const { teamId, unread, before, perPage = 25 } = query;
        if (
          typeof unread !== "boolean" ||
          (before !== undefined && !isMattermostId(before))
        )
          throw new TypeError(
            "Invalid Mattermost thread list filter or cursor.",
          );
        if (!Number.isInteger(perPage) || perPage < 1 || perPage > 200)
          throw new RangeError(
            "Expected a Mattermost thread page size between 1 and 200.",
          );
        const result = await api.getUserThreads(
          {
            ...scope(teamId),
            unread,
            before,
            perPage,
            extended: true,
            threadsOnly: true,
          },
          { signal },
        );
        signal?.throwIfAborted();
        if (!Array.isArray(result?.threads) || result.threads.length > perPage)
          throw new TypeError("Invalid Mattermost followed thread page.");
        const seen = new Set<string>();
        if (before) seen.add(before);
        let previous = Infinity;
        const items = result.threads.map((raw) => {
          const item = threadRow(raw);
          if (seen.has(item.id) || item.lastReplyAt > previous)
            throw new TypeError(
              "Invalid Mattermost thread page order or repeated root.",
            );
          previous = item.lastReplyAt;
          seen.add(item.id);
          return item;
        });
        return {
          items,
          nextBefore:
            items.length === perPage ? items[items.length - 1].id : null,
        };
      }, signal);
    },
    readFollowedThreadTotals(
      teamId: string,
      signal?: AbortSignal,
      excludeDirect = false,
    ) {
      return whileOpen(async () => {
        signal?.throwIfAborted();
        const result = await api.getUserThreads(
          {
            ...scope(teamId),
            totalsOnly: true,
            ...(excludeDirect && { excludeDirect }),
          },
          { signal },
        );
        signal?.throwIfAborted();
        if (
          result?.threads !== null ||
          !isMattermostTime(result.total, 0) ||
          !isMattermostTime(result.totalUnreadThreads, 0) ||
          !isMattermostTime(result.totalUnreadMentions, 0) ||
          !isMattermostTime(result.totalUnreadUrgentMentions, 0)
        )
          throw new TypeError("Invalid Mattermost followed thread totals.");
        return {
          total: result.total,
          totalUnreadThreads: result.totalUnreadThreads,
          totalUnreadMentions: result.totalUnreadMentions,
          totalUnreadUrgentMentions: result.totalUnreadUrgentMentions,
        };
      }, signal);
    },
  };
}
