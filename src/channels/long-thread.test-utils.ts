import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, vi } from "vitest";
import "../empty-link-inbox.test-utils.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { outgoingRowState } from "../mattermost/outgoing-row-state.ts";
import {
  fixture,
  root as parent,
  reply,
  user,
} from "./navigation-app.test-utils.tsx";

vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async () => ({ unregister: vi.fn() })),
}));
vi.mock("../mattermost/device-launch.ts", () => ({
  getDeviceLaunchContext: vi.fn(),
}));
vi.mock("../mattermost/native-rest.ts", () => ({
  openAccountRestConnection: vi.fn(),
}));
const foreign = "f".repeat(26);

export const longThreadTitle =
  "a long thread confirms the last reply in the same visit after %s";
export const pagePaths = {
  remote: [
    "earlier server page",
    "layout before earlier server page",
    "layout before later server page",
    "stationary server page",
    "later server page",
    "queued server page",
  ] as const,
  reversal: [
    "reversed local read",
    "queued reversal",
    "left local margin",
    "reversed local miss",
    "visible local miss",
  ] as const,
  continuation: [
    "local retry",
    "queued retry",
    "queued continuation",
    "queued observer",
    "queued preparation",
  ] as const,
  visibility: ["one hidden reply", "all replies visible"] as const,
};
export const jumpPaths = [
  "jump",
  "lost jump",
  "lost jump with another reply",
  "typing",
  "stale end",
  "both stale",
  "mounted stale end",
  "deleted last reply",
  "two deletions",
  "restricted slice",
  "newer root",
  "empty destination",
  "restricted edge",
  "own last reply",
] as const;
export const scrollPaths = [
  "scroll",
  "failed older page",
  "repeat after error",
] as const;
type Path =
  | (typeof pagePaths)[keyof typeof pagePaths][number]
  | (typeof jumpPaths)[number]
  | (typeof scrollPaths)[number]
  | "offline gap"
  | "delayed opening";
type Account = ReturnType<typeof fixture>["account"];

function observeEdges(path: Path) {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const layoutFirst = path.startsWith("layout before");
  const layouts = new Map<Element, () => void>();
  if (layoutFirst)
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private callback: ResizeObserverCallback) {}
        observe(node: Element) {
          layouts.set(node, () =>
            this.callback([], this as unknown as ResizeObserver),
          );
        }
        unobserve(node: Element) {
          layouts.delete(node);
        }
        disconnect() {}
      },
    );
  const queuedGap = path === "queued server page";
  const queuedReversal = path === "queued reversal";
  const markers = new Map<Element, (visible?: boolean) => void>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        private callback: IntersectionObserverCallback,
        private options?: IntersectionObserverInit,
      ) {}
      observe(target: Element) {
        const side = target.getAttribute("data-thread-edge");
        if (side) {
          expect(this.options?.rootMargin ?? "0px").toBe("0px");
          vi.spyOn(target, "getBoundingClientRect").mockImplementation(() => {
            const pane = target.closest(".thread-feed");
            if (!pane) return new DOMRect();
            const y =
              side === "up"
                ? 0
                : pane.scrollHeight -
                  (queuedReversal ? 4000 : queuedGap ? 1800 : 0);
            return new DOMRect(0, y - pane.scrollTop, 400, 0);
          });
        }
        markers.set(target, (isIntersecting = true) =>
          this.callback(
            [{ target, isIntersecting } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          ),
        );
      }
      disconnect() {}
      unobserve() {}
    },
  );

  return { layouts, markers };
}

function queueReply(account: Account, last: LocalPost) {
  Object.assign(account, {
    getOutgoingPostState: (post: Parameters<typeof outgoingRowState>[0]) =>
      outgoingRowState(post, undefined, true),
  });
  account.readPendingPosts.mockImplementation(async ({ rootId }) =>
    rootId === parent.id
      ? [
          {
            pendingId: "queued-reply",
            channelId: parent.channelId,
            rootId,
            sequence: 1,
            createdAt: last.createAt + 100,
            previousLogin: false,
            attempt: 1,
            refusal: null,
            confirmedPostId: null,
            files: [],
            message: "Pending after the saved page",
          },
        ]
      : [],
  );
}

