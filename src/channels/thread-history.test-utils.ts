import type { Mock } from "vitest";
import type { PendingPost } from "../mattermost/account-delivery.ts";
import { channelPostChange } from "../mattermost/channel-post-records.ts";
import { applyReactionPublication } from "../mattermost/live-post-reactions.ts";
import type {
  LocalPost,
  ThreadWindowEdge,
} from "../mattermost/local-history.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

export function deliveredReply(
  post: Pick<LocalPost, "id" | "rootId" | "channelId" | "message" | "createAt">,
  pendingId: string,
): PendingPost {
  return {
    pendingId,
    channelId: post.channelId,
    rootId: post.rootId,
    sequence: 1,
    createdAt: post.createAt,
    previousLogin: false,
    attempt: 1,
    refusal: null,
    confirmedPostId: post.id,
    files: [],
    message: post.message,
  };
}

export function holdDeliveredReply(
  account: {
    [K in "readThreadWindow" | "readThreadPage" | "readPendingPosts"]: Mock<
      WorkspaceConnection[K]
    >;
  },
  post: LocalPost,
  template: LocalPost,
  empty: boolean,
  held: Promise<void>,
  joinedOlderRead: boolean,
) {
  const prior = { ...template, channelId: post.channelId, rootId: post.id };
  const own = {
    ...prior,
    id: "n".repeat(26),
    createAt: prior.createAt + 1,
    message: "My delivered reply",
  };
  const saved = empty ? [] : [prior];
  const pending = deliveredReply(own, "local-stable-tail");
  let complete = false;
  account.readThreadWindow.mockImplementation(async () => ({
    kind: "ready",
    root: post,
    replies: complete ? [...saved, own] : saved,
    up: { kind: "end" },
    down: complete
      ? { kind: "end" }
      : {
          kind: "pendingTail",
          cursor: empty ? null : { id: prior.id, createAt: prior.createAt },
        },
  }));
  account.readPendingPosts.mockImplementation(async ({ rootId }) =>
    rootId === post.id ? [pending] : [],
  );
  let forward = 0;
  account.readThreadPage.mockImplementation(async ({ direction }) => {
    await held;
    if (direction === "down") forward++;
    complete = !joinedOlderRead || forward >= 2;
    return {
      kind: "page" as const,
      next: null,
      root: { ...post, rootId: "", messageSource: undefined },
      replies: complete ? [{ ...own, messageSource: undefined }] : [],
    };
  });
  return { prior, own, forward: () => forward };
}

type Cursor = Pick<LocalPost, "id" | "createAt">;
type Span = { lo: Cursor; hi: Cursor; ids: Set<string> };
const first = { id: "", createAt: 0 };
const last = { id: "", createAt: Number.MAX_SAFE_INTEGER };
const cmp = (a: Cursor, b: Cursor) =>
  a.createAt - b.createAt || (a.id < b.id ? -1 : Number(a.id > b.id));
function requiredReply(replies: Map<string, LocalPost>, id: string) {
  const post = replies.get(id);
  if (!post) throw Error(`Missing thread fixture post ${id}`);
  return post;
}
function edge(key: Cursor, up: boolean): ThreadWindowEdge {
  if (key === first || key === last) return { kind: "end" };
  if (key.id === "~")
    return { kind: "time", fromCreateAt: key.createAt + Number(up) };
  return { kind: "remote", cursor: { id: key.id, createAt: key.createAt } };
}

