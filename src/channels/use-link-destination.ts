import { type RefObject, useEffect, useEffectEvent, useRef } from "react";
import type { MessageNavigation } from "../entry/use-message-navigation.tsx";
import type { SystemPostRequest } from "../entry/use-system-permalink.tsx";
import type { LocalPost } from "../mattermost/local-history.ts";
import { linkDestinationFailure } from "./link-destination-status.ts";
import { observeLinkDestination } from "./observe-link-destination.ts";
import type { RemovedThreadRoot } from "./thread-reply-window.ts";
import {
  channelPositionVisible,
  focusedPostPosition,
  type LinkDestinationPosition,
  timelinePostPosition,
} from "./timeline-link-position.ts";
import type { useChannelTimeline } from "./use-channel-timeline.ts";
import type { WorkspaceRead } from "./workspace-data.ts";

export function useLinkDestination({
  host,
  position,
  systemPost,
  timeline: { status: timelineStatus, page: timelinePage, focus },
  panePost,
  confirmedThread,
  compact,
  chosen,
  directoryDenied,
  directoryStatus,
  settings,
  policyFailed,
  channelCovered,
  onReopen,
}: {
  host: RefObject<HTMLElement | null>;
  position: MessageNavigation["position"];
  systemPost?: SystemPostRequest;
  timeline: Pick<
    ReturnType<typeof useChannelTimeline>,
    "status" | "page" | "focus"
  >;
  panePost: LocalPost | RemovedThreadRoot | null | undefined;
  confirmedThread?: SystemPostRequest;
  compact: boolean;
  chosen: string | null;
  directoryDenied: boolean;
  directoryStatus: WorkspaceRead<unknown>["status"];
  settings: { collapsedThreads: boolean } | null;
  policyFailed: boolean;
  channelCovered: boolean;
  onReopen: (id: string) => void;
}) {
  const linkDestination = useRef<{
    request: SystemPostRequest;
    position: LinkDestinationPosition;
  }>(null);
  const reopenLandedConversation = useEffectEvent(onReopen);
  useEffect(() => {
    const request = position?.system;
    if (!request || request !== systemPost || request.signal.aborted) {
      const previous = linkDestination.current;
      if (previous && previous.request === systemPost)
        previous.request.showPendingActions();
      linkDestination.current = null;
      return;
    }
    const destination =
      linkDestination.current?.request === request
        ? linkDestination.current
        : { request, position: "absent" as LinkDestinationPosition };
    linkDestination.current = destination;
    const channelRequest =
      position.request.kind === "latest" ? position.request : undefined;
    const failure = linkDestinationFailure({
      timeline: timelineStatus,
      settingsReady: Boolean(settings),
      policyFailed,
      channel: channelRequest
        ? {
            status: directoryStatus,
            denied: directoryDenied,
            selected: chosen,
            hasPage: Boolean(timelinePage),
          }
        : null,
    });
    if (failure) {
      request.stop(failure);
      return;
    }
    const scene = host.current;
    const panes = scene?.querySelector<HTMLElement>(".channels-panes");
    if (!scene || !panes) return;
    const inThread = Boolean(focus?.focusedReply);
    const expectsThread =
      inThread ||
      (settings?.collapsedThreads &&
        position.request.kind === "focus" &&
        Boolean(position.request.post.rootId));
    const targetChannel =
      channelRequest?.channelId ??
      (position.request.kind === "focus"
        ? position.request.post.channelId
        : null);
    const destinationId = channelRequest?.channelId ?? request.target.postId;
    if (!destinationId) return;

    const destinationPosition = (): LinkDestinationPosition => {
      if (channelRequest) {
        return timelineStatus === "ready" &&
          chosen === channelRequest.channelId &&
          (!compact || panes.dataset.page === "conversation") &&
          !channelCovered &&
          channelPositionVisible(scene, channelRequest.channelId)
          ? "visible"
          : "absent";
      }
      if (!focus || focus.requestId !== position.request.requestId)
        return "absent";
      // Focus can move to the composer before the thread check finishes.
      if (!request.published) {
        if (
          chosen !== targetChannel ||
          (inThread && focus.focusedReply !== panePost)
        )
          return "absent";
        return timelinePostPosition(scene, destinationId, inThread);
      }
      return focusedPostPosition(scene, destinationId, inThread);
    };
    const check = () => {
      const page = panes.dataset.page;
      const covered =
        (page === "details" && (compact || expectsThread)) ||
        (compact &&
          (page === "navigation" || (channelRequest && page === "thread")));
      if (covered && chosen && chosen === targetChannel) {
        request.showPendingActions();
        return;
      }
      const location = destinationPosition();
      if (location === "visible") {
        if (inThread && confirmedThread !== request) return;
        if (position.reopenConversation && chosen)
          reopenLandedConversation(chosen);
        request.shown(destinationId);
        return;
      }
      if (
        destination.position === "visible" ||
        (destination.position === "positioned" && location === "absent")
      )
        request.showPendingActions();
    };
    const sample = () => {
      // Once seen, only the frame check needs fresh geometry. It still verifies
      // the destination before acknowledging a link or showing retry actions.
      if (destination.position === "visible") return;
      // The WebView can position the destination before its window has focus.
      const location = destinationPosition();
      if (location === "visible") destination.position = location;
      else if (destination.position === "absent") {
        // A modal can have intercepted the ready row's only focus attempt.
        destination.position =
          focus && document.querySelector("dialog[open]")
            ? "positioned"
            : location;
      }
    };
    return observeLinkDestination(scene, panes, request.signal, sample, check);
  }, [
    position,
    systemPost,
    focus,
    panePost,
    timelineStatus,
    confirmedThread,
    compact,
    chosen,
    directoryDenied,
    directoryStatus,
    timelinePage,
    settings,
    policyFailed,
    channelCovered,
    host,
  ]);
}