function followedThread(account: Account, path: Path) {
  const rows = Array.from({ length: 554 }, (_, i) => ({
    ...reply,
    id: (i + 1).toString(36).padStart(26, "0"),
    channelId: parent.channelId,
    rootId: parent.id,
    createAt: 200 + i,
    updateAt: 200 + i,
    userId: foreign,
    message: `Reply number ${i + 1}`,
    messageSource: null,
  }));
  const previousEnd = rows[553];
  const twoDeletions = path === "two deletions";
  const shortened = twoDeletions || path === "deleted last reply";
  if (twoDeletions) rows.pop();
  const membershipEnd = rows[rows.length - 1];
  if (shortened) rows.pop();
  const last = rows[rows.length - 1];
  if (path === "own last reply") last.userId = user;
  const cold = path === "delayed opening";
  const staleSummary = path === "mounted stale end" || path === "both stale";
  const item = {
    id: parent.id,
    post: parent,
    participantIds: [],
    unreadMentions: 0,
    isUrgent: false,
    following: true,
    replyCount: staleSummary ? 450 : 554,
    lastReplyAt:
      staleSummary || path === "newer root"
        ? rows[449].createAt
        : membershipEnd.createAt,
    lastViewedAt: rows[cold ? 552 : 368].createAt,
    unreadReplies: cold ? 1 : staleSummary ? 81 : 185,
  };
  account.readFollowedThreads.mockResolvedValue({
    items: [item],
    nextBefore: null,
  });
  account.readFollowedThreadState.mockResolvedValue({
    ...item,
    following: true,
  });
  const sentAt: number[] = [];
  account.markFollowedThreadRead.mockImplementation(
    async (_team, _id, at, signal, sent, check) => {
      const prior = signal && (await check?.(signal, false));
      if (prior) return prior;
      const through = (typeof at === "function" ? at() : at) ?? Date.now();
      sentAt.push(through);
      sent?.();
      if (path.startsWith("lost jump") && sentAt.length === 1) {
        if (path === "lost jump with another reply")
          account.readFollowedThreadState.mockResolvedValue({
            ...item,
            following: true,
            unreadReplies: item.unreadReplies + 1,
          });
        throw new TypeError("Lost receipt");
      }
      return { ...item, lastViewedAt: through, unreadReplies: 0 };
    },
  );

  return {
    rows,
    last,
    previousEnd,
    sentAt,
    shortened,
    twoDeletions,
    staleSummary,
  };
}

