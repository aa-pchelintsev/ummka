import type { ApiResponse, PostsApi } from "../../vendor/mattermost/index.js";
import type { AccountRequest } from "./account-request.ts";
import { isMattermostId } from "./model-fields.ts";

async function confirmed<T>(
  request: () => Promise<ApiResponse<T>>,
  signal: AbortSignal,
) {
  try {
    const reply = await request();
    if (reply.raw.status !== 200) {
      void reply.raw.body?.cancel().catch(() => {});
      throw TypeError("Mattermost did not confirm the acknowledgement change.");
    }
    return await reply.value();
  } finally {
    signal.throwIfAborted();
  }
}

function validatePost(postId: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!isMattermostId(postId)) throw TypeError("Invalid Mattermost post ID.");
}

export function accountPostAcknowledgements(
  posts: PostsApi,
  userId: string,
  whileOpen: AccountRequest,
) {
  return {
    addOwnPostAcknowledgement(
      { postId, channelId }: { postId: string; channelId: string },
      signal?: AbortSignal,
    ) {
      return whileOpen(async (active) => {
        validatePost(postId, active);
        if (!isMattermostId(channelId))
          throw TypeError("Invalid Mattermost channel ID.");
        const row = await confirmed(
          () =>
            posts.saveAcknowledgementForPostRaw(
              { userId: "me", postId },
              { signal: active },
            ),
          active,
        );
        const acknowledgedAt = row?.acknowledgedAt;
        if (
          row?.userId !== userId ||
          row.postId !== postId ||
          row.channelId !== channelId ||
          typeof acknowledgedAt !== "number" ||
          !Number.isSafeInteger(acknowledgedAt) ||
          acknowledgedAt <= 0 ||
          (row.remoteId !== undefined && typeof row.remoteId !== "string")
        )
          throw TypeError("Invalid Mattermost post acknowledgement.");
        return { ...row, userId, postId, channelId, acknowledgedAt };
      }, signal);
    },
    removeOwnPostAcknowledgement(postId: string, signal?: AbortSignal) {
      return whileOpen(async (active) => {
        validatePost(postId, active);
        const result = await confirmed(
          () =>
            posts.deleteAcknowledgementForPostRaw(
              { userId: "me", postId },
              { signal: active },
            ),
          active,
        );
        if (result?.status !== "OK")
          throw TypeError(
            "Mattermost did not confirm acknowledgement removal.",
          );
      }, signal);
    },
  };
}
