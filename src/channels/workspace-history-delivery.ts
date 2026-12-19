import type { ChannelHistoryNotice } from "../mattermost/account-channel-events.ts";
import type { LiveHistoryAccess } from "../mattermost/local-history.ts";
import {
  createUnreadDelivery,
  type LiveUnread,
  unreadViewportPosition,
} from "./live-unread.ts";
import { applyOpenChannelEvents } from "./open-channel-events.ts";
import type { openThreadReplyWindow } from "./thread-reply-window.ts";
import { measureTimeline } from "./timeline-viewport.ts";
import type { useChannelTimeline } from "./use-channel-timeline.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

type HistoryVisit = {
  channelId: string;
  collapsedThreads: boolean;
  userId: string;
  timeline: Pick<
    ReturnType<typeof useChannelTimeline>,
    "viewport" | "getSnapshot"
  >;
  thread: ReturnType<typeof openThreadReplyWindow> | null;
  threadOnly: boolean;
  replies?: HTMLElement | null;
  channelUnread: LiveUnread;
  threadUnread: LiveUnread;
  onThreadDeleted: (rootId: string) => void;
  onHistoryAccess: (access: LiveHistoryAccess) => void;
  onForbidden: () => void;
  onReconciled: () => void;
};

export async function deliverWorkspaceHistory(
  connection: WorkspaceConnection,
  visit: HistoryVisit,
  notice: ChannelHistoryNotice,
  signal: AbortSignal,
) {
  const { channelId, collapsedThreads, timeline, thread, threadOnly, replies } =
    visit;
  const pane = threadOnly ? null : timeline.viewport.current;
  const place = pane ? measureTimeline(pane) : undefined;
  const visibleIds =
    place?.anchors.filter((row) => row.published).map((row) => row.id) ?? [];

  const replyAnchors = replies?.clientHeight
    ? measureTimeline(replies).anchors
    : [];
  const firstVisibleReply = replyAnchors.find(
    (row) => row.published && row.id !== thread?.rootId,
  )?.id;
  const channelBefore = threadOnly ? null : timeline.getSnapshot().page;
  let channelBaseline = channelBefore;
  const threadBefore = thread?.getSnapshot();
  const reconcile = notice.kind === "reconcile";
  const recovered = reconcile && notice.recoverUnreadChannel === channelId;
  const addresses = notice.kind === "posts" ? notice.changes : [];
  const channelChanges = addresses.filter(
    (row) => row.channelId === channelId && (!collapsedThreads || !row.rootId),
  );
  const threadChanges = addresses.filter(
    (row) =>
      thread &&
      row.channelId === channelId &&
      (row.rootId === thread.rootId ||
        (row.kind === "deleted" && row.postId === thread.rootId)),
  );
  const threadAtEnd = threadBefore?.down.status === "end";
  const delivery = createUnreadDelivery();
  let threadPageCommitted = false;
  // The same history read that refreshes the open timeline provides the
  // author and timestamp. Only use commits from this delivery attempt.
  const unwatch = !threadOnly
    ? connection.subscribeToChannelHistory(channelId, (source, rows, order) => {
        if (source !== signal || signal.aborted || !rows) return;
        delivery.add(rows, order);
        // A saved window can appear while the signed delivery is held.
        channelBaseline ??= timeline.getSnapshot().page;
      })
    : undefined;
  let outcome: Awaited<ReturnType<typeof applyOpenChannelEvents>>;
  try {
    outcome = await applyOpenChannelEvents(
      connection,
      {
        channelId,
        collapsedThreads,
        page: channelBefore,
        visibleIds,
        firstVisibleReply,
        thread,
        threadOnly,
        onThreadPage(before, received, extendsKnownTail, removed) {
          threadPageCommitted = true;
          visit.threadUnread.record(
            reconcile
              ? {
                  kind: recovered ? "recovered-page" : "signed-page",
                  removed,
                }
              : threadChanges,
            received,
            before,
            visit.userId,
            unreadViewportPosition(replies, "thread"),
            extendsKnownTail,
          );
        },
        onThreadDeleted: visit.onThreadDeleted,
        onHistoryAccess: visit.onHistoryAccess,
      },
      notice,
      signal,
    );
  } finally {
    unwatch?.();
  }
  signal.throwIfAborted();
  if (outcome === "forbidden") {
    visit.onForbidden();
    return;
  }
  if (reconcile) visit.onReconciled();
  if (channelBaseline && (channelChanges.length || recovered))
    visit.channelUnread.record(
      recovered ? { kind: "recovered-page" } : channelChanges,
      delivery.posts(collapsedThreads),
      channelBaseline.posts,
      visit.userId,
      unreadViewportPosition(timeline.viewport.current, "channel"),
      delivery.hasPosts(),
    );
  if (!threadPageCommitted && threadBefore && thread && threadChanges.length)
    visit.threadUnread.record(
      threadChanges,
      thread.getSnapshot().replies,
      threadBefore.replies,
      visit.userId,
      unreadViewportPosition(replies, "thread"),
      threadAtEnd && threadBefore.savedAuthorsPrepared === true,
    );
}
