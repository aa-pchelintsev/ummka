import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, type Mock, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { LocalPost } from "../mattermost/local-history.ts";
import type { OpenEventTarget } from "./use-account-post-observer.ts";

export const userId = "u".repeat(26);
export const team = {
  id: "t".repeat(26),
  name: "winter",
  displayName: "Winter",
  roles: "",
  preferenceRank: null,
};
export const general = "g".repeat(26);
export const design = "d".repeat(26);
export const foreign = "z".repeat(26);
export const root = {
  id: "r".repeat(26),
  channelId: general,
  userId,
  rootId: "",
  message: "Original question",
  createAt: 100,
  updateAt: 100,
  editAt: 0,
  deleteAt: 0,
  type: "",
  hashtags: "",
  isPinned: false,
};
export const reply = {
  ...root,
  id: "s".repeat(26),
  rootId: root.id,
  message: "Selected reply",
  createAt: 200,
  updateAt: 200,
};
export const page = {
  kind: "page" as const,
  root,
  replies: [reply],
  next: null,
};
export const secondRoot = {
  ...root,
  id: "x".repeat(26),
  message: "Another question",
};

export const liveReply = {
  kind: "created" as const,
  audience: { mentioned: false, following: false },
  notification: { image: false, otherFile: false },
  channelId: general,
  postId: "j".repeat(26),
  rootId: root.id,
};
export const liveRoot = { ...liveReply, rootId: null };

export function replyNotification(
  rid: number,
  incoming: typeof reply,
): Omit<NonNullable<TeamWorkspace["messages"]["position"]>, "sidebar"> {
  return {
    request: {
      kind: "focus",
      requestId: 1,
      rid,
      teamId: team.id,
      post: { ...incoming, messageSource: null },
    },
    membership: "",
    system: {
      deliveryId: "reply-notification",
      target: {
        kind: "permalink",
        team: null,
        postId: incoming.id,
        serverUrl: "https://example.test",
      },
      signal: new AbortController().signal,
      matchesUser: () => true,
      conversationScope: {},
      confirmedMembership: [],
      rememberMembership: vi.fn(),
      positioned: vi.fn(),
      shown: vi.fn(),
      showPendingActions: vi.fn(),
      dismiss: vi.fn(),
      stop: vi.fn(),
    },
  };
}

