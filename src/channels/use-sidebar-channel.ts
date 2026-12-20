import { useMemo } from "react";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";

type Channel = TeamSidebar["data"]["channels"][number];

// Each caller supplies its own snapshot. Projected rows cannot prove membership.
export function useSidebarChannel(
  channels: readonly Channel[] | undefined,
  id: string | null | undefined,
  kind?: Channel["kind"],
) {
  return useMemo(
    () =>
      id == null
        ? undefined
        : channels?.find(
            (room) =>
              room.id === id && (kind === undefined || room.kind === kind),
          ),
    [channels, id, kind],
  );
}