// Workspace tests mock the HTTP page and its native transaction together.
// Model committed rows independently of the React reader's lifetime.
export function threadHistoryFixture(
  read: Mock<WorkspaceConnection["readThreadPage"]>,
  subscribe: WorkspaceConnection["subscribeToChannelHistory"],
  deletedRoots?: ReadonlyMap<string, string>,
): WorkspaceConnection["readThreadWindow"] {
  const committed = new Map<
    string,
    {
      root: LocalPost;
      replies: Map<string, LocalPost>;
      spans: Span[];
    }
  >();
  const applied = new WeakSet<object>();
  const subscriptions = new Set<string>();
  const hidden = new Set<string>();
  const removed = new Set<string>();
  return async (query) => {
    if (!subscriptions.has(query.channelId)) {
      subscriptions.add(query.channelId);
      subscribe(
        query.channelId,
        (_signal, changes, _order, _stamp, reaction, access) => {
          for (const rule of access ?? [])
            if ("postId" in rule) hidden.add(rule.postId);
          for (const row of changes ?? []) {
            if (row.kind === "remove") {
              removed.add(row.id);
              hidden.add(row.id);
              continue;
            }
            const thread = committed.get(row.rootId ?? row.id);
            if (removed.has(row.id) || row.cachedProjection) continue;
            hidden.delete(row.id);
            if (!thread) continue;
            if (!row.rootId) {
              if (row.updateAt >= thread.root.updateAt)
                thread.root = { ...thread.root, ...row };
            } else {
              const previous = thread.replies.get(row.id);
              if (previous && row.updateAt >= previous.updateAt)
                thread.replies.set(row.id, { ...previous, ...row });
            }
          }
          if (reaction)
            for (const thread of committed.values()) {
              thread.root = applyReactionPublication(thread.root, reaction);
              const prior = thread.replies.get(reaction.postId);
              if (prior)
                thread.replies.set(
                  prior.id,
                  applyReactionPublication(prior, reaction),
                );
            }
        },
      );
    }
    for (const [index, result] of read.mock.settledResults.entries()) {
      if (
        result.type !== "fulfilled" ||
        result.value.kind !== "page" ||
        applied.has(read.mock.calls[index])
      )
        continue;
      const [request, signal] = read.mock.calls[index];
      if (signal?.aborted) continue;
      const page = result.value;
      applied.add(read.mock.calls[index]);
      const local = (post: typeof page.root) => {
        if (post.storedBody) return post.storedBody;
        if (!post.channelId) throw Error("Missing fixture channel");
        const change = channelPostChange(post.channelId, post.id, post, {
          collapsedThreads: query.collapsedThreads,
          cardObservation: post,
        });
        if (change.kind !== "save") throw Error("Invalid fixture row");
        return {
          ...change,
          ...(post.reactions && { reactions: post.reactions }),
          reactionObservation: post.reactionObservation,
          acknowledgements: post.acknowledgements,
        };
      };
      const root = local(page.root);
      const thread = committed.get(root.id) ?? {
        root,
        replies: new Map<string, LocalPost>(),
        spans: [] as Span[],
      };
      const save = (prior: LocalPost | undefined, row: LocalPost) => {
        if (!prior) return row;
        const body =
          prior.updateAt > row.updateAt ? prior : { ...prior, ...row };
        if (
          BigInt(prior.reactionObservation ?? "0") >
          BigInt(row.reactionObservation ?? "0")
        )
          return {
            ...body,
            reactions: prior.reactions,
            reactionObservation: prior.reactionObservation,
          };
        return body;
      };
      thread.root = save(thread.root, root);
      hidden.delete(root.id);
      for (const row of page.replies)
        thread.replies.set(
          row.id,
          save(thread.replies.get(row.id), local(row)),
        );
      const up = request.direction === "up";
      const anchor =
        request.cursor ??
        (request.fromCreateAt
          ? { id: "~", createAt: request.fromCreateAt - Number(up) }
          : undefined);
      const lo = up ? (page.next ?? first) : (anchor ?? first);
      const hi = up ? (anchor ?? last) : (page.next ?? last);
      const span: Span = {
        lo,
        hi,
        ids: new Set(page.replies.map((r) => r.id)),
      };
      const spans: Span[] = [];
      for (const prev of thread.spans) {
        if (cmp(prev.hi, lo) < 0 || cmp(prev.lo, hi) > 0) {
          spans.push(prev);
          continue;
        }
        const keys = [...prev.ids]
          .map((id) => requiredReply(thread.replies, id))
          .sort(cmp);
        const left = keys.filter((k) => cmp(k, lo) < 0);
        const right = keys.filter((k) => cmp(k, hi) > 0);
        if (
          !keys.some((k) => span.ids.has(k.id) || k.id === anchor?.id) &&
          cmp(prev.hi, lo) !== 0 &&
          cmp(prev.lo, hi) !== 0
        ) {
          if (left.length)
            spans.push({
              lo: prev.lo,
              hi: left[left.length - 1],
              ids: new Set(left.map((k) => k.id)),
            });
          if (right.length)
            spans.push({
              lo: right[0],
              hi: prev.hi,
              ids: new Set(right.map((k) => k.id)),
            });
          continue;
        }
        if (cmp(prev.lo, span.lo) < 0 && (!up || !page.next || left.length))
          span.lo = prev.lo;
        if (cmp(prev.hi, span.hi) > 0 && (up || !page.next || right.length))
          span.hi = prev.hi;
        for (const row of [...left, ...right]) span.ids.add(row.id);
        if (request.cursor && prev.ids.has(request.cursor.id))
          span.ids.add(request.cursor.id);
      }
      thread.spans = [...spans, span];
      committed.set(root.id, thread);
    }
    const current = committed.get(query.rootId);
    if (
      deletedRoots?.get(query.rootId) === query.channelId ||
      removed.has(query.rootId)
    )
      return { kind: "unavailable", reason: "deleted" };
    if (!current) return { kind: "missing" };
    if (hidden.has(query.rootId))
      return { kind: "unavailable", reason: "root" };
    const pos = query.position;
    const time =
      pos.kind === "unread"
        ? { id: "~", createAt: pos.lastViewedAt }
        : undefined;
    const id =
      pos.kind === "around"
        ? pos.postId
        : "cursor" in pos
          ? pos.cursor.id
          : undefined;
    if (id && hidden.has(id)) return { kind: "unavailable", reason: "reply" };
    const span = [...current.spans]
      .reverse()
      .find((s) =>
        time
          ? cmp(s.lo, time) <= 0 && cmp(s.hi, time) >= 0
          : id && id !== query.rootId
            ? s.ids.has(id)
            : s.hi === last,
      );
    if (!span) return { kind: "missing" };
    const all = [...span.ids]
      .filter((k) => !hidden.has(k))
      .map((k) => requiredReply(current.replies, k))
      .sort(cmp);
    const origin = time ?? (id ? current.replies.get(id) : undefined) ?? last;
    const left =
      pos.kind === "after" ? [] : all.filter((k) => cmp(k, origin) < 0);
    const right =
      pos.kind === "before"
        ? []
        : all.filter(
            (k) =>
              cmp(k, origin) > 0 ||
              (pos.kind === "around" && cmp(k, origin) === 0),
          );
    const n = Math.min(
      left.length,
      Math.max(Math.floor(query.limit / 2), query.limit - right.length),
    );
    const replies = [
      ...left.slice(left.length - n),
      ...right.slice(0, query.limit - n),
    ];
    const local = (row: Cursor): ThreadWindowEdge => ({
      kind: "local",
      cursor: { id: row.id, createAt: row.createAt },
    });
    return {
      kind: "ready",
      root: current.root,
      replies,
      up:
        left.length > n || pos.kind === "after"
          ? local(replies[0] ?? origin)
          : edge(span.lo, true),
      down:
        right.length > query.limit - n || pos.kind === "before"
          ? local(replies.at(-1) ?? origin)
          : edge(span.hi, false),
    };
  };
}
