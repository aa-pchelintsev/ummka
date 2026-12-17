import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openEmojiPaletteResults } from "../channels/emoji-palette-results.ts";
import { installAbortSignalMethods } from "../device/abort-signal.ts";
import * as emoji from "./account-custom-emoji.ts";
import { openAccountRestConnection } from "./native-rest.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const original = Object.getOwnPropertyDescriptor(AbortSignal, "any");
const result: Awaited<ReturnType<typeof emoji.searchCustomEmoji>> = {
  kind: "ready",
  emoji: [],
};

beforeEach(() => {
  Reflect.deleteProperty(AbortSignal, "any");
  installAbortSignalMethods();
  vi.mocked(invoke).mockReset().mockResolvedValueOnce(9);
});

afterEach(() => {
  vi.restoreAllMocks();
  if (original) Object.defineProperty(AbortSignal, "any", original);
  else Reflect.deleteProperty(AbortSignal, "any");
});

test.each(["page", "search"])(
  "a settled emoji %s releases both abort listeners on older WebViews",
  async (kind) => {
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "u".repeat(26),
    );
    const owner = new AbortController();
    const listeners = [account.lifetime, owner.signal].map((signal) => ({
      add: vi.spyOn(signal, "addEventListener"),
      remove: vi.spyOn(signal, "removeEventListener"),
    }));
    const read =
      kind === "page"
        ? vi.spyOn(emoji, "readCustomEmojiPage")
        : vi.spyOn(emoji, "searchCustomEmoji");
    const request = (signal = owner.signal) =>
      kind === "page"
        ? account.readCustomEmojiPage({ page: 0, perPage: 48 }, signal)
        : account.searchCustomEmoji("wave", signal);
    try {
      read.mockResolvedValue(result);
      await expect(request()).resolves.toEqual(result);
      await expect(request()).resolves.toEqual(result);
      const failure = new Error("offline");
      read.mockRejectedValueOnce(failure);
      await expect(request()).rejects.toBe(failure);
      for (const { add, remove } of listeners) {
        expect(add).toHaveBeenCalledTimes(3);
        expect(remove.mock.calls).toEqual(add.mock.calls);
      }

      // The transport can finish just before cancellation reaches the caller.
      const cancelled = request();
      owner.abort("closed");
      expect(read.mock.calls.at(-1)?.[2]?.aborted).toBe(true);
      await expect(cancelled).rejects.toBe("closed");

      const pending = request(new AbortController().signal);
      const closing = account.close();
      expect(read.mock.calls.at(-1)?.[2]?.aborted).toBe(true);
      await expect(pending).rejects.toBe("cancelled");
      await closing;
    } finally {
      if (!account.lifetime.aborted) await account.close();
    }
  },
);

test("completed searches leave no extra account listeners while the palette is open", async () => {
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  const palette = openEmojiPaletteResults(account);
  // The shared catalog owns a subscription until the account closes.
  const add = vi.spyOn(account.lifetime, "addEventListener");
  const remove = vi.spyOn(account.lifetime, "removeEventListener");
  const search = vi.spyOn(emoji, "searchCustomEmoji").mockResolvedValue(result);
  try {
    await palette.search("wave");
    expect(palette.getSnapshot().search.phase).toBe("ready");
    search.mockRejectedValueOnce(new Error("offline"));
    await palette.search("party");
    expect(palette.getSnapshot().search.phase).toBe("failed");
    expect(remove.mock.calls).toHaveLength(add.mock.calls.length);
    expect(remove.mock.calls).toEqual(expect.arrayContaining(add.mock.calls));
  } finally {
    palette.close();
    await account.close();
  }
});
