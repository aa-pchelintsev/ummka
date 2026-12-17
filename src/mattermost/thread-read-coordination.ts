import { ResponseError } from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import type { accountFollowedThreads } from "./account-followed-threads.ts";
import { isMattermostId } from "./model-fields.ts";
import { waitForActiveRead } from "./read-reconciliation.ts";
import { canonicalServerUrl } from "./server-url.ts";
import type { ThreadPost } from "./thread-following.ts";

type Transport = Pick<
  ReturnType<typeof accountFollowedThreads>,
  | "markFollowedThreadRead"
  | "markThreadUnreadFromPost"
  | "readFollowedThreadState"
  | "threadWriteRevision"
>;
type Membership = Awaited<ReturnType<Transport["readFollowedThreadState"]>>;
type CheckBeforeRead = Parameters<Transport["markFollowedThreadRead"]>[5];
type Target = Parameters<Transport["readFollowedThreadState"]>[0];
type ReadState = Awaited<ReturnType<Transport["markFollowedThreadRead"]>>;
type AutoReadReview =
  | { kind: "unconfirmed"; mark?: ReadState }
  | { kind: "observed"; mark: ReadState };
export type ThreadReadReply = { id: string; createAt: number };
export type ThreadReadWindow = {
  rows: readonly ThreadReadReply[];
  through: number;
  readAt?: number;
  nextReplyAt?: number;
  previousViewedAt?: number;
  hasEarlier?: boolean;
  earlierUnread?: { before: number; count: number };
};
type Action = "auto" | "read" | "unread";
export type ThreadMarkPost = ThreadPost & { createAt: number };
type Unknown = Readonly<{
  action: Action;
  post?: ThreadMarkPost;
  previousViewedAt?: number;
  recovery?: {
    through?: number;
    readAt?: number;
    nextReplyAt?: number;
    checkAfter?: number;
    earlierUnread?: ThreadReadWindow["earlierUnread"];
  };
}>;
type Manual =
  | { kind: "read" }
  | {
      kind: "unread";
      lastPost: (signal: AbortSignal) => Promise<ThreadMarkPost | null>;
    };
type NotSent = {
  kind: "not-sent";
  reason:
    | "busy"
    | "cancelled"
    | "access"
    | "empty"
    | "failed"
    | "previous-unknown";
  error?: unknown;
  previous?: Unknown;
};
type Outcome =
  | { kind: "confirmed"; mark: ReadState }
  | { kind: "refused"; error: ResponseError }
  | { kind: "unknown"; attempt: Unknown; error: unknown }
  | NotSent;
type ManualTarget = {
  manual: (command: Manual, afterUnknown?: Unknown) => Promise<Outcome>;
  observe: (signal?: AbortSignal) => Promise<Membership | null>;
  getUncertainty: () => Unknown | undefined;
};
type Running = { action: Action; sent: boolean; cancel: () => void };
type Waiting = {
  cancel: (outcome: NotSent) => void;
  settle: (outcome: Outcome) => void;
};
type Root = {
  reviewListeners: Set<() => void>;
  visit?: { attached: boolean; detach: () => void };
  revision?: symbol;
  active?: Running;
  waiting?: Waiting;
  autoWrite?: Promise<Outcome>;
  unknown?: Unknown;
  checked?: Unknown;
  checkedRevision?: number;
  autoReview?: AutoReadReview;
};
const cancelled = Symbol("Thread read operation cancelled");

// Deleting the last unread reply can clear the count without moving the timestamp.
export function sameUnreadBoundary(
  attempt: Unknown,
  mark: Pick<ReadState, "unreadReplies" | "lastViewedAt">,
) {
  return (
    mark.unreadReplies > 0 && mark.lastViewedAt === attempt.previousViewedAt
  );
}

