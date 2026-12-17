import { invoke } from "@tauri-apps/api/core";
import type {
  Post,
  PostPriority,
  PostsApi,
} from "../../vendor/mattermost/index.js";
import type { MutationRefusal } from "./mutation-error.ts";
import type { ComposerDraft, DraftLocation, DraftSave } from "./native-rest.ts";
import { outgoingRowState } from "./outgoing-row-state.ts";
import type { createPostActivity } from "./post-activity.ts";
import { deliverAccountPost } from "./send-account-post.ts";

export type PostRefusal = MutationRefusal;
export type RefusalScope = "delivery" | "retry";
type AttemptKey = { pendingId: string; attempt: number };
/** SQLite returns a decimal string when a sequence exceeds JavaScript's exact integer range. */
type PendingSequence = number | string;
type PendingPage = DraftLocation & { limit: number } & (
    | { after: PendingSequence; before?: never }
    | { before?: PendingSequence; after?: never }
  );
type RetryChoice =
  | { kind: "despiteUnknownDelivery" }
  | { kind: "afterRefusal"; message: string };

export type PublicationFields = {
  props?: object;
  priority?: PostPriority;
};
export type StoredPostFile = {
  id: string;
  name: string | null;
  size: number | null;
};

export type PendingPost = {
  sequence: PendingSequence;
  pendingId: string;
  channelId: string;
  rootId: string | null;
  message: string;
  createdAt: number;
  previousLogin: boolean;
  confirmedPostId: string | null;
  attempt: number;
  files: StoredPostFile[];
  publication?: PublicationFields;
  refusal: PostRefusal | null;
  retryRefusal?: PostRefusal;
};
export type StagePost =
  | { kind: "created"; post: PendingPost; draft: ComposerDraft }
  | { kind: "notStaged"; draft: ComposerDraft };
type DeliverySource =
  | { kind: "posted" }
  | { kind: "response"; requestPendingId: string };

