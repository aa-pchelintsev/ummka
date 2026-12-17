import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { PendingPost } from "../mattermost/account-delivery.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import {
  conversationRows,
  type OutgoingPlacement,
  type OutgoingRow,
} from "./conversation-rows.ts";
import { OutgoingRowActions } from "./OutgoingRowActions.tsx";
import { outgoingCopy, outgoingDescription } from "./outgoing-copy.ts";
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
  // A null alias keeps the original server key when history arrived first.
  publishedKeys: ReadonlyMap<string, string | null>;
  records: OutgoingRow[];
  more: boolean;
  pages: number;
  failed: boolean;
};
const emptySlice: Slice = {
  publishedKeys: new Map(),
  records: [],
  more: false,
  pages: 0,
  failed: false,
};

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
        visible.publishedKeys,
      ),
    [history, visible, channelId, rootId, userId, placement],
  );
  const currentHistory = useEffectEvent(() => history);
  const usesServerKey = useEffectEvent((id: string) =>
    messages.some((row) => row.id === id && !row.outgoing && !row.localId),
  );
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
          const records = result.records.map((post) => ({
            ...post,
            state: connection.getOutgoingPostState(post),
          }));
          const published = currentHistory();
          setSlice((previous) => {
            // Retiring a receipt must not remount the published article, lose
            // focus, or reset the disclosure of a long message.
            const publishedKeys = new Map<string, string | null>();
            const visibleIds = new Set(published.map((post) => post.id));
            for (const post of published)
              if (post.pendingPostId)
                publishedKeys.set(post.id, post.pendingPostId);
            for (const post of previous.records)
              if (post.confirmedPostId && visibleIds.has(post.confirmedPostId))
                publishedKeys.set(post.confirmedPostId, post.pendingId);
            for (const [id, key] of previous.publishedKeys)
              if (
                visibleIds.has(id) &&
                (key === null || !publishedKeys.has(id))
              )
                publishedKeys.set(id, key);
            return { ...result, records, publishedKeys };
          });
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
        const id = accepted.active.postId;
        const keepServerKey = usesServerKey(id);
        setSlice((previous) => ({
          ...previous,
          publishedKeys: keepServerKey
            ? new Map(previous.publishedKeys).set(id, null)
            : previous.publishedKeys,
          records: previous.records.map((row) =>
            row.pendingId === accepted.pendingId &&
            row.attempt <= accepted.attempt &&
            !row.confirmedPostId
              ? {
                  ...row,
                  attempt: accepted.attempt,
                  state: {
                    kind: "sending",
                    actions: {},
                    attempt: accepted.active,
                  },
                }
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
    messages,
    afterGap,
    ownName: copy.you,
    renderOutgoing(post: OutgoingRow) {
      const { state } = post;
      if (state.kind === "sending" || state.kind === "delivered") return null;
      const description = outgoingDescription(state, locale);
      return (
        <>
          {description && (
            <p className="timeline-delivery">
              <strong>{description.title}</strong>
              {description.detail && <> {description.detail}</>}
            </p>
          )}
          <OutgoingRowActions
            key={JSON.stringify([
              post.attempt,
              state.actions.retry !== undefined,
            ])}
            post={post}
            state={state}
            locale={locale}
            dismiss={connection.dismissPendingPost}
            resend={connection.resendPost}
            refresh={() => retry.current?.()}
            accepted={accepted}
            sessionIssue={sessionIssue}
          />
        </>
      );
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