// A manual unread at createAt - 1 survives deletion of that reply. Only
// extend a lost partial receipt if the first signed reply beyond it still
// matches the sole unread reply and cannot explain the manual boundary.
function manualBoundary(attempt: Unknown, mark: ReadState) {
  if (!mark.unreadReplies) return false;
  return (
    mark.lastViewedAt !== attempt.recovery?.readAt ||
    mark.unreadReplies !== 1 ||
    mark.lastReplyAt === undefined ||
    mark.lastReplyAt !== attempt.recovery.nextReplyAt ||
    mark.lastReplyAt <= mark.lastViewedAt + 1
  );
}

function notSent(reason: NotSent["reason"], error?: unknown): NotSent {
  return {
    kind: "not-sent",
    reason,
    ...(error === undefined ? {} : { error }),
  };
}

function accessRefused(outcome: Outcome) {
  return outcome.kind === "refused" && outcome.error.response.status !== 400;
}

export async function missingThreadMembership(error: unknown) {
  if (!(error instanceof ResponseError) || error.response.status !== 404)
    return false;
  const body = await error.response
    .clone()
    .json()
    .catch(() => null);
  if (body?.id !== "app.user.get_thread_membership_for_user.not_found")
    return false;
  void releaseErrorBody(error);
  return true;
}

