import { invoke } from "@tauri-apps/api/core";
import { type Post, ResponseError } from "../../vendor/mattermost/index.js";
import type { ChannelEventNotice } from "./account-channel-events.ts";
import { releaseErrorBody } from "./account-directory-error.ts";
import type { ThreadReadReceipt } from "./account-followed-threads.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";

// A tap can wait behind another link while the same user signs in again.
export async function matchesAndroidPush(rid: number, expected: string) {
  try {
    const [current] = await invoke<[string, string[]]>("android_push_cards", {
      rid,
      remove: [],
      snapshot: expected,
    });
    return current === expected;
  } catch {
    return false;
  }
}

type Dependencies = {
  channel: (id: string) => Promise<number | undefined>;
  post: (id: string) => Promise<Post>;
  threadMode: () => Promise<boolean>;
  context: (channel: string) => Promise<{
    collapsed: boolean;
    teamId: string;
    channel?: { type?: string };
  } | null>;
  thread: (address: {
    channelId: string;
    teamId: string;
    rootId: string;
  }) => Promise<{ lastViewedAt: number }>;
};

type RemoteRead = Extract<ChannelEventNotice, { kind: "ownReadChange" }>;

export function clearRemoteAndroidReads(
  rid: number,
  notice: RemoteRead,
  signal: AbortSignal,
  read: Dependencies,
) {
  if (notice.scope === "channelUnread") return;
  return clearAndroidReads(
    rid,
    notice.scope === "channelViews" ? notice.channelTimes : undefined,
    notice.scope !== "channelViews",
    signal,
    read,
    notice,
  );
}

// FCM carries no channel, team or read time. Compare only the recipient's
// active cards with signed post data and a confirmed Mattermost receipt.
export async function clearAndroidReads(
  rid: number,
  views: Record<string, number> | "latest" | undefined,
  threads: boolean,
  signal: AbortSignal,
  read: Dependencies,
  remote?: RemoteRead | ThreadReadReceipt,
) {
  const cards = (remove: string[], snapshot?: string) =>
    invoke<[string, string[]]>("android_push_cards", { rid, remove, snapshot });
  const [snapshot, posts] = await cards([]);
  const remove: string[] = [];
  const latest = new Map<string, number | undefined>();
  const contexts = new Map<
    string,
    Awaited<ReturnType<Dependencies["context"]>>
  >();
  for (const id of posts) {
    signal.throwIfAborted();
    if (!isMattermostId(id)) continue;
    try {
      const post = await read.post(id);
      const { channelId, rootId, createAt } = post;
      if (
        post.id !== id ||
        !isMattermostId(channelId) ||
        !isMattermostTime(createAt, 1)
      )
        continue;
      if (
        remote?.scope === "thread" &&
        (remote.threadId !== rootId ||
          (remote.channelId !== undefined && remote.channelId !== channelId))
      )
        continue;
      if (remote?.scope === "channelThreads" && remote.channelId !== channelId)
        continue;
      if (post.deleteAt) {
        remove.push(id);
        continue;
      }
      if (remote?.scope === "thread") {
        // The signed write or event identifies one root and its read boundary.
        if (
          isMattermostTime(remote.timestamp, 0) &&
          createAt <= remote.timestamp
        )
          remove.push(id);
        continue;
      }
      let through = views === "latest" ? undefined : views?.[channelId];
      let channelReceipt = views === "latest";
      if (rootId && !isMattermostId(rootId)) continue;
      // A signed channel view covers flat replies without a membership
      // read. A collapsed reply needs its own thread receipt.
      if (
        rootId &&
        !threads &&
        (through === undefined || (await read.threadMode()))
      )
        continue;
      if (rootId && threads) {
        if (!contexts.has(channelId))
          contexts.set(channelId, await read.context(channelId));
        const context = contexts.get(channelId);
        if (!context) continue;
        if (context.collapsed) {
          channelReceipt = false;
          if (
            remote?.scope === "teamThreads" &&
            context.teamId !== remote.teamId &&
            context.channel?.type !== "D" &&
            context.channel?.type !== "G"
          )
            continue;
          through = (
            await read.thread({ channelId, teamId: context.teamId, rootId })
          ).lastViewedAt;
          if (remote && "timestamp" in remote && remote.timestamp !== null)
            through = Math.min(through, remote.timestamp);
        }
      }
      if (channelReceipt) {
        if (!latest.has(channelId))
          latest.set(channelId, await read.channel(channelId));
        through = latest.get(channelId);
      }
      if (isMattermostTime(through, 0) && createAt <= through) remove.push(id);
    } catch (error) {
      // A failed observation is not a read. Other cards can still be checked.
      if (error instanceof ResponseError) await releaseErrorBody(error);
    }
  }
  signal.throwIfAborted();
  if (remove.length) await cards(remove, snapshot);
}
