import type { RefObject } from "react";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { MessageNavigation } from "../entry/use-message-navigation.tsx";
import type { ResultSource } from "../entry/use-result-browser.ts";
import { newestCollectionItems } from "./post-collection.ts";
import type { TimelinePlace } from "./timeline-viewport.ts";
import type { useWorkspaceCollections } from "./use-workspace-collections.ts";

export function workspaceResultOpening({
  workspace,
  collections,
  channelId,
  channelTitle,
  teamName,
  readChannelPlace,
  collectionReading,
}: {
  workspace: TeamWorkspace;
  collections: ReturnType<typeof useWorkspaceCollections>;
  channelId: string | null;
  channelTitle: string;
  teamName: string;
  readChannelPlace: () => TimelinePlace | null;
  collectionReading: RefObject<TimelinePlace | null>;
}) {
  const { browser } = workspace.messages;

  function openCollectionPost(id: string, control: HTMLElement) {
    void collections.activate(id, (signal) =>
      workspace.messages.open({ kind: "post", id }, signal, control),
    );
  }
  function openTraversalResult(
    kind: ResultSource["kind"],
    target: { kind: "post" | "file"; id: string },
    signal: AbortSignal,
    control: HTMLElement,
    result: NonNullable<
      Parameters<MessageNavigation["open"]>[0]["result"]
    > = {},
  ) {
    const from = collections.origin.current;
    const saved =
      kind === "saved" && from && collections.view?.kind === "all"
        ? {
            teamId: workspace.team.id,
            teamName,
            channelId: from.channelId,
            index: newestCollectionItems(
              collections.view.model.getSnapshot().value?.items ?? [],
            ).findIndex(({ id }) => id === target.id),
            scroll: from.scroll,
            offset: from.id === target.id ? from.offset : undefined,
            reading: from.reading,
          }
        : undefined;
    return new Promise<boolean>((resolve, reject) => {
      if (signal.aborted) return resolve(false);
      const cancel = () => resolve(false);
      signal.addEventListener("abort", cancel, { once: true });
      void workspace.messages
        .open(
          { ...target, result, onAccepted: () => resolve(true) },
          signal,
          control,
          saved,
        )
        .then(() => resolve(false), reject)
        .finally(() => signal.removeEventListener("abort", cancel));
    });
  }

  function start(
    source: ResultSource,
    id: string,
    origin: HTMLElement,
    scroll: number,
  ) {
    void browser.start(source, id, channelId, scroll, (target, signal) =>
      openTraversalResult(source.kind, target, signal, origin),
    );
  }

  function openSearch(
    source: Omit<Extract<ResultSource, { kind: "search" }>, "reading">,
    id: string,
    origin: HTMLElement,
    scroll: number,
  ) {
    start({ ...source, reading: readChannelPlace() }, id, origin, scroll);
  }

  function openCollectionRow(
    id: string,
    origin: HTMLButtonElement,
    scroll: number,
    offset?: number,
  ) {
    const view = collections.view;
    if (!view) return;
    const ids =
      view.kind === "mentions" || view.kind === "reactions"
        ? ((
            collections.mentionState?.items ?? collections.reactionState?.items
          )?.map((row) => row.id) ?? [])
        : view.kind === "all"
          ? newestCollectionItems(collections.state?.value?.items ?? []).map(
              (row) => row.id,
            )
          : [id];
    const from = {
      id,
      channelId,
      scroll,
      offset:
        view.kind === "all" || view.kind === "reactions" ? offset : undefined,
      ids,
      partial:
        view.kind === "reactions"
          ? Boolean(collections.reactionState?.next)
          : view.kind === "mentions"
            ? collections.mentionState?.nextPage != null
            : view.kind === "all" && collections.state?.continuation !== "none",
      reading:
        view.kind === "pins"
          ? null
          : (readChannelPlace() ?? collectionReading.current),
    };
    collections.origin.current = from;
    if (view.kind === "reactions") view.model.retainTraversal(ids);
    if (view.kind === "mentions" || view.kind === "reactions") {
      openCollectionPost(id, origin);
      return;
    }
    const source = {
      kind: view.kind === "all" ? ("saved" as const) : ("pins" as const),
      model: view.model,
      ...(view.kind === "pins" && { title: `# ${channelTitle}` }),
      reading: from.reading,
    };
    start(source, id, origin, scroll);
  }

  function step(delta: -1 | 1, control: HTMLElement, fromButton: boolean) {
    const source = browser.source;
    if (!source) return;
    collections.cancelPreparation();
    void browser.step(delta, (target, signal, refuse) =>
      openTraversalResult(
        source.kind,
        target,
        signal,
        control,
        source.kind === "search"
          ? { refuse, arrow: fromButton ? delta : undefined }
          : {},
      ),
    );
  }

  return { openSearch, openCollectionRow, openCollectionPost, step };
}
