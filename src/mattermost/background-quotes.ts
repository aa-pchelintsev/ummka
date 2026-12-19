import { ResponseError } from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import type { ChannelPostChange } from "./channel-post-records.ts";

type Target = {
  channelId: string;
  postId: string;
  sourceChannelId: string;
  sourcePostId: string;
};
export type QuoteLoad = (
  target: Target,
  signal: AbortSignal,
) => Promise<"requested" | "stale">;

// Only committed pages and events feed this queue. A point read of an
// original never follows another link embedded in that original.
export function backgroundQuotes(load: QuoteLoad) {
  let paused = true;
  let channels: ReadonlyMap<string, string> | undefined;
  const waiting = new Map<string, Map<string, Target>>();
  let active: { target: Target; controller: AbortController } | undefined;

  function eligible(target: Target) {
    return (
      channels?.has(target.channelId) && channels.has(target.sourceChannelId)
    );
  }
  async function drain() {
    if (active) return;
    while (!paused && channels) {
      const group = waiting.entries().next().value;
      if (!group) return;
      const [source, parents] = group;
      const target = parents.values().next().value;
      if (!target) {
        waiting.delete(source);
        continue;
      }
      const controller = new AbortController();
      active = { target, controller };
      let stale = false;
      try {
        stale = (await load(target, controller.signal)) === "stale";
      } catch (error) {
        if (error instanceof ResponseError) void releaseErrorBody(error);
      } finally {
        active = undefined;
      }
      if (controller.signal.aborted) continue;
      // Try another parent only if this link disappeared before dispatch.
      // Even a failed GET covers all queued links to that original.
      if (!stale) waiting.delete(source);
      else if (parents.get(target.postId) === target)
        parents.delete(target.postId);
    }
  }

  return {
    // A live post can require a second, ordered channel page before its
    // receipt is complete. Yield our slot for the entire history turn.
    pause() {
      paused = true;
      active?.controller.abort();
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
        if (channels && !eligible(target)) continue;
        const key = `${ref.channelId}/${ref.postId}`;
        let parents = waiting.get(key);
        if (!parents) {
          parents = new Map();
          waiting.set(key, parents);
        }
        parents.set(row.id, target);
      }
      if (!paused && waiting.size) void drain();
    },
    retain(joined = channels) {
      if (!joined) return;
      channels = joined;
      if (active && !eligible(active.target)) active.controller.abort();
      for (const [key, parents] of waiting) {
        for (const [id, target] of parents)
          if (!eligible(target)) parents.delete(id);
        if (!parents.size) waiting.delete(key);
      }
    },
    invalidateCatalog() {
      channels = undefined;
      active?.controller.abort();
    },
    clear() {
      waiting.clear();
    },
  };
}
