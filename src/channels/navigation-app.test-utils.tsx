import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { App } from "../App.tsx";
import { publishFollowedThreads } from "../mattermost/account-followed-threads.ts";
import { createChannelHistoryChanges } from "../mattermost/channel-history-changes.ts";
import { createChannelMembershipChanges } from "../mattermost/channel-membership-changes.ts";
import { getDeviceLaunchContext } from "../mattermost/device-launch.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { openAccountRestConnection } from "../mattermost/native-rest.ts";
import { pictureFormats } from "../mattermost/picture-formats.ts";
import { createSavedPostState } from "../mattermost/saved-post-state.ts";
import type {
  SidebarSelection,
  SidebarSelectionDestination,
} from "../mattermost/team-sidebar.ts";
import { projectTeamSidebar } from "../mattermost/team-sidebar.ts";
import {
  sidebarPreferences,
  workspaceServerPolicy,
} from "../mattermost/workspace-preferences.ts";
import { emptyNavigationDrafts } from "./navigation-drafts.test-utils.ts";
import { threadHistoryFixture } from "./thread-history.test-utils.ts";
import { mockedProfileRefresh } from "./workspace-dom.test-utils.ts";

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;
const id = (key: string) => key.repeat(26);
export const user = id("u"),
  winter = id("t"),
  summer = id("s"),
  design = id("d"),
  other = id("k"),
  firstFile = id("a"),
  secondFile = id("b");
