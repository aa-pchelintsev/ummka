import { useLayoutEffect, useState } from "react";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import type { ArchiveAction } from "./channel-archive-write.ts";
import { channelManagementAccess } from "./channel-management-access.ts";
import { useSidebarChannel } from "./use-sidebar-channel.ts";

type Channel = TeamSidebar["data"]["channels"][number];
type Owner = {
  scope: string;
  selection: string | undefined;
  requestId: number | undefined;
};
type Confirmation = Owner & {
  channel: Channel;
  opener: HTMLButtonElement;
  action: ArchiveAction;
};

export function useChannelArchiveDialog({
  scope,
  selection,
  requestId,
  visible,
  channel,
  members,
  permission,
  archivePolicy,
}: Owner & {
  visible: boolean;
  channel: Channel | null;
  members: readonly Channel[] | undefined;
  permission: Parameters<typeof channelManagementAccess>[0];
  archivePolicy: boolean | undefined;
}) {
  const [pending, setPending] = useState<Confirmation | null>(null);
  const dialog =
    visible &&
    pending?.scope === scope &&
    pending.selection === selection &&
    pending.requestId === requestId
      ? pending
      : null;
  useLayoutEffect(() => {
    if (pending && !dialog) setPending(null);
  }, [pending, dialog]);

  // A handoff can show a channel before the team publishes its membership.
  const current = useSidebarChannel(
    members,
    visible ? channel?.id : undefined,
    channel?.kind,
  );
  const confirmed = useSidebarChannel(
    members,
    dialog?.channel.id,
    dialog?.channel.kind,
  );
  function actionFor(
    row: Channel | undefined,
    deleteAt?: number,
  ): ArchiveAction | null {
    if (!row) return null;
    const access = channelManagementAccess(permission, {
      ...row,
      deleteAt: deleteAt ?? row.deleteAt,
    });
    if (access.archive === "allowed") return "archive";
    if (access.restore === "allowed" && archivePolicy !== false)
      return "restore";
    return null;
  }
  const action = actionFor(current);
  // A fresh membership can already reflect the write being confirmed.
  const allowed =
    dialog !== null &&
    actionFor(confirmed, dialog.channel.deleteAt) === dialog.action;

  function open(opener: HTMLButtonElement) {
    if (!action || !current) return;
    setPending({
      channel: current,
      scope,
      selection,
      requestId,
      opener,
      action,
    });
  }
  return { dialog, action, allowed, open, close: () => setPending(null) };
}
