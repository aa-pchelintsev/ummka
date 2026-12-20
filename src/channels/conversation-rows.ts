import type { PendingPost } from "../mattermost/account-delivery.ts";
import type { LocalChannelWindow } from "../mattermost/local-history.ts";

import type { outgoingRowState } from "../mattermost/outgoing-row-state.ts";

export type OutgoingRow = PendingPost & {
  state: ReturnType<typeof outgoingRowState>;
};

type Saved = LocalChannelWindow["posts"][number];
export type TimelineMessage = { localId?: string; articleKey?: string } & (
  | (Saved & { outgoing?: never })
  | (Pick<
      Saved,
      "id" | "userId" | "createAt" | "editAt" | "message" | "isPinned"
    > & {
      outgoing: OutgoingRow;
    })
);

export function articleKey(post: TimelineMessage) {
  return post.articleKey ?? post.localId ?? post.id;
}

// A receipt can move the reading anchor independently of the React key.
// Keep only the last projection of each immutable source message.
const projectedRows = new WeakMap<TimelineMessage, TimelineMessage>();

export function withArticleIdentity(
  row: TimelineMessage,
  key: string,
  localId?: string,
): TimelineMessage {
  if (articleKey(row) === key && row.localId === localId) return row;
  const previous = projectedRows.get(row);
  if (previous?.articleKey === key && previous.localId === localId)
    return previous;
  const result = { ...row, articleKey: key, localId };
  projectedRows.set(row, result);
  return result;
}

export type OutgoingPlacement = "timeline" | "afterGap" | "hidden";

export type OutgoingMessage = Extract<
  TimelineMessage,
  { outgoing: OutgoingRow }
>;

export function outgoingMessage(
  post: OutgoingRow,
  userId: string,
): OutgoingMessage {
  return {
    id: post.pendingId,
    createAt: post.createdAt,
    editAt: 0,
    isPinned: false,
    message: post.message,
    userId,
    outgoing: post,
  };
}

/** Both inputs are newest first. The server owns tie order and SQLite owns the order of local attempts. */
export function conversationRows(
  history: readonly Saved[],
  pending: readonly OutgoingMessage[],
  channelId: string,
  rootId: string | null,
  userId: string,
  placement: OutgoingPlacement,
) {
  const confirmed = new Map<string, PendingPost>();
  const scoped = pending.filter(
    ({ outgoing }) =>
      outgoing.channelId === channelId && outgoing.rootId === rootId,
  );
  // Prefer a stored pairing if a retry created another server post.
  const echoes = new Map<string, string>();
  if (scoped.length)
    for (const row of history)
      if (
        row.pendingPostId &&
        row.userId === userId &&
        row.channelId === channelId &&
        row.rootId === rootId
      )
        echoes.set(row.pendingPostId, row.id);
  for (const { outgoing: post } of scoped) {
    const id =
      post.confirmedPostId ??
      echoes.get(post.pendingId) ??
      (post.state.kind === "sending" ? post.state.attempt.postId : undefined);
    if (id) confirmed.set(id, post);
  }

  const matched = new Set<string>();
  const matchedAttempts = new Set<string>();
  const saved: TimelineMessage[] = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const post = history[i];
    const local = confirmed.get(post.id);
    if (
      local &&
      post.userId === userId &&
      post.channelId === channelId &&
      post.rootId === rootId
    ) {
      // An HTTP response can identify the row before the native transaction
      // has attached its receipt. Only stored matches can retire the attempt.
      if (local.confirmedPostId || post.pendingPostId === local.pendingId)
        matched.add(post.id);
      matchedAttempts.add(local.pendingId);
      saved.push(withArticleIdentity(post, local.pendingId, local.pendingId));
    } else saved.push(post);
  }
  const messages: TimelineMessage[] = [];
  const afterGap: TimelineMessage[] = [];
  let index = 0;
  if (placement !== "hidden") {
    for (let i = scoped.length - 1; i >= 0; i--) {
      const post = scoped[i].outgoing;
      if (matchedAttempts.has(post.pendingId)) continue;
      if (placement === "timeline") {
        while (index < saved.length && saved[index].createAt <= post.createdAt)
          messages.push(saved[index++]);
      }
      const target = placement === "afterGap" ? afterGap : messages;
      target.push(scoped[i]);
    }
  }
  while (index < saved.length) messages.push(saved[index++]);
  return { messages, afterGap, matched: [...matched] };
}