export const home = id("h");
export const bookmark = id("c");
export const root: LocalPost = {
  id: id("r"),
  channelId: design,
  rootId: null,
  userId: user,
  message: "Published root",
  messageSource: null,
  type: "",
  createAt: 123,
  updateAt: 123,
  editAt: 0,
  isPinned: false,
  hashtags: "",
};
export const reply: LocalPost = {
  ...root,
  id: id("p"),
  rootId: root.id,
  createAt: 345,
  updateAt: 345,
  message: "Exact remote reply",
};
const file = (fileId: string, name: string, postId: string | null) => ({
  id: fileId,
  name,
  channelId: design,
  postId,
});
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
export function fixture({
  collapsed = true,
  cross = false,
  direct = false,
  group = false,
  archivedHome = false,
  fileSearch = true,
  homeKind = "O",
  homeHeader = "",
  homePurpose = "",
  homeName = "Home",
  initialTeam = winter,
  preferences = sidebarPreferences(user, []),
  readFormatting,
  readMemberCount,
  launch,
}: {
  collapsed?: boolean;
  cross?: boolean;
  direct?: boolean;
  group?: boolean;
  archivedHome?: boolean;
  fileSearch?: boolean;
  homeKind?: "O" | "P" | "D" | "G";
  homeHeader?: string;
  readMemberCount?: Account["readChannelMemberCount"];
  homePurpose?: string;
  homeName?: string;
  initialTeam?: string | null;
  preferences?: ReturnType<typeof sidebarPreferences>;
  readFormatting?: Account["readSavedComposerPreferences"];
  launch?: typeof getDeviceLaunchContext;
} = {}) {
  const serverUrl = "https://example.test";
  const teams = [
    {
      id: winter,
      name: "winter",
      displayName: "Winter",
      preferenceRank: null,
      roles: "writer",
    },
    {
      id: summer,
      name: "summer",
      displayName: "Summer",
      preferenceRank: null,
      roles: "writer",
    },
  ];
  let selectedTeam = initialTeam;
  const selected = new Map<string, SidebarSelection>([
    [winter, { kind: "channel", channelId: home, version: "0".repeat(32) }],
    [summer, { kind: "channel", channelId: other, version: "1".repeat(32) }],
  ]);
  function saveSelection(
    team: string,
    destination: SidebarSelectionDestination,
  ) {
    const prior = selected.get(team);
    const previous: SidebarSelectionDestination =
      prior?.kind === "channel"
        ? { kind: "channel", channelId: prior.channelId }
        : { kind: prior?.kind ?? "initial" };
    const version = crypto.randomUUID().replaceAll("-", "");
    selected.set(team, { ...destination, version });
    return { previous, version };
  }
  const targetTeam = cross ? summer : winter;
  const rows = (team: string) => [
    ...(team === winter
      ? [
          [home, "Home"],
          [other, "Third channel"],
        ]
      : [[other, "Other"]]),
    ...(team === targetTeam ? [[design, "Design"]] : []),
  ];
  const readSidebar = async (team: string) => {
    const selection = selected.get(team) ?? {
      kind: "initial" as const,
      version: "0".repeat(32),
    };
    const selectedChannel =
      selection.kind === "channel" ? selection.channelId : null;
    return {
      selectedChannel,
      selection,
      data: projectTeamSidebar({
        teamId: team,
        channels: rows(team).map(([id, name]) => ({
          channel: {
            id,
            name:
              id === home
                ? homeName
                : group && id === design
                  ? "b".repeat(40)
                  : direct && id === design
                    ? [user, "z".repeat(26)].join("__")
                    : name,
            displayName: direct && id === design ? "" : name,
            header: id === home ? homeHeader : "",
            purpose: id === home ? homePurpose : "",
            type:
              id === home
                ? homeKind
                : group && id === design
                  ? "G"
                  : direct && id === design
                    ? "D"
                    : "O",
            deleteAt: archivedHome && id === home ? 1 : 0,
          },
          membership: { userId: user, channelId: id, roles: "writer" },
        })),
        categories: [
          {
            id: "channels",
            type: "channels",
            displayName: "Channels",
            sorting: "manual",
            collapsed: false,
            muted: false,
            channelIds: rows(team)
              .map(([id]) => id)
              .filter((id) => !direct || id !== design),
          },
        ],
      }),
    };
  };
  const targetInfo = {
    postId: root.id,
    channel: {
      id: design,
      kind: "O" as const,
      displayName: "Design",
      joined: true,
    },
    team: {
      id: targetTeam,
      kind: "O" as const,
      displayName: cross ? "Summer" : "Winter",
      joined: true,
    },
  };
  const drafts = new Map([
    [home, "Original unfinished draft"],
    [design, "Target draft"],
    [root.id, "Unfinished reply"],
  ]);
  const changes = createChannelHistoryChanges();
  const savedPosts = createSavedPostState();
  const workspacePreferenceListeners = new Set<() => void>();
  function publishWorkspacePreferences() {
    for (const listener of workspacePreferenceListeners) listener();
  }
  const writeSavedPost = vi
    .fn<Account["setPostSaved"]>()
    .mockResolvedValue(undefined);
  const readPreferences = vi
    .fn<Account["readSavedPostPreferences"]>()
    .mockResolvedValue({ ids: new Set([root.id, reply.id]), upperBound: 2 });
  const profileRefresh = mockedProfileRefresh();
  const readThreadPage = vi.fn().mockResolvedValue({
    kind: "page",
    root: { ...root, messageSource: undefined, rootId: "", deleteAt: 0 },
    replies: [{ ...reply, messageSource: undefined, deleteAt: 0 }],
    next: null,
  });
  const account = {
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    getSavedPostPresentation: savedPosts.getPresentation,
    getSavedPostState: savedPosts.get,
    getSavedPostUpperBound: savedPosts.getUpperBound,
    isSavedPostPending: savedPosts.isPending,
    subscribeToSavedPostState: savedPosts.subscribe,
    subscribeToChannelHistory: changes.subscribe,
    refreshLivePostReactions: vi.fn<Account["refreshLivePostReactions"]>(),
    notifyChannelHistoryChanged: changes.notify,
    rid: 9,
    close: vi.fn().mockResolvedValue(undefined),
    signOutOnDevice: vi.fn().mockResolvedValue("removed"),
    readJoinedTeams: vi.fn<Account["readJoinedTeams"]>(async () => ({
      teams,
      selectedTeam,
    })),
    refreshCommandCatalog: vi.fn().mockResolvedValue(true),
    readStoredCommandCatalog: vi
      .fn<Account["readStoredCommandCatalog"]>()
      .mockResolvedValue(null),
    readCommandSuggestions: vi
      .fn<Account["readCommandSuggestions"]>()
      .mockResolvedValue([]),
    refreshJoinedTeams: vi.fn(async () => {
      publishWorkspacePreferences();
      return true;
    }),
    readSavedComposerPreferences: vi.fn<
      Account["readSavedComposerPreferences"]
    >(
      readFormatting ??
        (async () => ({
          formattingBarHidden: { post: null, comment: null, edit: null },
        })),
    ),
    refreshComposerPreferences: vi.fn<Account["refreshComposerPreferences"]>(),
    updateFormattingBarPreference:
      vi.fn<Account["updateFormattingBarPreference"]>(),
    subscribeToWorkspacePreferences: vi.fn((listener: () => void) => {
      workspacePreferenceListeners.add(listener);
      return () => {
        workspacePreferenceListeners.delete(listener);
      };
    }),
    readFollowedThreadTotals: vi
      .fn<Account["readFollowedThreadTotals"]>()
      .mockResolvedValue({
        total: 0,
        totalUnreadThreads: 0,
        totalUnreadMentions: 0,
        totalUnreadUrgentMentions: 0,
      }),
    publishFollowedThreads,
    readFollowedThreads: vi
      .fn<Account["readFollowedThreads"]>()
      .mockResolvedValue({ items: [], nextBefore: null }),
    threadWriteRevision: () => 0,
    readFollowedThreadState: vi
      .fn<Account["readFollowedThreadState"]>()
      .mockRejectedValue(
        new ResponseError(new Response(null, { status: 404 })),
      ),
    markFollowedThreadRead: vi.fn<Account["markFollowedThreadRead"]>(),
    setThreadFollowing: vi.fn<Account["setThreadFollowing"]>(),
    selectJoinedTeam: vi.fn(async (next: string) => {
      selectedTeam = next;
      return true;
    }),
    readTeamSidebar: vi.fn<Account["readTeamSidebar"]>(readSidebar),
    readChannelDirectoryPage: vi.fn<Account["readChannelDirectoryPage"]>(),
    searchChannelDirectory: vi.fn<Account["searchChannelDirectory"]>(),
    readGuestInviteChannelPolicies: vi
      .fn<Account["readGuestInviteChannelPolicies"]>()
      .mockImplementation(async (teamId) => {
        const sidebar = await readSidebar(teamId);
        return new Map(sidebar?.data.channels.map(({ id }) => [id, false]));
      }),
    readGuestInvitePublicChannelEligibility: vi
      .fn<Account["readGuestInvitePublicChannelEligibility"]>()
      .mockResolvedValue(true),
    searchGuestInviteChannels: vi
      .fn<Account["searchGuestInviteChannels"]>()
      .mockResolvedValue([]),
    createCustomCategory: vi.fn<Account["createCustomCategory"]>(),
    removeCustomCategory: vi.fn<Account["removeCustomCategory"]>(),
    moveSidebarChannels: vi
      .fn<Account["moveSidebarChannels"]>()
      .mockResolvedValue(undefined),
    readConversationRecipients: vi.fn<Account["readConversationRecipients"]>(),
    openRecipientConversation: vi.fn<Account["openRecipientConversation"]>(),
    readChannelMemberCount: vi.fn<Account["readChannelMemberCount"]>(
      readMemberCount ?? (async () => 7),
    ),
    readChannelMemberDirectory: vi
      .fn<Account["readChannelMemberDirectory"]>()
      .mockResolvedValue({ members: [], nextPage: null }),
    reopenKnownConversation: vi.fn().mockResolvedValue("alreadyShown"),
    readChannelNotifications: vi
      .fn<Account["readChannelNotifications"]>()
      .mockResolvedValue({ account: {}, channel: {} }),
    updateChannelNotifications: vi.fn<Account["updateChannelNotifications"]>(),
    readManagedChannelCategories: vi.fn<
      Account["readManagedChannelCategories"]
    >(async (teamId) => ({
      kind: "unavailable" as const,
      teamId,
    })),
    recordChannelVisit: vi.fn().mockResolvedValue(null),
    refreshTeamSidebar: vi.fn().mockResolvedValue(true),
    refreshReadSidebars: vi.fn().mockResolvedValue(undefined),
    changeTeamChannelArchive: vi.fn<Account["changeTeamChannelArchive"]>(),
    selectSidebarChannel: vi.fn(
      async (
        team: string,
        channelId: string,
      ): ReturnType<Account["selectSidebarChannel"]> =>
        saveSelection(team, { kind: "channel", channelId }),
    ),
    replaceSidebarSelection: vi.fn(
      async (
        team: string,
        expected: string,
        destination: SidebarSelectionDestination,
      ) => {
        if (selected.get(team)?.version !== expected) return false;
        saveSelection(team, destination);
        return true;
      },
    ),
    readWorkspaceSettings: vi.fn().mockResolvedValue({
      server: workspaceServerPolicy(
        {
          MinimumHashtagLength: "3",
          CollapsedThreads: collapsed ? "always_on" : "disabled",
          EnableCrossTeamSearch: "true",
          EnableFileSearch: fileSearch ? "true" : "false",
          EnableFileAttachments: "true",
        },
        {},
      ),
      preferences,
    }),
    readCachedAccountDisplayLanguage: vi.fn().mockResolvedValue(null),
    refreshAccountDisplayLanguage: vi.fn().mockResolvedValue("en"),
    refreshWorkspaceServerPolicy: vi
      .fn<Account["refreshWorkspaceServerPolicy"]>()
      .mockResolvedValue(true),
    readSavedTeamRoles: vi.fn().mockResolvedValue({
      systemRoles: "",
      definitions: [
        {
          name: "writer",
          permissions: ["create_post", "read_channel_content"],
        },
      ],
    }),
    refreshTeamRoles: vi.fn(),
    ...emptyNavigationDrafts(),
    lifetime: new AbortController().signal,
    readSavedProfiles: vi
      .fn()
      .mockResolvedValue({ profiles: {}, usernames: {} }),
    refreshSavedProfiles: profileRefresh.read,
    saveDraft: vi.fn<Account["saveDraft"]>(async (draft) => {
      drafts.set(draft.rootId ?? draft.channelId, draft.message);
      return {
        kind: "saved",
        draft: { message: draft.message, revision: "2" },
      };
    }),
    readDraft: vi.fn<Account["readDraft"]>(async (p) => ({
      revision: "1",
      message: drafts.get(p.rootId ?? p.channelId) ?? "",
    })),
    subscribeToPostActivity: vi.fn(() => () => {}),
    readPendingPosts: vi.fn().mockResolvedValue([]),
    readRecentTeamSearches: vi.fn().mockResolvedValue([]),
    rememberTeamSearch: vi.fn().mockResolvedValue(true),
    readSearchTimezone: vi.fn().mockResolvedValue("UTC"),
    readSupportedTimezones: vi
      .fn()
      .mockResolvedValue([
        "Asia/Vladivostok",
        "Europe/Berlin",
        "Asia/Kathmandu",
      ]),
    readChannelBookmarks: vi
      .fn<Account["readChannelBookmarks"]>()
      .mockResolvedValue({ kind: "available", bookmarks: [] }),
    readChannelIdentity: vi
      .fn<Account["readChannelIdentity"]>()
      .mockRejectedValue(new TypeError("Unknown channel")),
    readReactionActivity: vi
      .fn<Account["readReactionActivity"]>()
      .mockResolvedValue({
        membership: "0",
        seenThrough: 50,
        compactTab: "mentions",
        hasNew: false,
      }),
    markReactionActivitySeen: vi
      .fn<Account["markReactionActivitySeen"]>()
      .mockResolvedValue({
        membership: "0",
        seenThrough: 100,
        compactTab: "mentions",
        hasNew: false,
      }),
    setCompactActivityTab: vi
      .fn<Account["setCompactActivityTab"]>()
      .mockImplementation(async (_team, tab) => ({
        compactTab: tab,
        membership: "0",
        seenThrough: 50,
        hasNew: false,
      })),
    readReceivedReactions: vi
      .fn<Account["readReceivedReactions"]>()
      .mockResolvedValue({ membership: "0", items: [], next: null }),
    refreshReceivedReactions: vi
      .fn<Account["refreshReceivedReactions"]>()
      .mockResolvedValue("updated"),
    subscribeToReactionActivity: vi.fn<Account["subscribeToReactionActivity"]>(
      () => vi.fn(),
    ),
    openRecentMentions: vi.fn<Account["openRecentMentions"]>(),
    readSavedPosts: vi.fn<Account["readSavedPosts"]>().mockResolvedValue({
      items: [
        {
          id: root.id,
          channelId: design,
          userId: user,
          message: "Saved **root** [preview](https://example.test/notes)",
          cards: [],
          createAt: 123,
          isPinned: true,
        },
        {
          id: reply.id,
          channelId: design,
          userId: user,
          message: "Saved\n\n- reply\n- preview",
          cards: [],
          createAt: 345,
          rootId: root.id,
        },
      ],
      firstInaccessiblePostTime: 0,
    }),
    readSavedPostsAtOffset: vi.fn<Account["readSavedPostsAtOffset"]>(),
    readPreferences,
    async readSavedPostPreferences(signal?: AbortSignal) {
      const ticket = savedPosts.beginRead();
      const result = await readPreferences(signal);
      if (!signal?.aborted) savedPosts.publish(ticket, result);
      return result;
    },
    readPinnedChannelPosts: vi
      .fn<Account["readPinnedChannelPosts"]>()
      .mockResolvedValue({
        items: [
          {
            id: root.id,
            channelId: home,
            userId: user,
            message: "Home ![pin](https://example.test/badge)",
            cards: [],
            isPinned: true,
          },
        ],
        firstInaccessiblePostTime: 0,
      }),
    writeSavedPost,
    async setPostSaved(...args: Parameters<Account["setPostSaved"]>) {
      await writeSavedPost(...args);
      if (!args[2]?.aborted) savedPosts.record(args[0], args[1]);
    },
    subscribeToSavedPostWrites: savedPosts.subscribeToWrites,
    setPostPinned: vi
      .fn<Account["setPostPinned"]>()
      .mockResolvedValue(undefined),
    readPostSearchPage: vi
      .fn<Account["readPostSearchPage"]>()
      .mockResolvedValue({
        items: [
          {
            id: root.id,
            channelId: design,
            message: "Search root snippet",
            cards: [],
          },
          {
            id: reply.id,
            channelId: design,
            message: "Search reply snippet",
            cards: [],
          },
        ],
        matches: null,
        isEnd: true,
        firstInaccessiblePostTime: 0,
      }),
    readFileSearchPage: vi.fn<Account["readFileSearchPage"]>(async (q) => ({
      items:
        q.page === 0
          ? [
              file(bookmark, "bookmark.pdf", null),
              file(firstFile, "first.pdf", root.id),
            ]
          : [file(secondFile, "second.pdf", root.id)],
      isEnd: q.page > 0,
      firstInaccessibleFileTime: 0,
    })),
    readChannelFile: vi.fn<Account["readChannelFile"]>(
      async (_channelId, id) => ({
        file: {
          id,
          name:
            id === bookmark
              ? "bookmark.pdf"
              : id === firstFile
                ? "first.pdf"
                : "second.pdf",
          size: 0,
        },
        postId: id === bookmark ? null : root.id,
      }),
    ),
    readFileAnchor: vi.fn<Account["readFileAnchor"]>(async (fileId) => ({
      fileId,
      postId: root.id,
      channelId: design,
    })),
    resolveConversationIdentifier:
      vi.fn<Account["resolveConversationIdentifier"]>(),
    readLinkTeamDestination: vi.fn<Account["readLinkTeamDestination"]>(),
    readConversationRecipient: vi.fn<Account["readConversationRecipient"]>(),
    readTeamDirectory: vi.fn<Account["readTeamDirectory"]>(),
    readGroupLinkDestination: vi.fn<Account["readGroupLinkDestination"]>(
      async (teamName) => ({
        kind: "group",
        team: {
          id: targetTeam,
          name: teamName,
          displayName: targetInfo.team.displayName,
        },
        channelId: design,
      }),
    ),
    readNamedChannelDestination:
      vi.fn<Account["readNamedChannelDestination"]>(),
    readOwnChannelJoinRequest: vi
      .fn<Account["readOwnChannelJoinRequest"]>()
      .mockResolvedValue(null),
    submitOwnChannelJoinRequest:
      vi.fn<Account["submitOwnChannelJoinRequest"]>(),
    withdrawOwnChannelJoinRequest:
      vi.fn<Account["withdrawOwnChannelJoinRequest"]>(),
    readPostDestination: vi.fn<Account["readPostDestination"]>(
      async (postId) => ({ ...targetInfo, postId }),
    ),
    readPostAnchor: vi.fn<Account["readPostAnchor"]>(async (postId) => ({
      postId,
      channelId: design,
      rootId: postId === reply.id ? root.id : null,
      post: postId === reply.id ? reply : root,
    })),
    needsChannelJoinCheck: vi
      .fn<Account["needsChannelJoinCheck"]>()
      .mockReturnValue(false),
    watchChannelLeave: createChannelMembershipChanges().watchLeave,
    changeOwnMembership: vi
      .fn<Account["changeOwnMembership"]>()
      .mockResolvedValue({ kind: "applied" }),
    readChannelWindow: vi.fn<Account["readChannelWindow"]>(async (q) => ({
      posts: q.kind === "around" ? [q.postId === root.id ? root : reply] : [],
      newer: { kind: "end" },
      older: { kind: "end" },
      firstInaccessiblePostTime: 0,
    })),
    refreshChannelHistory: vi.fn().mockResolvedValue({ kind: "applied" }),
    subscribeDesktopReads: () => () => {},
    readDesktopUnread: async () => ({ mentions: 0, unread: false }),
    subscribeToDepartures: changes.subscribeToDepartures,
    observeChannelEvents: vi.fn<Account["observeChannelEvents"]>(
      async () => {},
    ),
    applyChannelPostEvents: vi.fn<Account["applyChannelPostEvents"]>(),
    readSavedPost: vi.fn().mockResolvedValue(root),
    readThreadPage,
    completeThreadHistory: vi.fn(async () => {}),
    readThreadWindow: vi.fn(
      threadHistoryFixture(readThreadPage, changes.subscribe),
    ),
  };
  if (launch) vi.mocked(getDeviceLaunchContext).mockImplementation(launch);
  else
    vi.mocked(getDeviceLaunchContext).mockResolvedValue({
      status: "ready",
      serverUrl,
      userId: user,
      installations: [serverUrl],
    });
  vi.mocked(openAccountRestConnection).mockResolvedValue(
    account as unknown as Account,
  );
  const view = render(<App language="en" />);
  return {
    account,
    profileReads: profileRefresh.mock,
    targetInfo,
    view,
    publishWorkspacePreferences,
  };
}
export async function search(allTeams = false, terms = "window") {
  const trigger = await screen.findByRole("button", { name: "Search" });
  fireEvent.click(trigger);
  const form = within(await screen.findByRole("dialog"));
  if (allTeams) {
    const trigger = await form.findByRole("button", { name: /^Search in / });
    fireEvent.click(trigger);
    const list = await screen.findByRole("listbox", { name: "Search in" });
    fireEvent.click(within(list).getByRole("option", { name: "All teams" }));
  }
  fireEvent.change(form.getByRole("combobox"), {
    target: { value: terms },
  });
  fireEvent.click(form.getByRole("button", { name: "Search" }));
  return within(
    await screen.findByRole("complementary", { name: "Search results" }),
  );
}
