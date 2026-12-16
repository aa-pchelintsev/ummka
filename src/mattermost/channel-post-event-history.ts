import {
  type Post,
  type PostsApi,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import {
  type ChannelPostChange,
  channelPostEventBatchSize,
} from "./channel-post-event.ts";
import {
  channelPostChange,
  type ChannelPostChange as StoredChange,
} from "./channel-post-records.ts";
import { isMattermostId } from "./model-fields.ts";

export type HistoryPostAddress = Pick<
  ChannelPostChange,
  "channelId" | "rootId" | "kind" | "postId"
>;
type PostChange = ReturnType<typeof channelPostChange>;
export type PostEventWrite =
  | {
      kind: "applied";
      changes: StoredChange[];
      confirmed: string[];
      archived?: string[];
    }
  | { kind: "superseded" };
// A newer reservation can reject a complete payload without rejecting the
// body write. Only the persisted snapshot can retire this journal revision.
export function coversReactionRevision(
  committed: Extract<PostEventWrite, { kind: "applied" }>,
  postId: string,
  revision: string,
) {
  if (committed.archived?.includes(postId)) return true;
  const row = committed.changes.find((row) => row.id === postId);
  return (
    row?.kind === "remove" ||
    (row?.kind === "save" &&
      BigInt(row.reactionObservation ?? "0") >= BigInt(revision))
  );
}

type Writer = {
  begin(channelId: string): Promise<number>;
  store(
    load: number,
    changes: PostChange[],
    archived: string[],
  ): Promise<PostEventWrite>;
  cancel(load: number): Promise<void>;
};

export function isArchivedPostResponse(error: unknown) {
  return (
    error instanceof ResponseError &&
    error.response.status === 403 &&
    error.response.headers.get("first-inaccessible-post-time") === "1"
  );
}

export async function applyPostEventHistory(
  api: Pick<PostsApi, "getPost">,
  writer: Writer,
  channelId: string,
  addresses: readonly HistoryPostAddress[],
  signal: AbortSignal,
  observePosts?: (posts: Iterable<Post>) => void,
) {
  signal.throwIfAborted();
  if (
    !isMattermostId(channelId) ||
    addresses.length > channelPostEventBatchSize ||
    addresses.some(
      (row) =>
        row.channelId !== channelId ||
        !isMattermostId(row.postId) ||
        (row.rootId !== null &&
          (!isMattermostId(row.rootId) || row.rootId === row.postId)) ||
        (row.kind !== "edited" &&
          row.kind !== "deleted" &&
          row.kind !== "created"),
    )
  )
    throw new TypeError("Invalid changed channel post address.");
  const load = await writer.begin(channelId);
  const changes: PostChange[] = [];
  const observed: Post[] = [];
  const refused: string[] = [];
  const archived: string[] = [];
  try {
    for (const row of addresses) {
      signal.throwIfAborted();
      if (row.kind === "deleted") {
        changes.push({ kind: "remove", id: row.postId, channelId });
        continue;
      }
      try {
        const post = await api.getPost({ postId: row.postId }, { signal });
        if ((post.rootId || null) !== row.rootId)
          throw new TypeError("Unexpected channel post thread.");
        changes.push(
          channelPostChange(channelId, row.postId, post, {
            acknowledgementCoverage: "complete",
            reminderCoverage: "complete",
          }),
        );
        if (observePosts) observed.push(post);
      } catch (error) {
        // An edit can already have been overtaken by a deletion. Only the
        // addressed delete notice authorizes eviction from other cached pages.
        if (
          !(error instanceof ResponseError) ||
          ![403, 404].includes(error.response.status)
        )
          throw error;
        if (isArchivedPostResponse(error)) archived.push(row.postId);
        else if (error.response.status === 403) refused.push(row.postId);
        await error.response.body?.cancel().catch(() => {});
      }
    }
    signal.throwIfAborted();
  } catch (error) {
    await writer.cancel(load);
    throw error;
  }
  const stored = await writer.store(load, changes, archived);

  if (stored.kind === "applied" && !signal.aborted && observePosts) {
    const versions = new Map(
      stored.changes.flatMap((row) =>
        row.kind === "save" ? [[row.id, row.updateAt] as const] : [],
      ),
    );
    observePosts(
      observed.filter(
        (post) => post.id && versions.get(post.id) === post.updateAt,
      ),
    );
  }
  return {
    result: { kind: stored.kind },
    changes: stored.kind === "applied" ? stored.changes : [],
    ...(refused.length && { refused }),
    ...(stored.kind === "applied" &&
      stored.archived?.length && { archived: stored.archived }),
  };
}
