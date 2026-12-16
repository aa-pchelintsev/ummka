import type { Reaction } from "../../vendor/mattermost/index.js";
import { withAbortSignals } from "../device/abort-signal.ts";
import type { LocalChannelWindow, LocalPost } from "./local-history.ts";

export type PostReactionAddress = { channelId: string; postId: string };
export type ReactionSnapshot = {
  reactions: readonly Reaction[];
  observation: string;
};
export type ReactionPublication = PostReactionAddress & ReactionSnapshot;

export function retainNewestReaction(
  reactions: Map<string, ReactionPublication>,
  publication: ReactionPublication,
) {
  const prior = reactions.get(publication.postId);
  if (!prior || BigInt(publication.observation) > BigInt(prior.observation))
    reactions.set(publication.postId, publication);
}

export function applyReactionPublication(
  post: LocalPost,
  reaction: ReactionPublication,
  retainedObservation = 0n,
): LocalPost {
  if (post.id !== reaction.postId || post.channelId !== reaction.channelId)
    return post;
  const order = BigInt(reaction.observation);
  if (
    order <= retainedObservation ||
    order <= BigInt(post.reactionObservation ?? "0")
  )
    return post;
  return {
    ...post,
    reactions: reaction.reactions,
    reactionObservation: reaction.observation,
  };
}

export function applyChannelReactionPublication(
  page: LocalChannelWindow,
  reaction: ReactionPublication,
): LocalChannelWindow {
  const index = page.posts.findIndex(({ id }) => id === reaction.postId);
  if (index < 0) return page;
  const current = page.posts[index];
  const updated = applyReactionPublication(current, reaction);
  if (updated === current) return page;
  const posts = page.posts.slice();
  posts[index] = updated;
  return { ...page, posts };
}

type Job = {
  next?: {
    address: PostReactionAddress;
    scope: AbortSignal;
    exact: boolean;
    account: boolean;
    settled: ((
      published: boolean,
      error?: unknown,
      unavailable?: boolean,
    ) => void)[];
  };
};

// Merge adjacent WebSocket deliveries, including groups split by their receipt.
const mergeWindowMs = 40;

export function queueLiveReactionReads(
  read: (
    address: PostReactionAddress,
    signal: AbortSignal,
    exact: boolean,
    account: boolean,
  ) => Promise<unknown>,
  lifetime: AbortSignal,
  allowHiddenAccountReads = true,
) {
  const jobs = new Map<string, Job>();

  function start(key: string, job: Job) {
    window.setTimeout(() => {
      const next = job.next;
      job.next = undefined;
      let failure: unknown;
      void (async () => {
        if (
          !next ||
          lifetime.aborted ||
          next.scope.aborted ||
          (!next.exact &&
            ((document.visibilityState === "hidden" &&
              (!next.account || !allowHiddenAccountReads)) ||
              !navigator.onLine))
        )
          return;
        return withAbortSignals([lifetime, next.scope], (signal) =>
          read(next.address, signal, next.exact, next.account),
        );
      })()
        .catch((error: unknown) => {
          failure = error;
          // A failed confirmation leaves the durable marker for the next
          // event or ordinary signed history read.
        })
        .then((published) => {
          for (const resolve of next?.settled ?? [])
            failure === undefined
              ? resolve(
                  Boolean(published) && published !== "unavailable",
                  undefined,
                  published === "unavailable",
                )
              : resolve(false, failure);
          if (job.next && !lifetime.aborted) start(key, job);
          else {
            for (const resolve of job.next?.settled ?? []) resolve(false);
            jobs.delete(key);
          }
        });
    }, mergeWindowMs);
  }

  return (
    addresses: readonly PostReactionAddress[],
    scope: AbortSignal,
    exact = false,
    settled?: (published: boolean) => void,
    account?: {
      done: (covered: boolean) => void;
      failed: (error: unknown) => void;
    },
  ) => {
    if (scope.aborted || lifetime.aborted) {
      settled?.(false);
      account?.done(false);
      return;
    }
    for (const address of addresses) {
      const key = address.channelId + address.postId;
      const queued = jobs.get(key);
      const callbacks = queued?.next?.settled ?? [];
      if (settled) callbacks.push((ok) => settled(ok));
      if (account)
        callbacks.push((ok, error, unavailable) =>
          error !== undefined
            ? account.failed(error)
            : account.done(ok || !!unavailable),
        );
      const prior = queued?.next;
      // A conversation can leave while the account still needs this read.
      // Keep that consumer even if a later request upgrades the read to exact.
      const keepScope =
        prior &&
        !prior.scope.aborted &&
        !account &&
        (prior.account || (prior.exact && !exact));
      const next = {
        address,
        scope: keepScope ? prior.scope : scope,
        exact: exact || !!prior?.exact,
        account: !!account || !!(keepScope && prior.account),
        settled: callbacks,
      };
      if (queued) {
        queued.next = next;
      } else {
        const job = { next };
        jobs.set(key, job);
        start(key, job);
      }
    }
  };
}
