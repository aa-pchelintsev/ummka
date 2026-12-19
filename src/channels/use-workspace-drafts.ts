import { useCallback, useRef, useState } from "react";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { WorkingPersonalChannel } from "../mattermost/account-draft-files.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import type { DraftLocation } from "../mattermost/native-rest.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import {
  type CollectionReadingPlace,
  collectionReadingPlace,
} from "./CollectionScroll.tsx";
import { useWorkingDraftList } from "./use-working-draft-list.ts";
import type { WorkingDraftSelection } from "./working-draft-selection.ts";
import { workspaceFailure } from "./workspace-data.ts";

export function useWorkspaceDrafts(
  workspace: TeamWorkspace,
  navigation: {
    owner: () => object | null;
    channel: (
      id: string,
    ) => TeamSidebar["data"]["channels"][number] | undefined;
    showConversation: () => void;
    leaveSource: () => void;
    closeEditor: () => void;
    openEditor: (root: LocalPost | null) => void;
  },
) {
  const { connection, team, online, sessionIssue } = workspace;
  const workingDraftsView = useWorkingDraftList(connection, team.id);
  const [draftSection, setDraftSection] = useState<
    | { kind: "list"; place?: CollectionReadingPlace }
    | {
        kind: "editor";
        address: DraftLocation;
        personalChannel?: WorkingPersonalChannel;
        place: CollectionReadingPlace;
      }
    | null
  >(null);
  const draftPlace = useRef<CollectionReadingPlace | undefined>(undefined);
  const draftViewport = useRef<HTMLDivElement>(null);
  const cancelDraftChoice = useRef<((mode?: "pending") => boolean) | null>(
    null,
  );

  const resetDrafts = useCallback(() => setDraftSection(null), []);
  function dismissDrafts() {
    if (draftViewport.current)
      draftPlace.current = collectionReadingPlace(draftViewport.current);
    cancelDraftChoice.current?.();
    resetDrafts();
  }

  function openList(place?: CollectionReadingPlace) {
    setDraftSection({ kind: "list", place });
    navigation.showConversation();
    workingDraftsView.reopen();
  }

  function showDrafts() {
    if (draftSection?.kind === "editor") return returnToDrafts();
    if (draftSection?.kind === "list") return navigation.showConversation();
    navigation.leaveSource();
    openList(draftPlace.current);
  }

  function returnToDrafts() {
    if (draftSection?.kind !== "editor") return;
    navigation.closeEditor();
    openList(draftSection.place);
  }

  async function openWorkingDraft(
    prepared: Extract<WorkingDraftSelection, { kind: "ready" }>,
    place: CollectionReadingPlace,
  ) {
    const { signal, address } = prepared;
    if (prepared.teamId !== team.id || signal.aborted) return false;
    const owner = navigation.owner();
    const personalChannel =
      prepared.personalChannel?.id === address.channelId &&
      (prepared.personalChannel.kind === "D" ||
        prepared.personalChannel.kind === "G")
        ? prepared.personalChannel
        : undefined;
    const room = navigation.channel(address.channelId) ?? personalChannel;
    if (!owner || !room || room.deleteAt) return false;
    let root: LocalPost | null = null;
    if (address.rootId) {
      try {
        root = await connection.readSavedPost(room.id, address.rootId);
        if (!root && online && !signal.aborted)
          root = (await connection.readPostAnchor(address.rootId, signal)).post;
      } catch (error) {
        if (signal.aborted) return false;
        const issue = workspaceFailure(error, "storage");
        if (issue === "session" || issue === "unauthorized")
          sessionIssue(issue);
        return false;
      }
      if (
        root?.id !== address.rootId ||
        root.channelId !== room.id ||
        root.rootId !== null
      )
        return false;
    }
    if (signal.aborted || navigation.owner() !== owner) return false;
    draftPlace.current = place;
    setDraftSection({ kind: "editor", address, personalChannel, place });
    navigation.openEditor(root);
    return true;
  }

  return {
    workingDraftsView,
    draftSection,
    draftViewport,
    cancelDraftChoice,
    showDrafts,
    returnToDrafts,
    dismissDrafts,
    resetDrafts,
    openWorkingDraft,
  };
}
