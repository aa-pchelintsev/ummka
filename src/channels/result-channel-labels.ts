import type { Conversation } from "../mattermost/channel-profiles.ts";
import type { JoinedTeam } from "../mattermost/joined-teams.ts";

type Room = Conversation & { teamId?: string };
type Label = { title: string; kind: string; team?: string; current: boolean };

export function resultChannelLabels(
  ids: ReadonlySet<string>,
  local: ReadonlyMap<string, Room> | null,
  fetched: ReadonlyMap<string, Room>,
  name: (room: Conversation) => string,
  currentTeamId: string,
  teams: readonly JoinedTeam[],
) {
  const labels = new Map<string, Label>();
  for (const id of ids) {
    // A channel may have joined the sidebar while its lookup was pending.
    const room = local?.get(id) ?? fetched.get(id);
    if (!room) continue;
    const current = !("teamId" in room) || room.teamId === currentTeamId;
    const other =
      !current && room.teamId
        ? teams.find((team) => team.id === room.teamId)
        : undefined;
    labels.set(id, {
      title: name(room),
      kind: room.kind,
      current,
      ...(other && { team: other.displayName || other.name }),
    });
  }
  return labels;
}
