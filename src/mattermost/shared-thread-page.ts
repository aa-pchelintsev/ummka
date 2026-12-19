import { historyPageSize } from "./channel-history-page.ts";
import { shareAccountRead } from "./shared-account-read.ts";
import type { ThreadPageRequest } from "./thread-page.ts";

// A foreground visit and the account synchronizer can request the same signed
// observation. Keep it alive until the last interested caller leaves.
export function shareThreadPage<T>(
  fetch: (query: ThreadPageRequest, signal: AbortSignal) => Promise<T>,
  lifetime: AbortSignal,
) {
  return shareAccountRead(fetch, lifetime, (query) =>
    JSON.stringify([
      query.channelId,
      query.rootId,
      query.collapsedThreads,
      query.direction,
      query.cursor?.id,
      query.cursor?.createAt,
      query.fromCreateAt,
      query.perPage ?? historyPageSize,
    ]),
  );
}
