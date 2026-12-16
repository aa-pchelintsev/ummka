import { ResponseError } from "../../vendor/mattermost/index.js";
import {
  directoryErrorCause,
  releaseErrorBody,
} from "../mattermost/account-directory-error.ts";
import type { ReadStateCheck } from "../mattermost/native-rest.ts";
import { waitForActiveRead } from "../mattermost/read-reconciliation.ts";
import { temporaryHistoryFailure } from "./workspace-data.ts";

export function retryDelay(error: unknown, delay: number) {
  const after =
    error instanceof ResponseError && error.response.headers.get("Retry-After");
  if (!after) return delay;
  const milliseconds = /^\d+$/.test(after)
    ? Number(after) * 1000
    : Date.parse(after) - Date.now();
  return Number.isFinite(milliseconds)
    ? Math.min(2_147_483_647, Math.max(delay, milliseconds))
    : delay;
}

// A temporary REST failure leaves the socket free to acknowledge and receive
// other notices. A newer check of the same scope replaces the delayed one.
export function createReadStateChecks(
  owner: AbortSignal,
  afterPending: (
    read: () => Promise<void>,
    channelIds?: readonly string[],
  ) => Promise<void>,
  report: (error: unknown) => void,
  onTeamDenied?: () => void,
): ReadStateCheck {
  type Work = {
    read: Parameters<ReadStateCheck>[1];
    onDenied: Parameters<ReadStateCheck>[3];
  };
  type Pending = {
    controller: AbortController;
    afterWrites: boolean;
    trailing?: Work;
  };
  const pending = new Map<string, Pending>();
  const schedule: ReadStateCheck = async (
    key,
    read,
    delivery,
    onDenied,
    completion,
  ) => {
    owner.throwIfAborted();
    delivery.throwIfAborted();
    const previous = pending.get(key);
    if (completion === "postActivity" && previous?.afterWrites) {
      previous.trailing = { read, onDenied };
      return;
    }
    previous?.controller.abort();
    const attempt = new AbortController();
    const entry: Pending = {
      controller: attempt,
      afterWrites:
        completion === "afterChannelWrites" || completion === "postActivity",
    };
    pending.set(key, entry);
    const waitForRetries = completion === "throughRetries";
    const active = AbortSignal.any(
      waitForRetries
        ? [owner, attempt.signal, delivery]
        : [owner, attempt.signal],
    );
    function finish() {
      if (pending.get(key) === entry) pending.delete(key);
    }
    async function check(signal: AbortSignal, delay: number) {
      try {
        signal.throwIfAborted();
        const published = await waitForActiveRead(signal, read(signal));
        signal.throwIfAborted();
        return published === false ? delay : null;
      } catch (failure) {
        const error = directoryErrorCause(failure);
        if (attempt.signal.aborted) {
          if (error instanceof ResponseError) releaseErrorBody(error);
          return null;
        }
        signal.throwIfAborted();
        if (temporaryHistoryFailure(error)) {
          if (error instanceof ResponseError) releaseErrorBody(error);
          return retryDelay(error, delay);
        }
        if (
          error instanceof ResponseError &&
          [403, 404].includes(error.response.status)
        ) {
          releaseErrorBody(error);
          if (key.startsWith("team/")) onTeamDenied?.();
          onDenied?.(error, signal);
          return null;
        }
        throw failure;
      }
    }
    async function retry(firstDelay: number) {
      let next: number | null = firstDelay;
      let delay = 1000;
      try {
        while (next !== null && !active.aborted) {
          const pause = next;
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await waitForActiveRead(
              active,
              new Promise<void>((resolve) => {
                timer = setTimeout(resolve, pause);
              }),
            );
          } finally {
            clearTimeout(timer);
          }
          if (pause > 0) delay = Math.min(30_000, delay * 2);
          await afterPending(
            async () => {
              if (entry.trailing) {
                read = entry.trailing.read;
                onDenied = entry.trailing.onDenied;
                entry.trailing = undefined;
              }
              next = await check(active, delay);
            },
            key.startsWith("channel/")
              ? [key.slice("channel/".length)]
              : undefined,
          );
          // A post during the request needs a later count. A failed request
          // already has a retry, including any server-specified delay.
          if (next === null && entry.trailing) next = 0;
        }
      } catch (error) {
        if (!active.aborted) throw error;
      } finally {
        finish();
      }
    }
    // The account owns this addressed check once the socket delivers it.
    // Its write barrier must never hold the receipt for the next notice.
    if (entry.afterWrites) {
      void retry(0).catch(report);
      return;
    }
    let next: number | null;
    try {
      next = await check(AbortSignal.any([active, delivery]), 1000);
    } catch (error) {
      finish();
      throw error;
    }
    if (next === null) return finish();
    const retries = retry(next);
    if (waitForRetries) await retries;
    else void retries.catch(report);
  };
  return schedule;
}

// Membership verification belongs to the account, even after the team that
// received the denial closes. Socket receipt delivery can continue meanwhile.
export function createAccountRosterCheck(
  owner: AbortSignal,
  read: (signal: AbortSignal) => Promise<boolean>,
  report: (error: unknown) => void,
) {
  const schedule = createReadStateChecks(owner, (task) => task(), report);
  return () => {
    if (!owner.aborted) {
      void schedule("teamDirectory", read, owner).catch((error) => {
        if (!owner.aborted) report(error);
      });
    }
  };
}
