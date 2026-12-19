import type { useChannelTimeline } from "./use-channel-timeline.ts";
import type { WorkspaceRead } from "./workspace-data.ts";

type DestinationStatus = {
  timeline: ReturnType<typeof useChannelTimeline>["status"];
  settingsReady: boolean;
  policyFailed: boolean;
  channel: {
    status: WorkspaceRead<unknown>["status"];
    denied: boolean;
    selected: string | null;
    hasPage: boolean;
  } | null;
};

export function linkDestinationFailure({
  timeline,
  settingsReady,
  policyFailed,
  channel,
}: DestinationStatus) {
  switch (timeline) {
    case "inaccessible":
      return "archived";
    case "forbidden":
    case "unavailable":
      return "unavailable";
    case "offline":
    case "network":
    case "storage":
    case "superseded":
    case "positionLost":
      return "failed";
  }
  if (!settingsReady && (policyFailed || channel?.status === "network"))
    return "failed";
  // A post link waits for its own row, independent of the directory selection.
  if (!channel) return null;
  if (channel.denied || (channel.status === "ready" && !channel.selected))
    return "unavailable";
  if (
    (timeline === "ready" && !channel.hasPage) ||
    channel.status === "storage"
  )
    return "failed";
  return null;
}
