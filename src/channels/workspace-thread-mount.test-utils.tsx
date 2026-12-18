import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { type Reaction, ResponseError } from "../../vendor/mattermost/index.js";
import * as buildPlatform from "../build-platform";
import * as clipboardPolicy from "../device/clipboard-policy.ts";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import { emptyTeamSettingsVerifications } from "../entry/team-settings-verifications.ts";
import type { PendingPost } from "../mattermost/account-delivery.ts";
import { publishFollowedThreads } from "../mattermost/account-followed-threads.ts";
import { createChannelHistoryChanges } from "../mattermost/channel-history-changes.ts";
import { createChannelMembershipChanges } from "../mattermost/channel-membership-changes.ts";
import type { channelProfile } from "../mattermost/channel-profiles.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import type {
  ComposerDraft,
  DraftLocation,
} from "../mattermost/native-rest.ts";
import { outgoingRowState } from "../mattermost/outgoing-row-state.ts";
import { pictureFormats } from "../mattermost/picture-formats.ts";
import { reconcileTeamCatalog } from "../mattermost/reconcile-team-catalog.ts";
import { createSavedPostState } from "../mattermost/saved-post-state.ts";
import { projectTeamSidebar } from "../mattermost/team-sidebar.ts";
import { createThreadReadCoordination } from "../mattermost/thread-read-coordination.ts";
import {
  sidebarPreferences,
  workspaceServerPolicy,
} from "../mattermost/workspace-preferences.ts";
import { AppUpdates } from "../updates/AppUpdates";
import { ChannelsWorkspace } from "./ChannelsWorkspace.tsx";
import { createChannelBookmarkWrites } from "./channel-bookmark-writes.ts";
import { channelVisitsFor } from "./channel-visit.ts";
import { liveChannelAudience } from "./live-channel-audience.ts";
import { emptyNavigationDrafts } from "./navigation-drafts.test-utils.ts";
import * as privateSystem from "./PrivateSystemMessages.tsx";
import {
  createAccountRosterCheck,
  createReadStateChecks,
} from "./read-state-checks.ts";
import { createScheduledPostList } from "./scheduled-post-list.ts";
import { threadHistoryFixture } from "./thread-history.test-utils.ts";
import {
  ChannelEventTargetContext,
  type OpenEventTarget,
  useAccountPostObserver,
} from "./use-account-post-observer.ts";
import { createWorkingDraftList } from "./working-draft-list.ts";
import { mockedProfileRefresh } from "./workspace-dom.test-utils.ts";
import {
  design,
  foreign,
  general,
  inboxItem,
  page,
  reply,
  root,
  secondRoot,
  type ThreadReadWrite,
  team,
  userId,
} from "./workspace-thread.test-utils.ts";

export let androidBack: (() => void) | undefined;
vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async (pressed: () => void) => {
    androidBack = pressed;
    return {
      unregister: vi.fn(() => {
        if (androidBack === pressed) androidBack = undefined;
      }),
    };
  }),
}));

beforeEach(() => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(clipboardPolicy, "observeClipboardAllowed").mockImplementation(
    (report) => {
      report(true);
      return () => {};
    },
  );
  vi.spyOn(clipboardPolicy, "readClipboardAllowed").mockResolvedValue(true);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
export type Connection = TeamWorkspace["connection"];
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });
  return { promise, resolve, reject };
}

const teamVerifications = emptyTeamSettingsVerifications();

export type DraftFileOwner = Awaited<
  ReturnType<Connection["openDraftFileWorkspace"]>
>;

function ObservedWorkspace({
  workspace,
  responses,
}: {
  workspace: TeamWorkspace;
  responses?: ReturnType<typeof privateSystem.privateMessages>;
}) {
  const events = useAccountPostObserver(
    workspace.connection,
    workspace.sessionIssue,
    undefined,
    {
      preferredTeam: workspace.team.id,
      check: workspace.checkPersonalRead,
      report: vi.fn(),
    },
    responses,
  );
  return (
    <ChannelEventTargetContext.Provider value={events}>
      <ChannelsWorkspace
        teamVerifications={teamVerifications}
        workspace={workspace}
        language="en"
      />
    </ChannelEventTargetContext.Provider>
  );
}

