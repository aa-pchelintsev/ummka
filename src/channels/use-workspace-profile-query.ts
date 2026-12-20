import { useMemo } from "react";
import {
  addGroupUsernames,
  directPartnerId,
} from "../mattermost/channel-profiles.ts";
import type { LocalChannelWindow } from "../mattermost/local-history.ts";
import { isMattermostId } from "../mattermost/model-fields.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import type { VisibleProfileQuery } from "../mattermost/visible-profiles.ts";
import type { WorkspacePreferences } from "../mattermost/workspace-preferences.ts";
import { workspaceProfileQuery } from "./workspace-data.ts";

type Channel = TeamSidebar["data"]["channels"][number];
type Author = { userId?: string };
type Sources = {
  userId: string;
  sidebar: TeamSidebar | null;
  policy: WorkspacePreferences | null;
  page: LocalChannelWindow | null;
  resultChannels: ReadonlySet<string>;
  drafts?: readonly { channelId: string }[];
  draftChannelId?: string;
  personalChannel?: Channel | null;
  inboxRows?:
    | readonly {
        post?: { userId: string } | null;
        participantIds: readonly string[];
      }[]
    | null;
  collectionItems?: readonly Author[];
  reactionItems?: readonly (Author & {
    reactions?: readonly { userId: string }[];
  })[];
  searchItems?: readonly Author[];
  missingRooms: ReadonlySet<string>;
  extraRooms: ReadonlyMap<
    string,
    Pick<Channel, "kind" | "name" | "displayName">
  >;
};

function addAuthors(ids: Set<string>, posts: readonly Author[] | undefined) {
  for (const post of posts ?? [])
    if (isMattermostId(post.userId)) ids.add(post.userId);
}

export function useWorkspaceProfileQuery({
  userId,
  sidebar,
  policy,
  page,
  resultChannels,
  drafts,
  draftChannelId,
  personalChannel,
  inboxRows,
  collectionItems,
  reactionItems,
  searchItems,
  missingRooms,
  extraRooms,
}: Sources): VisibleProfileQuery {
  const query = useMemo(() => {
    const visibleRooms = new Set(resultChannels);
    for (const row of drafts ?? []) visibleRooms.add(row.channelId);
    if (draftChannelId) visibleRooms.add(draftChannelId);
    return workspaceProfileQuery(
      userId,
      sidebar,
      policy,
      page,
      visibleRooms,
      personalChannel,
    );
  }, [
    userId,
    sidebar,
    policy,
    page,
    resultChannels,
    drafts,
    draftChannelId,
    personalChannel,
  ]);

  // Outside channels arrive one at a time. Preserve lookup order as their
  // identities become known without rescanning the sidebar or timeline.
  return useMemo(() => {
    const ids = new Set(query.ids);
    const usernames = new Set(query.usernames);
    for (const row of inboxRows ?? []) {
      if (!row.post) continue;
      ids.add(row.post.userId);
      for (const person of row.participantIds.slice(0, 3)) ids.add(person);
    }
    addAuthors(ids, collectionItems);
    for (const post of reactionItems ?? [])
      for (const reaction of post.reactions ?? []) ids.add(reaction.userId);
    for (const id of missingRooms) {
      const room = extraRooms.get(id);
      if (room?.kind === "D") {
        const peer = directPartnerId(room.name, userId);
        if (peer) ids.add(peer);
      }
      if (room?.kind === "G") addGroupUsernames(usernames, room.displayName);
    }
    addAuthors(ids, reactionItems);
    addAuthors(ids, searchItems);
    return { ids: [...ids], usernames: [...usernames] };
  }, [
    query,
    inboxRows,
    collectionItems,
    reactionItems,
    missingRooms,
    extraRooms,
    userId,
    searchItems,
  ]);
}
