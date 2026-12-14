import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, test, vi } from "vitest";
import {
  CardImagePostUnavailable,
  CardImageTemporarilyUnavailable,
} from "./card-image-frame.ts";
import { openAccountRestConnection } from "./native-rest.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const target = { channelId: "c".repeat(26), postId: "p".repeat(26) };
const request = {
  updateAt: 4001,
  card: 2,
  role: "authorIcon" as const,
  maxWidth: 10,
  maxHeight: 10,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function frame(sourceWidth = 32, sourceHeight = 48, format = 4) {
  const bytes = new ArrayBuffer(24);
  const header = new DataView(bytes);
  [sourceWidth, sourceHeight, format, 1, 1].forEach((part, field) => {
    header.setUint32(field * 4, part, true);
  });
  new Uint8Array(bytes, 20).set([50, 21, 72, 128]);
  return bytes;
}

async function account() {
  ipc.mockResolvedValueOnce(2);
  return openAccountRestConnection("https://example.org/team", "u".repeat(26));
}

beforeEach(() => ipc.mockReset());

test("the signed frame client sends selected coordinates and returns format, oriented size and no-copy RGBA", async () => {
  const signed = await account();
  const extra = {
    url: "https://example.invalid/image",
    authorization: "private",
  };
  ipc.mockResolvedValueOnce(9);
  const view = await signed.openCardImageView({ ...target, ...extra });
  expect(ipc).toHaveBeenLastCalledWith("open_card_image_view", {
    rid: 2,
    target,
  });
  const bytes = frame();
  ipc.mockResolvedValueOnce(17).mockResolvedValueOnce(bytes);
  const response = await view.readFrame({ ...request, ...extra });
  expect(response?.pixels.buffer).toBe(bytes);
  expect(response).toEqual({
    sourceWidth: 32,
    sourceHeight: 48,
    format: "image/webp",
    width: 1,
    height: 1,
    pixels: new Uint8ClampedArray([50, 21, 72, 128]),
  });
  expect(ipc).toHaveBeenLastCalledWith("read_card_image_frame", {
    rid: 2,
    view: 9,
    operation: 17,
    request: { card: 2, role: "authorIcon", maxWidth: 10, maxHeight: 10 },
  });
  ipc.mockResolvedValueOnce(18).mockResolvedValueOnce(new ArrayBuffer(0));
  await expect(view.readFrame(request)).resolves.toBeNull();
});

test("rejects oversized source dimensions and truncated binary headers", async () => {
  const signed = await account();
  ipc.mockResolvedValueOnce(9);
  const view = await signed.openCardImageView(target);
  for (const bytes of [
    frame(0, 12),
    frame(10000, 4000),
    frame().slice(0, 15),
  ]) {
    ipc
      .mockResolvedValueOnce(17)
      .mockResolvedValueOnce(bytes)
      .mockResolvedValueOnce(undefined);
    await expect(view.readFrame(request)).rejects.toBeInstanceOf(RangeError);
  }
  for (const invalid of [
    { ...request, updateAt: -1 },
    { ...request, card: 0x100000000 },
    { ...request, maxHeight: 0 },
  ])
    await expect(view.readFrame(invalid)).rejects.toBeInstanceOf(Error);
  expect(
    ipc.mock.calls.filter(([name]) => name === "read_card_image_frame"),
  ).toHaveLength(3);
});

test("rejects an unknown format tag even with valid dimensions and RGBA", async () => {
  const signed = await account();
  ipc.mockResolvedValueOnce(9);
  const view = await signed.openCardImageView(target);
  ipc
    .mockResolvedValueOnce(17)
    .mockResolvedValueOnce(frame(32, 48, 227))
    .mockResolvedValueOnce(undefined);
  await expect(view.readFrame(request)).rejects.toThrow(
    "Unknown card image format",
  );
  expect(ipc).toHaveBeenLastCalledWith("cancel_card_image_frame", {
    rid: 2,
    view: 9,
    operation: 17,
  });
});

test("retiring the account during open releases the late native view", async () => {
  const signed = await account();
  const opening = deferred<number>();
  ipc.mockReturnValueOnce(opening.promise);
  const view = signed.openCardImageView(target);
  ipc.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
  await signed.close();
  opening.resolve(9);
  await expect(view).rejects.toBe("cancelled");
  expect(ipc).toHaveBeenLastCalledWith("close_card_image_view", {
    rid: 2,
    view: 9,
  });
});

test("ending one view cancels late preparation and keeps the other view usable", async () => {
  const signed = await account();
  const stop = new AbortController();
  ipc.mockResolvedValueOnce(9).mockResolvedValueOnce(10);
  const first = await signed.openCardImageView(target, stop.signal);
  const second = await signed.openCardImageView(target);
  const prepared = deferred<number>();
  ipc.mockReturnValueOnce(prepared.promise);
  const cancelled = first.readFrame(request);
  ipc.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
  stop.abort("leave");
  prepared.resolve(17);
  await expect(cancelled).rejects.toBe("leave");
  await first.close();
  expect(ipc).toHaveBeenCalledWith("close_card_image_view", {
    rid: 2,
    view: 9,
  });
  expect(ipc).toHaveBeenCalledWith("cancel_card_image_frame", {
    rid: 2,
    view: 9,
    operation: 17,
  });
  expect(
    ipc.mock.calls.filter(([name]) => name === "close_card_image_view"),
  ).toHaveLength(1);
  ipc.mockResolvedValueOnce(18).mockResolvedValueOnce(frame());
  expect((await second.readFrame(request))?.sourceWidth).toBe(32);
});

test("failed and empty card reads release their grant while the view stays open", async () => {
  const signed = await account();
  ipc.mockResolvedValueOnce(9);
  const view = await signed.openCardImageView(target);
  ipc.mockResolvedValue(undefined);
  const caller = new AbortController();
  const decode = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal(
    "Image",
    class {
      decode = decode;
    },
  );
  try {
    for (const outcome of [
      "empty",
      "decode",
      "metadata",
      "unavailable",
      "timeout",
      "newerPost",
      "denied",
      "success",
    ]) {
      ipc.mockResolvedValueOnce(outcome);
      if (outcome === "metadata")
        ipc.mockRejectedValueOnce(new Error("metadata"));
      else
        ipc.mockResolvedValueOnce({
          status:
            (
              {
                empty: 204,
                unavailable: 503,
                timeout: 504,
                newerPost: 409,
                denied: 403,
              } as Record<string, number>
            )[outcome] ?? 200,
          picture: {
            originalDigest: Array(32).fill(0),
            format: 1,
            sourceWidth: 10,
            sourceHeight: 10,
          },
        });
      if (outcome === "decode")
        decode.mockRejectedValueOnce(new Error("decode"));
      const decorated = {
        ...request,
        label: "timeline",
        view: -1,
        kind: "team",
      };
      const read = view.readImage(decorated, caller.signal);
      expect(ipc).toHaveBeenLastCalledWith("grant_image_source", {
        rid: 2,
        source: { kind: "card", view: 9, ...request },
      });
      if (outcome === "empty") await expect(read).resolves.toBeNull();
      else if (outcome === "success") {
        await expect(read).resolves.toMatchObject({ format: "image/png" });
        expect(ipc).not.toHaveBeenCalledWith("revoke_image_source", {
          path: outcome,
        });
        caller.abort();
      } else if (
        outcome === "unavailable" ||
        outcome === "timeout" ||
        outcome === "newerPost"
      ) {
        await expect(read).rejects.toBeInstanceOf(
          CardImageTemporarilyUnavailable,
        );
      } else if (outcome === "denied") {
        await expect(read).rejects.toBeInstanceOf(CardImagePostUnavailable);
      } else await expect(read).rejects.toThrow();
      expect(ipc).toHaveBeenCalledWith("revoke_image_source", {
        path: outcome,
      });
    }
  } finally {
    vi.unstubAllGlobals();
    await view.close();
  }
});

test("a cancelled reader and a superseded revision settle while another decode or metadata read is pending", async () => {
  const signed = await account();
  ipc.mockResolvedValueOnce(9);
  const view = await signed.openCardImageView(target);
  const decode = deferred<void>();
  const metadata = deferred<unknown>();
  const result = {
    status: 200,
    picture: {
      originalDigest: Array(32).fill(0),
      sourceWidth: 10,
      sourceHeight: 10,
      format: 1,
    },
  };
  let decodes = 0;
  let grants = 0;
  let reads = 0;
  ipc.mockImplementation(async (command) => {
    if (command === "grant_image_source") return String(++grants);
    if (command === "image_source_result")
      return ++reads === 1 ? metadata.promise : result;
    return undefined;
  });
  vi.stubGlobal(
    "Image",
    class {
      async decode() {
        if (++decodes === 1) await decode.promise;
      }
    },
  );
  const first = new AbortController();
  const remaining = new AbortController();
  try {
    const cancelled = view.readImage(request, first.signal);
    await vi.waitFor(() => expect(decodes).toBe(1));
    const previous = view.readImage(request, remaining.signal);
    await vi.waitFor(() => expect(reads).toBe(1));
    first.abort("left");
    await expect(cancelled).rejects.toBe("left");
    expect(grants).toBe(1);
    expect(ipc).not.toHaveBeenCalledWith("revoke_image_source", { path: "1" });
    const superseded = expect(previous).rejects.toMatchObject({
      kind: "superseded",
    });
    await expect(
      view.readImage(
        { ...request, updateAt: request.updateAt + 1 },
        remaining.signal,
      ),
    ).resolves.toMatchObject({ format: "image/png" });
    await superseded;
    expect(ipc).toHaveBeenCalledWith("revoke_image_source", { path: "1" });
    await expect(
      view.readImage(request, remaining.signal),
    ).rejects.toMatchObject({ kind: "superseded" });
    expect(grants).toBe(2);
  } finally {
    decode.resolve();
    metadata.resolve(result);
    remaining.abort();
    await view.close();
    vi.unstubAllGlobals();
  }
});

test("selects Markdown by a digest, never sending a destination to the native reader", async () => {
  const signed = await account();
  ipc.mockResolvedValueOnce(9);
  const view = await signed.openCardImageView(target);
  const markdown = "https://images.example.test/Превью.png?x=A+B&y=%2F";
  ipc.mockResolvedValueOnce(17).mockResolvedValueOnce(new ArrayBuffer(0));
  vi.stubGlobal("crypto", {});
  try {
    await expect(
      view.readFrame({ ...request, role: { markdown } }),
    ).resolves.toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(markdown),
  );
  expect(ipc).toHaveBeenLastCalledWith("read_card_image_frame", {
    rid: 2,
    view: 9,
    operation: 17,
    request: {
      card: 2,
      role: { markdown: Array.from(new Uint8Array(digest)) },
      maxWidth: 10,
      maxHeight: 10,
    },
  });
  expect(JSON.stringify(ipc.mock.calls)).not.toContain(markdown);
});
