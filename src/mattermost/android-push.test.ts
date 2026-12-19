import { beforeEach, expect, it, vi } from "vitest";
import { clearAndroidReads } from "./android-push.ts";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const channelId = "c".repeat(26);
const rootId = "r".repeat(26);
const reply = "a".repeat(26);
const teamId = "t".repeat(26);
const other = "e".repeat(26);
const newer = "n".repeat(26);
const read = {
  post: async (id: string) => ({
    id,
    channelId: id === other ? other : channelId,
    rootId: id === reply ? rootId : "",
    createAt: id === newer ? 101 : 100,
    deleteAt: 0,
  }),
  context: async () => ({ teamId, collapsed: true }),
  thread: vi.fn(async () => ({ lastViewedAt: 100 })),
};
beforeEach(() => {
  invoke.mockReset().mockResolvedValue([rootId, reply, other, newer]);
  read.thread.mockClear();
});

it("clears only confirmed posts of this login through the channel view", async () => {
  await clearAndroidReads(
    12,
    { [channelId]: 100 },
    false,
    new AbortController().signal,
    read,
  );
  expect(invoke.mock.calls).toEqual([
    ["android_push_cards", { rid: 12, remove: [] }],
    ["android_push_cards", { rid: 12, remove: [rootId] }],
  ]);
  expect(read.thread).not.toHaveBeenCalled();
});

it("uses the thread receipt for collapsed replies and the channel receipt in flat mode", async () => {
  const signal = new AbortController().signal;
  await clearAndroidReads(12, undefined, true, signal, read);
  expect(read.thread).toHaveBeenCalledWith({ teamId, channelId, rootId });
  expect(invoke).toHaveBeenLastCalledWith("android_push_cards", {
    rid: 12,
    remove: [reply],
  });
  await clearAndroidReads(12, { [channelId]: 100 }, false, signal, {
    ...read,
    context: async () => ({ teamId, collapsed: false }),
  });
  expect(invoke).toHaveBeenLastCalledWith("android_push_cards", {
    rid: 12,
    remove: [rootId, reply],
  });
});

it("keeps the card on a failed check or an earlier thread receipt", async () => {
  read.thread.mockResolvedValueOnce({ lastViewedAt: 99 });
  await clearAndroidReads(12, undefined, true, new AbortController().signal, {
    ...read,
    post: async (id) => {
      if (id === rootId) throw Error("offline");
      return read.post(id);
    },
  });
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("does not apply an old receipt after sign out", async () => {
  const controller = new AbortController();
  invoke.mockResolvedValueOnce([rootId]);
  await expect(
    clearAndroidReads(12, { [channelId]: 100 }, false, controller.signal, {
      ...read,
      post: async (id) => {
        controller.abort();
        return read.post(id);
      },
    }),
  ).rejects.toThrow();
  expect(invoke).toHaveBeenCalledTimes(1);
});
