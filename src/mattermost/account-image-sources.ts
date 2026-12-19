import { invoke } from "@tauri-apps/api/core";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { withAbortSignals } from "../device/abort-signal.ts";
import type { AttachmentImageRequest } from "./attachment-image.ts";

import { fileImageAccess } from "./file-image-access.ts";
import { messageMediaOperation } from "./message-media-operation.ts";

export type ImageTarget =
  | { kind: "draft"; workspace: number; file: string; preview?: boolean }
  | { kind: "team"; id: string; version: number; revision?: number }
  | { kind: "profile"; id: string; version: number }
  | { kind: "emoji"; id: string }
  | { kind: "attachment"; request: AttachmentImageRequest; revision?: number }
  | {
      kind: "card";
      view: number;
      updateAt: number;
      card: number;
      role:
        | "authorIcon"
        | "thumbnail"
        | "image"
        | "footerIcon"
        | { markdown: number[] };
      maxWidth: number;
      maxHeight: number;
    };
export type ImageResult = {
  status: number;
  withdrawn?: boolean;
  picture: {
    sourceWidth: number;
    sourceHeight: number;
    format: number;
    originalDigest: number[];
  } | null;
};
export type ImageAddress = {
  saveOriginal?: (signal: AbortSignal) => Promise<void>;
  url: string;
  result: (signal: AbortSignal) => Promise<ImageResult | null>;
};
type Entry = {
  owner: AbortController;
  readers: number;
  ready: Promise<ImageAddress>;
  path?: string;
  address?: ImageAddress;
};

// A cancelled reader can leave while another reader keeps the native grant alive.
export function waitForImageRead<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", cancel));
  });
}

// Shares address registration only. The WebView owns loading and decoded images.
export function accountImageSources(
  rid: number,
  lifetime: AbortSignal,
  missingEmoji?: (id: string) => void,
) {
  const sources = new Map<string, Entry>();
  const idleEmoji = new Map<string, Entry>();
  const missingListeners = new Set<(id: string) => void>();
  const origin =
    import.meta.env.UMMKA_PLATFORM === "android"
      ? "http://ummka-image.localhost"
      : "ummka-image://localhost";
  function nativeTarget(source: ImageTarget): ImageTarget {
    const { kind } = source;
    switch (kind) {
      case "draft":
        return {
          kind,
          workspace: source.workspace,
          file: source.file,
          preview: source.preview,
        };
      case "team":
      case "profile":
        return { kind, id: source.id, version: source.version };
      case "emoji":
        return { kind, id: source.id };
      case "card": {
        const { view, updateAt, card, role, maxWidth, maxHeight } = source;
        return { kind, view, updateAt, card, role, maxWidth, maxHeight };
      }
      case "attachment": {
        const { fileId, variant, access, maxWidth, maxHeight } = source.request;
        return {
          kind,
          request: { fileId, variant, access, maxWidth, maxHeight },
        };
      }
    }
  }
  function sourceKey(source: ImageTarget, native: ImageTarget) {
    // A verified revision gets its own WebView URL at the same signed version.
    return JSON.stringify(
      (source.kind === "team" || source.kind === "attachment") &&
        source.revision !== undefined
        ? [native, source.revision]
        : native,
    );
  }
  function revoke(entry: Entry) {
    entry.owner.abort(new DOMException("Image source released", "AbortError"));
    if (entry.path)
      void invoke("revoke_image_source", { path: entry.path }).catch(() => {});
  }
  lifetime.addEventListener(
    "abort",
    () => {
      const entries = [...sources.values()];
      sources.clear();
      idleEmoji.clear();
      missingListeners.clear();
      for (const entry of entries) revoke(entry);
    },
    { once: true },
  );
  function retireEmoji(emojiId: string) {
    const id = JSON.stringify(nativeTarget({ kind: "emoji", id: emojiId }));
    const entry = sources.get(id);
    sources.delete(id);
    idleEmoji.delete(id);
    if (entry) revoke(entry);
    missingEmoji?.(emojiId);
    for (const listener of missingListeners) listener(emojiId);
  }
  return {
    retireEmoji,
    onMissingEmoji(listener: (id: string) => void) {
      if (!lifetime.aborted) missingListeners.add(listener);
    },
    async confirmMissingEmoji(id: string) {
      const missing = await invoke<boolean>("confirm_missing_emoji", {
        rid,
        id,
      });
      if (missing && !lifetime.aborted) retireEmoji(id);
      return missing;
    },
    async prefetchEmoji(id: string) {
      const missing = await invoke<boolean>("prefetch_emoji", { rid, id });
      if (missing && !lifetime.aborted) retireEmoji(id);
    },
    fileAccess: fileImageAccess(rid, lifetime),
    peek(source: ImageTarget) {
      return sources.get(sourceKey(source, nativeTarget(source)))?.address;
    },
    acquire(target: ImageTarget, signal: AbortSignal) {
      lifetime.throwIfAborted();
      signal.throwIfAborted();
      const source = nativeTarget(target);
      const id = sourceKey(target, source);
      let entry = sources.get(id);
      if (!entry) {
        const ready = invoke<string>("grant_image_source", { rid, source })
          .then((path) => {
            if (sources.get(id) !== created) {
              void invoke("revoke_image_source", { path }).catch(() => {});
              throw new DOMException("Image source released", "AbortError");
            }
            const address = {
              url: `${origin}/${path}`,
              ...(source.kind === "card" && {
                saveOriginal: (signal: AbortSignal) =>
                  withAbortSignals(
                    [signal, lifetime, created.owner.signal],
                    (active) =>
                      messageMediaOperation<void>(
                        rid,
                        "save_message_media",
                        { source: { kind: "image", path } },
                        active,
                      ),
                  ),
              }),
              result: async (signal: AbortSignal) => {
                const active = AbortSignal.any([
                  signal,
                  lifetime,
                  created.owner.signal,
                ]);
                active.throwIfAborted();
                const result = await waitForImageRead(
                  invoke<ImageResult | null>("image_source_result", { path }),
                  active,
                );
                active.throwIfAborted();
                if (source.kind === "emoji" && result?.status === 404)
                  retireEmoji(source.id);
                return result;
              },
            };
            created.path = path;
            created.address = address;
            return address;
          })
          .catch((error) => {
            if (sources.get(id) === created) sources.delete(id);
            throw error;
          });
        const created: Entry = {
          owner: new AbortController(),
          readers: 0,
          ready,
        };
        entry = created;
        sources.set(id, entry);
      }
      idleEmoji.delete(id);
      const held = entry;
      held.readers++;
      const active = AbortSignal.any([signal, lifetime, held.owner.signal]);
      let released = false;
      function release() {
        if (released) return;
        released = true;
        active.removeEventListener("abort", release);
        if (--held.readers || sources.get(id) !== held) return;
        // Preserve the URL when the picker closes. No image bytes are retained here.
        if (source.kind === "emoji" && held.address) {
          idleEmoji.set(id, held);
          if (idleEmoji.size > 1024) {
            for (const [oldest, unused] of idleEmoji) {
              idleEmoji.delete(oldest);
              sources.delete(oldest);
              revoke(unused);
              break;
            }
          }
        } else {
          sources.delete(id);
          revoke(held);
        }
      }
      active.addEventListener("abort", release, { once: true });
      return waitForImageRead(held.ready, active).then(
        (address) => {
          active.throwIfAborted();
          return address;
        },
        (error) => {
          release();
          throw error;
        },
      );
    },
  };
}

