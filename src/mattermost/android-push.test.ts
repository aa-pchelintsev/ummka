import { beforeEach, expect, it, vi } from "vitest";
import { clearAndroidReads, clearRemoteAndroidReads } from "./android-push.ts";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const channelId = "c".repeat(26);
const rootId = "r".repeat(26);
const reply = "a".repeat(26);
const teamId = "t".repeat(26);
const other = "e".repeat(26);
const newer = "n".repeat(26);
const read = {
  channel: vi.fn(async (id: string) => (id === channelId ? 100 : undefined)),
  post: async (id: string) => ({
    id,
    channelId: id === other ? other : channelId,
    rootId: id === reply ? rootId : "",
    createAt: id === newer ? 101 : 100,
    deleteAt: 0,
  }),
  threadMode: async () => true,
  context: async () => ({ teamId, collapsed: true }),
  thread: vi.fn(async () => ({ lastViewedAt: 100 })),
};
beforeEach(() => {
  invoke
    .mockReset()
    .mockResolvedValue(["snapshot", [rootId, reply, other, newer]]);
  read.thread.mockClear();
  read.channel.mockClear();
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
    ["android_push_cards", { rid: 12, snapshot: "snapshot", remove: [rootId] }],
  ]);
  expect(read.thread).not.toHaveBeenCalled();
});

it("uses the thread receipt for collapsed replies and the channel receipt in flat mode", async () => {
  const signal = new AbortController().signal;
  await clearAndroidReads(12, undefined, true, signal, read);
  expect(read.thread).toHaveBeenCalledWith({ teamId, channelId, rootId });
  expect(invoke).toHaveBeenLastCalledWith("android_push_cards", {
    rid: 12,
    snapshot: "snapshot",
    remove: [reply],
  });
  await clearAndroidReads(12, { [channelId]: 100 }, false, signal, {
    ...read,
    threadMode: async () => false,
  });
  expect(invoke).toHaveBeenLastCalledWith("android_push_cards", {
    rid: 12,
    snapshot: "snapshot",
    remove: [rootId, reply],
  });
});

it.each(["local", "remote"])(
  "honors a %s flat channel view even when membership is unavailable",
  async (source) => {
    const signal = new AbortController().signal;
    const context = vi.fn(async () => {
      throw Error("offline");
    });
    const flat = {
      ...read,
      context,
      threadMode: async () => false,
      post: async (id: string) => ({
        ...(await read.post(id)),
        ...(id === newer ? { rootId } : {}),
      }),
    };
    const channelTimes = { [channelId]: 100 };
    if (source === "local")
      await clearAndroidReads(12, channelTimes, false, signal, flat);
    else
      await clearRemoteAndroidReads(
        12,
        { kind: "ownReadChange", scope: "channelViews", channelTimes },
        signal,
        flat,
      );
    expect(context).not.toHaveBeenCalled();
    expect(read.channel).not.toHaveBeenCalled();
    expect(read.thread).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenLastCalledWith("android_push_cards", {
      rid: 12,
      snapshot: "snapshot",
      remove: [rootId, reply],
    });
  },
);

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
  invoke.mockResolvedValueOnce(["snapshot", [rootId]]);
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

it("removes a card on a signed view from another client, leaving newer posts and replies", async () => {
  await clearRemoteAndroidReads(
    12,
    {
      kind: "ownReadChange",
      scope: "channelViews",
      channelTimes: { [channelId]: 100 },
    },
    new AbortController().signal,
    read,
  );
  expect(invoke).toHaveBeenLastCalledWith("android_push_cards", {
    rid: 12,
    snapshot: "snapshot",
    remove: [rootId],
  });
});

it("bounds a cross-device thread receipt by its timestamp and root", async () => {
  const notice = {
    kind: "ownReadChange",
    scope: "thread",
    channelId,
    teamId,
    threadId: rootId,
    timestamp: 100,
    unreadReplies: 0,
    unreadMentions: 0,
    previousUnreadReplies: 1,
    previousUnreadMentions: 1,
  } as const;
  const signal = new AbortController().signal;
  await clearRemoteAndroidReads(12, { ...notice, timestamp: 99 }, signal, read);
  await clearRemoteAndroidReads(
    12,
    { ...notice, threadId: other },
    signal,
    read,
  );
  expect(invoke).toHaveBeenCalledTimes(2);
  const thread = vi.fn(async () => {
    throw Error("offline");
  });
  await clearRemoteAndroidReads(12, notice, signal, {
    ...read,
    thread,
    post: async (id) => {
      const post = await read.post(id);
      return id === newer ? { ...post, rootId } : post;
    },
  });
  expect(thread).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenLastCalledWith("android_push_cards", {
    rid: 12,
    snapshot: "snapshot",
    remove: [reply],
  });
});

it("recovers reads missed while detached without visiting a channel or clearing newer cards", async () => {
  await clearAndroidReads(
    12,
    "latest",
    true,
    new AbortController().signal,
    read,
  );
  expect(read.channel.mock.calls).toEqual([[channelId], [other]]);
  expect(read.thread).toHaveBeenCalledWith({ teamId, channelId, rootId });
  expect(invoke).toHaveBeenLastCalledWith("android_push_cards", {
    rid: 12,
    snapshot: "snapshot",
    remove: [rootId, reply],
  });
});

it.each(["D", "G", "O"])(
  "checks team-wide receipts for shared conversations (%s)",
  async (type) => {
    const notice = {
      kind: "ownReadChange",
      scope: "teamThreads",
      teamId: other,
      timestamp: 100,
    } as const;
    await clearRemoteAndroidReads(12, notice, new AbortController().signal, {
      ...read,
      context: async () => ({ teamId, collapsed: true, channel: { type } }),
    });
    if (type === "O") {
      expect(read.thread).not.toHaveBeenCalled();
      expect(invoke).toHaveBeenCalledTimes(1);
      return;
    }
    expect(read.thread).toHaveBeenCalledWith({ teamId, channelId, rootId });
    expect(invoke).toHaveBeenLastCalledWith("android_push_cards", {
      rid: 12,
      snapshot: "snapshot",
      remove: [reply],
    });
  },
);
