import type { PendingPost } from "../mattermost/account-delivery.ts";
import type { LocalChannelWindow } from "../mattermost/local-history.ts";

import type { outgoingRowState } from "../mattermost/outgoing-row-state.ts";

export type OutgoingRow = PendingPost & {
  state: ReturnType<typeof outgoingRowState>;
};

type Saved = LocalChannelWindow["posts"][number];
export type TimelineMessage = { localId?: string } & (
  | (Saved & { outgoing?: never })
  | (Pick<
      Saved,
      "id" | "userId" | "createAt" | "editAt" | "message" | "isPinned"
    > & {
      outgoing: OutgoingRow;
    })
);

export type OutgoingPlacement = "timeline" | "afterGap" | "hidden";

/** Both inputs are newest first. The server owns tie order and SQLite owns the order of local attempts. */
export function conversationRows(
  history: readonly Saved[],
  pending: readonly OutgoingRow[],
  channelId: string,
  rootId: string | null,
  userId: string,
  placement: OutgoingPlacement,
  publishedKeys?: ReadonlyMap<string, string | null>,
) {
  const confirmed = new Map<string, PendingPost>();
  const scoped = pending.filter(
    (post) => post.channelId === channelId && post.rootId === rootId,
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
  for (const post of scoped) {
    const id =
      post.confirmedPostId ??
      echoes.get(post.pendingId) ??
      (post.state.kind === "sending" ? post.state.attempt.postId : undefined);
    if (id) confirmed.set(id, post);
  }

  const matched = new Set<string>();
  const matchedAttempts = new Set<string>();
  const pendingIds = new Set(scoped.map((row) => row.pendingId));
  const saved: TimelineMessage[] = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const post = history[i];
    const local = confirmed.get(post.id);
    const alias = publishedKeys?.get(post.id);
    // Only keep a retired key if no current attempt still owns it.
    const localId =
      local?.pendingId ?? (alias && !pendingIds.has(alias) ? alias : undefined);
    if (
      localId &&
      post.userId === userId &&
      post.channelId === channelId &&
      post.rootId === rootId
    ) {
      if (local) {
        // An HTTP response can identify the row before the native transaction
        // has attached its receipt. Only stored matches can retire the attempt.
        if (local.confirmedPostId || post.pendingPostId === local.pendingId)
          matched.add(post.id);
        matchedAttempts.add(local.pendingId);
      }
      saved.push(alias === null ? post : { ...post, localId });
    } else saved.push(post);
  }
  const messages: TimelineMessage[] = [];
  const afterGap: TimelineMessage[] = [];
  let index = 0;
  if (placement !== "hidden") {
    for (let i = scoped.length - 1; i >= 0; i--) {
      const post = scoped[i];
      if (matchedAttempts.has(post.pendingId)) continue;
      if (placement === "timeline") {
        while (index < saved.length && saved[index].createAt <= post.createdAt)
          messages.push(saved[index++]);
      }
      const target = placement === "afterGap" ? afterGap : messages;
      target.push({
        id: post.pendingId,
        createAt: post.createdAt,
        editAt: 0,
        isPinned: false,
        message: post.message,
        userId,
        outgoing: post,
      });
    }
  }
  while (index < saved.length) messages.push(saved[index++]);
  return { messages, afterGap, matched: [...matched] };
}
