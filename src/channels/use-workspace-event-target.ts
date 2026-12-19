import {
  type RefObject,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { isMobile } from "../build-platform.ts";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type {
  ChannelHistoryNotice,
  ChannelReactionNotice,
} from "../mattermost/account-channel-events.ts";
import type {
  LiveHistoryAccess,
  LocalPost,
} from "../mattermost/local-history.ts";
import { reconcileReadScopes } from "../mattermost/read-reconciliation.ts";
import type { useChannelVisit } from "./channel-visit.ts";
import { createLiveUnread } from "./live-unread.ts";
import {
  visibleReactionPostIds,
  watchReactionViewport,
} from "./reaction-viewport.ts";
import type { OpenThreadSession } from "./ThreadPane.tsx";
import {
  ChannelEventTargetContext,
  type OpenEventTarget,
} from "./use-account-post-observer.ts";
import type { useChannelTimeline } from "./use-channel-timeline.ts";
import type { useWorkspaceThreadInbox } from "./use-workspace-thread-inbox.ts";
import { deliverWorkspaceHistory } from "./workspace-history-delivery.ts";

// The visit owns unread markers. Register its event target only after the
// workspace has installed the history and catalog listeners for that visit.
export function useWorkspaceEventVisit({
  workspace,
  timeline,
  inbox,
  channelId,
  panePost,
  paneId,
  collapsedThreads,
  teamActive,
}: {
  workspace: TeamWorkspace;
  timeline: ReturnType<typeof useChannelTimeline>;
  inbox: ReturnType<typeof useWorkspaceThreadInbox>;
  channelId: string | null;
  panePost?: Pick<LocalPost, "channelId" | "id" | "rootId"> | null;
  paneId?: string;
  collapsedThreads?: boolean;
  teamActive: boolean;
}) {
  const { connection, team } = workspace;
  const eventChannel = inbox.visible ? panePost?.channelId : channelId;
  const eventRoot = panePost?.rootId ?? panePost?.id;
  const eventLocation =
    eventChannel && collapsedThreads !== undefined
      ? JSON.stringify([
          connection.rid,
          team.id,
          eventChannel,
          collapsedThreads,
          paneId,
          inbox.visible,
        ])
      : collapsedThreads !== undefined && teamActive
        ? team.id
        : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: A new timeline reader or sidebar surface starts a different reading visit.
  const channelUnread = useMemo(createLiveUnread, [
    timeline.viewport,
    eventChannel,
    inbox.visible,
  ]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Unread replies belong to this open thread visit.
  const threadUnread = useMemo(
    () => createLiveUnread(eventRoot),
    [connection, team.id, paneId, eventRoot, collapsedThreads, inbox.visible],
  );
  return {
    workspace,
    timeline,
    inbox,
    eventLocation,
    eventChannel,
    eventRoot,
    threadChannel: panePost?.channelId,
    collapsedThreads,
    channelUnread,
    threadUnread,
  };
}

type WorkspaceEvents = {
  visit: ReturnType<typeof useWorkspaceEventVisit>;
  host: RefObject<HTMLElement | null>;
  eventThread: RefObject<OpenThreadSession | null>;
  readingBlocked: boolean;
  channelVisit: ReturnType<typeof useChannelVisit>;
  onThreadDeleted: (channelId: string, rootId: string) => void;
  onHistoryAccess: (channelId: string, access: LiveHistoryAccess) => void;
  onForbidden: (
    channelId: string,
    reader: OpenThreadSession["reader"] | null,
  ) => void;
};

export function useWorkspaceEventTarget({
  visit,
  host,
  eventThread,
  readingBlocked,
  channelVisit,
  onThreadDeleted,
  onHistoryAccess,
  onForbidden,
}: WorkspaceEvents) {
  const {
    workspace,
    timeline,
    inbox,
    eventLocation,
    eventChannel,
    eventRoot,
    threadChannel,
    collapsedThreads,
    channelUnread,
    threadUnread,
  } = visit;
  const { connection, team, userId } = workspace;
  const events = useContext(ChannelEventTargetContext);
  const eventSlot = events?.active;
  const retryEvents = events?.retry;
  const visibleReactionPosts = useEffectEvent(() =>
    eventChannel
      ? visibleReactionPostIds(
          inbox.visible ? null : timeline.viewport.current,
          eventThread.current?.reader.channelId === eventChannel
            ? host.current?.querySelector<HTMLElement>(".thread-feed")
            : null,
        )
      : new Set<string>(),
  );
  const reactionViewportChanged =
    useRef<(recheckVisible?: boolean) => void>(undefined);
  useLayoutEffect(() => {
    if (timeline.page) reactionViewportChanged.current?.();
  }, [timeline.page]);
  async function receiveHistory(
    notice: ChannelHistoryNotice | ChannelReactionNotice,
    signal: AbortSignal,
  ) {
    if (!eventChannel || collapsedThreads === undefined) return;
    const thread = eventThread.current?.reader;
    const activeReader =
      thread?.channelId === eventChannel && thread.rootId === eventRoot
        ? thread
        : null;
    if (inbox.visible && !activeReader) return;
    if (notice.kind === "reactions") {
      const visible = visibleReactionPosts();
      connection.refreshLivePostReactions(
        notice.addresses.filter(
          ({ channelId, postId }) =>
            channelId === eventChannel && visible.has(postId),
        ),
        signal,
      );
      return;
    }

    return deliverWorkspaceHistory(
      connection,
      {
        channelId: eventChannel,
        collapsedThreads,
        userId,
        timeline,
        thread: activeReader,
        threadOnly: inbox.visible,
        replies: host.current?.querySelector<HTMLElement>(".thread-feed"),
        channelUnread,
        threadUnread,
        onThreadDeleted: (rootId) => onThreadDeleted(eventChannel, rootId),
        onHistoryAccess(access) {
          signal.throwIfAborted();
          inbox.windows?.restrictWindows(eventChannel, access);
          onHistoryAccess(eventChannel, access);
        },
        onReconciled: () => reactionViewportChanged.current?.(true),
        onForbidden: () => onForbidden(eventChannel, activeReader),
      },
      notice,
      signal,
    );
  }
  const receive = useEffectEvent<OpenEventTarget["apply"]>(
    async (notice, signal, accountSignal) => {
      if (
        notice.kind === "followedThreadsChanged" ||
        notice.kind === "postActivity"
      ) {
        if (
          notice.kind === "followedThreadsChanged" &&
          notice.change === "following"
        )
          eventThread.current?.following?.confirmMembership(
            notice.threadId,
            notice.following,
          );
        if (
          notice.kind === "postActivity" &&
          notice.post &&
          !inbox.visible &&
          collapsedThreads !== undefined
        ) {
          const post = notice.post;
          if (post.kind === "deleted")
            channelVisit.cancelPost(post.channelId, post.postId);
          else
            channelVisit.awaitPost(
              post.channelId,
              post.postId,
              post.rootId,
              post.visit,
            );
        }
        if (notice.kind === "followedThreadsChanged" || notice.deletedReply)
          inbox.refreshAfterActivity();
        return;
      }
      if (notice.kind === "channelReadIntent") {
        if (notice.scope === "channelUnread")
          channelVisit.remoteUnread(notice.channelId, notice.lastViewedAt);
        else channelVisit.remoteViews(notice.channelTimes);
        return;
      }
      if (notice.kind === "ownReadChange") {
        if (
          notice.scope !== "channelViews" &&
          notice.scope !== "channelUnread"
        ) {
          // A shared D/G thread can be marked from any team. Read this team's
          // signed list and totals even when the event names another team.
          await inbox.model?.refreshReadState(signal, accountSignal);
        }
        return;
      }
      const history = receiveHistory(notice, signal);
      if (notice.kind === "reconcile") {
        eventThread.current?.following?.reconcile();
        await reconcileReadScopes(signal, [
          history,
          inbox.model?.refreshReadState(signal, accountSignal),
        ]);
      } else await history;
    },
  );
  const recheckRemoteUnread = useEffectEvent(() =>
    channelVisit.recheckRemoteUnread(),
  );
  const beginMemberRead = useEffectEvent(() => channelVisit.beginMemberRead());
  const suppressDesktopNotification = useEffectEvent<
    OpenEventTarget["suppressDesktopNotification"]
  >(({ account, teamId, channelId, rootId, force }) => {
    if (
      force ||
      isMobile ||
      account !== connection ||
      account.lifetime.aborted ||
      (teamId !== "" && teamId !== team.id) ||
      readingBlocked ||
      document.visibilityState !== "visible" ||
      document.querySelector("dialog[open]") ||
      !document.hasFocus()
    )
      return false;
    const scene = host.current;
    if (!scene) return false;
    const thread = rootId !== null && collapsedThreads !== false;
    if (
      thread &&
      (collapsedThreads !== true ||
        threadChannel !== channelId ||
        eventRoot !== rootId)
    )
      return false;
    const feeds = scene.querySelectorAll<HTMLElement>(
      thread
        ? ".channels-thread .thread-feed"
        : ".channels-conversation .timeline-scroll[data-channel-id]",
    );
    return Array.from(feeds).some((feed) => {
      if (
        (!thread && feed.dataset.channelId !== channelId) ||
        feed.closest("[hidden], [inert]")
      )
        return false;
      const bounds = feed.getBoundingClientRect();
      return (
        Math.min(window.innerWidth, bounds.right) > Math.max(0, bounds.left) &&
        Math.min(window.innerHeight, bounds.bottom) > Math.max(0, bounds.top)
      );
    });
  });
  useLayoutEffect(() => {
    if (!eventSlot || !eventLocation) return;
    const owner = new AbortController();
    const target: OpenEventTarget = {
      channelId: eventChannel,
      beginMemberRead: () => beginMemberRead(),
      recheckRemoteUnread: () => recheckRemoteUnread(),
      signal: owner.signal,
      apply: (...args: Parameters<OpenEventTarget["apply"]>) =>
        receive(...args),
      suppressDesktopNotification: (address) =>
        !owner.signal.aborted && suppressDesktopNotification(address),
    };
    eventSlot.current = target;
    retryEvents?.();
    const reactions = watchReactionViewport({
      host: host.current,
      timeline: timeline.viewport,
      reader: eventThread.current?.reader,
      visible: () => visibleReactionPosts(),
      refresh(postIds) {
        if (eventChannel)
          connection.refreshLivePostReactions(
            postIds.map((postId) => ({ channelId: eventChannel, postId })),
            owner.signal,
          );
      },
    });
    reactionViewportChanged.current = reactions.check;
    return () => {
      reactions.stop();
      if (reactionViewportChanged.current === reactions.check)
        reactionViewportChanged.current = undefined;
      if (eventSlot.current === target) eventSlot.current = null;
      owner.abort();
    };
  }, [
    eventSlot,
    eventLocation,
    eventChannel,
    retryEvents,
    connection,
    timeline.viewport,
    host,
    eventThread,
  ]);
}
