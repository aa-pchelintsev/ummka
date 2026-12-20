import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { PendingPost } from "../mattermost/account-delivery.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import {
  conversationRows,
  type OutgoingMessage,
  type OutgoingPlacement,
  outgoingMessage,
  type TimelineMessage,
  withArticleIdentity,
} from "./conversation-rows.ts";
import { outgoingCopy } from "./outgoing-copy.ts";
import type { DraftSendContext } from "./use-draft-send.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { channelPageSize, workspaceFailure } from "./workspace-data.ts";

export type OutgoingAccount = Pick<
  WorkspaceConnection,
  | "rid"
  | "subscribeToPostActivity"
  | "readPendingPosts"
  | "retireDeliveredPosts"
  | "getOutgoingPostState"
  | "dismissPendingPost"
  | "resendPost"
>;
type Props = {
  connection: OutgoingAccount;
  channelId: string;
  rootId?: string;
  userId: string;
  history: readonly LocalPost[];
  placement: OutgoingPlacement;
  locale: EntryLanguage;
  enabled?: boolean;
  accepted?: DraftSendContext["acceptedReply"];
  sessionIssue: (issue: "session" | "unauthorized") => void;
};
type Slice = {
  records: OutgoingMessage[];
  more: boolean;
  pages: number;
  failed: boolean;
};
const emptySlice: Slice = {
  records: [],
  more: false,
  pages: 0,
  failed: false,
};

// Compare only on an outbox read. Native records are plain data, but
// the active attempt also owns an AbortSignal used by the sending clock.
function sameAttempt(previous: OutgoingMessage, next: OutgoingMessage) {
  if (previous.userId !== next.userId || previous.message !== next.message)
    return false;
  const { state: before, message: _before, ...oldRecord } = previous.outgoing;
  const { state: after, message: _after, ...newRecord } = next.outgoing;
  if (before.kind !== after.kind) return false;
  if (
    before.kind === "sending" &&
    after.kind === "sending" &&
    (before.attempt.finished !== after.attempt.finished ||
      before.attempt.startedAt !== after.attempt.startedAt ||
      before.attempt.postId !== after.attempt.postId)
  )
    return false;
  return (
    JSON.stringify(before.actions) === JSON.stringify(after.actions) &&
    JSON.stringify(oldRecord) === JSON.stringify(newRecord)
  );
}

function retainAttempts(previous: OutgoingMessage[], next: OutgoingMessage[]) {
  if (!previous.length || !next.length) return next;
  const byId = new Map(previous.map((row) => [row.id, row]));
  return next.map((row) => {
    const prior = byId.get(row.id);
    return prior && sameAttempt(prior, row) ? prior : row;
  });
}

async function readOutgoingPages(
  connection: OutgoingAccount,
  channelId: string,
  rootId: string | undefined,
  pages: number,
  signal: AbortSignal,
) {
  const records: PendingPost[] = [];
  let before: PendingPost["sequence"] | undefined;
  let more = false;
  for (let i = 0; i < pages; i++) {
    const rows = await connection.readPendingPosts({
      channelId,
      rootId,
      before,
      limit: channelPageSize + 1,
    });
    if (signal.aborted) return null;
    more = rows.length > channelPageSize;
    records.push(...rows.slice(0, channelPageSize));
    if (!more) break;
    before = rows[channelPageSize - 1].sequence;
  }
  return { records, more, pages, failed: false };
}

// A server article can inherit the outgoing key once. A later stored
// pairing may change which post suppresses the outgoing row, but must
// never transfer a mounted article to a different server ID.
function useArticleKeys(
  rows: TimelineMessage[],
  afterGap: TimelineMessage[],
  userId: string,
  records: OutgoingMessage[],
) {
  type Article = { key: string; localId?: string };
  const [previous, remember] = useState(() => new Map<string, Article>());
  const { keys, result } = useMemo(() => {
    const keys = new Map<string, Article>();
    const pending = new Set(records.map((post) => post.id));
    // A replacement in the same commit must not reuse a departing
    // article: React can still have focus on one of its links.
    const reserved = new Set(
      Array.from(previous.values(), (article) => article.key),
    );
    const identify = (row: TimelineMessage) => {
      if (row.userId !== userId) return row;
      if (row.outgoing) {
        const alternate = "outgoing-" + row.id;
        if (!reserved.has(row.id) && !reserved.has(alternate)) return row;
        // Keep the alternate for the lifetime of this outgoing article,
        // including the render that removes a published retry.
        keys.set(alternate, { key: alternate });
        return withArticleIdentity(row, alternate);
      }
      const inherited =
        row.localId && !reserved.has(row.localId) ? row.localId : row.id;
      const prior = previous.get(row.id);
      const key = prior?.key ?? inherited;
      // A retry can keep the React key after SQLite pairs its pending ID
      // with another article. Only retain that article's own reading anchor.
      const localId =
        row.localId ??
        (prior?.localId && !pending.has(prior.localId)
          ? prior.localId
          : undefined);
      keys.set(row.id, { key, localId });
      return withArticleIdentity(row, key, localId);
    };
    return {
      keys,
      result: {
        messages: rows.map(identify),
        afterGap: afterGap.map(identify),
      },
    };
  }, [rows, afterGap, userId, previous, records]);
  if (
    keys.size !== previous.size ||
    [...keys].some(([id, article]) => {
      const prior = previous.get(id);
      return prior?.key !== article.key || prior.localId !== article.localId;
    })
  )
    remember(keys);
  return result;
}