export function accountDelivery(
  rid: number,
  whileOpen: <T>(operation: () => Promise<T>) => Promise<T>,
  posts: Pick<PostsApi, "createPost">,
  userId: string,
  activity: ReturnType<typeof createPostActivity>,
  draftChanged: () => void,
  acceptedText: (id: string, message: string) => void,
) {
  // Only sends made in this account session enter its in-memory keyboard history.
  const awaitingReceipt = new Map<string, string>();
  function confirmed(pendingId: string | undefined, id: string) {
    if (!pendingId) return;
    const message = awaitingReceipt.get(pendingId);
    if (message === undefined) return;
    awaitingReceipt.delete(pendingId);
    acceptedText(id, message);
  }
  const local = {
    readDraft({ channelId, rootId }: DraftLocation) {
      return whileOpen(() =>
        invoke<ComposerDraft>("read_composer_draft", {
          rid,
          channelId,
          rootId: rootId ?? null,
        }),
      );
    },
    async saveDraft({
      channelId,
      rootId,
      expectedRevision,
      message,
    }: DraftLocation & {
      expectedRevision: string | null;
      message: string;
    }) {
      const result = await whileOpen(() =>
        invoke<DraftSave>("save_composer_draft", {
          rid,
          channelId,
          rootId: rootId ?? null,
          expectedRevision,
          message,
        }),
      );
      if (result.kind === "saved") draftChanged();
      return result;
    },
    async transitionDraftCommand(
      { channelId, rootId, revision }: DraftLocation & { revision: string },
      action: "start" | "restart" | "complete" | "release",
    ) {
      const result = await whileOpen(() =>
        invoke<DraftSave>("transition_draft_command", {
          rid,
          channelId,
          rootId: rootId ?? null,
          revision,
          action,
        }),
      );
      if (action === "complete" && result.kind === "saved") draftChanged();
      return result;
    },
    stagePost({
      channelId,
      rootId,
      revision,
    }: DraftLocation & { revision: string }) {
      return whileOpen(() =>
        invoke<StagePost>("stage_composer_post", {
          rid,
          channelId,
          rootId: rootId ?? null,
          revision,
        }),
      );
    },
    readPendingPosts({ channelId, rootId, after, before, limit }: PendingPage) {
      return whileOpen(async () => {
        const rows = await invoke<PendingPost[]>("read_pending_posts", {
          rid,
          channelId,
          rootId: rootId ?? null,
          after,
          before,
          limit,
        });
        for (const row of rows)
          if (row.confirmedPostId)
            confirmed(row.pendingId, row.confirmedPostId);
        return rows;
      });
    },
    confirmPostDelivery(source: DeliverySource, post: Post) {
      return whileOpen(async () => {
        // Deleted or incomplete posts cannot identify an accepted send.
        if (
          post.deleteAt !== 0 ||
          !post.id ||
          !post.userId ||
          !post.channelId ||
          typeof post.rootId !== "string"
        )
          return false;
        const matched = await invoke<boolean>("confirm_post_delivery", {
          rid,
          source,
          wirePendingId: post.pendingPostId ?? null,
          post: {
            id: post.id,
            userId: post.userId,
            channelId: post.channelId,
            rootId: post.rootId || null,
          },
        });
        if (matched && post.id)
          confirmed(
            source.kind === "response"
              ? source.requestPendingId
              : post.pendingPostId,
            post.id,
          );
        return matched;
      });
    },
    retireDeliveredPosts(postIds: string[]) {
      return whileOpen(async () => {
        // Retirement owns the last durable copy of this pending-to-canonical pairing.
        const retired = await invoke<[string, string][]>(
          "retire_delivered_posts",
          { rid, postIds },
        );
        for (const [pendingId, id] of retired) confirmed(pendingId, id);
        return retired.length;
      });
    },
    recordPostRefusal(
      { pendingId, attempt }: AttemptKey,
      refusal: PostRefusal,
    ) {
      return whileOpen(() =>
        invoke<RefusalScope | null>("record_post_refusal", {
          rid,
          pendingId,
          attempt,
          refusal,
        }),
      );
    },
    retryPendingPost({ pendingId, attempt }: AttemptKey, choice: RetryChoice) {
      return whileOpen(() =>
        invoke<PendingPost | null>("retry_pending_post", {
          rid,
          pendingId,
          attempt,
          choice,
        }),
      );
    },
    dismissPendingPost({ pendingId, attempt }: AttemptKey) {
      return whileOpen(async () => {
        const dismissed = await invoke<boolean>("dismiss_pending_post", {
          rid,
          pendingId,
          attempt,
        });
        if (dismissed) awaitingReceipt.delete(pendingId);
        return dismissed;
      });
    },
  };
  function send(post: PendingPost) {
    awaitingReceipt.set(post.pendingId, post.message);
    const attempt = activity.start(post);
    return whileOpen(async () => {
      const result = await deliverAccountPost(
        posts,
        userId,
        post,
        local,
        attempt.requestSettled,
        attempt.accepted,
      );
      if (result.kind === "accepted" && result.post.id)
        confirmed(post.pendingId, result.post.id);
      if (result.kind === "refused" || result.kind === "unauthorized")
        awaitingReceipt.delete(post.pendingId);
      return result;
    }).finally(attempt.release);
  }
  async function submitStagedDraft(stage: () => Promise<StagePost>) {
    if (navigator.onLine === false)
      return whileOpen(async () => ({ kind: "offline" }) as const);
    const result = await stage();
    if (result.kind === "notStaged") return result;
    draftChanged();
    return {
      kind: "sending",
      post: result.post,
      draft: result.draft,
      completion: send(result.post),
    } as const;
  }
  return {
    ...local,
    submitStagedDraft,
    isPostSending: activity.isSending,
    subscribeToPostActivity: activity.subscribe,
    getOutgoingPostState(post: PendingPost) {
      return outgoingRowState(
        post,
        activity.current(post),
        navigator.onLine !== false,
      );
    },
    submitDraft(draft: DraftLocation & { revision: string }) {
      return submitStagedDraft(() => local.stagePost(draft));
    },
    async resendPost(previous: AttemptKey, choice: RetryChoice) {
      if (navigator.onLine === false)
        return whileOpen(async () => ({ kind: "offline" }) as const);
      if (activity.isSending(previous)) return { kind: "unavailable" } as const;
      const post = await local.retryPendingPost(previous, choice);
      if (!post) return { kind: "unavailable" } as const;
      return { kind: "sending", post, completion: send(post) } as const;
    },
  };
}
