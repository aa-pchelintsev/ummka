import type { LocalPending } from "../mattermost/account-membership.ts";
import {
  type ChannelMembership,
  ChannelMembershipChanged,
} from "../mattermost/own-channel-membership.ts";
import { sidebarCategoryCopy } from "./sidebar-category-copy.ts";
import type { SidebarActions } from "./use-sidebar-actions.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

export function channelLeaveRestriction(channel: {
  name: string;
  groupConstrained?: boolean;
}) {
  if (channel.name === "town-square") return "default";
  return channel.groupConstrained ? "group" : null;
}

export function channelLeaveAction(
  connection: WorkspaceConnection,
  teamId: string,
  id: string,
  sessionIssue: (issue: "unauthorized") => void,
  refused?: (reason: string | null) => void,
  beforeWrite?: () => Promise<void>,
): Parameters<SidebarActions["run"]>[0] {
  let local: LocalPending | undefined;
  let departed = false;
  let confirmedAbsent = false;
  return {
    target: "team",
    keys: ["leave:" + id],
    departure: { channelId: id, confirmed: () => confirmedAbsent },
    preview: (data) => ({
      ...data,
      channels: data.channels.filter((row) => row.id !== id),
    }),
    async write(signal) {
      const result = await connection.changeOwnMembership(
        { kind: "channel", id, teamId },
        "leave",
        signal,
        ...(beforeWrite ? ([beforeWrite] as const) : []),
      );
      if (result.kind === "unauthorized") sessionIssue("unauthorized");
      if (result.kind === "refused") refused?.(result.refusal.message);
      if (result.kind === "refused" || result.kind === "unauthorized")
        return false;
      confirmedAbsent =
        result.kind === "applied" || result.kind === "localPending";
      departed = result.kind === "applied" && !("local" in result);
      if (result.kind === "localPending") local = result;
      return true;
    },
    async verify(signal, { catalog, report, language }, publish) {
      const membership = await connection.readOwnChannelMembership(
        teamId,
        id,
        signal,
      );
      signal.throwIfAborted();
      async function publishMembership(observed: ChannelMembership) {
        if (observed === "absent" && !confirmedAbsent) {
          confirmedAbsent = true;
          publish();
        }
        if (local) {
          const receipt = local;
          if (observed === "absent") {
            try {
              const result = await receipt.retryLocal();
              if (result.kind === "localPending") return false;
              departed = result.kind === "applied";
            } catch (error) {
              local = undefined; // retryLocal releases terminal receipts.
              throw error;
            }
          }
          await receipt.release();
          local = undefined;
        }
        if (observed === "member" || !departed) {
          if (
            !(await connection.reconcileChannelMembership(
              teamId,
              id,
              observed,
              signal,
            ))
          )
            return false;
          departed = observed === "absent";
        }
        if (
          !(await catalog.refresh(signal, undefined, {
            channelId: id,
            state: observed,
          }))
        )
          return false;
        return observed === "member"
          ? () =>
              report(sidebarCategoryCopy[language].membershipActive, {
                tone: "error",
              })
          : true;
      }
      try {
        return await publishMembership(membership);
      } catch (error) {
        if (!(error instanceof ChannelMembershipChanged)) throw error;
        // The signed catalog saw a change since the preceding membership read.
        // Reconcile it before issuing a new sidebar ticket.
        return publishMembership(error.observed);
      }
    },
  };
}