type Connection = TeamWorkspace["connection"];
export function notificationHistory(
  account: {
    [K in "readThreadPage" | "readThreadWindow"]: Mock<Connection[K]>;
  },
  post: LocalPost,
  incoming: typeof reply,
  entry: string,
  target: () => OpenEventTarget,
) {
  let late =
    entry !== "notification" &&
    entry !== "saved" &&
    !entry.startsWith("seen") &&
    entry !== "lost fits" &&
    !entry.startsWith("fits");
  let retry = entry.endsWith("retry");
  const later = {
    ...incoming,
    id: "v".repeat(26),
    createAt: entry.startsWith("tie")
      ? incoming.createAt
      : entry === "partial manual"
        ? 201
        : 300,
    updateAt: 300,
    message: "Later reply",
  };
  const following =
    entry === "fits pair"
      ? [later, { ...later, id: "w".repeat(26), message: "Same time" }]
      : entry === "partial deleted"
        ? [
            {
              ...later,
              id: "z".repeat(26),
              createAt: 201,
              message: "Marked unread",
            },
            later,
          ]
        : [later];
  let replies = [incoming];
  // The permalink saves the body. The two adjacent pages exclude their cursor.
  if (entry !== "saved" && !entry.startsWith("seen"))
    account.readThreadWindow.mockResolvedValueOnce({ kind: "missing" });
  account.readThreadWindow.mockImplementation(async () => ({
    kind: "ready" as const,
    root: post,
    replies: replies.map((row) => ({ ...row, messageSource: null })),
    up: { kind: "end" as const },
    down: { kind: "end" as const },
  }));
  const deliver = () => {
    late = true;
    const current = target();
    return current.apply(
      {
        kind: "posts",
        changes: following
          .map((row) => ({ ...liveReply, postId: row.id }))
          .reverse(),
      },
      current.signal,
    );
  };
  account.readThreadPage.mockImplementation(async ({ cursor }) => {
    const adjacent = cursor?.id === incoming.id;
    if (!adjacent && retry) {
      retry = false;
      throw new ResponseError(new Response(null, { status: 503 }));
    }
    if (!adjacent && entry.startsWith("live") && replies.length === 1) {
      void deliver();
      // Let delivery join this request. It cannot settle until this page is released.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    if (!adjacent && late) replies = [incoming, ...following];
    return {
      ...page,
      root: { ...root, isFollowing: true },
      replies: adjacent ? [] : replies,
    };
  });
  return deliver;
}

function notificationDestination(
  account: {
    [K in "readPostDestination" | "readPostAnchor"]: Mock<Connection[K]>;
  },
  post: LocalPost,
) {
  account.readPostDestination.mockResolvedValue({
    postId: post.id,
    channel: { id: general, displayName: "General", kind: "O", joined: true },
    team: {
      id: team.id,
      displayName: team.displayName,
      kind: "O",
      joined: true,
    },
  });
  account.readPostAnchor.mockResolvedValue({
    postId: post.id,
    channelId: general,
    rootId: null,
    post,
  });
}

export function inboxItem(post: LocalPost) {
  return {
    id: post.id,
    post,
    participantIds: [],
    replyCount: 2,
    lastReplyAt: 202,
    lastViewedAt: 200,
    unreadReplies: 1,
    unreadMentions: 0,
    isUrgent: false,
  };
}

export function localRoot(): LocalPost {
  return {
    ...root,
    rootId: null,
    messageSource: null,
    threadSummary: {
      replyCount: 1,
      lastReplyAt: reply.createAt,
      participantIds: null,
    },
  };
}

export async function visitReadThread() {
  const threads = () => screen.getByRole("button", { name: /^Threads/ });
  const row = () => screen.findByRole("button", { name: /Original question/ });
  const pane = async () =>
    within(await screen.findByRole("complementary", { name: "Thread" }));
  await screen.findByRole("button", { name: /^Threads/ });
  fireEvent.click(threads());
  fireEvent.click(await row());
  await (await pane()).findByText(root.message);
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  await waitFor(() =>
    expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull(),
  );

  return { threads, row, pane };
}

export type ThreadReadWrite = (
  team: string,
  root: string,
  through?: number,
  signal?: AbortSignal,
  sent?: () => void,
) => ReturnType<Connection["markFollowedThreadRead"]>;

export function notificationMembership(
  account: {
    [K in
      | "readFollowedThreads"
      | "readFollowedThreadState"
      | "readThreadPage"
      | "readPostAnchor"
      | "readPostDestination"]: Mock<Connection[K]>;
  } & { markFollowedThreadRead: Mock<ThreadReadWrite> },
  post: LocalPost,
  incoming: typeof reply,
  entry: string,
) {
  const state = { unreadReplies: 0 };
  const mark = () => ({
    id: post.id,
    lastReplyAt: incoming.createAt,
    lastViewedAt: state.unreadReplies
      ? incoming.createAt - 1
      : incoming.createAt,
    unreadReplies: state.unreadReplies,
    unreadMentions: 0,
  });
  account.readFollowedThreads.mockImplementation(async () => ({
    items: [{ ...inboxItem(post), ...mark() }],
    nextBefore: null,
  }));
  notificationDestination(account, post);
  account.readFollowedThreadState.mockImplementation(async () => ({
    ...mark(),
    following: true,
  }));
  account.readThreadPage.mockImplementation(async () => ({
    ...page,
    root: { ...root, isFollowing: true },
    replies: state.unreadReplies ? [incoming] : [],
  }));
  if (entry.startsWith("partial") || entry === "lost fits")
    account.markFollowedThreadRead.mockImplementationOnce(
      async (_team, _root, _at, _signal, sent) => {
        sent?.();
        if (entry.startsWith("partial"))
          account.readFollowedThreadState.mockResolvedValue({
            ...mark(),
            lastViewedAt: 200,
            lastReplyAt: entry === "partial manual" ? 201 : 300,
            unreadReplies: 1,
            following: true,
          });
        throw new TypeError("Lost receipt");
      },
    );
  return { state, mark };
}

export async function checkSeenArrival(
  entry: string,
  deliver: (() => Promise<void>) | undefined,
  feed: HTMLElement,
  write: Mock<ThreadReadWrite>,
) {
  expect(write).not.toHaveBeenCalled();
  await act(async () => deliver?.());
  await within(feed).findByText("Later reply");
  if (entry === "seen scroll") {
    expect(write).not.toHaveBeenCalled();
    feed.scrollTop = 800;
    fireEvent.scroll(feed);
  }
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(write.mock.calls[0][2]).toBe(300);
}

export function sizeNotificationFeed(feed: HTMLElement, entry: string) {
  Object.defineProperties(feed, {
    clientHeight: { value: 400 },
    scrollHeight: { value: entry.includes("fits") ? 400 : 1200 },
  });
}
