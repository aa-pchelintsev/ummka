import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { directPartnerId } from "../mattermost/channel-profiles.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { openingChannel } from "./workspace-data.ts";

export async function desktopCloseDestination(
  { connection, userId }: TeamWorkspace,
  sidebar: TeamSidebar,
  closedId: string,
  language: EntryLanguage,
  collapsedThreads: boolean,
  current: () => boolean,
) {
  const channels = sidebar.data.channels.filter(
    (room) => !room.deleteAt && room.id !== closedId,
  );
  const first = openingChannel(
    {
      selectedChannel: null,
      data: { ...sidebar.data, channels },
    },
    language,
  );
  if (first) return first.id;
  if (!channels.length) return null;

  const settings = await connection.readWorkspaceSettings().catch(() => null);
  if (!settings || !current()) return null;

  const { preferences, conversationVisibility } = settings;
  const candidates: string[] = [];
  for (const room of channels) {
    const peer = room.kind === "D" && directPartnerId(room.name, userId);
    const shown = peer
      ? (conversationVisibility?.directShown[peer] ??
        preferences?.directShown[peer])
      : room.kind === "G" &&
        (conversationVisibility?.groupShown[room.id] ??
          preferences?.groupShown[room.id]);
    if (shown) candidates.push(room.id);
  }
  if (!candidates.length) return null;
  return connection
    .firstReadableChannel(candidates, collapsedThreads)
    .catch(() => null);
}
