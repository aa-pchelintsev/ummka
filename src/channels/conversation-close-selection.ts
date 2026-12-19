import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { directPartnerId } from "../mattermost/channel-profiles.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { openingChannel } from "./workspace-data.ts";

type CloseContext = {
  id: string;
  language: EntryLanguage;
  collapsedThreads: boolean;
  current: () => boolean;
};

async function desktopCloseDestination(
  { connection, userId }: TeamWorkspace,
  sidebar: TeamSidebar,
  { id: closedId, language, collapsedThreads, current }: CloseContext,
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

// Capture the selection before the visibility write. The returned action runs
// only once the server or a subsequent check has confirmed the close.
export async function prepareCloseSelection(
  workspace: TeamWorkspace,
  options: CloseContext & {
    fromDrafts: boolean;
    compact: boolean;
    apply: (target: string | null) => void;
  },
) {
  const { id, fromDrafts, compact, current, apply } = options;
  const { connection, team, messages } = workspace;
  const stored = current()
    ? await messages
        .enqueue(() => connection.readTeamSidebar(team.id))
        .catch(() => null)
    : null;
  const prior = stored?.selection;
  if (current() && !prior) return null;

  return async () => {
    if (
      !current() ||
      !stored ||
      !prior ||
      (fromDrafts && prior.kind === "initial") ||
      prior.kind === "list" ||
      (prior.kind === "channel" && prior.channelId !== id)
    )
      return true;

    const target = compact
      ? null
      : await desktopCloseDestination(workspace, stored, options);
    if (!current()) return true;
    const destination = target
      ? { kind: "channel" as const, channelId: target }
      : { kind: "list" as const };
    return messages
      .enqueue(async () => {
        if (!current()) return true;
        const applied = await connection.replaceSidebarSelection(
          team.id,
          prior.version,
          destination,
        );
        if (applied && current()) apply(target);
        return true;
      })
      .catch(() => !current());
  };
}
