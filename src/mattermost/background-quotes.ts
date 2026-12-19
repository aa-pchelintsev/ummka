import { ResponseError } from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import type { ChannelPostChange } from "./channel-post-records.ts";

type Target = {
  channelId: string;
  postId: string;
  sourceChannelId: string;
  sourcePostId: string;
};
export type QuoteLoad = (target: Target, signal: AbortSignal) => Promise<void>;

// Only committed pages and events feed this queue. A point read of an
// original never follows another link embedded in that original.
export function backgroundQuotes(load: QuoteLoad) {
  let paused = true;
  let channels: ReadonlyMap<string, string> | undefined;
  const waiting = new Map<string, Target>();
  let active: { target: Target; controller: AbortController } | undefined;

  function eligible(target: Target) {
    return (
      channels?.has(target.channelId) && channels.has(target.sourceChannelId)
    );
  }
  async function drain() {
    if (active) return;
    for (const [id, target] of waiting) {
      if (paused || !channels) return;
      waiting.delete(id);
      if (!eligible(target)) continue;
      const controller = new AbortController();
      active = { target, controller };
      try {
        await load(target, controller.signal);
      } catch (error) {
        // Best effort: opening the quote verifies it even when this read fails.
        if (error instanceof ResponseError) void releaseErrorBody(error);
      } finally {
        active = undefined;
      }
    }
  }

  return {
    // A live post can require a second, ordered channel page before its
    // receipt is complete. Yield our slot for the entire history turn.
    pause() {
      paused = true;
      if (!active || active.controller.signal.aborted) return;
      const { target, controller } = active;
      if (!waiting.has(target.postId)) waiting.set(target.postId, target);
      controller.abort();
    },
    resume() {
      paused = false;
      if (waiting.size) void drain();
    },
    observe(changes: readonly ChannelPostChange[]) {
      // A committed event can precede the first signed catalog.
      for (const row of changes) {
        if (row.kind !== "save" || row.cachedProjection) continue;
        const ref = row.cards?.[0]?.linkPreview;
        if (ref?.kind !== "permalink" || row.id === ref.postId) continue;
        const target = {
          channelId: row.channelId,
          postId: row.id,
          sourceChannelId: ref.channelId,
          sourcePostId: ref.postId,
        };
        if (
          (channels && !eligible(target)) ||
          (active?.target.postId === row.id &&
            active.target.sourcePostId === ref.postId &&
            !active.controller.signal.aborted)
        )
          continue;
        // Preserve distinct parents until SQLite verifies each link. A parent
        // may disappear while a second post still links to the same original.
        waiting.set(row.id, target);
      }
      if (!paused && waiting.size) void drain();
    },
    retain(joined: ReadonlyMap<string, string>) {
      channels = joined;
      if (active && !eligible(active.target)) active.controller.abort();
      for (const [id, target] of waiting)
        if (!eligible(target)) waiting.delete(id);
    },
    clear() {
      channels = undefined;
      active?.controller.abort();
      waiting.clear();
    },
  };
}
