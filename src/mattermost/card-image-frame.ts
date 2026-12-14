import { invoke } from "@tauri-apps/api/core";
import {
  type ImageSources,
  waitForImageRead,
} from "./account-image-sources.ts";
import {
  imageFrame,
  positiveDimension,
  readPreparedImage,
} from "./image-frame.ts";
import { isMattermostId } from "./model-fields.ts";

export class CardImageTemporarilyUnavailable extends Error {}
export class CardImagePostUnavailable extends Error {}

export interface CardImageTarget {
  channelId: string;
  postId: string;
}

type CardImageRole = "authorIcon" | "thumbnail" | "image" | "footerIcon";

interface CardImageRequest {
  updateAt: number;
  card: number;
  role: CardImageRole | { markdown: string };
  maxWidth: number;
  maxHeight: number;
}

const roles = new Set<CardImageRole>([
  "authorIcon",
  "thumbnail",
  "image",
  "footerIcon",
]);

async function markdownRole(url: string, active: AbortSignal) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(url),
  );
  active.throwIfAborted();
  return { markdown: Array.from(new Uint8Array(digest)) };
}

const superseded = Object.freeze({ kind: "superseded" });

const cardFormats = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
] as const;

// Reopen explicitly after a failed signed post read to begin a new confirmation.
export async function openCardImageView(
  rid: number,
  { channelId, postId }: CardImageTarget,
  signal: AbortSignal,
  sources?: ImageSources,
) {
  signal.throwIfAborted();
  if (!isMattermostId(channelId) || !isMattermostId(postId))
    throw new TypeError("Invalid card image target");
  const view = await invoke<number>("open_card_image_view", {
    rid,
    target: { channelId, postId },
  });
  const lifetime = new AbortController();
  let revision: { updateAt: number; controller: AbortController } | undefined;
  function revisionSignal({
    updateAt,
    card,
    role,
    maxWidth,
    maxHeight,
  }: CardImageRequest) {
    if (
      !Number.isSafeInteger(updateAt) ||
      updateAt <= 0 ||
      !Number.isInteger(card) ||
      card < 0 ||
      card > 0xffffffff ||
      !(typeof role === "string"
        ? roles.has(role)
        : typeof role?.markdown === "string" && role.markdown.length > 0)
    )
      throw new TypeError("Invalid card image place");
    if (!positiveDimension(maxWidth) || !positiveDimension(maxHeight))
      throw new RangeError("Invalid image bounds");
    if (revision && updateAt < revision.updateAt) throw superseded;
    if (revision?.updateAt !== updateAt) {
      revision?.controller.abort(superseded);
      revision = { updateAt, controller: new AbortController() };
    }
    return revision.controller.signal;
  }
  let closed: Promise<void> | undefined;
  function close() {
    if (!closed) {
      signal.removeEventListener("abort", retire);
      lifetime.abort(signal.aborted ? signal.reason : "cancelled");
      closed = invoke<void>("close_card_image_view", { rid, view });
    }
    return closed;
  }
  function retire() {
    // The account may have retired the native resource already.
    void close().catch(() => {});
  }
  signal.addEventListener("abort", retire, { once: true });
  if (signal.aborted) {
    retire();
    signal.throwIfAborted();
  }

  return {
    async readImage(place: CardImageRequest, caller: AbortSignal) {
      if (!sources) throw new TypeError("Missing image source owner");
      caller.throwIfAborted();
      lifetime.signal.throwIfAborted();
      const attempt = new AbortController();
      let retained = false;
      try {
        const active = AbortSignal.any([
          caller,
          lifetime.signal,
          attempt.signal,
          revisionSignal(place),
        ]);
        const { updateAt, card, maxWidth, maxHeight } = place;
        const role =
          typeof place.role === "string"
            ? place.role
            : await markdownRole(place.role.markdown, active);
        const address = await sources.acquire(
          { kind: "card", view, updateAt, card, role, maxWidth, maxHeight },
          active,
        );
        active.throwIfAborted();
        const image = new Image();
        image.src = address.url;
        let decoded = true;
        try {
          await waitForImageRead(image.decode(), active);
        } catch {
          decoded = false;
        }
        active.throwIfAborted();
        const result = await waitForImageRead(address.result(active), active);
        active.throwIfAborted();
        if (result?.status === 204) return null;
        if (result?.status === 403)
          throw new CardImagePostUnavailable("Post unavailable");
        if (
          result?.status === 409 ||
          result?.status === 503 ||
          result?.status === 504
        )
          throw new CardImageTemporarilyUnavailable(
            "Card image temporarily unavailable",
          );
        const meta = result?.picture;
        const format = meta && cardFormats[meta.format - 1];
        if (!decoded || result?.status !== 200 || !meta || !format)
          throw new Error("Card image unavailable");
        retained = true;
        return {
          url: address.url,
          image,
          originalDigest: meta.originalDigest.join(","),
          ...(address.saveOriginal && { saveOriginal: address.saveOriginal }),
          format,
          sourceWidth: meta.sourceWidth,
          sourceHeight: meta.sourceHeight,
        };
      } finally {
        if (!retained) attempt.abort();
      }
    },
    close,
    async readFrame(place: CardImageRequest, caller?: AbortSignal) {
      const { updateAt, card, maxWidth, maxHeight } = place;
      const callerLifetime = caller
        ? AbortSignal.any([lifetime.signal, caller])
        : lifetime.signal;
      callerLifetime.throwIfAborted();
      const active = AbortSignal.any([callerLifetime, revisionSignal(place)]);
      active.throwIfAborted();

      const role =
        typeof place.role === "string"
          ? place.role
          : await markdownRole(place.role.markdown, active);
      return readPreparedImage(
        {
          prepare: () =>
            invoke<number>("prepare_card_image_frame", { rid, view, updateAt }),
          read: (operation) =>
            invoke<ArrayBuffer>("read_card_image_frame", {
              rid,
              view,
              operation,
              request: { card, role, maxWidth, maxHeight },
            }),
          cancel: (operation) =>
            invoke<void>("cancel_card_image_frame", { rid, view, operation }),
        },
        (bytes) => {
          if (!bytes.byteLength) return null;
          const frame = imageFrame(bytes, maxWidth, maxHeight, 12);
          const header = new DataView(bytes, 0, 12);
          const sourceWidth = header.getUint32(0, true);
          const sourceHeight = header.getUint32(4, true);
          const format = cardFormats[header.getUint32(8, true) - 1];
          if (!format) throw new TypeError("Unknown card image format");
          if (
            sourceWidth < frame.width ||
            sourceHeight < frame.height ||
            sourceWidth * sourceHeight > 33_177_600
          )
            throw new RangeError("Invalid source image dimensions");
          return { sourceWidth, sourceHeight, format, ...frame };
        },
        active,
      );
    },
  };
}