function threadHistory(account: Account, path: Path) {
  const {
    rows,
    last,
    previousEnd,
    sentAt,
    shortened,
    twoDeletions,
    staleSummary,
  } = followedThread(account, path);
  const restricted = path === "restricted slice";
  const offline = path === "offline gap";
  const cold = path === "delayed opening";
  const stale =
    staleSummary || shortened || path === "stale end" || path === "newer root";
  const withSummary = (replyCount: number, lastReplyAt: number) => ({
    ...parent,
    threadSummary: { replyCount, lastReplyAt, participantIds: [] },
  });
  const edge = ({ id, createAt }: LocalPost) => ({
    kind: "local" as const,
    cursor: { id, createAt },
  });
  let saved = !cold;
  let newest = false;
  let release!: () => void;
  const terminal = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queued = path.startsWith("queued");
  const visibleMiss = path === "visible local miss";
  const reversed = pagePaths.reversal.some((name) => name === path);
  const stationary = path === "stationary server page";
  const remoteUp = path.endsWith("earlier server page") || stationary;
  const remoteDown =
    path.endsWith("later server page") || path === "queued server page";
  let moved = false;
  let scrolling = false;

  if (queued) queueReply(account, last);
  const retrySaved = path === "local retry" || path === "queued retry";
  let savedFailures = retrySaved ? 2 : 0;
  account.readThreadWindow.mockImplementation(async ({ position, limit }) => {
    if (
      position.kind === "after" &&
      (reversed || path === "queued preparation")
    )
      await terminal;
    if (
      position.kind === "after" &&
      (visibleMiss || path === "reversed local miss")
    )
      return { kind: "missing" };
    if (position.kind === "after" && savedFailures > 0) {
      savedFailures--;
      throw Error("Local page failed");
    }
    if (!saved) return { kind: "missing" };
    if (restricted && !newest) {
      return {
        kind: "ready",
        root: parent,
        replies: [],
        up: { kind: "restricted" },
        down: { kind: "restricted" },
      };
    }
    if (position.kind === "latest" && path === "empty destination") {
      return {
        kind: "ready",
        root: parent,
        replies: [],
        up: { kind: "end" },
        down: { kind: "end" },
      };
    }
    if (
      (position.kind === "latest" && stale) ||
      (path === "mounted stale end" && position.kind === "after")
    ) {
      return {
        kind: "ready",
        root: staleSummary
          ? withSummary(450, rows[449].createAt)
          : path === "newer root"
            ? withSummary(554, last.createAt)
            : parent,
        replies: rows.slice(
          position.kind === "after"
            ? position.cursor.createAt - 199
            : 450 - limit,
          450,
        ),
        up: edge(rows[450 - limit]),
        down: { kind: "end" },
      };
    }
    if (path === "failed older page" && position.kind === "before")
      throw Error("Older page failed");
    if (offline && position.kind === "latest" && !position.includeOpen)
      return { kind: "missing" };
    const start =
      position.kind === "after"
        ? position.cursor.createAt - 199
        : position.kind === "latest" ||
            newest ||
            cold ||
            (position.kind === "around" && position.postId === last.id)
          ? rows.length - limit
          : moved
            ? remoteUp
              ? 249
              : 369
            : 309;
    const replies = rows.slice(start, start + limit);
    return {
      kind: "ready",
      root:
        twoDeletions && !newest
          ? withSummary(554, previousEnd.createAt)
          : shortened && newest
            ? withSummary(rows.length, last.createAt)
            : parent,
      replies,
      up: remoteUp ? { ...edge(replies[0]), kind: "remote" } : edge(replies[0]),
      down:
        replies.at(-1) === last && !offline
          ? { kind: "end" }
          : path === "restricted edge"
            ? { kind: "restricted" }
            : offline || remoteDown
              ? {
                  kind: "remote",
                  cursor: edge(replies[replies.length - 1]).cursor,
                }
              : edge(replies[replies.length - 1]),
    };
  });
  let failOnce = path === "repeat after error";
  account.readThreadPage.mockImplementation(
    async ({ direction, cursor, fromCreateAt }) => {
      const after = direction === "down";
      const from = cursor?.createAt ?? fromCreateAt ?? 0;
      if (scrolling && cursor) {
        await terminal;
        moved = true;
      }
      newest = !after && from === 0;
      const available = after
        ? rows.filter((r) => r.createAt > from)
        : rows.filter((r) => newest || r.createAt < from).reverse();
      const page =
        newest && path === "empty destination" ? [] : available.slice(0, 60);
      if (page.includes(last) && failOnce) {
        failOnce = false;
        throw Error("Verification failed");
      }
      if (page.includes(last)) await terminal;
      saved = true;
      return {
        kind: "page",
        root: {
          ...parent,
          rootId: "",
          messageSource: undefined,
          isFollowing: true,
          ...(shortened &&
            newest && {
              replyCount: rows.length,
              lastReplyAt: last.createAt,
            }),
        },
        replies: page.map((row) => ({ ...row, messageSource: undefined })),
        next:
          page.length && available.length > 60 ? edge(page[59]).cursor : null,
      };
    },
  );

  return {
    rows,
    last,
    sentAt,
    shortened,
    release,
    beginScrolling() {
      scrolling = true;
    },
  };
}

export async function openLongThread(path: Path) {
  const { markers, layouts } = observeEdges(path);
  const { account } = fixture();
  const history = threadHistory(account, path);
  const { last } = history;
  const cold = path === "delayed opening";
  const restricted = path === "restricted slice";
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Published root/ }),
  );
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const feed = await pane.findByRole("region", { name: "Replies" });
  vi.spyOn(feed, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 400, feed.clientHeight),
  );
  const marker = (side: "up" | "down") =>
    markers.get(feed.querySelector(`[data-thread-edge="${side}"]`) as Element);
  if (cold) {
    await pane.findByText(last.message);
    expect(marker("up")).toBeUndefined();
    expect(
      pane.queryByRole("separator", { name: "Unread replies" }),
    ).toBeNull();
  } else {
    if (!restricted)
      await pane.findByRole("separator", { name: "Unread replies" });
    await waitFor(() =>
      expect(
        account.readThreadWindow.mock.calls.some(
          ([q]) =>
            q.position.kind === "aroundCursor" ||
            (restricted && q.position.kind === "around"),
        ),
      ).toBe(true),
    );
    expect(pane.queryByText(last.message)).toBeNull();
  }
  return { ...history, path, account, pane, feed, marker, layouts };
}
