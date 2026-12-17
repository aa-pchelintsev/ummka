import { type Mock, vi } from "vitest";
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
  let late = entry !== "notification" && !entry.startsWith("fits");
  let retry = entry.endsWith("retry");
  const later = {
    ...incoming,
    id: "v".repeat(26),
    createAt: entry.startsWith("tie") ? incoming.createAt : 300,
    updateAt: 300,
    message: "Later reply",
  };
  const following =
    entry === "fits pair"
      ? [later, { ...later, id: "w".repeat(26), message: "Same time" }]
      : [later];
  let replies = [incoming];
  // The permalink saves the body. The two adjacent pages exclude their cursor.
  account.readThreadWindow
    .mockResolvedValueOnce({ kind: "missing" })
    .mockImplementation(async () => ({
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

export function notificationDestination(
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
