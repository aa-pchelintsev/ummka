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

export function firstTeamChannel(channels: readonly Channel[], locale: string) {
  const compare = new Intl.Collator(locale, { numeric: true }).compare;
  let first: Channel | undefined;
  for (const channel of channels) {
    if (channel.deleteAt || (channel.kind !== "O" && channel.kind !== "P"))
      continue;
    if (channel.kind === "O" && channel.name === "town-square") return channel;
    if (!first || compare(channel.displayName, first.displayName) < 0)
      first = channel;
  }
  return first ?? null;
}
