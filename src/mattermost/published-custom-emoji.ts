import type { Emoji, Post } from "../../vendor/mattermost/index.js";
import {
  isActiveCustomEmoji,
  type readCustomEmoji,
} from "./account-custom-emoji.ts";
import { isMattermostEmojiName } from "./model-fields.ts";

type Lookup = (
  name: string,
  signal: AbortSignal,
) => ReturnType<typeof readCustomEmoji>;
type Identity = Readonly<
  Pick<Emoji, "id" | "name" | "createAt" | "updateAt"> & { retired?: true }
>;
type Pending = {
  controller: AbortController;
  result: Promise<string | undefined>;
  readers: number;
  observed: boolean;
};

const maxEntries = 256;

/** Per signed connection, for display. Reactions and sending still verify the exact name. */
export function publishedCustomEmojiIds(lookup: Lookup, lifetime: AbortSignal) {
  const byId = new Map<string, Identity>();
  const byName = new Map<string, Identity>();
  const missing = new Set<string>();
  const pending = new Map<string, Pending>();

  lifetime.addEventListener(
    "abort",
    () => {
      byId.clear();
      byName.clear();
      missing.clear();
      for (const { controller } of pending.values())
        controller.abort(lifetime.reason);
      pending.clear();
    },
    { once: true },
  );

  function supersede(name: string) {
    const lookup = pending.get(name);
    if (lookup) lookup.observed = true;
  }

  function removeName(emoji: Identity) {
    if (byName.get(emoji.name) !== emoji) return;
    byName.delete(emoji.name);
    supersede(emoji.name);
  }

  function storeId(id: string, value: Identity) {
    byId.delete(id);
    byId.set(id, value);
    if (byId.size <= maxEntries) return;
    const first = byId.keys().next().value;
    if (first === undefined) return;
    const expired = byId.get(first);
    byId.delete(first);
    if (expired && byName.get(expired.name) === expired)
      byName.delete(expired.name);
  }

  function observe({ id, name, createAt, updateAt }: Identity) {
    const emoji = { id, name, createAt, updateAt };
    if (emoji.updateAt < emoji.createAt) return;
    const previous = byId.get(emoji.id);
    if (previous && (previous.retired || previous.updateAt >= emoji.updateAt))
      return;
    // Different ids of the same name are different creations. An update to the
    // earlier emoji cannot make it newer than a replacement with the same name.
    const named = byName.get(emoji.name);
    const older =
      named &&
      named !== previous &&
      (named.createAt > emoji.createAt ||
        (named.createAt === emoji.createAt &&
          named.updateAt >= emoji.updateAt));
    if (previous) removeName(previous);
    if (older && !previous) return;
    storeId(emoji.id, emoji);
    if (older) return;
    byName.set(emoji.name, emoji);
    missing.delete(emoji.name);
    supersede(emoji.name);
  }

  function knownId(name: string) {
    const emoji = byName.get(name);
    return emoji?.retired ? undefined : emoji?.id;
  }

  function start(name: string): Pending {
    const controller = new AbortController();
    const result = lookup(name, controller.signal)
      .then(
        (result) => {
          controller.signal.throwIfAborted();
          if (!pendingRead.observed) {
            if (result.kind === "found") observe(result.emoji);
            if (!knownId(name)) {
              if (missing.size >= maxEntries) {
                const first = missing.values().next().value;
                if (first !== undefined) missing.delete(first);
              }
              missing.add(name);
            }
          }
          return knownId(name);
        },
        (error: unknown) => {
          controller.signal.throwIfAborted();
          if (pendingRead.observed) return knownId(name);
          throw error;
        },
      )
      .finally(() => {
        if (pending.get(name) === pendingRead) pending.delete(name);
      });
    const pendingRead: Pending = {
      controller,
      result,
      readers: 0,
      observed: false,
    };
    pending.set(name, pendingRead);
    return pendingRead;
  }

  return {
    observePosts(posts: Iterable<Post>) {
      if (lifetime.aborted) return;
      for (const post of posts) {
        const rows = post.metadata?.emojis;
        if (post.deleteAt !== 0 || !Array.isArray(rows)) continue;
        for (const emoji of rows)
          if (isActiveCustomEmoji(emoji)) observe(emoji);
      }
    },
    listedAgain(id: string) {
      const previous = byId.get(id);
      if (!previous?.retired) return;
      byId.delete(id);
      removeName(previous);
      missing.delete(previous.name);
    },
    missingImage(id: string) {
      if (lifetime.aborted) return;
      const emoji = byId.get(id);
      if (!emoji || emoji.retired) return;
      // Keep the newest creation's revision even after its signed image is
      // confirmed missing. A delayed page can still carry a previous creation.
      const retired: Identity = { ...emoji, retired: true };
      storeId(id, retired);
      if (byName.get(emoji.name) === emoji) {
        byName.set(emoji.name, retired);
        supersede(emoji.name);
      }
    },
    async read(name: string, signal: AbortSignal) {
      signal.throwIfAborted();
      if (!isMattermostEmojiName(name))
        throw new TypeError("Invalid Mattermost custom emoji name.");
      const known = byName.get(name);
      if (known) {
        storeId(known.id, known);
        if (!known.retired) return known.id;
      }
      if (missing.has(name)) return undefined;

      const load = pending.get(name) ?? start(name);
      load.readers++;
      let cancel!: () => void;
      const aborted = new Promise<never>((_resolve, reject) => {
        cancel = () => reject(signal.reason);
      });
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
      try {
        const id = await Promise.race([load.result, aborted]);
        signal.throwIfAborted();
        return id;
      } finally {
        signal.removeEventListener("abort", cancel);
        if (--load.readers === 0 && pending.get(name) === load) {
          pending.delete(name);
          load.controller.abort(signal.reason);
        }
      }
    },
  };
}