export function mount(
  collapsed: boolean,
  online = true,
  options: {
    displayTimezone?: TeamWorkspace["displayTimezone"];
    queuedRecovery?: boolean;
    accountEvents?: boolean;
    updateReady?: boolean;
    archived?: boolean;
    unreadCategory?: boolean;
    separateUnreads?: boolean;
    direct?: "D" | "G";
    directProfile?: ReturnType<typeof channelProfile>;
    additionalProfiles?: ReturnType<typeof channelProfile>[];
    additionalPosts?: readonly LocalPost[];
    secondAuthor?: string;
    rootAuthor?: string;
    pending?: PendingPost;
    writable?: boolean;
    directDesign?: boolean;
    mutedDesign?: boolean;
    otherTeamDraft?: boolean;
    privateChannel?: boolean;
    leaveRule?: "town-square" | "guest" | "group";
    privateReplies?: ReturnType<typeof privateSystem.privateMessages>;
    type?: string;
    second?: boolean;
    presence?: Connection["presence"];
    presenceEnabled?: boolean;
    draftRead?: Promise<void>;
    savedReading?: boolean;
    contents?: Pick<LocalPost, "message" | "attachments" | "cards">;
    threadRootText?: string;
    viewer?: string;
    coordination?: ReturnType<typeof createThreadReadCoordination>;
    directoryPermissions?: string[];
    mentionGroups?: string[];
    reactionLimit?: string;
    reactions?: Reaction[];
    quickReactions?: boolean | null;
    emojiPickerEnabled?: boolean;
    editWindowSeconds?: string;
    serverVersion?: string;
    serverPolicy?: TeamWorkspace["policy"]["server"];
    restrictDirectMessage?: "team";
    eventSlot?: { current: OpenEventTarget | null };
    deletedRoots?: ReadonlyMap<string, string>;
    typing?: boolean;
    incomingTyping?: Connection["incomingTyping"];
    fileActions?: Partial<
      Pick<
        DraftFileOwner,
        "choose" | "read" | "startUpload" | "remove" | "openEdit"
      >
    >;
    workingDrafts?: Pick<
      DraftFileOwner,
      "readWorkingDrafts" | "readWorkingDraft" | "adoptWorkingServerDraft"
    >;
  } = {},
) {
  const data = projectTeamSidebar({
    teamId: team.id,
    channels: [
      [general, "General"],
      ...(options.otherTeamDraft ? [] : [[design, "Design"]]),
    ].map(([id, name]) => ({
      channel: {
        id,
        name:
          options.leaveRule === "town-square" && id === general
            ? "town-square"
            : options.directDesign && id === design
              ? [userId, foreign].sort().join("__")
              : options.direct && id === general
                ? [userId, "v".repeat(26)].join("__")
                : name,
        displayName: name,
        groupConstrained: options.leaveRule === "group",
        totalMsgCountRoot: options.unreadCategory ? 3 : undefined,
        type:
          options.directDesign && id === design
            ? "D"
            : id === general
              ? (options.direct ?? (options.privateChannel ? "P" : "O"))
              : "O",
        deleteAt: options.archived && id === general ? 300 : 0,
      },
      membership: {
        channelId: id,
        userId,
        roles: "writer",
        ...(id === design &&
          options.mutedDesign && { notifyProps: { markUnread: "mention" } }),
        msgCountRoot: options.unreadCategory ? 0 : undefined,
      },
    })),
    categories: [
      {
        id: "joined",
        type: "channels",
        displayName: "Channels",
        sorting: "manual",
        collapsed: Boolean(options.unreadCategory),
        muted: false,
        channelIds: options.unreadCategory
          ? [general, design, design]
          : [general, design],
      },
    ],
  });
  const rows: LocalPost[] = [
    {
      ...root,
      userId: options.rootAuthor ?? userId,
      type: options.type ?? root.type,
      ...options.contents,
      rootId: null,
      reactions: options.reactions?.filter((row) => row.postId === root.id),
      messageSource: null,
      ...(collapsed && {
        threadSummary: {
          replyCount: 1,
          lastReplyAt: reply.createAt,
          participantIds: [userId],
        },
      }),
    },
  ];
  if (!collapsed) rows.push({ ...reply, messageSource: null });
  if (options.second)
    rows.push({
      ...secondRoot,
      userId: options.secondAuthor ?? secondRoot.userId,
      rootId: null,
      messageSource: null,
    });
  rows.push(...(options.additionalPosts ?? []));
  const { message: replyMessage, attachments: replyFiles } =
    options.contents ?? {};
  const redactedFileCount = replyFiles?.redactedFileCount;
  const readThreadPage = vi
    .fn<Connection["readThreadPage"]>()
    .mockImplementation(async ({ rootId }) =>
      rootId === secondRoot.id
        ? { ...page, root: secondRoot, replies: [] }
        : {
            ...page,
            root: {
              ...root,
              message: options.threadRootText ?? root.message,
              type: options.type ?? root.type,
              reactions: options.reactions?.filter(
                (row) => row.postId === root.id,
              ),
            },
            replies: [
              {
                ...reply,
                reactions: options.reactions?.filter(
                  (row) => row.postId === reply.id,
                ),
                message: replyMessage ?? reply.message,
                fileIds: redactedFileCount ? [] : replyFiles?.fileIds,
                metadata: replyFiles && {
                  files: redactedFileCount ? [] : replyFiles.files,
                  redactedFileCount,
                },
              },
            ],
          },
    );
  const drafts = new Map<string, ComposerDraft>();
  const draftKey = ({ channelId, rootId }: DraftLocation) =>
    JSON.stringify([channelId, rootId]);
  let revision = 0;
  const changes = createChannelHistoryChanges();
  const saved = createSavedPostState();
  if (!options.savedReading)
    saved.publish(saved.beginRead(), { ids: new Set(), upperBound: 0 });
  const writeSavedPost = vi
    .fn<Connection["setPostSaved"]>()
    .mockResolvedValue(undefined);
  const lifetime = new AbortController();
  const storedProfiles = [
    ...(options.directProfile ? [options.directProfile] : []),
    ...(options.additionalProfiles ?? []),
  ];
  const profileRefresh = mockedProfileRefresh(storedProfiles);
  const writeThreadRead = vi.fn<ThreadReadWrite>();
  const connection = {
    prepareOpeningPosts: vi.fn<Connection["prepareOpeningPosts"]>(
      async (posts) => posts,
    ),
    readPermalinkPost: vi
      .fn<Connection["readPermalinkPost"]>()
      .mockResolvedValue(null),
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: buildPlatform.targetPlatform !== "linux",
    openCardImageView: vi.fn<Connection["openCardImageView"]>(),
    observeChannelEvents: vi
      .fn<Connection["observeChannelEvents"]>()
      .mockResolvedValue(undefined),
    ...emptyNavigationDrafts(),
    ...((options.workingDrafts || options.fileActions) && {
      openDraftFileWorkspace: vi.fn(async () => ({
        ...(await emptyNavigationDrafts().openDraftFileWorkspace()),
        ...options.workingDrafts,
        ...options.fileActions,
      })),
      subscribeToDraftChanges: vi.fn<Connection["subscribeToDraftChanges"]>(
        () => vi.fn(),
      ),
      refreshStoredSyncedDrafts: vi.fn(async () => true),
    }),
    presence: options.presence,
    subscribeToChannelHistory: changes.subscribe,
    subscribeToDepartures: changes.subscribeToDepartures,
    notifyChannelHistoryChanged: changes.notify,
    notifySourceChanged: changes.sourceChanged,
    roster: changes.roster,
    getSavedPostPresentation: saved.getPresentation,
    getSavedPostState: saved.get,
    isSavedPostPending: saved.isPending,
    subscribeToSavedPostState: saved.subscribe,
    setPostSaved: (id: string, on: boolean) =>
      saved.runWrite(id, on, async () => {
        await writeSavedPost(id, on);
        saved.record(id, on);
      }),
    readRecentTeamSearches: vi.fn(async () => []),
    rememberTeamSearch: vi.fn(async () => true),
    readSearchChannels: vi.fn<Connection["readSearchChannels"]>(),
    readSearchTimezone: vi.fn(async () => "UTC"),
    readPostSearchPage: vi.fn<Connection["readPostSearchPage"]>(async () => ({
      items: [
        {
          id: reply.id,
          channelId: general,
          userId,
          message: "Found in search",
          cards: [],
        },
      ],
      isEnd: true,
      firstInaccessiblePostTime: 0,
      matches: null,
    })),
    rid: 1,
    incomingTyping: options.incomingTyping,
    composerTyping: {
      enabled: () => options.typing === true,
      signal: vi
        .fn<Connection["composerTyping"]["signal"]>()
        .mockResolvedValue(),
    },
    recordChannelsRead: vi.fn<Connection["recordChannelsRead"]>(),
    markTeamThreadsRead: vi
      .fn<Connection["markTeamThreadsRead"]>()
      .mockResolvedValue(),
    readFollowedThreadTotals: vi
      .fn<Connection["readFollowedThreadTotals"]>()
      .mockResolvedValue({
        total: 2,
        totalUnreadThreads: 1,
        totalUnreadMentions: 0,
        totalUnreadUrgentMentions: 0,
      }),
    publishFollowedThreads,
    readFollowedThreads: vi
      .fn<Connection["readFollowedThreads"]>()
      .mockResolvedValue({ items: [], nextBefore: null }),
    readPostDestination: vi.fn<Connection["readPostDestination"]>(),
    readPostAnchor: vi.fn<Connection["readPostAnchor"]>(),
    editPublishedPostMessage: vi.fn<Connection["editPublishedPostMessage"]>(),
    deletePublishedPost: vi.fn<Connection["deletePublishedPost"]>(),
    readPostEditHistory: vi.fn<Connection["readPostEditHistory"]>(),
    readFollowedThreadState: vi
      .fn<Connection["readFollowedThreadState"]>()
      .mockRejectedValue(
        new ResponseError(new Response(null, { status: 404 })),
      ),
    markThreadUnreadFromPost: vi.fn<Connection["markThreadUnreadFromPost"]>(),
    threadWriteRevision: () => 0,
    async markFollowedThreadRead(
      ...[team, root, at, signal, sent, checkBeforeRead]: Parameters<
        Connection["markFollowedThreadRead"]
      >
    ) {
      if (checkBeforeRead && signal) {
        const mark = await checkBeforeRead(
          signal,
          Boolean(options.queuedRecovery && writeThreadRead.mock.calls.length),
        );
        if (mark) return mark;
      }
      return writeThreadRead(
        team,
        root,
        typeof at === "function" ? at() : at,
        signal,
        sent,
      );
    },
    readTeamSidebar: vi
      .fn()
      .mockResolvedValue({ selectedChannel: general, data }),
    readChannelNotifications: vi
      .fn<Connection["readChannelNotifications"]>()
      .mockResolvedValue({ account: {}, channel: {} }),
    readChannelMemberCount: vi
      .fn<Connection["readChannelMemberCount"]>()
      .mockResolvedValue(options.typing ? 2 : 7),
    readManagedChannelCategories: vi.fn(async (teamId: string) => ({
      kind: "unavailable" as const,
      teamId,
    })),
    recordChannelVisit: vi.fn().mockResolvedValue(null),
    checkChannelMember: vi.fn<Connection["checkChannelMember"]>(),
    recordChannelUnread: vi.fn<Connection["recordChannelUnread"]>(),
    refreshJoinedTeams: vi.fn().mockResolvedValue(true),
    refreshTeamSidebar: vi.fn(),
    refreshReadSidebars: vi
      .fn<Connection["refreshReadSidebars"]>()
      .mockResolvedValue(undefined),
    replaceSidebarSelection: vi.fn().mockResolvedValue(true),
    selectSidebarChannel: vi.fn().mockResolvedValue({
      version: "2".repeat(32),
      previous: { kind: "initial" },
    }),
    readSavedTeamRoles: vi.fn().mockResolvedValue({
      systemRoles:
        options.leaveRule === "guest"
          ? "system_guest"
          : options.directoryPermissions
            ? "writer"
            : "",
      definitions: [
        {
          name: "writer",
          permissions: [
            ...(options.writable === false ? [] : ["create_post"]),
            ...(options.directoryPermissions ?? []),
          ],
        },
      ],
    }),
    refreshTeamRoles: vi.fn(),
    readChannelDirectoryPage: vi
      .fn<Connection["readChannelDirectoryPage"]>()
      .mockResolvedValue({ items: [], hasMore: false }),
    searchChannelDirectory: vi
      .fn<Connection["searchChannelDirectory"]>()
      .mockResolvedValue([]),
    readGuestInviteChannelPolicies: vi
      .fn<Connection["readGuestInviteChannelPolicies"]>()
      .mockResolvedValue(new Map(data.channels.map(({ id }) => [id, false]))),
    readGuestInvitePublicChannelEligibility: vi
      .fn<Connection["readGuestInvitePublicChannelEligibility"]>()
      .mockResolvedValue(true),
    searchGuestInviteChannels: vi
      .fn<Connection["searchGuestInviteChannels"]>()
      .mockResolvedValue([]),
    needsChannelJoinCheck: () => false,
    watchChannelLeave: createChannelMembershipChanges().watchLeave,
    changeOwnMembership: vi.fn<Connection["changeOwnMembership"]>(),
    readOwnChannelMembership: vi.fn<Connection["readOwnChannelMembership"]>(),
    reconcileChannelMembership: vi
      .fn<Connection["reconcileChannelMembership"]>()
      .mockResolvedValue(true),
    closeKnownConversation: vi
      .fn<Connection["closeKnownConversation"]>()
      .mockResolvedValue("confirmed"),
    readKnownConversationVisibility:
      vi.fn<Connection["readKnownConversationVisibility"]>(),
    readTeamMemberDirectory: vi.fn<Connection["readTeamMemberDirectory"]>(),
    readTeamInviteLink: vi.fn<Connection["readTeamInviteLink"]>(),
    searchTeamMemberCandidates: vi
      .fn<Connection["searchTeamMemberCandidates"]>()
      .mockResolvedValue([]),
    inviteTeamEmails: vi.fn<Connection["inviteTeamEmails"]>(),
    inviteTeamGuests: vi.fn<Connection["inviteTeamGuests"]>(),
    lifetime: lifetime.signal,
    readSavedProfiles: vi.fn().mockResolvedValue({
      profiles: Object.fromEntries(
        storedProfiles.map((profile) => [profile.id, profile]),
      ),
      usernames: Object.fromEntries(
        storedProfiles.map((profile) => [profile.username, profile.id]),
      ),
    }),
    refreshSavedProfiles: profileRefresh.read,
    refreshVisiblePerson: vi.fn<Connection["refreshVisiblePerson"]>(),
    readOwnProfileEditability: vi.fn<Connection["readOwnProfileEditability"]>(),
    patchOwnProfileFields: vi.fn<Connection["patchOwnProfileFields"]>(),
    searchMentionGroups: vi.fn<Connection["searchMentionGroups"]>(async (q) =>
      (options.mentionGroups ?? [])
        .filter((name) => name.includes(q))
        .map((name) => ({
          id: "k".repeat(26),
          name,
          source: "custom",
          deleteAt: 0,
          allowReference: true,
          remoteId: null,
        })),
    ),
    readMentionGroupCounts: vi.fn<Connection["readMentionGroupCounts"]>(),
    openRecipientConversation: vi.fn<Connection["openRecipientConversation"]>(),
    readChannelWindow: vi.fn<Connection["readChannelWindow"]>(
      async ({ channelId }) => ({
        posts: channelId === general ? [...rows] : [],
        older: { kind: "end" },
        newer: { kind: "end" },
        firstInaccessiblePostTime: 0,
      }),
    ),
    refreshChannelHistory: vi.fn(),
    readPostFiles: vi.fn<Connection["readPostFiles"]>().mockResolvedValue([]),
    refreshComposerPreferences: vi
      .fn<Connection["refreshComposerPreferences"]>()
      .mockResolvedValue({
        formattingBarHidden: { post: null, comment: null, edit: null },
        emojiTone: "default",
      }),
    readSavedComposerPreferences: vi
      .fn<Connection["readSavedComposerPreferences"]>()
      .mockResolvedValue({
        formattingBarHidden: { post: null, comment: null, edit: null },
        emojiTone: "default",
      }),
    updateEmojiTonePreference: vi
      .fn<Connection["updateEmojiTonePreference"]>()
      .mockResolvedValue("confirmed"),
    readRecentEmoji: vi
      .fn<Connection["readRecentEmoji"]>()
      .mockResolvedValue([]),
    rememberRecentEmoji: vi
      .fn<Connection["rememberRecentEmoji"]>()
      .mockResolvedValue(),
    readCustomEmoji: vi
      .fn<Connection["readCustomEmoji"]>()
      .mockResolvedValue({ kind: "missing" }),
    readCustomEmojiPage: vi
      .fn<Connection["readCustomEmojiPage"]>()
      .mockResolvedValue({ kind: "ready", emoji: [] }),
    searchCustomEmoji: vi
      .fn<Connection["searchCustomEmoji"]>()
      .mockResolvedValue({ kind: "ready", emoji: [] }),
    readPublishedCustomEmojiId: vi
      .fn<Connection["readPublishedCustomEmojiId"]>()
      .mockResolvedValue(undefined),
    imageSources: {
      peek: () => undefined,
      acquire: vi.fn().mockRejectedValue(new Error("missing")),
    },
    readCustomEmojiImage: vi
      .fn<Connection["readCustomEmojiImage"]>()
      .mockResolvedValue({ kind: "missing" }),
    applyChannelPostEvents: vi.fn<Connection["applyChannelPostEvents"]>(),
    refreshLivePostReactions: vi.fn<Connection["refreshLivePostReactions"]>(),
    readPostReactions: vi
      .fn<Connection["readPostReactions"]>()
      .mockResolvedValue([]),
    addOwnReaction: vi.fn<Connection["addOwnReaction"]>(),
    removeOwnReaction: vi.fn<Connection["removeOwnReaction"]>(),
    refreshAcknowledgedPostReactions: vi
      .fn<Connection["refreshAcknowledgedPostReactions"]>()
      .mockImplementation((_, settled) => settled?.(true)),
    verifySelectedPostReactions:
      vi.fn<Connection["verifySelectedPostReactions"]>(),
    readThreadPage,
    completeThreadHistory: vi.fn(async () => {}),
    readThreadWindow: vi.fn(
      threadHistoryFixture(
        readThreadPage,
        changes.subscribe,
        options.deletedRoots,
      ),
    ),
    setThreadFollowing: vi
      .fn<Connection["setThreadFollowing"]>()
      .mockResolvedValue(),
    readSavedPost: vi
      .fn<Connection["readSavedPost"]>()
      .mockResolvedValue(rows[0]),
    readDraft: vi.fn<Connection["readDraft"]>(async (place) => {
      if (options.draftRead) await options.draftRead;
      return drafts.get(draftKey(place)) ?? { message: "", revision: null };
    }),
    saveDraft: vi.fn<Connection["saveDraft"]>(async (place) => {
      const key = draftKey(place);
      const existing = drafts.get(key) ?? { message: "", revision: null };
      if (place.expectedRevision !== existing.revision)
        return { kind: "conflict", draft: existing };
      const draft = { message: place.message, revision: String(++revision) };
      drafts.set(key, draft);
      return { kind: "saved", draft };
    }),
    readJoinedTeams: vi.fn(async () => ({
      teams: [team],
      selectedTeam: team.id,
    })),
    submitDraft: vi.fn(),
    readPendingPosts: vi.fn<Connection["readPendingPosts"]>(async (where) =>
      options.pending &&
      where.channelId === options.pending.channelId &&
      (where.rootId ?? null) === options.pending.rootId
        ? [options.pending]
        : [],
    ),
    retireDeliveredPosts: vi.fn().mockResolvedValue(0),
    getOutgoingPostState: (post: PendingPost) =>
      outgoingRowState(post, undefined, true),
    subscribeToPostActivity: vi.fn(() => () => {}),
  };
  const viewer = options.viewer ?? userId;
  function reactionPreferences(value?: boolean | null) {
    const preferences = sidebarPreferences(
      viewer,
      typeof value === "boolean"
        ? [
            {
              userId: viewer,
              category: "display_settings",
              name: "one_click_reactions_enabled",
              value: String(value),
            },
          ]
        : [],
    );
    return value === null
      ? { ...preferences, display: undefined }
      : preferences;
  }
  const coordination = options.coordination ?? createThreadReadCoordination();
  async function reconcileMountedCatalog(
    ...[id, channels, signal, publish, check, viewFor]: Parameters<
      Connection["refreshReadSidebars"]
    >
  ) {
    if (channels === null)
      await reconcileTeamCatalog(
        connection as unknown as Connection,
        id,
        signal,
        check,
        publish,
        viewFor,
      );
  }
  connection.refreshReadSidebars.mockImplementation(reconcileMountedCatalog);
  const workspace: TeamWorkspace = {
    displayTimezone: options.displayTimezone,
    commandCatalog: null,
    bookmarkWrites: createChannelBookmarkWrites(),
    messages: {
      requestId: 0,
      dialogOpen: false,
      open: vi.fn(),
      cancelPending: vi.fn(),
      clear: vi.fn(),
      position: null,
      savedReturn: null,
      browser: {
        source: null,
        position: null,
        handoff: null,
        releaseSearch: vi.fn(),
        accept: vi.fn(),
        cancelOpening: vi.fn(),
        cancelPending: vi.fn(),
        attempt: null,
        revocation: null,
        revoke: vi.fn(),
        dismissRevocation: vi.fn(),
        start: vi.fn(),
        back: vi.fn(),
        stop: vi.fn(),
        step: vi.fn(),
      },
      publishedReading: null,
      returnToSaved: vi.fn(),
      endSaved: vi.fn(),
      completeChannelChoice: vi.fn(),
      closeSavedSurface: vi.fn(),
      enqueue: (work) => work(),
    },
    connection: connection as unknown as Connection,
    threadReads: coordination.bind(
      "https://chat.example.test/team/chat",
      viewer,
      connection as unknown as Connection,
    ),
    serverUrl: "https://chat.example.test/team/chat",
    userId: viewer,
    team,
    online,
    directoryNotice: null,
    checkPersonalRead: createReadStateChecks(
      connection.lifetime,
      channelVisitsFor(connection as unknown as Connection).afterPending,
      vi.fn(),
      createAccountRosterCheck(
        connection.lifetime,
        (signal) =>
          (connection as unknown as Connection).refreshJoinedTeams(
            signal,
            "passive",
          ),
        vi.fn(),
      ),
    ),
    teamChoice: { teams: [], select: vi.fn(), refresh: vi.fn() },
    sessionIssue: vi.fn(),
    exit: { cleanup: null, run: vi.fn() },
    policy: {
      server: options.serverPolicy ?? {
        status: "ready",
        value: workspaceServerPolicy(
          {
            ...(options.workingDrafts && { AllowSyncedDrafts: "true" }),
            ...(options.fileActions && {
              EnableFileAttachments: "true",
              EnableMobileFileUpload: "true",
              MaxFileSize: "100",
            }),
            ...(options.mentionGroups && {
              EnableCustomGroups: "true",
              EnableConfirmNotificationsToChannel: "true",
              MaxNotificationsPerChannel: "5",
            }),
            EnableEmojiPicker: String(options.emojiPickerEnabled ?? true),
            EnableUserStatuses: String(
              options.presenceEnabled ?? Boolean(options.presence),
            ),
            ...(options.separateUnreads && {
              ExperimentalGroupUnreadChannels: "default_on",
            }),
            CollapsedThreads: collapsed ? "always_on" : "disabled",
            UniqueEmojiReactionLimitPerPost: options.reactionLimit ?? "8",
            PostEditTimeLimit: options.editWindowSeconds,
            Version: options.serverVersion,
            RestrictDirectMessage: options.restrictDirectMessage,
            TeammateNameDisplay: options.directProfile
              ? "full_name"
              : undefined,
          },
          {
            IsLicensed:
              options.editWindowSeconds || options.mentionGroups
                ? "true"
                : "false",
          },
        ),
      },
      user: reactionPreferences(options.quickReactions),
      userReadFailed: false,
      reloadUser: vi.fn(),
      disableCustomStatuses: vi.fn(),
      retry: vi.fn(),
    },
  };
  if (options.typing)
    liveChannelAudience(workspace.connection).socketChanged("fixture");
  const context = {
    catalog: { current: null },
    active: options.eventSlot ?? { current: null },
    retry: vi.fn(),
    scheduledPosts: createScheduledPostList(vi.fn()),
    workingDrafts: createWorkingDraftList(vi.fn()),
  };
  const renderWorkspace = (online: boolean, messages = workspace.messages) => {
    const content = options.accountEvents ? (
      <ObservedWorkspace
        workspace={{ ...workspace, online, messages }}
        responses={options.privateReplies}
      />
    ) : (
      <ChannelsWorkspace
        teamVerifications={teamVerifications}
        workspace={{ ...workspace, online, messages }}
        language="en"
      />
    );
    if (options.privateReplies)
      return (
        <privateSystem.PrivateMessages value={options.privateReplies}>
          {content}
        </privateSystem.PrivateMessages>
      );
    return !options.accountEvents &&
      (options.eventSlot || options.workingDrafts) ? (
      <ChannelEventTargetContext.Provider value={context}>
        {content}
      </ChannelEventTargetContext.Provider>
    ) : (
      content
    );
  };
  const view = render(renderWorkspace(online), {
    wrapper: options.updateReady
      ? ({ children }) => <AppUpdates language="en">{children}</AppUpdates>
      : undefined,
  });
  let reactionObservation = 1000;
  return {
    ...connection,
    markFollowedThreadRead: writeThreadRead,
    accountConnection: workspace.connection,
    sessionIssue: workspace.sessionIssue,
    messageNavigation: workspace.messages,
    visits: channelVisitsFor(workspace.connection),
    reconcileMountedCatalog,
    deliverAccountNotice(
      notice: Parameters<Parameters<Connection["observeChannelEvents"]>[0]>[0],
      signal = new AbortController().signal,
    ) {
      const [receive] = connection.observeChannelEvents.mock.calls[0];
      return receive(notice, signal);
    },
    refreshSavedProfiles: profileRefresh.mock,
    saved,
    writeSavedPost,
    unmount: view.unmount,
    retire: () => lifetime.abort(),
    confirmQuickReactions(value?: boolean) {
      view.rerender(
        <ChannelsWorkspace
          teamVerifications={teamVerifications}
          language="en"
          workspace={{
            ...workspace,
            policy: { ...workspace.policy, user: reactionPreferences(value) },
          }}
        />,
      );
    },
    deliverReaction(
      postId: string,
      reactions: Reaction[],
      observation: string,
      signedReadStartedAt = performance.now(),
      channelId = general,
    ) {
      changes.notifyReaction(
        new AbortController().signal,
        { channelId, postId, reactions, observation },
        signedReadStartedAt,
      );
    },
    commitRootSummary(
      replyCount: number,
      lastReplyAt: number,
      participantIds: string[],
    ) {
      const index = rows.findIndex((row) => row.id === root.id);
      const post = {
        ...rows[index],
        threadSummaryObservation: String(
          BigInt(rows[index].threadSummaryObservation ?? 0) + 1n,
        ),
        threadSummary: { replyCount, lastReplyAt, participantIds },
      };
      rows[index] = post;
      changes.notify(general, new AbortController().signal, [
        { ...post, kind: "save" },
      ]);
    },
    publishReaction(postId: string, reactions: Reaction[]) {
      const row = rows.find((row) => row.id === postId);
      if (row) rows[rows.indexOf(row)] = { ...row, reactions };
      changes.notifyReaction(
        new AbortController().signal,
        {
          channelId: general,
          postId,
          reactions,
          observation: String(++reactionObservation),
        },
        performance.now(),
      );
    },
    closeConnection: workspace.threadReads.close,
    replaceRid(rid: number) {
      const next = { ...connection, rid } as unknown as Connection;
      view.rerender(
        <ChannelsWorkspace
          teamVerifications={teamVerifications}
          workspace={{
            ...workspace,
            connection: next,
            threadReads: coordination.bind(workspace.serverUrl, viewer, next),
          }}
          language="en"
        />,
      );
    },
    setPosition(
      position: Omit<
        NonNullable<TeamWorkspace["messages"]["position"]>,
        "sidebar"
      >,
    ) {
      view.rerender(
        renderWorkspace(online, {
          ...workspace.messages,
          position: {
            ...position,
            sidebar: { selectedChannel: general, data },
          },
        }),
      );
    },
    disableThreads() {
      view.rerender(
        <ChannelsWorkspace
          teamVerifications={teamVerifications}
          language="en"
          workspace={{
            ...workspace,
            policy: {
              ...workspace.policy,
              server: {
                status: "ready",
                value: workspaceServerPolicy(
                  { CollapsedThreads: "disabled" },
                  {},
                ),
              },
            },
          }}
        />,
      );
    },
    setDirectoryScope(scope: { rid?: number; teamId?: string }) {
      view.rerender(
        <ChannelsWorkspace
          teamVerifications={teamVerifications}
          workspace={{
            ...workspace,
            connection: {
              ...workspace.connection,
              rid: scope.rid ?? connection.rid,
            },
            team: { ...team, id: scope.teamId ?? team.id },
          }}
          language="en"
        />,
      );
    },
    setOnline(next: boolean) {
      view.rerender(renderWorkspace(next));
    },
    setServerPolicy(
      server: TeamWorkspace["policy"]["server"],
      confirmedServerPolicy?: object,
    ) {
      view.rerender(
        <ChannelsWorkspace
          teamVerifications={teamVerifications}
          language="en"
          workspace={{
            ...workspace,
            policy: { ...workspace.policy, server, confirmedServerPolicy },
          }}
        />,
      );
    },
  };
}

