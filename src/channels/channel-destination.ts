import type { ChannelPermission } from "../mattermost/channel-permissions.ts";
import {
  type ChannelProfile,
  hasDeactivatedPartner,
} from "../mattermost/channel-profiles.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";

type Channel = TeamSidebar["data"]["channels"][number];

export function openingChannel(snapshot: TeamSidebar, locale: string) {
  const { channels } = snapshot.data;
  if (snapshot.selectedChannel) {
    const saved = channels.find(
      (channel) => channel.id === snapshot.selectedChannel,
    );
    if (saved) return saved;
  }
  return firstTeamChannel(channels, locale);
}

function isTownSquare(channel: Channel) {
  return channel.kind === "O" && channel.name === "town-square";
}

export function firstTeamChannel(channels: readonly Channel[], locale: string) {
  const compare = new Intl.Collator(locale, { numeric: true }).compare;
  let first: Channel | undefined;
  for (const channel of channels) {
    if (channel.deleteAt || (channel.kind !== "O" && channel.kind !== "P"))
      continue;
    if (isTownSquare(channel)) return channel;
    if (!first || compare(channel.displayName, first.displayName) < 0)
      first = channel;
  }
  return first ?? null;
}

export function channelAfterClose({
  channels,
  closedId,
  recent,
  userId,
  profiles,
  canJoin,
  locale,
}: {
  channels: readonly Channel[];
  closedId: string | null;
  recent: ReadonlySet<string>;
  userId: string;
  profiles: ReadonlyMap<string, Pick<ChannelProfile, "deleteAt">>;
  canJoin: ChannelPermission;
  locale: string;
}) {
  const available = channels.filter(
    (room) =>
      room.id !== closedId &&
      !room.deleteAt &&
      !hasDeactivatedPartner(room, userId, profiles),
  );
  const ids = new Set(available.map((room) => room.id));
  // Recent entries are kept in visit order, oldest first.
  let previous: string | undefined;
  for (const id of recent) {
    if (ids.has(id)) previous = id;
  }
  if (previous) return previous;

  return canJoin === "denied"
    ? firstTeamChannel(available, locale)?.id
    : available.find(isTownSquare)?.id;
}
