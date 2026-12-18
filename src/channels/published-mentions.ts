import {
  type ChannelProfile,
  type NameFormat,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import type { PublishedInline } from "./published-post-document.ts";
export type PublishedMention = Extract<PublishedInline, { kind: "mention" }>;
type Group = { id: string; handle: string };
type Special = "all" | "channel" | "here";

function specialHandle(handle: string): Special | undefined {
  if (handle === "all" || handle === "channel" || handle === "here")
    return handle;
}

function* localCandidates(handle: string) {
  // A remote handle must never open the profile of a similarly named local user.
  if (handle.includes(":")) return;
  const base = handle.replace(/[._-]+$/u, "");
  if (!base || base.length > 64) return;
  const shortest = base.length + Number(!!specialHandle(base));
  for (let end = Math.min(64, handle.length); end >= shortest; end--)
    yield handle.slice(0, end);
}

export function hasKnownMentionPrefix(
  handle: string,
  known: (name: string) => boolean,
) {
  for (const name of localCandidates(handle))
    if (name !== handle && known(name)) return true;
  return false;
}

export function requestedMentionNames(handles: Iterable<string>) {
  const usernames = new Set<string>();
  for (const handle of handles)
    for (const name of localCandidates(handle)) usernames.add(name);
  return [...usernames].sort();
}

export function withMentionPrefix(name: string) {
  return name.startsWith("@") ? name : `@${name}`;
}

export function mentionDisplayName(
  profile: ChannelProfile,
  format: NameFormat,
) {
  return withMentionPrefix(teammateName(profile, format));
}

export function unclaimedGroupMentions(
  handles: readonly string[],
  unmatched: (name: string) => boolean,
) {
  return handles.filter((handle) => {
    const candidates = [...localCandidates(handle)];
    return candidates.length > 0 && candidates.every(unmatched);
  });
}

export function publishedMentionTarget(
  { handle }: PublishedMention,
  person: (name: string) => ChannelProfile | undefined,
  group: (name: string) => Group | undefined,
  unmatched: (name: string) => boolean,
) {
  const special = specialHandle(handle);
  if (special) return { kind: "special", handle: special } as const;
  const candidates = [...localCandidates(handle)];
  for (const name of candidates) {
    const profile = person(name);
    if (profile?.username === name && !profile.deleteAt)
      return { kind: "person", handle: name, profile } as const;
    if (!unmatched(name)) return;
  }
  for (const name of candidates) {
    const entry = group(name);
    if (entry?.handle === name)
      return { kind: "group", handle: name, group: entry } as const;
  }
  const trimmed = specialHandle(handle.replace(/[._-]+$/u, ""));
  if (trimmed) return { kind: "special", handle: trimmed } as const;
}
