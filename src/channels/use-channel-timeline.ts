import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type ChannelHistoryAccess,
  type ChannelVisitBoundary,
  createTimelineReader,
  type TimelineAccount,
  type TimelineRequest,
} from "./timeline-reader.ts";

export function useChannelTimeline(
  connection: TimelineAccount,
  teamId: string,
  channelId: string | null,
  collapsed: boolean | null,
  online: boolean,
  sessionIssue: (issue: "session" | "unauthorized") => void,
  request?: TimelineRequest,
  rememberedAccess?: ChannelHistoryAccess,
  visit?: ChannelVisitBoundary,
  visible = false,
) {
  const focus = request?.kind === "focus" ? request : undefined;
  const key = JSON.stringify([
    connection.rid,
    teamId,
    channelId,
    collapsed,
    request?.kind,
    request?.requestId,
    focus?.rid,
    focus?.teamId,
    focus?.post.channelId,
    focus?.post.id,
  ]);
  const owner = () => ({
    key,
    connection,
    reader: createTimelineReader(
      connection,
      teamId,
      channelId,
      collapsed,
      request,
      rememberedAccess,
      visit,
    ),
  });
  const [current, setCurrent] = useState(owner);
  if (current.key !== key || current.connection !== connection)
    setCurrent(owner);
  const { reader } = current;
  const state = useSyncExternalStore(reader.subscribe, reader.getSnapshot);
  useLayoutEffect(() => () => reader.stop(), [reader]);
  useLayoutEffect(() => reader.watchChanges(), [reader]);
  useLayoutEffect(() => reader.setVisible(visible), [visible, reader]);
  useLayoutEffect(() => reader.setOnline(online), [online, reader]);
  const report = useEffectEvent(sessionIssue);
  useEffect(() => {
    if (
      reader.getSnapshot().status === state.status &&
      (state.status === "session" || state.status === "unauthorized")
    )
      report(state.status);
  }, [state.status, reader]);
  return {
    ...state,
    initialUnreadId: reader.initialUnreadId,
    viewport: reader.viewport,
    getSnapshot: reader.getSnapshot,
    denyAccess: reader.denyAccess,
    restrictHistory: reader.restrictHistory,
    retry: reader.retry,
    prepareEdge: reader.prepareEdge,
    loadEdge: reader.loadEdge,
    loadUnread: reader.loadUnread,
    loadLatest: reader.loadLatest,
    showLatest: reader.showLatest,
  };
}
