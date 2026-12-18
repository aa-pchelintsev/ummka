import { invoke } from "@tauri-apps/api/core";
import { waitFor } from "@testing-library/dom";
import {
  type ImageAddress,
  waitForImageRead,
} from "../../src/mattermost/account-image-sources.ts";
import type { AttachmentImageRequest } from "../../src/mattermost/attachment-image.ts";
import {
  openAccountRestConnection,
  openNativeRestConnection,
} from "../../src/mattermost/native-rest.ts";

type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
type Raster = NonNullable<
  Awaited<ReturnType<Connection["readAttachmentImage"]>>
>;
const root = `https://127.0.0.1:${import.meta.env.VITE_UMMKA_PIXEL_PORT}`;
const user = "Abc01234567890123456789012";
const box: AttachmentImageRequest = {
  fileId: "f".repeat(26),
  variant: "thumbnail",
  access: "cache",
  maxWidth: 4096,
  maxHeight: 4096,
};
const check = (condition: unknown, label: string) => {
  if (!condition) throw Error(`attachment pixels: ${label}`);
};
function sample(
  image: Raster,
  x: number,
  y: number,
  expected: number[],
  tolerance: number,
) {
  const offset = (y * image.width + x) * 4;
  check(
    expected.every(
      (value, i) => Math.abs(value - image.pixels[offset + i]) <= tolerance,
    ),
    `pixel ${x},${y}: ${image.pixels.slice(offset, offset + 4)}`,
  );
}
function thumbnail(image: Raster | null) {
  if (!image) throw Error("missing thumbnail");
  check(
    image.width === 4 && image.height === 2 && image.pixels.length === 32,
    "thumbnail bytes",
  );
  sample(image, 0, 0, [255, 0, 0, 255], 0);
  sample(image, 0, 1, [12, 50, 100, 255], 0);
  sample(image, 1, 0, [0, 255, 0, 128], 0);
  sample(image, 2, 0, [0, 0, 0, 0], 0);
  const canvas = document.createElement("canvas");
  canvas.width = 4;
  canvas.height = 2;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("missing image canvas");
  for (const bg of [0, 255]) {
    ctx.putImageData(new ImageData(image.pixels, 4, 2), 0, 0);
    ctx.globalCompositeOperation = "destination-over";
    ctx.fillStyle = `rgb(${bg} ${bg} ${bg})`;
    ctx.fillRect(0, 0, 4, 2);
    const pixel = ctx.getImageData(1, 0, 1, 1).data;
    check(
      pixel[0] === (bg ? 127 : 0) &&
        pixel[1] === (bg ? 255 : 128) &&
        pixel[3] === 255,
      "canvas composition",
    );
  }
}
async function rejects(operation: Promise<unknown>, expected: string) {
  try {
    await operation;
  } catch (e) {
    const kind = typeof e === "object" && e && "kind" in e ? e.kind : e;
    check(kind === expected, `expected ${expected}, received ${String(kind)}`);
    return;
  }
  throw Error(`unexpected successful image ${expected}`);
}
async function interrupt(connection: Connection, logout: boolean) {
  const stop = new AbortController();
  const exposed = connection
    .readAttachmentImage(
      { ...box, fileId: "h".repeat(26), access: "obtain" },
      stop.signal,
    )
    .then(
      () => "delivered",
      () => "cancelled",
    );
  const ping = await connection.fetchApi(
    `${connection.basePath}/api/v4/system/ping`,
  );
  check(ping.ok, "held transfer reached server");
  if (logout)
    check((await connection.signOutOnDevice()) === "removed", "signed out");
  else stop.abort();
  check((await exposed) === "cancelled", "held bytes delivered");
}
export async function checkAttachmentImages(online: boolean) {
  const signed = await openAccountRestConnection(`${root}/pixels`, user);
  const other = await openAccountRestConnection(
    `${root}/pixel-peer`,
    "b".repeat(26),
  );
  const anonymous = await openNativeRestConnection(`${root}/pixels`);
  const read = (letter: string, maxWidth: number, maxHeight: number) =>
    signed.readAttachmentImage({
      ...box,
      fileId: letter.repeat(26),
      maxWidth,
      maxHeight,
      access: online ? "obtain" : "cache",
    });
  try {
    await rejects(
      invoke("prepare_attachment_image", { rid: anonymous.rid }),
      "closed",
    );
    check((await other.readAttachmentImage(box)) === null, "owner collision");
    check(
      (await signed.readAttachmentImage({ ...box, fileId: "n".repeat(26) })) ===
        null,
      "local miss",
    );
    if (online) {
      check(
        (await signed.readAttachmentImage(box)) === null,
        "unexpected seeded thumbnail",
      );
      const denied = signed.readAttachmentImage({
        ...box,
        access: "obtain",
        variant: "preview",
        fileId: "d".repeat(26),
      });
      await rejects(denied, "server");
      await rejects(read("x", 16, 16), "invalid");
      await rejects(read("g", 16, 16), "invalid");
      await rejects(read("b", 16, 16), "bounds");
      await interrupt(signed, false);
      const leaving = await openAccountRestConnection(
        `${root}/pixel-logout`,
        "l".repeat(26),
      );
      try {
        await interrupt(leaving, true);
      } finally {
        await leaving.close();
      }
    }
    async function checkAddress(
      connection: Connection,
      request: AttachmentImageRequest,
      status: number,
    ) {
      const sources = connection.imageSources;
      const target = { kind: "attachment" as const, request };
      const leaving = new AbortController();
      const first = new AbortController();
      const next = new AbortController();
      const revised = { ...target, revision: 1 };

      function nativeResult(url: string) {
        const path = new URL(url).pathname.slice(1);
        return invoke<{ status: number } | null>("image_source_result", {
          path,
        });
      }
      async function verify(address: ImageAddress, reader: AbortController) {
        const image = new Image();
        image.src = address.url;
        const decoded = await image.decode().then(
          () => true,
          () => false,
        );
        const result = await address.result(reader.signal);
        check(
          result?.status === status && decoded === (status === 200),
          `image URL status ${result?.status}, expected ${status}`,
        );
        if (decoded) {
          const preview = request.variant === "preview";
          check(
            image.naturalWidth === (preview ? 48 : 4) &&
              image.naturalHeight === (preview ? 32 : 2),
            `internal ${request.variant} URL`,
          );
        }
      }
      async function release(
        reader: AbortController,
        source: typeof target,
        url: string,
      ) {
        reader.abort();
        check(!sources.peek(source), "unused URL still registered");
        // The account drops its local entry before native revocation completes.
        await waitFor(
          async () => {
            check(
              (await nativeResult(url)) === null,
              "native grant still active",
            );
          },
          { timeout: 3000 },
        );
      }
      try {
        const [shared, current, replacement] = await waitForImageRead(
          Promise.all([
            sources.acquire(target, leaving.signal),
            sources.acquire(target, first.signal),
            status === 200 ? sources.acquire(revised, next.signal) : undefined,
          ]),
          AbortSignal.timeout(10_000),
        );
        check(current.url === shared.url, "readers did not share the URL");
        leaving.abort();
        check(current.url !== replacement?.url, "reused a previous revision");
        await Promise.all([
          verify(current, first),
          replacement && verify(replacement, next),
        ]);
        check(
          (await nativeResult(current.url))?.status === status,
          "missing native grant",
        );
        if (replacement)
          check(
            (await nativeResult(replacement.url))?.status === 200,
            "missing concurrent revision",
          );
        await release(first, target, current.url);
        if (replacement) {
          await verify(replacement, next);
          await release(next, revised, replacement.url);
        }
      } finally {
        leaving.abort();
        first.abort();
        next.abort();
      }
    }
    function checkRevisions(variant: AttachmentImageRequest["variant"]) {
      return checkAddress(
        signed,
        { ...box, variant, access: online ? "obtain" : "cache" },
        200,
      );
    }
    await checkRevisions("thumbnail");
    await checkAddress(other, box, 204);
    if (online) {
      await checkAddress(
        signed,
        {
          ...box,
          fileId: "d".repeat(26),
          variant: "preview",
          access: "obtain",
        },
        403,
      );
      await checkAddress(
        signed,
        { ...box, fileId: "x".repeat(26), access: "obtain" },
        422,
      );
    }
    thumbnail(await read("f", 70, 30));
    const tall = await read("t", 1000, 1024);
    check(tall?.width === 8 && tall.height === 1024, "narrow slice");
    const limit = await read("e", 16, 16);
    check(limit?.width === 16 && limit.height === 9, "accepted input limit");
    const wide = await read("w", 4096, 512);
    check(
      wide?.width === 2896 &&
        wide.height === 362 &&
        wide.pixels.length === 4 * 2896 * 362,
      "bounded wide image",
    );
    await checkRevisions("preview");
    const jpeg = await signed.readAttachmentImage({
      ...box,
      variant: "preview",
      access: online ? "obtain" : "cache",
    });
    if (!jpeg) throw Error("missing JPEG preview");
    check(jpeg.width === 48 && jpeg.height === 32, "JPEG bounds");
    sample(jpeg, 8, 4, [230, 20, 30, 255], 4);
    sample(jpeg, 8, 25, [20, 36, 220, 255], 4);
    check((await other.readAttachmentImage(box)) === null, "peer after obtain");
    if (!online) {
      check(
        (await signed.signOutOnDevice()) === "removed",
        "remove fixture owner",
      );
      check(
        (await other.signOutOnDevice()) === "removed",
        "remove fixture peer",
      );
    }
  } finally {
    await Promise.all([anonymous.close(), signed.close(), other.close()]);
  }
}
