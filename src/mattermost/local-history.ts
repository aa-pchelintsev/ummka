import type { channelPostChanges } from "./channel-post-records.ts";

import type { CardRevision } from "./integration-cards.ts";

type Saved = Extract<
  ReturnType<typeof channelPostChanges>[number],
  { kind: "save" }
>;
// The local history IPC allows up to 200 posts in one window.
export const localHistoryWindowLimit = 200;
// The thread IPC bounds replies separately from the root.
export const localThreadWindowLimit = 120;

type ChannelScope = { channelId: string; collapsedThreads: boolean };

export type ChannelWindowQuery = ChannelScope &
  (
    | { kind: "latest"; limit: number; includeHistorical?: true }
    | { kind: "unread"; lastViewedAt: number; newer: number; older: number }
    | {
        kind: "around";
        postId: string;
        newer: number;
        older: number;
        visitedPosts?: readonly string[];
      }
    | {
        kind: "aroundFirst";
        newestFirst?: boolean;
        candidates: readonly string[];
        newer: number;
        older: number;
      }
  );

type ThreadCursor = { id: string; createAt: number };
export type ThreadWindowQuery = ChannelScope & {
  teamId: string;
  rootId: string;
  limit: number;
  position:
    | { kind: "latest"; includeOpen?: true }
    | { kind: "oldestInLatest" }
    | { kind: "around"; postId: string }
    | { kind: "unread"; lastViewedAt: number }
    | { kind: "before" | "after" | "aroundCursor"; cursor: ThreadCursor };
};
export type ThreadWindowEdge =
  | { kind: "end" | "restricted" }
  | { kind: "remote" | "local"; cursor: ThreadCursor }
  | { kind: "pendingTail"; cursor: ThreadCursor | null }
  | { kind: "time"; fromCreateAt: number };
export type LocalThreadWindow =
  | { kind: "missing" }
  | {
      kind: "unavailable";
      reason: "team" | "channel" | "deleted" | "root" | "reply";
    }
  | {
      kind: "ready";
      root: LocalPost;
      replies: LocalPost[];
      up: ThreadWindowEdge;
      down: ThreadWindowEdge;
    };

type Edge = { kind: "end" | "unknown" } | { kind: "more"; postId: string };

export type LocalPost = Omit<Saved, "kind"> & {
  cardRevision?: CardRevision;
  hasSavedEventReply?: true;
  channelMentionsObservation?: string;
  threadSummaryObservation?: string;
  reactionObservation?: string;
  reminderObservation?: string;
  reminderUpdateAt?: number;
};

export interface LocalChannelWindow {
  gapsBefore?: string[];
  posts: LocalPost[];
  newer: Edge;
  older: Edge;
  firstInaccessiblePostTime: number;
}

type HiddenPost = { kind: "unavailable" | "body"; postId: string };
export type LiveHistoryAccess =
  | { kind: "cutoff"; time: number; rootId?: string }
  | HiddenPost;
export type HiddenPosts = Map<string, HiddenPost["kind"]>;

export function hidePost(hidden: HiddenPosts, access: HiddenPost) {
  const prior = hidden.get(access.postId);
  if (prior === "unavailable" || prior === access.kind) return false;
  hidden.set(access.postId, access.kind);
  return true;
}

export function isPostHidden(
  hidden: HiddenPosts,
  id: string,
  root: string | null,
) {
  return (
    hidden.has(id) || (root !== null && hidden.get(root) === "unavailable")
  );
}

export function withheldBodies(
  ids?: readonly string[],
): LiveHistoryAccess[] | undefined {
  return ids?.map((postId) => ({ kind: "body", postId }));
}