/** The caller keys the conversation by account, channel and root. History is newest first. */
export function useConversationOutgoing({
  connection,
  channelId,
  rootId,
  userId,
  history,
  placement,
  locale,
  enabled = true,
  accepted,
  sessionIssue,
}: Props) {
  const [pages, setPages] = useState(1);
  const retry = useRef<(() => void) | null>(null);
  const [slice, setSlice] = useState(emptySlice);
  const copy = outgoingCopy[locale];
  const visible = enabled ? slice : emptySlice;
  const { messages, afterGap, matched } = useMemo(
    () =>
      conversationRows(
        history,
        visible.records,
        channelId,
        rootId ?? null,
        userId,
        placement,
      ),
    [history, visible.records, channelId, rootId, userId, placement],
  );
  const currentHistory = useEffectEvent(() => history);
  useEffect(() => {
    if (!enabled) {
      setSlice(emptySlice);
      return;
    }
    const controller = new AbortController();
    let reading = false;
    let requested = false;
    async function refresh() {
      requested = true;
      if (reading) return;
      reading = true;
      try {
        while (requested && !controller.signal.aborted) {
          requested = false;
          const result = await readOutgoingPages(
            connection,
            channelId,
            rootId,
            pages,
            controller.signal,
          );
          if (!result) return;
          if (requested) continue;
          // A receipt and its in-flight flag must describe the same read. A
          // render during the next SQLite read still owns this whole snapshot.
          const records = result.records.map((post) =>
            outgoingMessage(
              {
                ...post,
                state: connection.getOutgoingPostState(post),
              },
              userId,
            ),
          );
          const published = currentHistory();
          setSlice((previous) => ({
            ...result,
            records: retainAttempts(previous.records, records),
          }));
          if (published.length && records.length) {
            const { matched } = conversationRows(
              published,
              records,
              channelId,
              rootId ?? null,
              userId,
              "hidden",
            );
            if (
              matched.length &&
              (await connection.retireDeliveredPosts(matched)) > 0
            )
              requested = true;
          }
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        const issue = workspaceFailure(error, "storage");
        if (issue === "session" || issue === "unauthorized") {
          controller.abort();
          setSlice(emptySlice);
          sessionIssue(issue);
        } else {
          setSlice((current) => ({
            ...(issue === "forbidden" ? emptySlice : current),
            failed: true,
          }));
        }
      } finally {
        reading = false;
        if (requested && !controller.signal.aborted) void refresh();
      }
    }
    const changed = () => {
      void refresh();
    };
    const visible = () => {
      if (!document.hidden) changed();
    };
    const unsubscribe = connection.subscribeToPostActivity(
      { channelId, rootId },
      (accepted) => {
        if (!accepted) return changed();
        // A retry keeps the pending ID. Its signed response may beat both
        // the refreshed outgoing list and the SQLite receipt.
        setSlice((previous) => ({
          ...previous,
          records: previous.records.map((row) =>
            row.id === accepted.pendingId &&
            row.outgoing.attempt <= accepted.attempt &&
            !row.outgoing.confirmedPostId
              ? outgoingMessage(
                  {
                    ...row.outgoing,
                    attempt: accepted.attempt,
                    state: {
                      kind: "sending",
                      actions: {},
                      attempt: accepted.active,
                    },
                  },
                  userId,
                )
              : row,
          ),
        }));
      },
    );
    window.addEventListener("focus", changed);
    window.addEventListener("online", changed);
    window.addEventListener("offline", changed);
    document.addEventListener("visibilitychange", visible);
    retry.current = changed;
    changed();
    return () => {
      controller.abort();
      retry.current = null;
      unsubscribe();
      window.removeEventListener("focus", changed);
      window.removeEventListener("online", changed);
      window.removeEventListener("offline", changed);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [connection, channelId, rootId, userId, pages, sessionIssue, enabled]);

  const hasMatchedReceipt = useEffectEvent(() => matched.length > 0);
  useEffect(() => {
    if (history.length && hasMatchedReceipt()) retry.current?.();
  }, [history]);
  return {
    ...useArticleKeys(messages, afterGap, userId, visible.records),
    ownName: copy.you,
    recoveryActions: {
      dismiss: connection.dismissPendingPost,
      resend: connection.resendPost,
      refresh: () => retry.current?.(),
      accepted,
      sessionIssue,
    },
    localNotice: enabled && (
      <>
        {slice.failed && (
          <div className="workspace-notice" role="alert">
            {copy.readFailed}
            <button type="button" onClick={() => retry.current?.()}>
              {copy.retry}
            </button>
          </div>
        )}
        {placement !== "hidden" && slice.more && (
          <div className="timeline-boundary">
            <button
              type="button"
              disabled={slice.pages !== pages}
              onClick={() => setPages((n) => n + 1)}
            >
              {copy.earlier}
            </button>
          </div>
        )}
      </>
    ),
  };
}