export type ImageSources = Omit<
  ReturnType<typeof accountImageSources>,
  | "retireEmoji"
  | "fileAccess"
  | "prefetchEmoji"
  | "confirmMissingEmoji"
  | "onMissingEmoji"
> & {
  restoreListedEmoji?: (ids: string[]) => Promise<void>;
  onMissingEmoji?: (listener: (id: string) => void) => void;
  confirmMissingEmoji?: (id: string) => Promise<boolean>;
  prefetchEmoji?: (id: string) => Promise<void>;
  fileAccess?: ReturnType<typeof fileImageAccess>;
};

export function prepareProfileImage(
  sources: ImageSources,
  identity: { id: string; lastPictureUpdate: number },
  signal: AbortSignal,
) {
  return prepareAccountImage(
    sources,
    { kind: "profile", id: identity.id, version: identity.lastPictureUpdate },
    signal,
  );
}

export async function prepareAccountImage(
  sources: ImageSources,
  target: Extract<ImageTarget, { kind: "profile" | "team" }>,
  signal: AbortSignal,
) {
  const owner = new AbortController();
  const active = AbortSignal.any([owner.signal, signal]);
  try {
    const source = await sources.acquire(target, active);
    active.throwIfAborted();
    const image = new Image();
    image.src = source.url;
    try {
      await waitForImageRead(image.decode(), active);
    } catch (error) {
      active.throwIfAborted();
      const result = await waitForImageRead(source.result(active), active);
      active.throwIfAborted();
      if (result && result.status >= 400 && result.status <= 599)
        throw new ResponseError(
          new Response(null, { status: result.status }),
          target.kind === "team"
            ? "Team image unavailable"
            : "Profile image unavailable",
        );
      throw error;
    }
    active.throwIfAborted();
    return {
      url: source.url,
      weight: image.naturalWidth * image.naturalHeight * 4,
      release: () => owner.abort(),
    };
  } catch (error) {
    owner.abort();
    throw error;
  }
}