export function handleEscape() {
  const target = document.activeElement;
  if (!target) throw Error("No focused control");
  const unhandled = fireEvent.keyDown(target, { key: "Escape" });
  // jsdom does not implement Escape's HTML dialog cancellation.
  const modal = target.closest<HTMLDialogElement>("dialog[open]");
  if (unhandled && modal)
    fireEvent(modal, new Event("cancel", { cancelable: true }));
}

export async function rowActions(
  label: string,
  container: HTMLElement = document.body,
) {
  const row = (await within(container).findByText(label)).closest("article");
  if (!row) throw Error("Missing published row");
  return within(row).getByRole("button", { name: "Message actions" });
}

export async function savingMenu() {
  return within(await screen.findByRole("dialog", { name: "Message actions" }));
}

export function inboxRow(
  connection: ReturnType<typeof mount>,
  direct = false,
  message = "Review **this** build",
) {
  const source = {
    ...secondRoot,
    channelId: design,
    rootId: null,
    messageSource: null,
    message,
    userId: foreign,
  };
  connection.readFollowedThreads.mockResolvedValue({
    items: [inboxItem(source)],
    nextBefore: null,
  });
  connection.readPostDestination.mockResolvedValue(
    direct
      ? {
          postId: source.id,
          channel: { id: design, displayName: "", kind: "D", joined: true },
          team: null,
        }
      : {
          postId: source.id,
          channel: {
            id: design,
            displayName: "Design",
            kind: "P",
            joined: true,
          },
          team: {
            id: team.id,
            displayName: team.displayName,
            kind: "O",
            joined: true,
          },
        },
  );
  connection.readPostAnchor.mockResolvedValue({
    postId: source.id,
    channelId: design,
    post: source,
    rootId: null,
  });
  return source;
}

export function unreadInbox(account: ReturnType<typeof mount>, direct = false) {
  const source = inboxRow(account, direct);
  const fresh = {
    ...reply,
    channelId: design,
    userId: foreign,
    rootId: source.id,
    message: "Unread proof",
    createAt: 202,
    updateAt: 202,
  };
  account.readThreadPage.mockImplementation(async ({ direction }) => ({
    kind: "page",
    root: { ...source, rootId: "", messageSource: undefined },
    replies: direction === "down" ? [fresh] : [],
    next: null,
  }));
  return source;
}
