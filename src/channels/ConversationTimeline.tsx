import { useLayoutEffect, useRef } from "react";
import { isMobile } from "../build-platform.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { ChannelTimeline, type TimelineProps } from "./ChannelTimeline.tsx";
import { OutgoingRecoveryActions } from "./OutgoingRowActions.tsx";
import type { TimelineViewport } from "./timeline-viewport.ts";
import {
  type OutgoingAccount,
  useConversationOutgoing,
} from "./use-conversation-outgoing.tsx";

type Props = TimelineProps & {
  connection: OutgoingAccount;
  userId: string;
  rootId?: string;
  latest: boolean;
  sessionIssue: (issue: "session" | "unauthorized") => void;
};
const noPosts: readonly LocalPost[] = [];

export function useChannelSwitchFade(
  channelId: string | null,
  hasPage: boolean,
  viewport: TimelineViewport,
) {
  const previous = useRef<string | null>(null);
  const pending = useRef(false);
  useLayoutEffect(() => {
    if (!channelId) return;
    if (previous.current !== channelId) {
      pending.current = previous.current !== null;
      previous.current = channelId;
    }
    if (!pending.current || !hasPage || !viewport.current) return;
    pending.current = false;
    if (
      isMobile ||
      !window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches
    )
      return;
    const animation = viewport.current.animate?.(
      [{ opacity: 0.55 }, { opacity: 1 }],
      { duration: 150, easing: "ease-out" },
    );
    return () => animation?.cancel();
  }, [channelId, hasPage, viewport]);
}

export function ConversationTimeline(props: Props) {
  return (
    <Conversation
      key={JSON.stringify([
        props.connection.rid,
        props.channelId,
        props.rootId,
      ])}
      {...props}
    />
  );
}

function Conversation({
  connection,
  userId,
  rootId,
  sessionIssue,
  latest,
  ...timeline
}: Props) {
  const outgoing = useConversationOutgoing({
    channelId: timeline.channelId,
    history: timeline.page?.posts ?? noPosts,
    locale: timeline.locale,
    connection,
    userId,
    rootId,
    sessionIssue,
    placement: latest ? "timeline" : "hidden",
  });
  return (
    <OutgoingRecoveryActions value={outgoing.recoveryActions}>
      <ChannelTimeline
        {...timeline}
        messages={outgoing.messages}
        ownName={outgoing.ownName}
        localNotice={outgoing.localNotice}
      />
    </OutgoingRecoveryActions>
  );
}