// The App retains unresolved writes across team and RID changes.
export function createThreadReadCoordination(deadlineMs = 15_000) {
  const roots = new Map<string, Root>();
  const connections = new Map<string, () => void>();
  return {
    bind(serverUrl: string, userId: string, connection: Transport) {
      const account = JSON.stringify([canonicalServerUrl(serverUrl), userId]);
      connections.get(account)?.();
      const lifetime = new AbortController();
      const actionListeners = new Map<string, Set<() => void>>();
      const keyFor = (rootId: string) => JSON.stringify([account, rootId]);
      function notifyActions(rootId: string) {
        for (const listener of actionListeners.get(rootId) ?? []) listener();
      }
      const visits = new Map<
        string,
        {
          channelId: string;
          commands: ManualTarget;
          beforeUnread?: () => void;
          accept: (
            action: Manual["kind"],
            mark: ReadState | null,
            postId?: string,
            checked?: boolean,
          ) => void;
          detach: () => void;
        }
      >();
      function close() {
        if (connections.get(account) === close) connections.delete(account);
        lifetime.abort();
        for (const visit of visits.values()) visit.detach();
      }
      connections.set(account, close);
      function checkTarget(target: Target) {
        const { teamId, channelId, rootId } = target;
        if (![teamId, channelId, rootId].every(isMattermostId))
          throw new TypeError("Invalid Mattermost thread read target.");
        lifetime.signal.throwIfAborted();
        const existing = visits.get(rootId);
        if (existing && existing.channelId !== channelId)
          throw new TypeError("Unexpected Mattermost thread channel.");
        return existing;
      }
      const binding = {
        close,
        actionState(rootId: string): "pending" | "check" | "ready" {
          const root = roots.get(keyFor(rootId));
          if (root?.waiting || (root?.active && root.active.action !== "auto"))
            return "pending";
          return root?.unknown && root.checked !== root.unknown
            ? "check"
            : "ready";
        },
        subscribeActions(rootId: string, listener: () => void) {
          const listeners = actionListeners.get(rootId) ?? new Set();
          actionListeners.set(rootId, listeners);
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
            if (!listeners.size) actionListeners.delete(rootId);
          };
        },
        visit(
          target: Target,
          onManual?: (
            mark: ReadState | null,
            postId?: string,
            checked?: boolean,
          ) => void,
          beforeUnread?: () => void,
        ) {
          checkTarget(target);
          const { teamId, channelId, rootId } = target;
          const key = keyFor(rootId);
          const root: Root = roots.get(key) ?? { reviewListeners: new Set() };
          roots.set(key, root);
          const previous = root.visit;
          const visit = { attached: true, detach };
          root.visit = visit;
          previous?.detach();
          root.waiting?.cancel(notSent("cancelled"));
          let manual = false;
          let entryConfirmed = false;
          const covered = new Set<string>();
          let revoked = false;
          let runningAuto: Running | undefined;

          function canFinish() {
            return !lifetime.signal.aborted && root.visit === visit && !revoked;
          }
          function available() {
            return visit.attached && canFinish();
          }
          function releaseRoot() {
            if (root.visit?.attached || root.active || root.waiting) return;
            root.visit = undefined;
            if (!root.unknown && roots.get(key) === root) roots.delete(key);
          }
          function detach() {
            visit.attached = false;
            if (visits.get(rootId)?.detach === detach) visits.delete(rootId);
            if (runningAuto && !runningAuto.sent) runningAuto.cancel();
            releaseRoot();
          }
          function blocked(): NotSent {
            return { ...notSent("previous-unknown"), previous: root.unknown };
          }
          function publishAutoReview(review?: AutoReadReview) {
            if (root.autoReview === review) return;
            root.autoReview = review;
            for (const listener of root.reviewListeners) listener();
          }
          function setUncertainty(unknown?: Unknown) {
            root.unknown = unknown;
            root.checked = undefined;
            notifyActions(rootId);
            publishAutoReview(
              unknown?.action === "auto" ? { kind: "unconfirmed" } : undefined,
            );
          }
          async function write(
            command:
              | {
                  kind: "auto";
                  reply?: ThreadReadReply;
                  prepareWindow?: () => ThreadReadWindow;
                  checkBeforeRead?: CheckBeforeRead;
                  retryOf?: Unknown;
                }
              | Manual,
            observer?: AbortSignal,
          ): Promise<Outcome> {
            const controller = new AbortController();
            const { signal } = controller;
            root.revision = Symbol();
            const operation: Running = {
              action: command.kind,
              sent: false,
              cancel: () => controller.abort(cancelled),
            };
            root.active = operation;
            if (command.kind !== "auto") notifyActions(rootId);
            if (command.kind === "auto") runningAuto = operation;
            let deadline: ReturnType<typeof setTimeout> | undefined;
            function startDeadline() {
              deadline = setTimeout(() => {
                const error = new Error("Thread read confirmation timed out");
                // After dispatch the account still orders the transport against later writes.
                if (operation.sent) rejectAbort(error);
                else controller.abort(error);
              }, deadlineMs);
            }
            const ownerClosed = operation.cancel;
            const stopObserving = () => {
              if (!operation.sent) operation.cancel();
            };
            lifetime.signal.addEventListener("abort", ownerClosed, {
              once: true,
            });
            observer?.addEventListener("abort", stopObserving, { once: true });
            const onSend = () => {
              // Native preparation is asynchronous. Recheck the live viewport
              // and membership before committing to the prepared timestamp.
              if (
                command.kind === "auto" &&
                command.retryOf &&
                (!available() ||
                  root.unknown !== command.retryOf ||
                  !dispatchedWindow ||
                  command.prepareWindow?.().readAt !== dispatchedWindow.readAt)
              )
                throw new DOMException(
                  "Thread recovery superseded",
                  "AbortError",
                );
              // Spend the single retry only when native preparation succeeded.
              if (command.kind === "auto" && command.retryOf?.recovery)
                command.retryOf.recovery.through = undefined;
              if (!operation.sent) startDeadline();
              operation.sent = true;
            };
            let rejectAbort: (reason: unknown) => void;
            const interrupted = new Promise<never>((_, reject) => {
              rejectAbort = reject;
            });
            const onAbort = () => rejectAbort(signal.reason);
            signal.addEventListener("abort", onAbort, { once: true });
            let markedPost: ThreadMarkPost | undefined;
            let dispatchedWindow: ThreadReadWindow | undefined;
            async function request() {
              if (command.kind === "unread") {
                startDeadline();
                const post = await command.lastPost(signal);
                clearTimeout(deadline);
                signal.throwIfAborted();
                if (post === null) return null;
                if ((post.rootId ?? post.id) !== rootId)
                  throw new TypeError(
                    "Expected a post from the requested thread.",
                  );
                markedPost = {
                  id: post.id,
                  rootId: post.rootId,
                  createAt: post.createAt,
                };
                visits.get(rootId)?.beforeUnread?.();
                return connection.markThreadUnreadFromPost(
                  teamId,
                  post,
                  signal,
                  onSend,
                );
              }
              return connection.markFollowedThreadRead(
                teamId,
                rootId,
                command.kind === "auto" &&
                  (command.reply || command.prepareWindow)
                  ? () => {
                      dispatchedWindow = command.prepareWindow?.();
                      if (dispatchedWindow?.readAt !== undefined)
                        return dispatchedWindow.readAt;
                      return command.reply
                        ? Math.max(
                            Date.now(),
                            command.reply.createAt + 1,
                            (dispatchedWindow?.through ?? 0) + 1,
                          )
                        : undefined;
                    }
                  : undefined,
                signal,
                onSend,
                ...(command.kind === "auto" && command.checkBeforeRead
                  ? ([command.checkBeforeRead] as const)
                  : []),
              );
            }
            let outcome: Outcome;
            try {
              const mark = await Promise.race([request(), interrupted]);
              signal.throwIfAborted();
              outcome = mark ? { kind: "confirmed", mark } : notSent("empty");
              if (mark && command.kind === "auto") {
                if (command.retryOf) {
                  if (!operation.sent && manualBoundary(command.retryOf, mark))
                    manual = true;
                  setUncertainty();
                }
                entryConfirmed = true;
                if (command.reply) covered.add(command.reply.id);
                for (const row of dispatchedWindow?.rows ?? [])
                  if (row.createAt <= mark.lastViewedAt) covered.add(row.id);
              }
              if (mark && command.kind !== "auto") {
                setUncertainty();
                if (!lifetime.signal.aborted && !revoked)
                  visits
                    .get(rootId)
                    ?.accept(command.kind, mark, markedPost?.id);
              }
            } catch (error) {
              const status =
                error instanceof ResponseError
                  ? error.response.status
                  : undefined;
              const access = status === 401 || status === 403;
              if (access) revoked = true;
              if (!operation.sent) {
                if (revoked) outcome = notSent("access", error);
                else if (signal.reason === cancelled)
                  outcome = notSent("cancelled");
                else outcome = notSent("failed", error);
                // POST can return 400 after changing following. Both routes can
                // return 404 while constructing the receipt after a write.
              } else if (
                error instanceof ResponseError &&
                (access || (status === 400 && command.kind !== "unread"))
              ) {
                outcome = { kind: "refused", error };
              } else {
                const attempt: Unknown = {
                  action: command.kind,
                  post: markedPost,
                  ...(command.kind === "auto" &&
                    dispatchedWindow && {
                      previousViewedAt: dispatchedWindow.previousViewedAt,
                      recovery: command.retryOf?.recovery ?? {
                        through: dispatchedWindow.through,
                        readAt: dispatchedWindow.readAt,
                        nextReplyAt: dispatchedWindow.nextReplyAt,
                        earlierUnread: dispatchedWindow.earlierUnread,
                      },
                    }),
                };
                setUncertainty(attempt);
                outcome = { kind: "unknown", attempt, error };
              }
            } finally {
              clearTimeout(deadline);
              signal.removeEventListener("abort", onAbort);
              observer?.removeEventListener("abort", stopObserving);
              lifetime.signal.removeEventListener("abort", ownerClosed);
              root.active = undefined;
              runningAuto = undefined;
              root.revision = Symbol();
            }
            root.waiting?.settle(outcome);
            if (command.kind !== "auto") notifyActions(rootId);
            releaseRoot();
            return outcome;
          }
          const commands = {
            detach,
            getUncertainty: () => root.unknown,
            coversReply: (id: string) => covered.has(id),
            preservesManualUnread: () => manual,
            isCurrent: () =>
              visit.attached &&
              root.visit === visit &&
              !lifetime.signal.aborted,
            getAutoReview: () => root.autoReview,
            subscribeAutoReview(listener: () => void) {
              root.reviewListeners.add(listener);
              return () => {
                root.reviewListeners.delete(listener);
              };
            },
            async observe(signal?: AbortSignal) {
              const revision = root.revision;
              const writes = connection.threadWriteRevision();
              const unknown = root.unknown;
              const active = signal
                ? AbortSignal.any([lifetime.signal, signal])
                : lifetime.signal;
              active.throwIfAborted();
              if (!available())
                throw new DOMException("Thread read visit ended", "AbortError");
              function assertCurrent() {
                active.throwIfAborted();
                if (!available() || root.revision !== revision)
                  throw new DOMException(
                    "Thread read observation superseded",
                    "AbortError",
                  );
              }
              let state: Membership | null;
              try {
                state = await connection.readFollowedThreadState(
                  target,
                  active,
                );
              } catch (error) {
                assertCurrent();
                const absent =
                  unknown &&
                  unknown.action !== "auto" &&
                  (await missingThreadMembership(error));
                assertCurrent();
                if (!absent) {
                  if (root.autoReview?.kind === "observed")
                    publishAutoReview({
                      kind: "unconfirmed",
                      mark: root.autoReview.mark,
                    });
                  throw error;
                }
                state = null;
              }
              assertCurrent();
              if (root.autoReview && state)
                publishAutoReview({ kind: "observed", mark: state });
              if (unknown && unknown === root.unknown) {
                root.checked = unknown;
                root.checkedRevision = writes;
                if (unknown.action !== "auto") {
                  const post = unknown.post;
                  const selected =
                    post &&
                    state &&
                    state.unreadReplies > 0 &&
                    state.lastViewedAt === post.createAt - 1
                      ? post.id
                      : undefined;
                  visits
                    .get(rootId)
                    ?.accept(unknown.action, state, selected, true);
                }
                notifyActions(rootId);
              }
              return state;
            },
            resolveAuto(attempt: Unknown, mark: ReadState) {
              if (
                !available() ||
                root.active ||
                root.waiting ||
                manual ||
                root.unknown !== attempt ||
                root.checked !== attempt ||
                attempt.action !== "auto"
              )
                return false;
              // A different unread boundary can be a manual mark on another device.
              if (sameUnreadBoundary(attempt, mark)) return false;
              manual = manualBoundary(attempt, mark);
              entryConfirmed = true;
              setUncertainty();
              return true;
            },
            async auto(
              observer: AbortSignal,
              reply?: ThreadReadReply,
              prepareWindow?: () => ThreadReadWindow,
              checkBeforeRead?: CheckBeforeRead,
              retryOf?: Unknown,
            ): Promise<Outcome> {
              // A newer reply may arrive while the previous receipt is in flight.
              // Only the still-mounted observer for the latest delivery may continue.
              if (reply && !observer.aborted) prepareWindow?.();
              while (root.autoWrite) {
                try {
                  await waitForActiveRead(observer, root.autoWrite);
                } catch (error) {
                  if (observer.aborted) return notSent("cancelled");
                  throw error;
                }
              }
              if (!available() || observer.aborted) return notSent("cancelled");
              if (
                root.unknown !== retryOf ||
                (retryOf &&
                  (root.checked !== retryOf ||
                    retryOf.action !== "auto" ||
                    !retryOf.recovery?.through))
              )
                return blocked();
              if (
                manual ||
                (!retryOf &&
                  (reply ? covered.has(reply.id) : entryConfirmed)) ||
                root.active
              )
                return notSent("busy");
              const pending = write(
                {
                  kind: "auto",
                  reply,
                  prepareWindow,
                  // A write can leave the queue while the GET is in flight.
                  checkBeforeRead:
                    retryOf && checkBeforeRead
                      ? (signal, queued) =>
                          checkBeforeRead(
                            signal,
                            queued ||
                              root.checkedRevision !==
                                connection.threadWriteRevision(),
                          )
                      : checkBeforeRead,
                  retryOf,
                },
                observer,
              );
              root.autoWrite = pending;
              try {
                return await pending;
              } finally {
                if (root.autoWrite === pending) root.autoWrite = undefined;
              }
            },
            manual(command: Manual, afterUnknown?: Unknown): Promise<Outcome> {
              if (!available()) return Promise.resolve(notSent("cancelled"));
              if (root.unknown !== afterUnknown)
                return Promise.resolve(blocked());
              if (
                root.waiting ||
                (root.active && root.active.action !== "auto")
              )
                return Promise.resolve(notSent("busy"));
              const checked = root.checked === afterUnknown;
              if (command.kind === "unread") manual = true;
              if (root.unknown) {
                // Consuming the permission to proceed does not settle the old write.
                setUncertainty({ action: root.unknown.action });
              }
              if (!root.active) return write(command);
              // This command can pass only the receipt it already checked.
              // A lost retry replaces it and requires another observation.
              const admitted = checked ? root.unknown : undefined;
              const pendingAuto = root.active;
              return new Promise((resolve) => {
                function cancel(outcome: NotSent) {
                  root.waiting = undefined;
                  lifetime.signal.removeEventListener("abort", ownerClosed);
                  resolve(outcome);
                  notifyActions(rootId);
                  releaseRoot();
                }
                function ownerClosed() {
                  cancel(notSent("cancelled"));
                }
                root.waiting = {
                  cancel,
                  settle(outcome) {
                    if (
                      accessRefused(outcome) ||
                      (outcome.kind === "not-sent" &&
                        outcome.reason === "access")
                    )
                      cancel(notSent("access"));
                    else if (root.unknown && root.unknown !== admitted)
                      cancel(blocked());
                    else if (!canFinish()) ownerClosed();
                    else {
                      root.waiting = undefined;
                      lifetime.signal.removeEventListener("abort", ownerClosed);
                      resolve(write(command));
                    }
                  },
                };
                lifetime.signal.addEventListener("abort", ownerClosed, {
                  once: true,
                });
                notifyActions(rootId);
                if (!pendingAuto.sent) pendingAuto.cancel();
              });
            },
            revoke() {
              if (!canFinish()) return;
              revoked = true;
              if (root.autoReview) publishAutoReview({ kind: "unconfirmed" });
              root.waiting?.cancel(notSent("access"));
              if (root.active && !root.active.sent) root.active.cancel();
            },
          };
          visits.set(rootId, {
            channelId,
            commands,
            beforeUnread,
            detach,
            accept(action, mark, postId, checked) {
              if (!available()) return;
              manual =
                !mark ||
                (action === "unread" && (!checked || mark.unreadReplies > 0));
              if (!manual) entryConfirmed = true;
              onManual?.(mark, postId, checked);
            },
          });
          return commands;
        },
      };
      return {
        ...binding,
        async withManualTarget<T>(
          target: Target,
          action: (commands: ManualTarget) => Promise<T>,
        ): Promise<T> {
          const existing = checkTarget(target);
          if (existing) return action(existing.commands);
          const commands = binding.visit(target);
          try {
            return await action(commands);
          } finally {
            commands.detach();
          }
        },
      };
    },
  };
}

export type ThreadReadCoordination = ReturnType<
  typeof createThreadReadCoordination
>;
export type AccountThreadReads = ReturnType<ThreadReadCoordination["bind"]>;
export type ThreadReadVisit = ReturnType<AccountThreadReads["visit"]>;
