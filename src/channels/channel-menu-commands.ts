import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import {
  channelLeaveAction,
  channelLeaveRestriction,
} from "./channel-leave-action.ts";
import type { SidebarCommandContext } from "./SidebarCommands.tsx";
import { previewChannel, verifyChannelMute } from "./use-sidebar-actions.ts";

export function channelMenuCommands(
  { actions, connection, team, online, sessionIssue }: SidebarCommandContext,
  channel: TeamSidebar["data"]["channels"][number],
) {
  const { id, muted } = channel;
  const teamChannel = channel.kind === "O" || channel.kind === "P";
  const muteKeys = [`mute:${id}`];
  const pendingMute = actions.blocked(muteKeys);
  const muteNeedsCheck =
    teamChannel &&
    pendingMute?.phase === "retry" &&
    pendingMute.keys.length === 1;
  const muteDisabled = !online || Boolean(pendingMute && !muteNeedsCheck);
  const pending = actions.blocked([`leave:${id}`]);
  const canLeave = teamChannel && !channelLeaveRestriction(channel);
  return {
    id,
    mute: {
      muted,
      disabled: muteDisabled,
      needsCheck: muteNeedsCheck,
      activate(onVerified?: () => void) {
        if (muteDisabled) return false;
        if (muteNeedsCheck && pendingMute) {
          actions.retry(pendingMute);
          return true;
        }
        return actions.run({
          target: teamChannel ? "team" : "conversation",
          keys: muteKeys,
          verifyBeforeFeedback: teamChannel,
          preview: previewChannel(id, { muted: !muted }),
          write: (signal) =>
            connection.updateChannelNotifications(
              id,
              { markUnread: muted ? "all" : "mention" },
              signal,
            ),
          verify: teamChannel ? verifyChannelMute(id, !muted) : undefined,
          onVerified,
        });
      },
    },
    leave: canLeave
      ? {
          privateChannel: channel.kind === "P",
          pending,
          needsCheck: pending?.phase === "retry",
          disabled: !online || Boolean(pending && pending.phase !== "retry"),
          activate() {
            if (!online) return false;
            if (pending?.phase === "retry") {
              actions.retry(pending);
              return true;
            }
            return actions.run({
              ...channelLeaveAction(connection, team.id, id, sessionIssue),
              verifyBeforeFeedback: true,
            });
          },
        }
      : undefined,
  };
}
