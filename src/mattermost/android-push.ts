import { invoke } from "@tauri-apps/api/core";
import { type Post, ResponseError } from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";

type Dependencies = {
  post: (id: string) => Promise<Post>;
  context: (
    channel: string,
  ) => Promise<{ collapsed: boolean; teamId: string } | null>;
  thread: (address: {
    channelId: string;
    teamId: string;
    rootId: string;
  }) => Promise<{ lastViewedAt: number }>;
};

// FCM carries no channel, team or read time. Compare only the recipient's
// active cards with signed post data and a confirmed Mattermost receipt.
export async function clearAndroidReads(
  rid: number,
  views: Record<string, number> | undefined,
  threads: boolean,
  signal: AbortSignal,
  read: Dependencies,
) {
  const cards = (remove: string[]) =>
    invoke<string[]>("android_push_cards", { rid, remove });
  const remove: string[] = [];
  const contexts = new Map<
    string,
    Awaited<ReturnType<Dependencies["context"]>>
  >();
  for (const id of await cards([])) {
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
      if (post.deleteAt) {
        remove.push(id);
        continue;
      }
      let through = views?.[channelId];
      if (rootId) {
        if (!isMattermostId(rootId) || (!threads && through === undefined))
          continue;
        if (!contexts.has(channelId))
          contexts.set(channelId, await read.context(channelId));
        const context = contexts.get(channelId);
        if (!context) continue;
        if (context.collapsed) {
          if (!threads) continue;
          through = (
            await read.thread({ channelId, teamId: context.teamId, rootId })
          ).lastViewedAt;
        }
      }
      if (isMattermostTime(through, 0) && createAt <= through) remove.push(id);
    } catch (error) {
      // A failed observation is not a read. Other cards can still be checked.
      if (error instanceof ResponseError) await releaseErrorBody(error);
    }
  }
  signal.throwIfAborted();
  if (remove.length) await cards(remove);
}
