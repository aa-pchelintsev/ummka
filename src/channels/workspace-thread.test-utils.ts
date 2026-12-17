import { vi } from "vitest";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";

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
