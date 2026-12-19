import { useMemo } from "react";
import type { MessageNavigation } from "../entry/use-message-navigation.tsx";
import type {
  RowOrigin,
  useWorkspaceCollections,
} from "./use-workspace-collections.ts";

export function useCollectionNavigation({
  collections,
  messages,
  position,
  online,
  onRestore,
}: {
  collections: ReturnType<typeof useWorkspaceCollections>;
  messages: MessageNavigation;
  position: MessageNavigation["position"];
  online: boolean;
  onRestore: (row: RowOrigin | null) => void;
}) {
  const { browser } = messages;
  const { view, activity } = collections;
  const postId =
    position?.request.kind === "focus" ? position.request.post.id : undefined;
  const original = collections.getOrigin();
  const reactions = collections.reactionState?.items;
  // Saved and pinned results have their own live traversal until a link takes over.
  const browsing = Boolean(
    browser.source &&
      browser.source.kind !== "search" &&
      view?.model === browser.source.model,
  );
  const localPost =
    !browsing && !position?.system && (activity || position?.readingReturn)
      ? postId
      : undefined;
  const { origin, index } = useMemo(() => {
    let origin = original;
    if (original && reactions) {
      // Keep the opening order and the focused row through a reaction refresh.
      const available = new Set(reactions.map((post) => post.id));
      origin = {
        ...original,
        ids: original.ids.filter((id) => id === postId || available.has(id)),
      };
    }
    const index = localPost && origin ? origin.ids.indexOf(localPost) : -1;
    return { origin, index };
  }, [original, reactions, postId, localPost]);
  const destination = position && (browsing || index >= 0) ? view : null;

  function openPost(id: string, control: HTMLElement) {
    void collections.activate(id, (signal) =>
      messages.open({ kind: "post", id }, signal, control),
    );
  }
  function step(delta: -1 | 1, control: HTMLElement) {
    const next = origin?.ids[index + delta];
    if (!online || !destination || !next || messages.dialogOpen) return;
    collections.cancelPreparation();
    openPost(next, control);
  }
  function restore(id: string) {
    // Back cancels the step before leaving the last confirmed row.
    const pending = collections.abort();
    if (pending && pending !== id) return;
    onRestore(collections.restoreRow(id));
  }
  function back() {
    if (postId) restore(postId);
  }
  return {
    origin,
    destination,
    local:
      !browsing && origin && destination
        ? {
            kind: destination.kind,
            steps: {
              index,
              count: origin.ids.length,
              partial: origin.partial,
              open: step,
            },
          }
        : null,
    openPost,
    restore,
    back,
  };
}
