import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import https from "node:https";
import type { Socket } from "node:net";
import { json, text } from "node:stream/consumers";
import {
  deniedPost,
  systemGroup,
  systemReply,
  systemRequestChannel,
  systemRoot,
} from "../webview-check/link-examples.ts";
import {
  isGitHubHostedMac,
  type KeyDriver,
} from "../webview-check/macos-environment.ts";
import {
  type FullscreenPointer,
  fullscreenPointerSteps,
} from "../webview-check/macos-fullscreen.ts";
import { omittedProfileSample } from "../webview-check/profile-batch-sample.ts";
import { respondToAccount } from "./account.ts";
import { accountHistoryFixture } from "./account-history.ts";
import {
  type AndroidForeground,
  type AndroidIme,
  type AssertAndroidIme,
  type ClipboardPolicyStep,
  clipboardPolicySteps,
  type DriveAndroidMedia,
  type PreviewSwipeAndroid,
  type RotateAndroid,
  type SendAndroidKey,
  type SwipeAndroid,
  type TapAndroid,
} from "./android-webview.ts";
import { attachmentImages } from "./attachment-images.ts";
import { cachedFileRestart } from "./cached-file-restart.ts";
import { cardImageFrames } from "./card-image-frames.ts";
import { respondToChannelMembers } from "./channel-members.ts";
import { respondToChannelView } from "./channel-view.ts";
import { collectionWindowFixture } from "./collection-window.ts";
import { composerFilePickerFixture } from "./composer-file-picker.ts";
import { customEmojiCatalogFixture } from "./custom-emoji-catalog.ts";
import { draftWorkspaceFixture } from "./draft-workspace.ts";
import { signedImageFixture } from "./file-transfer.ts";
import { formattingPreferencesFixture } from "./formatting-preferences.ts";
import { respondToGroupAssociations } from "./group-associations.ts";
import { respondToGroupAudience } from "./group-audience.ts";
import { respondToHistory } from "./history.ts";
import { historyRefreshFixture } from "./history-refresh.ts";
import { integrationCardRaceFixture } from "./integration-card-race.ts";
import { openChannelEventFixture } from "./open-channel-event-fixture.ts";
import { openScheduleFixture } from "./open-schedule.ts";
import { openWorkingDraftsFixture } from "./open-working-drafts.ts";
import { originalAcquisitionServer } from "./original-acquisition-server.ts";
import { originalViewerServer } from "./original-viewer-server.ts";
import { ownDraftEventsFixture } from "./own-draft-events.ts";
import { ownPresenceFixture } from "./own-presence-indicator.ts";
import { respondToOwnStatusWrite } from "./own-status-write.ts";
import { postAcknowledgementsFixture } from "./post-acknowledgements.ts";
import { collectionFixture } from "./post-collections.ts";
import { respondToPostContext } from "./post-context.ts";
import { respondToPostMutation } from "./post-mutations.ts";
import { postReminderFixture, reminderReceiptCase } from "./post-reminder.ts";
import { recipientWindowFixture } from "./recipient-window.ts";
import { reminderReceiptsFixture } from "./reminder-receipts.ts";
import { scheduleAttemptFixture } from "./schedule-attempt.ts";
import { scheduledPostsFixture } from "./scheduled-posts.ts";
import { storedPostAcknowledgementsFixture } from "./stored-post-acknowledgements.ts";
import { storedPostRemindersFixture } from "./stored-post-reminders.ts";
import { storedScheduleFixture } from "./stored-schedule.ts";
import { submissionFixture } from "./submit-post.ts";
import { syncedDraftsFixture } from "./synced-drafts.ts";
import { threadInboxWindowFixture } from "./thread-inbox-window.ts";
import { respondToThreadList } from "./thread-list.ts";
import { respondToThreadRead } from "./thread-read-state.ts";
import { windowEventsFixture } from "./window-events.ts";
import {
  dockSnapshotVisits,
  releaseThreadTotalsVisit,
  respondToWorkspace,
  type WorkspaceFixtureState,
} from "./workspace.ts";

export function webviewServers(
  trusted: https.ServerOptions,
  untrusted: https.ServerOptions,
  externalReceipt?: Promise<boolean>,
) {
  const pendingProfileImages = new Map([
    ["97", "profile-image-cancel"],
    ["98", "profile-image-retire"],
    ["99", "profile-image-network"],
  ]);
  const pendingTeamImages = new Map<string, readonly [string, string]>([
    ["24", ["stale-team-image", "25"]],
    ["25", ["removed-team-image", "0"]],
    ["26", ["retired-team-image", "26"]],
    ["30", ["revoked-team-resource", "30"]],
  ]);
  const exactProfiles = new Map([
    ["/team/chat/api/v4/users/username/fixture", "exact-username"],
    ["/team/chat/api/v4/users/username/fixture%3Aremote", "remote-username"],
    [
      "/team/chat/api/v4/users/email/fixture%2Bdm%40example.test",
      "exact-email",
    ],
    [
      "/team/chat/api/v4/users/email/fixture%2Bdm%3F%23%40example.test",
      "exact-email-with-punctuation",
    ],
    [
      "/team/chat/api/v4/users/email/fixture%2542%40example.test",
      "exact-email-with-percent",
    ],
  ]);
  const duplicateVisibilityStages = [
    "visibility-direct-duplicate-held",
    "visibility-group-duplicate-held",
  ];
  const cases = [
    "headers",
    "body",
    "owner",
    "reload",
    "window",
    "ping-headers",
    "ping-body",
    "batch-headers",
    "presence-headers",
    "presence-write-headers",
    "batch-body",
    "observe-thread-headers",
    "observe-thread-body",
    "observe-account-thread-body",
    "account-error-body",
    "account-retire",
    reminderReceiptCase,
    ...pendingProfileImages.values(),
    ...Array.from(pendingTeamImages.values(), ([name]) => name),
    "refresh-late",
    "card-race-thread",
    "card-race-point",
    "card-race-delete",
    "card-race-first",
    "submit-post",
    "submit-file-retry",
    "submit-file-retire",
    "bridge-slow-1",
    "bridge-slow-2",
    "bridge-hold-3",
    "bridge-hold-1",
    "bridge-hold-2",
    "composer-slow-1",
    "composer-held-thumbnail",
    "composer-reply-follow-source",
    "recipient-hold",
    "mention-cancel-body",
    "mention-close",
    "remote-recipient",
    "remote-recipient-cancel",
    "typing-cancel",
    "typing-stale",
    "typing-retired",
    "schedule-old-team",
    "schedule-cancelled",
    "schedule-attempt-first",
    "schedule-attempt-empty",
    "schedule-attempt-late",
    "schedule-attempt-next",
    "schedule-attempt-recovery-put",
    "schedule-attempt-reconcile",
    "schedule-attempt-held-ack",
    "schedule-attempt-ack-refresh",
    "schedule-attempt-overlapping-put",
    "schedule-attempt-overlapping-catalog",
    "schedule-attempt-stale-directory",
    "schedule-attempt-stale-standalone",
    "synced-draft-user-abort",
    "synced-draft-owner-close",
    "synced-draft-storage-race",
    "known-conversation-close-retire",
    "sidebar-display-setting-retire",
    "conversation-visibility-abort",
    "conversation-visibility-signed-out",
    "conversation-visibility-stale",
    "conversation-visibility-busy",
    "conversation-visibility-open-time",
    "command-suggestions-held",
    ...duplicateVisibilityStages,
  ];
  const events = new EventEmitter();
  // Each fixture signal fires once and has no error event.
  const signal = (event: string) =>
    new Promise<void>((resolve) => events.once(event, resolve));
  const releaseRemoteRecipient = signal("release-remote-recipient");
  const releaseTypingStale = signal("release-typing-stale");
  const releaseVisibilityStale = signal(
    "release-conversation-visibility-stale",
  );
  const releaseVisibilityOpenTime = signal(
    "release-conversation-visibility-open-time",
  );
  const duplicateVisibilityReleases = new Map(
    duplicateVisibilityStages.map((name) => [name, signal(`release-${name}`)]),
  );
  const held = new Map(
    cases.map((name) => [
      name,
      {
        received: signal(`${name}-received`),
        closed: signal(`${name}-closed`),
      },
    ]),
  );
  const visits: string[] = [];
  const exportRequests: string[] = [];
  let composerReply: "awaiting-follow-source" | "following" | undefined;
  const typingDisabled = {
    EnableUserTypingMessages: "false",
    TimeBetweenUserTypingUpdatesMilliseconds: "1375",
    MaxNotificationsPerChannel: "9223372036854775807",
  };
  const typingEnabled = {
    EnableUserTypingMessages: "true",
    TimeBetweenUserTypingUpdatesMilliseconds: "1000",
    MaxNotificationsPerChannel: "1",
  };
  const typingIncomplete = {
    ...typingDisabled,
    TimeBetweenUserTypingUpdatesMilliseconds: undefined,
  };
  const workspaceReads = [
    { hideGuestTags: undefined, typing: typingDisabled },
    { hideGuestTags: "false", typing: typingIncomplete },
    { hideGuestTags: "true", typing: typingEnabled },
    { hideGuestTags: "TRUE", typing: typingEnabled },
    { hideGuestTags: "false", typing: typingDisabled },
    { hideGuestTags: "true", typing: typingEnabled, hold: "typing-cancel" },
    { hideGuestTags: "true", typing: typingEnabled, hold: "typing-stale" },
    { hideGuestTags: "false", typing: typingIncomplete },
    { hideGuestTags: "true", typing: typingEnabled, hold: "typing-retired" },
  ];
  const workspacePairs = workspaceReads.map((_, index) =>
    signal(`workspace-pair-${index}`),
  );
  let awaitingAdmissionConfig = false;
  let awaitingManagedCategoryConfig = false;
  let workspaceConfigReads = 0;
  let workspaceLicenseReads = 0;
  const systemPostReads = new Set<string>();
  const systemRequestCalls: string[] = [];
  const systemRequestWrites = {
    POST: {
      arrived: signal("system-request-POST-arrived"),
      resume: signal("system-request-POST-resume"),
    },
    DELETE: {
      arrived: signal("system-request-DELETE-arrived"),
      resume: signal("system-request-DELETE-resume"),
    },
  };
  let systemRequestPending = false;
  const collectionWindow = collectionWindowFixture();
  const recipientWindow = recipientWindowFixture();
  const accountHistory = accountHistoryFixture();
  const inboxWindow = threadInboxWindowFixture(
    () => swipeAndroid !== undefined,
    async () => {
      assert(pressWorkspaceBack, "The workspace needs the native Back driver");
      await pressWorkspaceBack();
    },
    async () => {
      const ime = androidIme;
      assert(ime, "The workspace needs the native keyboard driver");
      await ime.back();
    },
    async (action, x, y) => {
      assert(androidIme && tapAndroid);
      if (action === "show-keyboard") await androidIme.show(x, y, "docked");
      else {
        await tapAndroid(x, y);
      }
    },
    async () => {
      assert(androidIme, "The workspace needs the native keyboard driver");
      await androidIme.docked();
    },
    async () => {
      assert(androidIme, "The workspace needs the native keyboard driver");
      await androidIme.inspect();
    },
  );
  let emptyBrowserTeams = false;
  let reconnectingDesignRoles = false;
  let scopedChannelJoined = false;
  let offlineHistoryRequests = 0;
  let categoryStage: "absent" | "created" | "edited" | "moved" | "ordered" =
    "absent";
  let connections = 0;
  let before = false;
  const formattingTimes: { width: number; first: number; unchanged: number }[] =
    [];
  const formattingWidths = [320, 820];
  const formatKeyCases = ["code-320", "table-320", "code-820", "table-820"];
  const formatKeys: string[] = [];
  let heldFormatKey: string | undefined;
  let swipeAndroid: SwipeAndroid | undefined;
  let swipePreviewAndroid: PreviewSwipeAndroid | undefined;
  let rotateAndroid: RotateAndroid | undefined;
  const tableGestures = [
    "preview",
    "horizontal",
    "vertical",
    "landscape",
    "horizontal",
    "vertical",
    "portrait",
  ];
  let tableGesture = 0;
  let tableBack = false;
  const selectionSteps = ["press", "deny", "press", "allow", "press"];
  let selectionStep = 0;
  let tapAndroid: TapAndroid | undefined;
  let assertAndroidIme: AssertAndroidIme | undefined;
  let attachmentSearch: "idle" | "typing" | "submitted" | "results" = "idle";
  const codeTaps = ["preview", "copy"];
  let codeTap = 0;
  let codeBack = false;
  let codeRotated = false;
  let controlProgress = "not started";
  let windowReceivedSocket: Socket | undefined;
  let windowDataProgress = "not started";
  let onMacStep: ((stage: string) => void) | undefined;
  let macFullscreenPointer: FullscreenPointer | undefined;
  let controlRequests = 0;
  let sendFind: (() => Promise<void>) | undefined;
  let sendRight: (() => Promise<void>) | undefined;
  let releaseRight: (() => Promise<void>) | undefined;
  let sendEnter: (() => Promise<void>) | undefined;
  let linkActivated = false;
  let prepareKeyboard: (() => Promise<void>) | undefined;
  const collectionBackSteps = [
    "collection-back-saved-reply",
    "collection-back-saved-list",
    "collection-back-header-members",
    "collection-back-resized-header-members",
    "collection-back-info-members",
    "collection-back-bookmark-menu",
    "collection-back-bookmark-file",
    "collection-back-bookmark-confirm",
    "collection-back-bookmark-restored-menu",
    "collection-back-bookmarks",
    "collection-back-file-message",
    "collection-back-files",
    "collection-back-info-row",
    "collection-back-info-pins",
    "collection-back-info-overview",
    "collection-back-pinned-root",
    "collection-back-pinned-list",
    "collection-back-mentioned-reply",
    "collection-back-mentions-list",
  ];
  const backSteps = [
    "composer-emoji",
    "post-actions",
    "attachment-reply",
    "video-preview",
    "appearance",
    "dialog",
    "results",
    "quick-switch",
    "thread",
    "reopened",
    "channel-menu",
    "notification-sound",
    "notifications",
    "info-notifications",
    "info-panel",
    "directory",
    "category-sort",
    "category-menu",
    "team-choice-direct",
    "team-menu",
    "team-choice-account",
    "attachment-search",
    "directory-dialog",
  ];
  const quickSwitchImeSteps = [
    "quick-switch-ime-ready",
    "quick-switch-ime-show",
    "quick-switch-scroll-results",
    "quick-switch-scroll-edge",
    "quick-switch-ime-back",
  ];
  const channelDrawerBackSteps = [
    "back-channel-drawer-open",
    "back-channel-drawer-close",
  ];
  let stepIndex = 0;
  let quickSwitchImeStep = 0;
  let channelDrawerBackStep = 0;
  let pressWorkspaceBack: ((owner?: "Activity") => Promise<void>) | undefined;
  function fixtureReceipt() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }
  const anchorArrival = fixtureReceipt();
  const anchorRelease = fixtureReceipt();
  let searchStep: {
    arrival: ReturnType<typeof fixtureReceipt>;
    close: ReturnType<typeof fixtureReceipt>;
  } | null = null;
  let androidIme: AndroidIme | undefined;
  let driveAndroidMedia: DriveAndroidMedia | undefined;
  const directoryImeSteps = [
    "directory-ime-back",
    "directory-tap-result",
    "directory-handoff-back",
  ];
  let directoryImeStep = 0;
  let searchImeClosed = false;
  let composerImeClosed = false;
  let emojiImeClosed = false;
  let clipboard: ClipboardPolicyStep | undefined;
  let disconnect: Socket | undefined;
  let profileImageSocket: Socket | undefined;
  let pingSocket: Socket | undefined;
  const settings = new Map<string, ServerResponse>();
  const entrySettings = new Map<string, ServerResponse>();
  const userId = "Abc01234567890123456789012";
  const fixtureProfile = {
    id: userId,
    username: "fixture",
    update_at: 123,
    last_picture_update: -23,
    timezone: {
      useAutomaticTimezone: "true",
      automaticTimezone: "Asia/Tokyo",
      manualTimezone: "UTC",
    },
  };
  const postAcknowledgements = postAcknowledgementsFixture(
    "/team/chat",
    userId,
    "fixture-prefixed-session",
  );
  const postReminder = postReminderFixture(userId, hold);
  const scheduledPosts = scheduledPostsFixture(
    "/team/chat",
    userId,
    "fixture-prefixed-session",
    true,
  );
  const storedAcknowledgements = storedPostAcknowledgementsFixture(
    "/team/chat",
    userId,
    "fixture-prefixed-session",
  );
  const storedReminders = storedPostRemindersFixture(
    "/team/chat",
    userId,
    "fixture-prefixed-session",
  );
  const storedSchedule = storedScheduleFixture(events, userId);
  const scheduleAttempt = scheduleAttemptFixture(events, userId);
  const openSchedule = openScheduleFixture(userId);
  const openWorkingDrafts = openWorkingDraftsFixture(userId, async () => {
    assert(
      swipeAndroid && pressWorkspaceBack,
      "Missing the Android draft Back driver",
    );
    await pressWorkspaceBack("Activity");
  });
  const syncedDrafts = syncedDraftsFixture(events, userId);
  const draftEvents = ownDraftEventsFixture(userId, "b".repeat(26));
  const reminderReceipts = reminderReceiptsFixture(userId);
  const channelMutationId = "teamchannelcontract".padEnd(26, "0");
  let teamChannelArchived = false;
  const remoteRecipient = "z".repeat(26);
  const recipientDmChecks = new Map(
    [
      ["r", "allowed"],
      ["f", "refused"],
      ["h", "absent"],
      ["j", "cancel"],
      ["k", "expired"],
    ].map(([suffix, outcome]) => [
      `/team/chat/api/v4/sharedchannels/users/me/can_dm/${suffix.repeat(26)}`,
      outcome,
    ]),
  );
  const federatedSearches = new Map([
    ["federated", ["r", "f", "h"]],
    ["federated-hold", ["j"]],
    ["federated-replacement", []],
    ["federated-expired", ["k"]],
  ]);
  const recipientRoutes = new Map<string, { visit: string; body: object }>([
    [
      `/team/chat/api/v4/users/${remoteRecipient}`,
      {
        visit: "known-remote-recipient",
        body: {
          id: remoteRecipient,
          username: "fixture:remote",
          update_at: 234,
          remote_id: "r".repeat(26),
          props: { RemoteUsername: "fixture" },
        },
      },
    ],
    [
      "/team/chat/api/v4/users/username/recipient-new",
      {
        visit: "new-recipient-by-name",
        body: { id: "v".repeat(26), username: "recipient-new" },
      },
    ],
    [
      "/team/chat/api/v4/users/email/recipient%2Bdm%3F%23%2542%40example.test",
      {
        visit: "recipient-by-email",
        body: {
          id: userId,
          username: "fixture",
          email: "recipient+dm?#%42@example.test",
        },
      },
    ],
  ]);
  const submissions = submissionFixture(userId, (name, step) =>
    events.emit(`${name}-${step}`),
  );
  const draftWorkspace = draftWorkspaceFixture(userId, (name, step) =>
    events.emit(`${name}-${step}`),
  );
  const composerUploads = composerFilePickerFixture(
    (name, step) => events.emit(`${name}-${step}`),
    () => !!androidIme,
  );
  const refresh = historyRefreshFixture(userId, () =>
    events.emit("refresh-late-received"),
  );
  const cardRace = integrationCardRaceFixture(userId, (name) =>
    events.emit(`${name}-received`),
  );
  const teamId = "Team0123456789012345678901";
  const channelId = "c".repeat(26);
  const groupId = "g".repeat(26);
  let groupOpenedAt: string | undefined;
  let groupShown = false;
  let groupCloseAttempts = 0;
  let sidebarLimit = "18";
  let sidebarGrouping: string | undefined;
  const directId = "d".repeat(26);
  const privateId = "v".repeat(26);
  const directPartner = "b".repeat(26);
  let directVisibilityReads = 0;
  let groupVisibilityReads = 0;
  const liveVisibility: WorkspaceFixtureState = {};
  const systemVisibility: WorkspaceFixtureState = {};
  const presenceBack: string[] = [];
  const collections = collectionFixture(channelId, userId);
  const teamReads = new Map<
    string,
    { name: string; body: object | null; status?: number }
  >([
    [
      "/team/chat/api/v4/teams/name/fixture-team",
      {
        name: "signed-named-team",
        body: {
          id: teamId,
          name: "fixture-team",
          display_name: "Fixture Team",
          type: "O",
          allow_open_invite: true,
          delete_at: 0,
        },
      },
    ],
    [
      "/team/chat/api/v4/teams/name/fixture-team/channels/name/old_room?include_deleted=true",
      {
        name: "signed-named-channel",
        body: {
          id: channelId,
          team_id: teamId,
          name: "old_room",
          display_name: "Old room",
          type: "O",
          delete_at: 41,
        },
      },
    ],
    [
      `/team/chat/api/v4/channels/${"z".repeat(26)}`,
      {
        name: "signed-link-identifier",
        body: {
          id: "z".repeat(26),
          name: "release",
          team_id: teamId,
          type: "O",
        },
      },
    ],
    [
      "/team/chat/api/v4/teams/name/fixture-team/channels/name/by-request?include_deleted=true",
      {
        name: "signed-requestable-channel",
        body: {
          id: "q".repeat(26),
          team_id: teamId,
          name: "by-request",
          display_name: "By request",
          type: "P",
          delete_at: 0,
          discoverable: true,
        },
      },
    ],
    [
      `/team/chat/api/v4/channels/${"j".repeat(26)}`,
      {
        name: "signed-single-channel",
        body: {
          id: "j".repeat(26),
          name: "b".repeat(40),
          type: "G",
          team_id: "",
          display_name: "alex, robin",
          discoverable: false,
          delete_at: 0,
        },
      },
    ],
    [
      `/team/chat/api/v4/teams/${"z".repeat(26)}/channels?page=0&per_page=50`,
      {
        name: "public-directory-denied",
        status: 403,
        body: { id: "fixture.denied", status_code: 403 },
      },
    ],
    [
      `/team/chat/api/v4/teams/${"z".repeat(26)}/channels/deleted?page=0&per_page=50`,
      {
        name: "archived-directory-denied",
        status: 403,
        body: { id: "fixture.denied", status_code: 403 },
      },
    ],
    [
      `/team/chat/api/v4/teams/${teamId}/channels?page=1&per_page=50`,
      {
        name: "public-directory-page",
        body: [
          {
            id: "o".repeat(26),
            team_id: teamId,
            type: "O",
            name: "systems",
            display_name: "Systems",
            header: "Current systems",
            purpose: "Fixture systems",
            delete_at: 0,
          },
        ],
      },
    ],
    [
      `/team/chat/api/v4/teams/${teamId}/channels/deleted?page=0&per_page=50`,
      {
        name: "archived-directory-page",
        body: [
          {
            id: "p".repeat(26),
            team_id: teamId,
            type: "P",
            name: "design",
            display_name: "Design",
            purpose: "Fixture design",
            delete_at: 42,
          },
        ],
      },
    ],
    [
      `/team/chat/api/v4/sharedchannels/users/me/can_dm/${"p".repeat(26)}`,
      { name: "remote-dm-capability-denied", body: { can_dm: false } },
    ],
    [
      `/team/chat/api/v4/sharedchannels/users/me/can_dm/${"q".repeat(26)}`,
      { name: "remote-dm-capability-allowed", body: { can_dm: true } },
    ],
    [
      `/team/chat/api/v4/channels/${"j".repeat(26)}/members/${userId}`,
      {
        name: "signed-group-link-membership",
        body: { user_id: userId, channel_id: "j".repeat(26) },
      },
    ],
    [
      `/team/chat/api/v4/teams/${teamId}/channels/managed_categories`,
      {
        name: "managed-category-mappings",
        body: { [channelId]: "Release", ["d".repeat(26)]: "Release" },
      },
    ],
    [
      `/team/chat/api/v4/teams/${teamId}/channels/autocomplete?name=Northern%20lights`,
      {
        name: "account-directory-search",
        body: [
          {
            id: "p".repeat(26),
            team_id: teamId,
            type: "P",
            name: "northern-lights",
            display_name: "Northern lights",
            delete_at: 42,
          },
        ],
      },
    ],
    [
      `/team/chat/api/v4/teams/${teamId}/channels/autocomplete?name=%D1%82%D0%B5%D1%81%D1%82%20%2B%26`,
      {
        name: "team-channel-search",
        body: [{ id: channelId, team_id: teamId }],
      },
    ],
    [
      `/api/v4/posts/${"p".repeat(26)}/reactions`,
      { name: "empty-post-reactions", body: null },
    ],
    [
      `/team/chat/api/v4/posts/${"p".repeat(26)}/reactions`,
      {
        name: "post-reactions",
        body: [
          {
            user_id: userId,
            post_id: "p".repeat(26),
            channel_id: channelId,
            emoji_name: "+1",
            create_at: 32,
            update_at: 34,
            delete_at: 0,
            remote_id: null,
          },
        ],
      },
    ],
    [
      "/team/chat/api/v4/emoji/name/fixture%2Bwave",
      {
        name: "custom-emoji-by-name",
        body: {
          id: "e".repeat(26),
          creator_id: userId,
          name: "fixture+wave",
          create_at: 42,
          update_at: 43,
          delete_at: 0,
        },
      },
    ],
    [
      "/api/v4/users/me/teams",
      {
        name: "my-teams",
        body: [
          { id: teamId, display_name: "Fixture Team", group_constrained: true },
        ],
      },
    ],
    [
      "/team/chat/api/v4/users/me/teams",
      {
        name: "directory-teams",
        body: [
          {
            id: teamId,
            name: "fixture",
            display_name: "Fixture Team",
            group_constrained: true,
            delete_at: 0,
          },
        ],
      },
    ],
    [
      "/team/chat/api/v4/users/me/teams/members",
      {
        name: "my-team-members",
        body: [
          {
            team_id: teamId,
            user_id: userId,
            roles: "team_guest",
            scheme_guest: true,
            scheme_user: false,
            scheme_admin: false,
            explicit_roles: "",
            delete_at: 0,
          },
        ],
      },
    ],
    [
      `/team/chat/api/v4/users/me/teams/${teamId}/channels?include_deleted=false&last_delete_at=123`,
      {
        name: "team-channels",
        body: [
          {
            id: channelId,
            team_id: teamId,
            name: "town-square",
            group_constrained: true,
          },
        ],
      },
    ],
    [
      `/team/chat/api/v4/users/${userId}/teams/${teamId}/channels/members`,
      {
        name: "team-memberships",
        body: [{ channel_id: channelId, user_id: userId }],
      },
    ],
    [
      `/team/chat/api/v4/users/me/teams/${teamId}/channels/categories`,
      {
        name: "sidebar-categories",
        body: {
          order: ["m".repeat(26)],
          categories: [
            {
              id: "m".repeat(26),
              user_id: userId,
              team_id: teamId,
              type: "managed",
              display_name: "Managed channels",
              channel_ids: [channelId],
              sorting: "manual",
              sort_order: 0,
              muted: false,
              collapsed: true,
            },
          ],
        },
      },
    ],
    [
      "/team/chat/api/v4/users/me/preferences",
      {
        name: "sidebar-preferences",
        body: [
          {
            user_id: userId,
            category: "direct_channel_show",
            name: "d".repeat(26),
            value: "false",
          },
          {
            user_id: userId,
            category: "channel_approximate_view_time",
            name: "historical-channel-key",
            value: "unrelated",
          },
          {
            user_id: userId,
            category: "channel_open_time",
            name: channelId,
            value: "310",
          },
          {
            user_id: userId,
            category: "sidebar_settings",
            name: "limit_visible_dms_gms",
            value: "18",
          },
          {
            user_id: userId,
            category: "display_settings",
            name: "name_format",
            value: "nickname_full_name",
          },
          {
            user_id: userId,
            category: "advanced_settings",
            name: "send_on_ctrl_enter",
            value: "true",
          },
          {
            user_id: userId,
            category: "advanced_settings",
            name: "code_block_ctrl_enter",
            value: "false",
          },
          ...Array.from({ length: 61 }, (_, index) => ({
            user_id: userId,
            category: "flagged_post",
            name: String(index).padStart(26, "s"),
            value: "true",
          })),
        ],
      },
    ],
    [
      `/team/chat/api/v4/users/me/teams/${teamId}/channels?include_deleted=true`,
      {
        name: "directory-channels",
        body: [
          {
            id: channelId,
            type: "O",
            team_id: teamId,
            name: "town-square",
            display_name: "Town Square",
            delete_at: 0,
            create_at: 90,
            group_constrained: true,
            last_root_post_at: 300,
            shared: true,
          },
          {
            id: groupId,
            team_id: "",
            type: "G",
            name: "fixture-group",
            display_name: "",
            delete_at: 0,
          },
          {
            id: directId,
            team_id: "",
            type: "D",
            name: `${userId}__${directPartner}`,
            display_name: "",
            delete_at: 0,
          },
          {
            id: privateId,
            team_id: teamId,
            type: "P",
            name: "fixture-private-channel",
            display_name: "Private fixture channel",
            delete_at: 0,
          },
        ],
      },
    ],
    [
      `/team/chat/api/v4/users/me/teams/${teamId}/channels/members`,
      {
        name: "directory-channel-members",
        body: [
          {
            channel_id: channelId,
            user_id: userId,
            roles: "channel_user custom_writer",
            mention_count_root: 2,
          },
          { channel_id: groupId, user_id: userId, roles: "channel_user" },
          { channel_id: directId, user_id: userId, roles: "channel_user" },
          { channel_id: privateId, user_id: userId, roles: "channel_user" },
        ],
      },
    ],
  ]);
  function hold(name: string, req: IncomingMessage, res: ServerResponse) {
    if (name === "window") windowDataProgress = "held";
    req.socket.once("close", () => {
      if (name === "window") windowDataProgress = "closed";
      events.emit(`${name}-closed`);
    });
    events.emit(`${name}-received`);
    if (name === "body" || name.endsWith("-body"))
      res.writeHead(200, { "Content-Length": "100" }).write("A");
  }
  let pendingJoinRequest = false;
  let foregroundAndroid: AndroidForeground | undefined;
  const eventWindow = openChannelEventFixture(() => foregroundAndroid);
  const originalRestartRequests: string[] = [];
  const originalRestartFile =
    "/original-restart/api/v4/files/CacheRestart01234567890123";
  const originalRestartPolicy =
    "/original-restart/api/v4/config/client?format=old";
  let originalNetworkAvailable = true;
  const ownPresence = ownPresenceFixture(userId);
  const formattingPreferences = formattingPreferencesFixture();
  const emojiCatalog = customEmojiCatalogFixture();
  const originalAcquisition = originalAcquisitionServer();
  const viewer = originalViewerServer();
  let duringDraftCollection = false;
  let draftCollectionRequests = 0;
  const cardFrames = cardImageFrames(async () => {
    assert(pressWorkspaceBack, "Missing the native card viewer Back driver");
    await pressWorkspaceBack("Activity");
  });
  const data = https.createServer(trusted, async (req, res) => {
    if (
      androidIme &&
      req.url?.startsWith("/browser-action-check/api/v4/teams/") &&
      req.url.endsWith("/channels/autocomplete?name=release")
    ) {
      console.log("Android Directory search arrived at the fixture server.");
    }
    if (await cardFrames(req, res)) return;
    if (duringDraftCollection) draftCollectionRequests++;
    if (await emojiCatalog.respond(req, res)) return;
    if (await ownPresence(req, res)) return;
    if (await originalAcquisition.respond(req, res)) return;
    if (await viewer.respond(req, res)) return;
    if (req.url?.startsWith("/original-restart/api/v4/")) {
      assert.equal(req.method, "GET");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-restart-original",
      );
      assert.equal(req.headers.cookie, undefined);
      originalRestartRequests.push(req.url);
      if (!originalNetworkAvailable) {
        req.destroy();
      } else if (req.url === originalRestartPolicy) {
        res.setHeader("Content-Type", "application/json");
        res.end('{"EnableMobileFileDownload":"true"}');
      } else {
        assert.equal(req.url, originalRestartFile);
        originalNetworkAvailable = false;
        const bytes = Buffer.alloc(2 * 1024 * 1024 + 9);
        for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
        res.end(bytes);
      }
      return;
    }
    const url = new URL(req.url ?? "/", "https://localhost");
    if (await formattingPreferences(req, res, url)) return;
    if (await postAcknowledgements.handle(req, res, url)) return;
    if (storedAcknowledgements.handle(req, res, url)) return;
    if (storedReminders.handle(req, res, url)) return;
    if (await postReminder.handle(req, res, url)) return;
    if (
      await scheduleAttempt.handle(
        req,
        res,
        url,
        (path) => teamReads.get(path)?.body,
      )
    )
      return;
    if (await scheduledPosts.handle(req, res, url)) return;
    if (await storedSchedule.handle(req, res, url)) return;
    if (await openSchedule.handle(req, res, url)) return;
    if (await openWorkingDrafts.handle(req, res, url)) return;
    if (await syncedDrafts.handle(req, res, url)) return;
    if (draftEvents.handle(req, res, url)) return;
    if (reminderReceipts.handle(req, res, url)) return;
    const desktopExport =
      /^\/team\/chat\/desktop-export\/api\/v4\/files\/([qrzx])\1{25}$/u.exec(
        url.pathname,
      );
    if (desktopExport) {
      const [, id] = desktopExport;
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, "Bearer fixture-desktop-export");
      assert.equal(req.headers.cookie, undefined);
      assert.equal(url.search, "");
      exportRequests.push(id);
      assert.notEqual(id, "x", "cancelled picker started an HTTP request");
      const bytes = Buffer.alloc(id === "z" ? 0 : 2 * 1024 * 1024 + 17);
      for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
      res.writeHead(200, { "Content-Length": bytes.length }).end(bytes);
      return;
    }
    for (const [letter, status, body] of [
      ["b", 404, "private fixture text"],
      ["f", 403, ""],
    ] as const) {
      if (
        url.pathname ===
        `/team/chat/api/v4/channels/${letter.repeat(26)}/join_request`
      ) {
        assert.equal(req.method, "GET");
        assert.equal(
          req.headers.authorization,
          "Bearer fixture-prefixed-session",
        );
        assert.equal(req.headers.cookie, undefined);
        visits.push(`own-channel-join-error-${status}`);
        res.writeHead(status).end(body);
        return;
      }
    }
    if (
      url.pathname ===
      `/team/chat/api/v4/channels/${"q".repeat(26)}/join_request`
    ) {
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      assert.equal(url.search, "");
      const method = req.method;
      assert.ok(method === "GET" || method === "POST" || method === "DELETE");
      if (method === "POST") {
        assert.equal(req.headers["content-type"], "application/json");
        assert.deepEqual(await json(req), { message: "Fixture request" });
      } else {
        let bytes = 0;
        for await (const part of req) bytes += part.length;
        assert.equal(bytes, 0);
      }
      if (!pendingJoinRequest && method !== "POST") {
        visits.push(`absent-own-request-${method}`);
        // An empty 404 may also be delivered without a Content-Length header.
        res.writeHead(404, { "Transfer-Encoding": "chunked" }).end();
        return;
      }
      pendingJoinRequest = method !== "DELETE";
      visits.push(`own-channel-join-${method}`);
      const withdrawn = method === "DELETE";
      res
        .writeHead(method === "POST" ? 201 : 200, {
          "Content-Type": "application/json",
        })
        .end(
          JSON.stringify({
            id: "r".repeat(26),
            user_id: userId,
            channel_id: "q".repeat(26),
            message: withdrawn ? "" : "Fixture request",
            status: withdrawn ? "withdrawn" : "pending",
            denial_reason: "",
            reviewed_by: "",
            create_at: 42,
            update_at: 43,
            reviewed_at: 0,
          }),
        );
      return;
    }
    const roomPath = `/team/chat/api/v4/channels/${channelMutationId}`;
    if (url.pathname === roomPath || url.pathname === `${roomPath}/restore`) {
      const restoring = url.pathname !== roomPath;
      assert.equal(req.method, restoring ? "POST" : "DELETE");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      assert.equal(req.url, restoring ? `${roomPath}/restore` : roomPath);
      assert.equal(await text(req), "");
      assert.equal(teamChannelArchived, restoring);
      teamChannelArchived = !restoring;
      visits.push(restoring ? "restore-team-channel" : "archive-team-channel");
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify(
          restoring
            ? {
                id: channelMutationId,
                team_id: teamId,
                type: "P",
                delete_at: 0,
              }
            : { status: "OK" },
        ),
      );
      return;
    }
    const createRoom = url.pathname === "/team/chat/api/v4/channels";
    if (
      createRoom ||
      url.pathname === `/team/chat/api/v4/channels/${channelMutationId}/patch`
    ) {
      assert.equal(req.method, createRoom ? "POST" : "PUT");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      assert.equal(req.headers["content-type"], "application/json");
      assert.equal(url.search, "");
      const room = {
        team_id: teamId,
        name: "release-calendar",
        display_name: "Release Calendar",
        type: "P",
        purpose: "Upcoming releases",
        header: "This week",
      };
      assert.deepEqual(await json(req), createRoom ? room : { header: "" });
      visits.push(createRoom ? "create-team-channel" : "patch-team-channel");
      res
        .writeHead(createRoom ? 201 : 200, {
          "Content-Type": "application/json",
        })
        .end(
          JSON.stringify({
            ...room,
            id: channelMutationId,
            creator_id: userId,
            header: createRoom ? room.header : "",
            delete_at: 0,
          }),
        );
      return;
    }
    if (await eventWindow.handle(req, res, url)) return;
    if (await accountHistory.handle(req, res, url)) return;
    if (await inboxWindow(req, res, url)) return;
    const rosterChannel = "r".repeat(26);
    const rosterUser = "n".repeat(26);
    const rosterProfiles =
      url.pathname === "/team/chat/api/v4/users" &&
      url.searchParams.get("in_channel") === rosterChannel;
    if (
      rosterProfiles ||
      url.pathname === `/team/chat/api/v4/channels/${rosterChannel}/members/ids`
    ) {
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      let rows: object[];
      if (rosterProfiles) {
        assert.equal(req.method, "GET");
        assert.deepEqual(Object.fromEntries(url.searchParams), {
          in_channel: rosterChannel,
          page: "0",
          per_page: "100",
          sort: "admin",
        });
        rows = [{ id: rosterUser, username: "roster-reader" }];
      } else {
        assert.equal(req.method, "POST");
        assert.deepEqual(await json(req), [rosterUser]);
        rows = [
          {
            user_id: rosterUser,
            channel_id: rosterChannel,
            roles: "channel_user channel_admin",
            scheme_admin: true,
          },
        ];
      }
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(rows));
      return;
    }
    if (url.pathname.startsWith("/system-post-check/api/v4/")) {
      if (
        url.pathname === "/system-post-check/api/v4/system/ping" &&
        url.searchParams.get("step") === "system-personal-visibility-committed"
      ) {
        assert.equal(req.method, "GET");
        const { selfOpenedAt, groupOpenedAt } = systemVisibility;
        assert(
          selfOpenedAt && groupOpenedAt,
          "Both signed visibility writes must succeed",
        );
        if (
          url.searchParams.get("direct") !== selfOpenedAt ||
          url.searchParams.get("group") !== groupOpenedAt
        ) {
          res.writeHead(409).end();
          return;
        }
        systemPostReads.add("system-personal-visibility-committed");
        res.writeHead(204).end();
        return;
      }
      const requestAccessStep =
        /^system-request-(POST|DELETE)-(back|resume)$/u.exec(
          url.searchParams.get("step") ?? "",
        );
      if (
        url.pathname === "/system-post-check/api/v4/system/ping" &&
        requestAccessStep
      ) {
        const [step, method, action] = requestAccessStep;
        assert.equal(req.method, "GET");
        assert(!systemPostReads.has(step));
        systemPostReads.add(step);
        assert(method === "POST" || method === "DELETE");
        const request = systemRequestWrites[method];
        await request.arrived;
        if (action === "back") {
          assert(
            pressWorkspaceBack,
            "The system link needs its active Back driver",
          );
          await pressWorkspaceBack();
        } else events.emit(`system-request-${method}-resume`);
        res.writeHead(204).end();
        return;
      }
      if (
        url.pathname ===
        `/system-post-check/api/v4/channels/${systemRequestChannel}/join_request`
      ) {
        assert.equal(req.headers.authorization, "Bearer fixture-system-post");
        assert.equal(req.headers.cookie, undefined);
        assert.equal(url.search, "");
        assert(
          systemPostReads.has("system-requestable-channel"),
          "The signed named channel must be checked before its request",
        );
        const method = req.method;
        assert(method === "GET" || method === "POST" || method === "DELETE");
        systemRequestCalls.push(method);
        if (method === "POST") {
          assert.equal(systemRequestPending, false);
          assert.deepEqual(await json(req), { message: "Need access 🚀" });
          systemRequestPending = true;
        } else {
          assert.equal(await text(req), "");
          if (!systemRequestPending && method === "GET") {
            res.writeHead(404).end();
            return;
          }
          assert.equal(systemRequestPending, true);
        }
        if (method === "DELETE") systemRequestPending = false;
        if (method !== "GET") {
          const write = systemRequestWrites[method];
          events.emit(`system-request-${method}-arrived`);
          await write.resume;
        }
        res
          .writeHead(method === "POST" ? 201 : 200, {
            "Content-Type": "application/json",
          })
          .end(
            JSON.stringify({
              id: "r".repeat(26),
              channel_id: systemRequestChannel,
              user_id: "f".repeat(26),
              status: method === "DELETE" ? "withdrawn" : "pending",
              message: method === "DELETE" ? "" : "Need access 🚀",
              denial_reason: "",
              reviewed_by: "",
              create_at: 42,
              update_at: 43,
              reviewed_at: 0,
            }),
          );
        return;
      }

      const town = "c".repeat(26);
      const bookmarkChannel = `/system-post-check/api/v4/channels/${town}`;
      if (
        url.pathname === bookmarkChannel + "/bookmarks" ||
        url.pathname === bookmarkChannel + "/members/me"
      ) {
        assert.equal(req.method, "GET");
        assert.equal(req.headers.authorization, "Bearer fixture-system-post");
        assert.equal(url.search, "");
        const listing = url.pathname.endsWith("/bookmarks");
        const data = listing
          ? [
              {
                id: "b".repeat(26),
                channel_id: town,
                delete_at: 0,
                display_name: "Opening discussion",
                type: "link",
                link_url: `https://${req.headers.host}/system-post-check/browser/channels/town-square/${"w".repeat(26)}`,
              },
            ]
          : { channel_id: town, user_id: "f".repeat(26), notify_props: {} };
        if (listing) systemPostReads.add("channel-bookmarks");
        res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify(data));
        return;
      }
      const replyPath = `/system-post-check/api/v4/posts/${systemReply}`;
      if (
        url.pathname === `${replyPath}/info` &&
        !systemPostReads.has("system-reply-destination")
      )
        assert(
          systemPostReads.has("system-named-team") &&
            systemPostReads.has("system-named-channel"),
          "The warm system reply was looked up before verifying its named channel",
        );
      if (url.pathname === replyPath)
        assert(
          systemPostReads.has("system-reply-destination"),
          "The warm system reply text was read before its post destination",
        );
      if (
        url.pathname === `/system-post-check/api/v4/posts/${deniedPost}/info`
      ) {
        assert.equal(req.method, "GET");
        assert.equal(req.headers.authorization, "Bearer fixture-system-post");
        systemPostReads.add("denied");
        res
          .writeHead(403, { "Content-Type": "application/json" })
          .end(JSON.stringify({ id: "fixture.denied", status_code: 403 }));
        return;
      }
      if (
        url.pathname === "/system-post-check/api/v4/system/ping" &&
        url.searchParams.get("step") === "system-classic-back"
      ) {
        assert(
          pressWorkspaceBack &&
            systemPostReads.has("system-classic-channel") &&
            !systemPostReads.has("system-classic-back"),
        );
        systemPostReads.add("system-classic-back");
        await pressWorkspaceBack();
        res.writeHead(204).end();
        return;
      }
      if (
        url.pathname === "/system-post-check/api/v4/system/ping" &&
        url.searchParams.get("step") === "system-dialog-back"
      ) {
        assert(
          pressWorkspaceBack &&
            systemPostReads.has("denied") &&
            !systemPostReads.has("dismissed"),
        );
        systemPostReads.add("dismissed");
        await pressWorkspaceBack();
        res.writeHead(204).end();
        return;
      }
      if (
        url.pathname === "/system-post-check/api/v4/system/ping" &&
        [
          "published-link-notice-back",
          "published-link-denied-back",
          "published-link-table-back",
          "published-link-reading-notice-back",
          "published-link-reading-table-back",
          "published-link-reading-return-back",
          "published-link-reading-close-thread-back",
        ].includes(url.searchParams.get("step") ?? "")
      ) {
        const step = url.searchParams.get("step");
        assert(pressWorkspaceBack && step && !systemPostReads.has(step));
        systemPostReads.add(step);
        await pressWorkspaceBack();
        res.writeHead(204).end();
        return;
      }
      url.pathname = url.pathname.replace(
        "/system-post-check/",
        "/browser-action-check/",
      );
      const seen =
        (await respondToWorkspace(req, res, url, userId, false, {
          systemLinks: true,
          visible: systemVisibility,
          groups: [
            {
              ...systemGroup,
              message: "",
              postId: "a".repeat(26),
              shown: false,
            },
          ],
          ordinaryReadingThread: systemPostReads.has(
            "published-link-reading-return-back",
          ),
        })) ??
        respondToAccount(req, res, url, userId, (name) => events.emit(name), {
          browserToken: "fixture-system-post",
        });
      assert(seen, "Unexpected system permalink fixture request");
      systemPostReads.add(seen);
      return;
    }
    if (await collectionWindow(req, res, url)) return;
    if (await recipientWindow.serve(req, res, url)) return;
    if (url.pathname === `/team/chat/api/v4/channels/${channelId}/bookmarks`) {
      assert.equal(req.method, "POST");
      assert.equal(url.search, "");
      assert(
        req.headers.authorization === "Bearer fixture-prefixed-session",
        "Bookmark creation needs the prefixed fixture account",
      );
      assert.equal(req.headers["connection-id"], "fixture-bookmark-connection");
      assert.equal(req.headers["content-type"], "application/json");
      const fields = {
        type: "link",
        display_name: "Guide",
        link_url: "https://example.invalid/guide",
      };
      assert.deepEqual(await json(req), fields);
      visits.push("create-channel-bookmark");
      const bookmark = { ...fields, id: "k".repeat(26), channel_id: channelId };
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify(bookmark));
      return;
    }
    const accountBookmark = `/team/chat/api/v4/channels/${"w".repeat(26)}/bookmarks`;
    if (
      url.pathname === accountBookmark ||
      url.pathname.startsWith(`${accountBookmark}/`)
    ) {
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers["connection-id"], undefined);
      assert.equal(url.search, "");
      const suffix = url.pathname.slice(accountBookmark.length);
      const own = {
        id: "k".repeat(26),
        channel_id: "w".repeat(26),
        owner_id: userId,
        type: "link",
        display_name: "Guide",
        link_url: "https://example.invalid/guide",
        delete_at: 0,
      };
      const previous = { ...own, id: "v".repeat(26), owner_id: "a".repeat(26) };
      const replacement = {
        ...own,
        id: "r".repeat(26),
        original_id: previous.id,
      };
      const board = {
        ...own,
        id: "b".repeat(26),
        target_id: "t".repeat(26),
        type: "board",
        link_url: "/boards/team/example",
        sort_order: 0,
      };
      let outcome: unknown;
      let status = 200;
      if (!suffix) {
        assert.equal(req.method, "POST");
        assert.deepEqual(await json(req), {
          type: own.type,
          display_name: own.display_name,
          link_url: own.link_url,
        });
        visits.push("account-bookmark-create");
        status = 201;
        outcome = own;
      } else if (suffix === `/${own.id}`) {
        assert.equal(req.method, "PATCH");
        assert.deepEqual(await json(req), { image_url: "", emoji: "" });
        visits.push("account-bookmark-edit");
        outcome = { updated: own };
      } else if (suffix === `/${previous.id}`) {
        assert.equal(req.method, "PATCH");
        assert.deepEqual(await json(req), { display_name: "Revised" });
        visits.push("account-bookmark-replace");
        outcome = {
          updated: { ...replacement, display_name: "Revised" },
          deleted: { ...previous, delete_at: 123 },
        };
      } else if (suffix === `/${board.id}/sort_order`) {
        assert.equal(req.method, "POST");
        assert.equal(await json(req), 0);
        visits.push("account-bookmark-move");
        outcome = [
          board,
          {
            ...own,
            sort_order: 1,
            image_url: "https://[fe80::1%25en0]/icon.png",
          },
        ];
      } else if (suffix === `/${"d".repeat(26)}`) {
        assert.equal(req.method, "DELETE");
        visits.push("account-bookmark-forbidden");
        status = 403;
        outcome = {
          id: "api.context.permissions.app_error",
          status_code: 403,
        };
      } else {
        assert.equal(suffix, `/${replacement.id}`);
        assert.equal(req.method, "DELETE");
        visits.push("account-bookmark-delete");
        outcome = { ...replacement, delete_at: 123 };
      }
      res
        .writeHead(status, { "Content-Type": "application/json" })
        .end(JSON.stringify(outcome));
      return;
    }
    if (url.pathname === "/team/chat/api/v4/reactions") {
      assert.equal(req.method, "POST");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers["content-type"], "application/json");
      const fields = {
        user_id: userId,
        post_id: "p".repeat(26),
        emoji_name: "+1",
      };
      assert.deepEqual(await json(req), fields);
      visits.push("save-post-reaction");
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          ...fields,
          channel_id: channelId,
          create_at: 42,
          update_at: 42,
          delete_at: 0,
          remote_id: "",
        }),
      );
      return;
    }
    if (
      url.pathname ===
      `/team/chat/api/v4/users/me/posts/${"p".repeat(26)}/reactions/%2B1`
    ) {
      assert.equal(req.method, "DELETE");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      assert.equal(url.search, "");
      visits.push("delete-post-reaction");
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ status: "OK" }));
      return;
    }
    const recipientCheck = recipientDmChecks.get(url.pathname);
    if (recipientCheck) {
      assert.equal(req.method, "GET");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      assert.equal(url.search, "");
      assert.equal(await text(req), "");
      visits.push(`remote-recipient-${recipientCheck}`);
      if (recipientCheck === "cancel") {
        res.once("close", () => events.emit("remote-recipient-cancel-closed"));
        events.emit("remote-recipient-cancel-received");
        return;
      }
      if (recipientCheck === "allowed") {
        events.emit("remote-recipient-received");
        await releaseRemoteRecipient;
      }
      res
        .writeHead(
          recipientCheck === "absent"
            ? 404
            : recipientCheck === "expired"
              ? 401
              : 200,
          { "Content-Type": "application/json" },
        )
        .end(JSON.stringify({ can_dm: recipientCheck === "allowed" }));
      return;
    }
    if (
      url.pathname === "/team/chat/api/v4/users" ||
      url.pathname === "/team/chat/api/v4/users/search" ||
      url.pathname === "/api/v4/users/search"
    ) {
      const rootDirectory = url.pathname === "/api/v4/users/search";
      assert.equal(
        req.headers.authorization,
        rootDirectory
          ? "Bearer fixture-root-session"
          : "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      let account: boolean;
      if (url.pathname.endsWith("/search")) {
        assert.equal(req.method, "POST");
        assert.equal(url.search, "");
        const body = await json(req);
        assert.ok(body && typeof body === "object" && "term" in body);
        const remotes =
          typeof body.term === "string" && federatedSearches.get(body.term);
        if (rootDirectory) assert.equal(body.term, "federated");
        if (remotes) {
          assert.deepEqual(body, {
            term: body.term,
            team_id: teamId,
            allow_inactive: false,
            limit: 100,
          });
          visits.push(
            `recipient-search-${rootDirectory ? "root-" : ""}${body.term}`,
          );
          res
            .writeHead(200, {
              "Content-Type": "application/json",
              "X-Version-Id": "12.1.0.123.hash.false",
            })
            .end(
              JSON.stringify([
                ...remotes.map((suffix) => ({
                  id: suffix.repeat(26),
                  username: `remote-${suffix}`,
                  delete_at: 0,
                  remote_id: "n".repeat(26),
                })),
                { id: userId, username: "local", delete_at: 0 },
              ]),
            );
          return;
        }
        account = body.term === "Анна";
        assert.deepEqual(body, {
          term: account ? "Анна" : "ан",
          team_id: teamId,
          allow_inactive: false,
          limit: account ? 100 : 12,
        });
        visits.push(account ? "account-recipient-search" : "recipient-search");
      } else {
        assert.equal(req.method, "GET");
        account = url.searchParams.get("page") === "2";
        assert.deepEqual(Object.fromEntries(url.searchParams), {
          in_team: teamId,
          active: "true",
          page: account ? "2" : "1",
          per_page: account ? "100" : "20",
        });
        assert.equal(await text(req), "");
        visits.push(account ? "account-recipient-page" : "recipient-page");
      }
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify([
          {
            id: account ? "a".repeat(26) : userId,
            username: "anna",
            first_name: "Анна",
            delete_at: 0,
          },
        ]),
      );
      return;
    }
    const collection = await collections(req, res, url);
    if (collection) {
      visits.push(collection);
      return;
    }
    if (url.pathname === "/api/v4/users/username/fixture%3Aremote") {
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, "Bearer fixture-root-session");
      visits.push("unseen-remote-recipient");
      res
        .writeHead(404, { "Content-Type": "application/json" })
        .end('{"status_code":404}');
      return;
    }
    if (
      url.pathname === "/team/chat/api/v4/users/autocomplete" ||
      url.pathname === "/team/chat/secondary/api/v4/users/autocomplete"
    ) {
      assert.equal(req.method, "GET");
      assert.equal(req.headers.cookie, undefined);
      const peer = url.pathname.includes("/secondary/");
      assert.equal(
        req.headers.authorization,
        peer
          ? "Bearer fixture-second-session"
          : "Bearer fixture-prefixed-session",
      );
      const name = url.searchParams.get("name");
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        in_team: "t".repeat(26),
        in_channel: "c".repeat(26),
        name,
        limit: "25",
      });
      if (peer) {
        assert.equal(name, "И +&");
        visits.push("mention-denied");
        res
          .writeHead(403, { "Content-Type": "application/json" })
          .end('{"message":"denied"}');
        return;
      }
      if (name === "mention-cancel-body" || name === "mention-close") {
        visits.push(name);
        hold(name, req, res);
        return;
      }
      const replies = new Map<string, object>([
        [
          "И +&",
          {
            users: [
              {
                id: "z".repeat(26),
                username: "zeta",
                first_name: "Zeta",
                last_name: "Name",
                email: "hidden@example.test",
              },
              {
                id: "a".repeat(26),
                username: "alice:remote",
                remote_id: "r".repeat(26),
                props: { RemoteUsername: "alice" },
              },
            ],
            out_of_channel: [{ id: "o".repeat(26), username: "other" }],
          },
        ],
        ["", { users: [] }],
        ["malformed", { out_of_channel: [] }],
        ["unsafe", { users: [{ id: "u".repeat(26), username: "bad @here" }] }],
      ]);
      const result = name === null ? undefined : replies.get(name);
      assert(result, "Unexpected signed mention prefix");
      visits.push(`mention-response:${name}`);
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(result));
      return;
    }
    if (url.pathname === "/team/chat/api/v4/users/username/recipient-hold") {
      assert.equal(req.method, "GET");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      visits.push("recipient-hold");
      hold("recipient-hold", req, res);
      return;
    }
    const recipientRoute = recipientRoutes.get(url.pathname);
    if (recipientRoute) {
      assert.equal(req.method, "GET");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(url.search, "");
      visits.push(recipientRoute.visit);
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(recipientRoute.body));
      return;
    }
    const exactProfile = exactProfiles.get(url.pathname);
    if (exactProfile) {
      assert.equal(req.method, "GET");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      visits.push(exactProfile);
      const absent = exactProfile === "remote-username";
      res
        .writeHead(absent ? 404 : 200, { "Content-Type": "application/json" })
        .end(
          JSON.stringify(
            absent ? { status_code: 404 } : { id: userId, username: "fixture" },
          ),
        );
      return;
    }
    if (
      url.pathname ===
      `/team/chat/api/v4/users/${omittedProfileSample.formerId}`
    ) {
      assert.equal(req.method, "GET");
      assert.equal(url.search, "");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      visits.push("profile-former-alias-owner");
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          id: omittedProfileSample.formerId,
          username: omittedProfileSample.username,
          first_name: "Former owner",
          update_at: 123,
        }),
      );
      return;
    }
    if (url.pathname === `/team/chat/api/v4/users/${omittedProfileSample.id}`) {
      assert.equal(req.method, "GET");
      assert.equal(url.search, "");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      visits.push("profile-exact-refused");
      res
        .writeHead(403, { "Content-Type": "application/json" })
        .end(JSON.stringify({ status_code: 403 }));
      return;
    }
    if (url.pathname === "/team/chat/api/v4/users/usernames") {
      assert.equal(req.method, "POST");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers["content-type"], "application/json");
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const names = JSON.parse(Buffer.concat(chunks).toString());
      if (Array.isArray(names) && names.length === 1) {
        const [name] = names;
        if (name === omittedProfileSample.unavailableUsername) {
          visits.push("profile-batch-name-failed");
          res
            .writeHead(503, { "Content-Type": "application/json" })
            .end(JSON.stringify({ status_code: 503 }));
          return;
        }
        assert.equal(name, omittedProfileSample.username);
        visits.push("profile-batch-name-saved");
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify([
            {
              id: omittedProfileSample.id,
              username: name,
              update_at: 123,
              is_bot: true,
              bot_description: omittedProfileSample.description,
            },
          ]),
        );
        return;
      }
      assert.deepEqual(names, ["unknown", "fixture"]);
      visits.push("profiles-by-name");
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify([fixtureProfile]));
      return;
    }
    if (url.pathname === `/team/chat/api/v4/users/${userId}/image`) {
      assert.equal(req.method, "GET");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      const revision = url.searchParams.get("_");
      const name = pendingProfileImages.get(revision ?? "");
      if (name) {
        if (name === "profile-image-network") profileImageSocket = req.socket;
        visits.push(name);
        hold(name, req, res);
        res
          .writeHead(200, { "Content-Type": "image/png" })
          .write(Buffer.from([0x89, 0x50]));
        return;
      }
      assert([null, "-23"].includes(revision));
      visits.push(revision ? "account-profile-image" : "profile-image");
      res
        .writeHead(200, { "Content-Type": "image/png" })
        .end(
          readFileSync(
            new URL(
              "../../src-tauri/icons/linux/hicolor/48x48/apps/ummka.png",
              import.meta.url,
            ),
          ),
        );
      return;
    }
    if (
      signedImageFixture(
        req,
        res,
        "/team/chat/api/v4/",
        "Bearer fixture-prefixed-session",
      )
    )
      return;
    const teamImage = url.pathname.match(
      /^\/team\/chat(\/command-suggestions-peer|\/image-lifetime)?\/api\/v4\/teams\/([A-Za-z0-9]{26})\/image$/,
    );
    if (teamImage) {
      const [, scope, team] = teamImage;
      assert.equal(team, teamId);
      assert.equal(req.method, "GET");
      if (scope === "/image-lifetime") {
        assert.match(
          req.headers.authorization ?? "",
          /^Bearer fixture-team-image-(owner|peer)$/,
        );
      } else {
        assert.equal(
          req.headers.authorization,
          scope
            ? "Bearer fixture-command-suggestions-peer"
            : "Bearer fixture-prefixed-session",
        );
      }
      assert.equal(req.headers.cookie, undefined);
      assert.equal(await text(req), "");
      const version = url.searchParams.get("_");
      assert.equal(url.search, `?_=${version}`);
      if (scope === "/command-suggestions-peer") {
        assert.equal(version, "23");
        visits.push("denied-team-image");
        res
          .writeHead(403, { "Content-Type": "application/json" })
          .end(JSON.stringify({ status_code: 403 }));
        return;
      }
      if (version === "28" || version === "29") {
        visits.push("invalid-team-image-" + version);
        res
          .writeHead(200, {
            "Content-Type": "image/png",
            ETag: version === "28" ? ["28", "0"] : "29",
          })
          .end(
            version === "29"
              ? "broken"
              : readFileSync(
                  new URL(
                    "../../src-tauri/icons/linux/hicolor/48x48/apps/ummka.png",
                    import.meta.url,
                  ),
                ),
          );
        return;
      }
      if (version === "23" || version === "27") {
        if (scope === "/image-lifetime")
          visits.push(
            req.headers.authorization === "Bearer fixture-team-image-peer"
              ? "peer-team-image-generation"
              : "owner-team-image-generation",
          );
        else
          visits.push(
            version === "27" ? "team-image-resource" : "signed-team-image",
          );
        if (version === "23") {
          // A new Android menu element can have the shared URL before it has pixels.
          await new Promise((resolve) => setTimeout(resolve, 120));
        }
        res
          .writeHead(200, { "Content-Type": "image/png", ETag: version })
          .end(
            readFileSync(
              new URL(
                "../../src-tauri/icons/linux/hicolor/48x48/apps/ummka.png",
                import.meta.url,
              ),
            ),
          );
        return;
      }
      const pending = pendingTeamImages.get(version ?? "");
      assert.ok(pending);
      const [name, etag] = pending;
      visits.push(name);
      hold(name, req, res);
      res
        .writeHead(200, { "Content-Type": "image/png", ETag: etag })
        .write(Buffer.from([0x89, 0x50]));
      return;
    }
    if (refresh.handle(req, res, url)) return;
    if (cardRace.handle(req, res, url)) return;
    if (url.pathname === "/team/chat/api/v4/roles/names") {
      assert.equal(req.method, "POST");
      assert.equal(url.search, "");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      assert.equal(req.headers["content-type"], "application/json");
      const names = await json(req);
      if (Array.isArray(names) && names.length === 1) {
        assert.deepEqual(names, ["fixture_missing"]);
        visits.push("absent-roles");
        res.writeHead(200, { "Content-Type": "application/json" }).end("null");
        return;
      }
      if (Array.isArray(names) && names.includes("system_user")) {
        assert.deepEqual([...names].sort(), [
          "channel_user",
          "custom_writer",
          "system_user",
          "team_guest",
        ]);
        visits.push("saved-role-definitions");
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify([
            {
              name: "channel_user",
              permissions: [
                "create_post",
                "manage_public_channel_properties",
                "delete_public_channel",
              ],
            },
            { name: "system_user", permissions: ["create_direct_channel"] },
            { name: "team_guest", permissions: [] },
          ]),
        );
        return;
      }
      assert.deepEqual(names, ["team_guest", "channel_user"]);
      visits.push("role-definitions");
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify([
          {
            name: "channel_user",
            display_name: "Channel member",
            scheme_managed: true,
            permissions: ["read_channel", "create_post"],
          },
          {
            name: "team_guest",
            display_name: "Team guest",
            scheme_managed: true,
            permissions: [],
          },
        ]),
      );
      return;
    }
    if (url.pathname.startsWith("/offline-history/")) {
      offlineHistoryRequests++;
      res.writeHead(503, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          id: "fixture.unavailable",
          message: "Offline history fixture",
          status_code: 503,
        }),
      );
      return;
    }
    if (url.pathname.startsWith("/conversation-visibility/")) {
      assert.equal(req.method, "GET");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-conversation-visibility",
      );
      assert.equal(req.headers.cookie, undefined);
      assert.equal(await text(req), "");
      const path = url.pathname.replace(
        "/conversation-visibility/",
        "/team/chat/",
      );
      if (
        path ===
        `/team/chat/api/v4/users/me/preferences/group_channel_show/name/${groupId}`
      ) {
        assert.equal(url.search, "");
        visits.push("read-known-visibility-signed-out");
        hold("conversation-visibility-signed-out", req, res);
        return;
      }
      const fixture = teamReads.get(path + url.search);
      assert.ok(fixture);
      res
        .writeHead(fixture.status ?? 200, {
          "Content-Type": "application/json",
        })
        .end(JSON.stringify(fixture.body));
      return;
    }
    const commandRead = url.pathname.match(
      /^\/team\/chat(\/command-suggestions-peer)?\/api\/v4\/teams\/([A-Za-z0-9]{26})\/commands\/(autocomplete|autocomplete_suggestions)$/,
    );
    if (commandRead) {
      const [, peer, team, operation] = commandRead;
      assert.equal(req.method, "GET");
      assert.equal(
        req.headers.authorization,
        peer
          ? "Bearer fixture-command-suggestions-peer"
          : "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      assert.equal(await text(req), "");
      const reply = (body: unknown, code = 200) =>
        res
          .writeHead(code, { "Content-Type": "application/json" })
          .end(JSON.stringify(body));
      if (operation === "autocomplete") {
        assert.equal(url.search, "");
        if (peer) {
          assert.equal(team, teamId);
          visits.push("command-catalog-secondary");
          reply([{ trigger: "secondary" }]);
        } else if (team === "n".repeat(26)) {
          visits.push("command-catalog-refused");
          reply(
            { id: "api.context.permissions.app_error", status_code: 403 },
            403,
          );
        } else {
          assert.equal(team, teamId);
          visits.push("command-catalog-readable");
          reply([
            { trigger: "help", id: "", auto_complete: true },
            {
              trigger: "release",
              icon_url: "https://example.test/command.png",
              autocomplete_icon_data: "catalog-icon",
            },
          ]);
        }
        return;
      }
      const input = url.searchParams.get("user_input");
      const rootId = url.searchParams.get("root_id");
      assert.equal(team, teamId);
      assert.equal(peer, undefined);
      assert.deepEqual(
        [...url.searchParams],
        [
          ["user_input", input],
          ["channel_id", "c".repeat(26)],
          ...(rootId === null ? [] : [["root_id", "r".repeat(26)]]),
        ],
      );
      if (input === "/held") {
        visits.push("command-suggestions-cancelled");
        hold("command-suggestions-held", req, res);
        return;
      }
      if (input === "/missing") {
        visits.push("command-suggestions-empty");
        reply([]);
        return;
      }
      assert.equal(input, "/Release  N+✓  ");
      const note = { Complete: "Release  N+✓  notes ", Suggestion: "notes" };
      visits.push(
        rootId ? "command-suggestions-thread" : "command-suggestions-channel",
      );
      reply(
        rootId
          ? [
              {
                ...note,
                Description: "Notes in the current thread",
                IconData: "suggestion-icon",
              },
              { Complete: "Release  N+✓  ", Suggestion: "", Hint: "[text]" },
            ]
          : [note],
      );
      return;
    }
    const visibilityRoute = "/team/chat/api/v4/users/me/preferences/";
    const directPreference =
      url.pathname ===
      `${visibilityRoute}direct_channel_show/name/${directPartner}`;
    if (
      directPreference ||
      url.pathname === `${visibilityRoute}group_channel_show/name/${groupId}`
    ) {
      assert.equal(req.method, "GET");
      assert.equal(url.search, "");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      assert.equal(await text(req), "");
      const attempt = directPreference
        ? ++directVisibilityReads
        : ++groupVisibilityReads;
      const names = directPreference
        ? [
            "direct",
            "missing",
            "direct-duplicate-held",
            "direct-duplicate-first",
          ]
        : [
            "group",
            "denied",
            "invalid",
            "abort",
            "group-after-sign-out",
            "stale",
            "before-open-ack",
            "reconcile-retired",
            "while-reserved",
            "group-duplicate-held",
            "group-duplicate-first",
          ];
      const name = names[attempt - 1];
      assert.ok(name, "Each visibility read should have exactly one request");
      visits.push(`read-known-visibility-${name}`);
      if (name === "abort") {
        hold("conversation-visibility-abort", req, res);
        return;
      }
      const row = {
        user_id: userId,
        category: directPreference
          ? "direct_channel_show"
          : "group_channel_show",
        name: directPreference ? directPartner : groupId,
        value: directPreference || groupShown ? "true" : "false",
      };
      if (name === "stale") {
        hold("conversation-visibility-stale", req, res);
        await releaseVisibilityStale;
      }
      const duplicateStage = `visibility-${name}`;
      const releaseDuplicate = duplicateVisibilityReleases.get(duplicateStage);
      if (releaseDuplicate) {
        hold(duplicateStage, req, res);
        await releaseDuplicate;
      }
      const status = name === "missing" ? 400 : name === "denied" ? 403 : 200;
      const body =
        status === 200
          ? name === "invalid"
            ? { ...row, value: false }
            : row
          : {
              id:
                status === 400
                  ? "app.preference.get.app_error"
                  : "api.context.permissions.app_error",
              message: "Fixture preference could not be read",
              status_code: status,
            };
      res
        .writeHead(status, { "Content-Type": "application/json" })
        .end(JSON.stringify(body));
      return;
    }
    if (
      url.pathname === "/team/chat/api/v4/users/me/preferences" &&
      req.method === "PUT"
    ) {
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      assert.equal(url.search, "");
      const prefs = await json(req);
      assert.ok(Array.isArray(prefs));
      if (prefs[0]?.category === "sidebar_settings") {
        const { value } = prefs[0];
        assert.deepEqual(prefs, [
          {
            user_id: userId,
            category: "sidebar_settings",
            name:
              value === "false"
                ? "show_unread_section"
                : "limit_visible_dms_gms",
            value,
          },
        ]);
        visits.push(`sidebar-display-setting-${value}`);
        switch (value) {
          case "10":
            res
              .writeHead(403, { "Content-Type": "application/json" })
              .end(
                '{"id":"api.context.permissions.app_error","status_code":403}',
              );
            break;
          case "15":
            res
              .writeHead(200, { "Content-Type": "application/json" })
              .end("{}");
            break;
          case "20":
            sidebarLimit = value;
            res.destroy();
            break;
          case "40":
            hold("sidebar-display-setting-retire", req, res);
            break;
          case "false":
            sidebarGrouping = value;
            res
              .writeHead(200, { "Content-Type": "application/json" })
              .end('{"status":"OK"}');
            break;
          default:
            assert.fail(`Unexpected sidebar display setting ${value}`);
        }
        return;
      }
      if (prefs[0]?.value === "false") {
        assert.deepEqual(prefs, [
          {
            user_id: userId,
            category: "group_channel_show",
            name: groupId,
            value: "false",
          },
        ]);
        groupCloseAttempts++;
        if (groupCloseAttempts === 1) {
          assert.equal(groupShown, true);
          visits.push("hide-known-group-denied");
          res
            .writeHead(403, { "Content-Type": "application/json" })
            .end('{"status_code":403}');
        } else if (groupCloseAttempts === 2) {
          assert.equal(groupShown, true);
          visits.push("hide-known-group-incomplete");
          res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
        } else if (groupCloseAttempts === 3) {
          assert.equal(groupShown, true);
          visits.push("hide-known-group-unconfirmed");
          groupShown = false;
          res.destroy();
        } else if (groupCloseAttempts === 4) {
          visits.push("hide-known-group-confirmed");
          res
            .writeHead(200, { "Content-Type": "application/json" })
            .end('{"status":"OK"}');
        } else if (groupCloseAttempts === 5) {
          visits.push("hide-known-group-retire");
          res.once("close", () =>
            events.emit("known-conversation-close-retire-closed"),
          );
          events.emit("known-conversation-close-retire-received");
        } else {
          assert.equal(groupShown, true);
          groupShown = false;
          visits.push("hide-stored-group");
          res
            .writeHead(200, { "Content-Type": "application/json" })
            .end('{"status":"OK"}');
        }
        return;
      }
      const stamp = prefs[1]?.value;
      assert.equal(typeof stamp, "string");
      assert.match(stamp, /^[1-9]\d+$/);
      assert.deepEqual(prefs, [
        {
          user_id: userId,
          category: "group_channel_show",
          name: groupId,
          value: "true",
        },
        {
          user_id: userId,
          category: "channel_open_time",
          name: groupId,
          value: stamp,
        },
      ]);
      if (groupCloseAttempts === 5) {
        hold("conversation-visibility-open-time", req, res);
        await releaseVisibilityOpenTime;
      }
      groupOpenedAt = stamp;
      groupShown = true;
      if (groupCloseAttempts === 7) {
        visits.push("show-stored-group-held");
        hold("conversation-visibility-busy", req, res);
        return;
      }
      visits.push(
        groupCloseAttempts < 5 ? "show-known-group" : "show-stored-group",
      );
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end('{"status":"OK"}');
      return;
    }
    const customCategory = "m".repeat(26);
    const sourceCategory = "n".repeat(26);
    const movingChannel = "x".repeat(26);
    const retainedChannel = "y".repeat(26);
    const unlistedChannel = "z".repeat(26);
    const builtin = `direct_messages_${userId.toLowerCase()}_${teamId.toLowerCase()}`;
    const categoryRoute = `/team/chat/api/v4/users/me/teams/${teamId}/channels/categories`;
    const moved = categoryStage === "moved" || categoryStage === "ordered";
    const launch = {
      id: customCategory,
      type: "custom",
      user_id: userId,
      team_id: teamId,
      display_name: categoryStage === "created" ? "Launch" : "Updated launch",
      channel_ids: moved
        ? [channelId, movingChannel, unlistedChannel]
        : [channelId, unlistedChannel],
      sort_order: 10,
      sorting: moved ? "manual" : "",
      collapsed: false,
      muted: true,
    };
    const source = {
      ...launch,
      id: sourceCategory,
      display_name: "Unlisted",
      channel_ids: moved ? [retainedChannel] : [movingChannel, retainedChannel],
      sort_order: 20,
      sorting: "",
      muted: false,
    };
    if (
      categoryStage !== "absent" &&
      url.pathname === categoryRoute &&
      req.method === "GET"
    ) {
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      visits.push("full-personal-categories");
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          order: [customCategory, sourceCategory],
          categories: [source, launch],
        }),
      );
      return;
    }
    if (url.pathname === categoryRoute && req.method === "POST") {
      assert.equal(categoryStage, "absent");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      assert.equal(req.headers["content-type"], "application/json");
      const body = {
        user_id: userId,
        team_id: teamId,
        display_name: "Launch",
        channel_ids: [channelId],
      };
      assert.deepEqual(await json(req), body);
      categoryStage = "created";
      visits.push("create-custom-category");
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ ...body, id: customCategory, type: "custom" }));
      return;
    }
    if (
      (url.pathname === categoryRoute ||
        url.pathname === `${categoryRoute}/order`) &&
      req.method === "PUT"
    ) {
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      assert.equal(req.headers["content-type"], "application/json");
      const reorder = url.pathname.endsWith("/order");
      assert.equal(categoryStage, reorder ? "moved" : "edited");
      const result = reorder
        ? [sourceCategory, customCategory]
        : [
            { ...source, channel_ids: [retainedChannel] },
            {
              ...launch,
              channel_ids: [channelId, movingChannel, unlistedChannel],
              sorting: "manual",
            },
          ];
      assert.deepEqual(await json(req), result);
      categoryStage = reorder ? "ordered" : "moved";
      visits.push(
        reorder ? "order-personal-categories" : "move-personal-channels",
      );
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(result));
      return;
    }
    if (
      url.pathname === `${categoryRoute}/${builtin}` ||
      url.pathname === `${categoryRoute}/${customCategory}`
    ) {
      assert.equal(url.search, "");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      let result: Record<string, unknown>;
      if (url.pathname.endsWith(builtin)) {
        assert.equal(req.method, "PUT");
        assert.equal(req.headers["content-type"], "application/json");
        result = {
          id: builtin,
          team_id: teamId,
          user_id: userId,
          type: "direct_messages",
          channel_ids: [channelId],
          collapsed: true,
        };
        assert.deepEqual(await json(req), result);
        visits.push("collapse-sidebar-category");
      } else if (req.method === "PUT") {
        assert.equal(categoryStage, "created");
        assert.equal(req.headers["content-type"], "application/json");
        result = { ...launch, display_name: "Updated launch" };
        assert.deepEqual(await json(req), result);
        categoryStage = "edited";
        visits.push("edit-personal-category");
      } else {
        assert.equal(req.method, "DELETE");
        assert.equal(categoryStage, "ordered");
        assert.equal(await text(req), "");
        categoryStage = "absent";
        result = { status: "OK" };
        visits.push("remove-sidebar-category");
      }
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(result));
      return;
    }
    const readThread = await respondToThreadRead(req, res, url, teamId);
    if (readThread) {
      visits.push(readThread);
      return;
    }
    const observation = `/team/chat/api/v4/users/me/teams/${teamId}/threads`;
    const observedRoot = url.pathname.slice(observation.length + 1);
    const threadRoot = "p".repeat(26);
    const directRoot = "b".repeat(26);
    const pendingRoot = "h".repeat(26);
    const missingRoot = "z".repeat(26);
    if (
      url.pathname.startsWith(`${observation}/`) &&
      [threadRoot, directRoot, pendingRoot, missingRoot].includes(observedRoot)
    ) {
      assert.equal(req.method, "GET");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      assert.equal(await text(req), "");
      const missing = observedRoot === missingRoot;
      const direct = observedRoot === directRoot;
      const pending = observedRoot === pendingRoot;
      const variant = req.headers["x-test-case"];
      const extended = url.search === "?extended=true";
      if (missing || variant || direct || pending) assert.equal(url.search, "");
      else if (url.search)
        assert.equal(
          url.search,
          extended ? "?extended=true" : "?extended=false",
        );
      let name: string;
      if (variant) name = `observe-thread-${variant}`;
      else if (missing) name = "observe-thread-missing";
      else if (pending) name = "observe-account-thread-body";
      else if (direct) name = "observe-account-dm";
      else if (!url.search) name = "observe-account-thread";
      else
        name = extended ? "observe-thread-extended" : "observe-thread-compact";
      visits.push(name);
      if (held.has(name)) {
        hold(name, req, res);
        return;
      }
      res.writeHead(missing ? 404 : 200, {
        "Content-Type": "application/json",
      });
      res.end(
        JSON.stringify(
          missing
            ? {
                id: "app.user.get_threads_for_user.not_found",
                status_code: 404,
              }
            : {
                id: observedRoot,
                delete_at: 0,
                post: {
                  id: observedRoot,
                  channel_id: direct ? "d".repeat(26) : channelId,
                  root_id: "",
                  delete_at: 0,
                  message: "Observed root",
                },
                last_viewed_at: 1700000000121,
                unread_replies: 3,
                unread_mentions: 2,
                participants: [
                  { id: userId, ...(extended && { username: "fixture" }) },
                ],
              },
        ),
      );
      return;
    }
    if (
      url.pathname === "/team/chat/api/v4/channels/direct" ||
      url.pathname === "/team/chat/api/v4/channels/group"
    ) {
      const direct = url.pathname.endsWith("/direct");
      assert.equal(req.method, "POST");
      assert.equal(url.search, "");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      const ids = await json(req);
      assert.ok(Array.isArray(ids));
      const byAccount = ids[0] === userId && ids.length > 1;
      const peers = ["x".repeat(26), "y".repeat(26)];
      const members = direct
        ? [userId, byAccount ? peers[0] : userId]
        : [userId, ...peers];
      assert.deepEqual(ids, byAccount ? members : direct ? [userId] : peers);
      const event = direct
        ? "open-self-conversation"
        : "open-group-conversation";
      visits.push(
        byAccount
          ? direct
            ? "account-direct-conversation"
            : "account-group-conversation"
          : event,
      );
      const name = direct
        ? [...members].sort().join("__")
        : createHash("sha1")
            .update([...members].sort().join(""))
            .digest("hex");
      res.writeHead(201, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          id: (direct ? "d" : "g").repeat(26),
          delete_at: 0,
          name,
          team_id: "",
          type: direct ? "D" : "G",
        }),
      );
      return;
    }
    const threadList = await respondToThreadList(
      req,
      res,
      url,
      teamId,
      channelId,
      userId,
    );
    if (threadList) {
      visits.push(threadList);
      return;
    }
    if (
      url.pathname ===
      `/team/chat/api/v4/users/me/teams/${teamId}/threads/${"p".repeat(26)}/following`
    ) {
      assert(req.method === "PUT" || req.method === "DELETE");
      assert.equal(url.search, "");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      assert.equal(await text(req), "");
      visits.push(req.method === "PUT" ? "follow-thread" : "unfollow-thread");
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ status: "OK" }));
      return;
    }
    const draftUpload = await draftWorkspace.respond(req, res, url);
    if (draftUpload) {
      visits.push(draftUpload);
      return;
    }
    const composerUpload = await composerUploads(req, res, url);
    if (composerUpload) {
      visits.push(composerUpload);
      return;
    }
    const mutation = await respondToPostMutation(
      req,
      res,
      url,
      channelId,
      userId,
      submissions,
    );
    if (mutation) {
      visits.push(mutation);
      return;
    }
    const notificationRoom = "c".repeat(26);
    const memberPath = `/browser-action-check/api/v4/channels/${notificationRoom}/members/me`;
    if (
      url.pathname === memberPath ||
      url.pathname === memberPath + "/notify_props"
    ) {
      assert.equal(req.headers.authorization, "Bearer fixture-browser-action");
      assert.equal(req.headers.cookie, undefined);
      assert.equal(url.search, "");
      if (url.pathname === memberPath) {
        assert.equal(req.method, "GET");
        visits.push("notification-member");
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            channel_id: notificationRoom,
            user_id: "f".repeat(26),
            notify_props: {
              desktop_notification_sound: "Starling",
              ...(visits.includes("notification-save")
                ? { push: "none", desktop_sound: "off" }
                : { desktop_sound: "on" }),
            },
          }),
        );
      } else {
        assert.equal(req.method, "PUT");
        const body: Buffer[] = [];
        for await (const chunk of req) body.push(chunk);
        assert.deepEqual(JSON.parse(Buffer.concat(body).toString()), {
          push: "none",
          desktop_sound: "off",
        });
        const retry = visits.includes("notification-reject");
        assert(!visits.includes("notification-save"));
        visits.push(retry ? "notification-save" : "notification-reject");
        res
          .writeHead(retry ? 200 : 503, { "Content-Type": "application/json" })
          .end(
            JSON.stringify(
              retry
                ? { status: "OK" }
                : { message: "Temporary fixture failure" },
            ),
          );
      }
      return;
    }
    if (
      searchStep &&
      url.pathname === `/browser-action-check/api/v4/posts/${systemRoot}/info`
    ) {
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, "Bearer fixture-browser-action");
      assert.equal(url.search, "");
      assert(!visits.includes("search-step-pending-read"));
      visits.push("search-step-pending-read");
      res.once("close", searchStep.close.resolve);
      searchStep.arrival.resolve();
      return;
    }
    const workspace = await respondToWorkspace(
      req,
      res,
      url,
      userId,
      visits.includes("allow-design-posts"),
      {
        joinedPublicRoom: visits.includes("directory-join"),
        exerciseQuickSwitch: !!androidIme,
        signedEvents: !!androidIme,
        maxFileSize: androidIme ? undefined : "8192",
        directoryQueryPurpose: visits.includes("directory-query")
          ? "Updated release announcements"
          : undefined,
        acceptedThreadReply:
          visits.includes("live-window-send-reply") ||
          composerReply !== undefined,
        visible: liveVisibility,
      },
    );
    if (workspace) {
      if (workspace === "live-window-command-repeat")
        await eventWindow.commandReply();
      if (workspace === "live-roles" && reconnectingDesignRoles) {
        const reads = visits.filter(
          (visit) => visit === "design-reconnect-profile",
        ).length;
        // Language and time zone refreshes can read the same profile concurrently.
        assert(
          reads >= 1 && reads <= 3,
          `Expected the profile read for the Design roles and up to two display refreshes, got ${reads}`,
        );
        visits.push("design-reconnect-roles");
        reconnectingDesignRoles = false;
        return;
      }
      if (workspace === "composer-send-reply")
        composerReply = "awaiting-follow-source";
      if (
        workspace === "live-window-follow-source" &&
        composerReply === "awaiting-follow-source"
      ) {
        composerReply = "following";
        const reply = "composer-reply-follow-source";
        visits.push(reply);
        events.emit(`${reply}-received`);
        return;
      }
      // Viewing a wide channel also reads its count. Route checks apply to every request.
      if (
        workspace !== "background-thread-totals" &&
        workspace !== "live-own-presence" &&
        workspace !== "live-own-presence-write" &&
        workspace !== "live-own-presence-readback" &&
        workspace !== "live-own-presence-dnd" &&
        (![
          "live-timezones",
          "info-channel-members",
          "post-presence-peer-profile",
          "post-presence-peer-read",
        ].includes(workspace) ||
          !visits.includes(workspace))
      )
        visits.push(workspace);
      if (workspace === "live-thread-from-reply-down") events.emit(workspace);
      return;
    }
    const account = respondToAccount(
      req,
      res,
      url,
      userId,
      (name) => events.emit(name),
      { multipleBrowserTeams: true, emptyBrowserTeams },
    );
    if (account) {
      if (
        account !== "workspace-command-catalog" &&
        account !== "history-followed-catalog"
      ) {
        visits.push(
          reconnectingDesignRoles && account === "browser-action-confirmed"
            ? "design-reconnect-profile"
            : account,
        );
      }
      return;
    }
    if (url.pathname === "/team/chat/api/v4/commands/execute") {
      assert.equal(req.method, "POST");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      assert.equal(url.search, "");
      const command = await json(req);
      assert(command && typeof command === "object" && "root_id" in command);
      const saved = command.root_id === "k".repeat(26);
      assert.deepEqual(command, {
        channel_id: channelId,
        team_id: teamId,
        root_id: (saved ? "k" : "r").repeat(26),
        command: saved ? "/release --Saved" : "/release --Status",
      });
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          response_type: "ephemeral",
          text: "Fixture status",
          username: "Integration",
          channel_id: channelId,
          icon_url: "",
          type: "",
          props: null,
          goto_location: "",
          trigger_id: "",
          skip_slack_parsing: false,
          attachments: null,
          extra_responses: null,
        }),
      );
      visits.push(saved ? "saved-slash-command" : "signed-slash-command");
      return;
    }
    if (
      url.pathname === "/team/chat/api/v4/groups" ||
      url.pathname === "/api/v4/groups"
    ) {
      const prefixed = url.pathname.startsWith("/team/chat/");
      assert.equal(req.method, "GET");
      assert.equal(req.headers.cookie, undefined);
      assert.equal(
        req.headers.authorization,
        prefixed
          ? "Bearer fixture-prefixed-session"
          : "Bearer fixture-root-session",
      );
      assert.deepEqual(
        Object.fromEntries(url.searchParams),
        prefixed
          ? {
              q: "release qa",
              page: "0",
              per_page: "60",
              filter_allow_reference: "true",
              include_member_count: "true",
            }
          : { q: "absent", filter_allow_reference: "true" },
      );
      const result = prefixed
        ? [
            {
              id: "g".repeat(26),
              name: "release-qa",
              display_name: "Release QA",
              source: "custom",
              remote_id: null,
              allow_reference: true,
              member_count: 7,
            },
            {
              id: "h".repeat(26),
              name: "qa",
              display_name: "Release QA Directory",
              source: "ldap",
              remote_id: "directory-record",
              allow_reference: true,
              member_count: 3,
            },
          ]
        : [];
      visits.push(prefixed ? "group-directory-page" : "group-directory-empty");
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(result));
      return;
    }
    const associations = respondToGroupAssociations(
      req,
      res,
      url,
      teamId,
      channelId,
    );
    if (associations) {
      visits.push(associations);
      return;
    }
    const groupAudience = respondToGroupAudience(req, res, url, channelId);
    if (groupAudience) {
      visits.push(groupAudience);
      return;
    }
    if (url.pathname === `/team/chat/api/v4/channels/${channelId}/timezones`) {
      assert.equal(req.method, "GET");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      assert.equal(url.search, "");
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(["Europe/Moscow", "Asia/Tokyo"]));
      visits.push("broadcast-timezones");
      return;
    }
    const stats =
      url.pathname === `/team/chat/api/v4/channels/${channelId}/stats`;
    if (stats || url.pathname === `/api/v4/channels/${channelId}/timezones`) {
      assert.equal(req.method, "GET");
      assert.equal(req.headers.cookie, undefined);
      assert.equal(
        req.headers.authorization,
        stats
          ? "Bearer fixture-prefixed-session"
          : "Bearer fixture-root-session",
      );
      assert.equal(url.search, stats ? "?exclude_files_count=true" : "");
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify(
          stats
            ? {
                channel_id: channelId,
                member_count: 30,
                guest_count: 3,
                pinnedpost_count: 5,
                files_count: -1,
              }
            : null,
        ),
      );
      visits.push(stats ? "channel-stats" : "channel-timezones");
      return;
    }
    const navigationPost = "y".repeat(26);
    const navigationRoute = `/team/chat/api/v4/posts/${navigationPost}`;
    if (
      url.pathname === navigationRoute ||
      url.pathname === navigationRoute + "/info"
    ) {
      const info = url.pathname.endsWith("/info");
      assert.equal(req.method, "GET");
      assert.equal(url.search, "");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      const channel = "l".repeat(26);
      if (!info)
        assert(
          scopedChannelJoined,
          "A linked post was read before the confirmed membership",
        );
      const body = info
        ? {
            channel_id: channel,
            channel_type: "O",
            channel_display_name: "Known channel",
            has_joined_channel: scopedChannelJoined,
            team_id: teamId,
            team_type: "O",
            team_display_name: "Known team",
            has_joined_team: true,
          }
        : {
            id: navigationPost,
            channel_id: channel,
            user_id: userId,
            root_id: "",
            type: "",
            create_at: 1100,
            update_at: 1100,
            edit_at: 0,
            delete_at: 0,
            message: "Joined from a permalink",
            hashtags: "",
            is_pinned: false,
          };
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(body));
      visits.push(
        info
          ? scopedChannelJoined
            ? "scope-joined-info"
            : "scope-absent-info"
          : "scope-linked-post",
      );
      return;
    }
    const scoped =
      /^\/team\/chat\/api\/v4\/channels\/(l{26}|w{26})\/members(?:\/([^/]+))?$/.exec(
        url.pathname,
      );
    if (scoped) {
      const join = scoped[2] === undefined;
      assert.equal(url.search, "");
      assert.equal(req.method, join ? "POST" : "DELETE");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      if (join) {
        assert.equal(req.headers["content-type"], "application/json");
        assert.deepEqual(await json(req), { user_id: userId });
      } else assert.equal(scoped[2], userId);
      res
        .writeHead(join ? 201 : 200, { "Content-Type": "application/json" })
        .end(
          JSON.stringify(
            join
              ? { user_id: userId, channel_id: scoped[1] }
              : { status: "OK" },
          ),
        );
      if (scoped[1] === "l".repeat(26)) scopedChannelJoined = join;
      visits.push(join ? "scoped-channel-join" : "scoped-channel-leave");
      return;
    }
    const ownTeam = `/team/chat/api/v4/teams/${teamId}/members`;
    if (url.pathname === ownTeam || url.pathname === `${ownTeam}/${userId}`) {
      const join = url.pathname === ownTeam;
      assert.equal(url.search, "");
      assert.equal(req.method, join ? "POST" : "DELETE");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      if (join) {
        assert.equal(req.headers["content-type"], "application/json");
        assert.deepEqual(await json(req), { team_id: teamId, user_id: userId });
      }
      res
        .writeHead(join ? 201 : 200, { "Content-Type": "application/json" })
        .end(
          JSON.stringify(
            join
              ? { team_id: teamId, user_id: userId, delete_at: 0 }
              : { status: "OK" },
          ),
        );
      visits.push(join ? "own-team-join" : "own-team-leave");
      return;
    }
    const member = await respondToChannelMembers(
      req,
      res,
      url,
      channelId,
      userId,
    );
    if (member) {
      visits.push(member);
      return;
    }
    const view = await respondToChannelView(
      req,
      res,
      url,
      channelId,
      teamId,
      userId,
      () => {
        anchorArrival.resolve();
        return anchorRelease.promise;
      },
    );
    if (view) {
      visits.push(view);
      return;
    }
    const post = respondToPostContext(req, res, url, channelId, teamId);
    if (post) {
      visits.push(post);
      return;
    }
    const history = respondToHistory(req, res, url, channelId, userId);
    if (history) {
      visits.push(history);
      return;
    }
    const statusWrite = await respondToOwnStatusWrite(
      req,
      res,
      url,
      userId,
      () => hold("presence-write-headers", req, res),
    );
    if (statusWrite) {
      if (statusWrite === "own-presence-unconfirmed-write")
        assert(!visits.includes(statusWrite));
      visits.push(statusWrite);
      return;
    }
    if (url.pathname === "/team/chat/api/v4/users/status/ids") {
      assert.equal(req.method, "POST");
      assert.equal(url.search, "");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      assert.equal(req.headers["content-type"], "application/json");
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const peer = "b".repeat(26);
      const ids: unknown = JSON.parse(Buffer.concat(chunks).toString());
      if (Array.isArray(ids) && ids.length === 1 && ids[0] === userId) {
        assert.equal(visits.at(-1), "own-presence-unconfirmed-write");
        visits.push("own-presence-readback");
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify([
            {
              user_id: userId,
              status: "offline",
              manual: true,
              last_activity_at: 1700000000123,
              dnd_end_time: 1700003700,
            },
          ]),
        );
        return;
      }
      if (Array.isArray(ids) && ids.length === 1 && ids[0] === "h".repeat(26)) {
        visits.push("presence-headers");
        hold("presence-headers", req, res);
        return;
      }
      // Saved Channels also observes its own row, independently of the SDK batch check.
      if (Array.isArray(ids) && ids.length === 1 && ids[0] === userId) {
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify([
            {
              user_id: userId,
              status: "online",
              manual: false,
              last_activity_at: 0,
              dnd_end_time: 0,
            },
          ]),
        );
        return;
      }
      visits.push("batch-presence");
      assert.deepEqual(ids, [userId, peer]);
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify([
          {
            user_id: peer,
            status: "dnd",
            manual: true,
            last_activity_at: 1700000000123,
            dnd_end_time: 1700003600,
          },
          {
            user_id: userId,
            status: "offline",
            manual: false,
            last_activity_at: 0,
            dnd_end_time: 0,
          },
        ]),
      );
      return;
    }
    if (
      url.pathname === "/team/chat/api/v4/users/ids" ||
      url.pathname === "/api/v4/users/ids"
    ) {
      const signed = url.pathname.startsWith("/team/chat/");
      const name = `batch-${req.headers["x-test-case"] ?? (signed ? "signed" : "anonymous")}`;
      visits.push(name);
      assert.equal(req.method, "POST");
      assert.equal(req.headers.cookie, undefined);
      assert.equal(
        req.headers.authorization,
        signed ? "Bearer fixture-prefixed-session" : undefined,
      );
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      if (name === "batch-text") {
        assert.equal(url.search, "");
        assert.equal(
          req.headers["content-type"],
          "application/json; charset=utf-8",
        );
        assert.deepEqual(
          Buffer.concat(chunks),
          Buffer.from('\ufeff ["Привет 👋"]\n'),
        );
        res.writeHead(204).end();
        return;
      }
      const ids = [userId, "b".repeat(26)];
      assert.equal(url.search, "?since=123");
      assert.equal(req.headers["content-type"], "application/json");
      assert.deepEqual(Buffer.concat(chunks), Buffer.from(JSON.stringify(ids)));
      if (held.has(name)) {
        hold(name, req, res);
        return;
      }
      res.writeHead(signed ? 200 : 401, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify(
          signed
            ? [
                { id: ids[1], first_name: "Юлия" },
                { id: userId, first_name: "Ada" },
              ]
            : { message: "session required" },
        ),
      );
      return;
    }
    assert.equal(req.method, "GET");
    const teamRead = teamReads.get(url.pathname + url.search);
    if (teamRead) {
      if (teamRead.name.startsWith("remote-dm-capability-")) {
        assert.equal(req.method, "GET");
        assert.equal(await text(req), "");
      }
      visits.push(teamRead.name);
      if (teamRead.name === "signed-requestable-channel")
        awaitingAdmissionConfig = true;
      assert.equal(
        req.headers.authorization,
        url.pathname.startsWith("/team/chat/")
          ? "Bearer fixture-prefixed-session"
          : "Bearer fixture-root-session",
      );
      assert.equal(req.headers.cookie, undefined);
      res.writeHead(teamRead.status ?? 200, {
        "Content-Type": "application/json",
      });
      let body = teamRead.body;
      if (teamRead.name === "sidebar-preferences" && Array.isArray(body)) {
        const rows = body.map((row) =>
          row.category === "sidebar_settings" &&
          row.name === "limit_visible_dms_gms"
            ? { ...row, value: sidebarLimit }
            : row,
        );
        if (sidebarGrouping !== undefined)
          rows.push({
            user_id: userId,
            category: "sidebar_settings",
            name: "show_unread_section",
            value: sidebarGrouping,
          });
        if (groupOpenedAt)
          rows.push(
            {
              user_id: userId,
              category: "group_channel_show",
              name: groupId,
              value: groupShown.toString(),
            },
            {
              user_id: userId,
              category: "channel_open_time",
              name: groupId,
              value: groupOpenedAt,
            },
          );
        body = rows;
      }
      res.end(JSON.stringify(body));
      return;
    }
    if (url.pathname === "/api/v4/users/me") {
      visits.push("user-me");
      assert.equal(url.search, "");
      assert.equal(req.headers.authorization, undefined);
      assert.equal(req.headers.cookie, undefined);
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "session required" }));
      return;
    }
    if (url.pathname === `/team/chat/api/v4/users/${userId}`) {
      visits.push("user-profile");
      assert.equal(url.search, "");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ...fixtureProfile,
          first_name: "Ada",
          update_at: 123,
        }),
      );
      return;
    }
    const setting =
      /^\/(team\/chat|entry\/team)\/api\/v4\/(config|license)\/client$/.exec(
        url.pathname,
      );
    if (setting?.[1] === "team/chat" && req.headers.authorization) {
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      assert.equal(url.search, "?format=old");
      if (awaitingManagedCategoryConfig && setting[2] === "config") {
        awaitingManagedCategoryConfig = false;
        visits.push("managed-category-config");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({ FeatureFlagManagedChannelCategories: "true" }),
        );
        return;
      }
      if (awaitingAdmissionConfig && setting[2] === "config") {
        awaitingAdmissionConfig = false;
        visits.push("private-admission-config");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ FeatureFlagDiscoverableChannels: "true" }));
        return;
      }
      visits.push(`workspace-${setting[2]}`);
      const isConfig = setting[2] === "config";
      const index = isConfig ? workspaceConfigReads++ : workspaceLicenseReads++;
      const reading = workspaceReads[index];
      assert(reading, "unexpected signed workspace settings request");
      const { hideGuestTags, typing, hold } = reading;
      if (workspaceConfigReads > index && workspaceLicenseReads > index) {
        events.emit(`workspace-pair-${index}`);
        if (hold) events.emit(`${hold}-received`);
      }
      if (isConfig) {
        if (hold) res.once("close", () => events.emit(`${hold}-closed`));
        // A malformed configuration can cancel its sibling request before it
        // reaches the server. Wait for both requests before answering.
        await workspacePairs[index];
        if (hold) {
          if (hold !== "typing-stale") return;
          await releaseTypingStale;
        }
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify(
          isConfig
            ? {
                CollapsedThreads: "always_on",
                DelayChannelAutocomplete: index === 1 ? "false" : "true",
                RestrictDirectMessage: "team",
                FeatureFlagEnableSharedChannelsDMs: "true",
                EnableConfirmNotificationsToChannel: "false",
                WebsocketURL: "",
                WebsocketSecurePort: "443",
                ...typing,
                UniqueEmojiReactionLimitPerPost: "-2",
                EnableUserStatuses: "false",
                HideGuestTags: hideGuestTags,
                PostEditTimeLimit: "9007199254740993",
                EnableCrossTeamSearch: "true",
                EnableFileAttachments: "true",
                EnableFileSearch: "false",
                EnableCustomGroups: "true",
                TeammateNameDisplay:
                  hideGuestTags === "TRUE" ? "username" : "full_name",
                LockTeammateNameDisplay: "true",
                Unrelated: "ignored",
              }
            : {
                LockTeammateNameDisplay: "true",
                IsLicensed: "true",
                LDAPGroups: "true",
                Company: "ignored",
              },
        ),
      );
      return;
    }
    if (setting) {
      assert.equal(url.search, "?format=old");
      assert.equal(req.headers.authorization, undefined);
      assert.equal(req.headers.cookie, undefined);
      const entry = setting[1] === "entry/team";
      const reports = entry ? entrySettings : settings;
      assert(!reports.has(setting[2]), "each profile operation is sent once");
      reports.set(setting[2], res);
      if (reports.size === 2) {
        for (const [name, response] of reports) {
          const body =
            name === "config"
              ? {
                  Version: "10.10.1",
                  SiteName: entry ? "Entry fixture" : "Fixture",
                  EnableSignInWithEmail: entry ? "true" : "false",
                  EnableSignUpWithGitLab: "true",
                }
              : { IsLicensed: "false" };
          response.writeHead(200, { "Content-Type": "application/json" });
          response.end(JSON.stringify(body));
        }
      }
      return;
    }
    const rootPing = url.pathname === "/api/v4/system/ping";
    const generated = url.searchParams.has("use_rest_semantics");
    let name = url.searchParams.get("check") ?? "";
    if (generated) {
      assert.equal(url.search, "?use_rest_semantics=true");
      assert.equal(req.headers.cookie, undefined);
      assert.equal(req.headers.authorization, undefined);
      name = `ping-${req.headers["x-test-case"] ?? (rootPing ? "root" : "prefix")}`;
    }
    if (!(generated && rootPing))
      assert.equal(url.pathname, "/team/chat/api/v4/system/ping");
    visits.push(name);
    if (held.has(name)) {
      hold(name, req, res);
      return;
    }
    if (name === "ping-root" || name === "ping-prefix") {
      if (name === "ping-prefix") {
        if (pingSocket)
          assert.equal(
            req.socket,
            pingSocket,
            "sequential generated requests must reuse the connection",
          );
        pingSocket = req.socket;
      }
      res.setHeader("Set-Cookie", "previous=ignored; Path=/");
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ status: "OK" }));
    } else if (name === "ping-unhealthy" || name === "ping-error") {
      const failed = name === "ping-error";
      res.writeHead(failed ? 503 : 200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify(
          failed ? { message: "unavailable" } : { status: "UNHEALTHY" },
        ),
      );
    } else if (name === "ping-redirect") {
      res
        .writeHead(302, {
          Location: "/team/chat/api/v4/system/ping?check=ping-destination",
        })
        .end();
    } else if (name === "bytes") {
      assert.equal(req.headers["x-fixture"], "café");
      res.setHeader("X-Fixture", "café");
      res.setHeader("Set-Cookie", "fixture=one; Path=/");
      res.setHeader("Set-Cookie2", "fixture=two");
      res.setHeader("ToKeN", ["fixture-secret-one", "fixture-secret-two"]);
      res.setHeader("Authorization", "Bearer fixture-secret");
      res.end(
        Buffer.from(Uint8Array.from({ length: 65_536 }, (_, i) => i % 251)),
      );
    } else if (name === "disconnect") {
      disconnect = req.socket;
      res.writeHead(200, { "Content-Length": "20" }).write("A");
    } else if (name === "redirect") {
      res
        .writeHead(302, {
          Location: "/team/chat/api/v4/system/ping?check=destination",
        })
        .end();
    } else if (["204", "205", "304", "401", "503"].includes(name)) {
      if (name === "401") {
        res.setHeader("ToKeN", "fixture-secret");
        res.setHeader("WWW-Authenticate", "Bearer");
      }
      res
        .writeHead(Number(name))
        .end(name === "401" || name === "503" ? "status body" : undefined);
    } else {
      res.writeHead(404).end();
    }
  });
  const windowEvents = windowEventsFixture();
  data.on("upgrade", (request, socket, head) => {
    if (syncedDrafts.upgrade(request, socket)) return;
    if (draftEvents.upgrade(request, socket, head)) return;
    if (reminderReceipts.upgrade(request, socket)) return;
    if (openSchedule.upgrade(request, socket)) return;
    if (openWorkingDrafts.upgrade(request, socket)) return;
    if (eventWindow.upgrade(request, socket)) return;
    const url = new URL(request.url ?? "/", "https://localhost");
    if (url.pathname === "/team/chat/api/v4/websocket") {
      windowEvents.upgrade(request, socket);
    } else {
      socket.end(
        "HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      );
    }
  });
  data.on("connection", () => {
    connections++;
  });
  const control = https.createServer(trusted, async (req, res) => {
    // Control receipts may be separated by long pauses in the data scenarios.
    res.setHeader("Connection", "close");
    const url = new URL(req.url ?? "/", "https://localhost");
    assert.equal(url.pathname, "/api/v4/system/ping");
    const step = url.searchParams.get("step");
    if (step === "composer-media-clock") {
      res
        .writeHead(200, { "Cache-Control": "no-store" })
        .end(String(Math.floor(performance.now())));
      return;
    }
    const pointerStep = fullscreenPointerSteps.find((name) => name === step);
    if (pointerStep) {
      try {
        assert(
          macFullscreenPointer,
          "No foreground fullscreen fixture owns pointer input",
        );
        await macFullscreenPointer(pointerStep);
        res.writeHead(204).end();
      } catch (error) {
        console.error(
          `Fullscreen fixture input failed at ${pointerStep}`,
          error,
        );
        res.writeHead(409).end();
      }
      return;
    }
    if (step === "draft-collection-start") {
      assert(!duringDraftCollection);
      draftCollectionRequests = 0;
      duringDraftCollection = true;
      res.writeHead(204).end();
      return;
    }
    if (step === "draft-collection-finish") {
      const clean = duringDraftCollection && draftCollectionRequests === 0;
      duringDraftCollection = false;
      if (!clean)
        console.error(
          "Draft collection data requests:",
          draftCollectionRequests,
        );
      else console.log("Signed draft collection used zero data requests");
      res.writeHead(clean ? 204 : 409).end();
      return;
    }
    if (
      windowEvents.control(step) ||
      (await storedAcknowledgements.control(step)) ||
      storedReminders.control(step) ||
      (await openSchedule.control(step, url.searchParams.get("case") ?? "")) ||
      (await openWorkingDrafts.control(step)) ||
      (await eventWindow.control(step, url.searchParams.get("case")))
    ) {
      res.writeHead(204).end();
      return;
    }
    const controlId = ++controlRequests;
    const knownStep =
      step &&
      (collectionBackSteps.includes(step) ||
        directoryImeSteps.includes(step) ||
        quickSwitchImeSteps.includes(step) ||
        channelDrawerBackSteps.includes(step) ||
        backSteps.some((label) => step === `back-${label}`) ||
        [
          "desktop-find",
          "format-right",
          "format-right-up",
          "format-link",
          "table-swipe",
          "table-rotation",
          "table-back",
          "thread-reply-ime",
          "table-selection",
          "code-tap",
          "code-back",
          "code-rotation",
          "format-times",
          "received",
          "closed",
          "before",
          "release-remote-recipient",
          "release-schedule-team-a",
          "schedule-attempt",
          "release-synced-draft-storage",
          "release-duplicate-visibility",
          "release-history",
          "release-submission",
          "release-draft-upload",
          "disconnect",
          "external-handoff",
          "search-ime-back",
          "composer-ime-back",
          "composer-media-back",
          "composer-media-select",
          "emoji-ime-back",
          "attachment-search-input",
          "attachment-search-submit",
          "attachment-search-results",
          "recipient-picker-ime-back",
          "presence-back",
          "account-language-start",
          "account-language-finish",
          "account-notifications-start",
          "account-notifications-finish",
          "custom-status-start",
          "custom-status-suggestion",
          "custom-status-palette-tap",
          "custom-status-palette-back",
          "custom-status-finish",
          "own-profile-start",
          "own-profile-finish",
          "own-profile-ime",
          "own-profile-ime-back",
          "own-profile-dialog-back",
          "recipient-picker-back",
          "reaction-profile-back-list",
          "reaction-profile-back-post",
          "recipient-picker-confirm",
          "recipient-picker-complete",
          "first-team-empty",
          "first-team-back",
          "first-team-invite",
          "reconnect-design-roles",
        ].includes(step));
    const name = url.searchParams.get("case") ?? "";
    const marker =
      ((step === "received" || step === "closed") && held.has(name)) ||
      step === "format-right" ||
      step === "format-right-up" ||
      step === "table-selection"
        ? `${step}(${name})`
        : knownStep
          ? step
          : "other";
    controlProgress = `${controlId} ${marker} received`;
    async function press(send: () => Promise<void>) {
      try {
        await send();
        return true;
      } catch (error) {
        console.error(`Native input failed at ${marker}:`, error);
        res
          .writeHead(500)
          .end(error instanceof Error ? error.message : String(error));
        return false;
      }
    }
    if (step === "external-handoff") {
      if (!externalReceipt) {
        res.writeHead(404).end();
        return;
      }
      if (!(await externalReceipt)) {
        res.writeHead(503).end();
        return;
      }
    } else if (step === "before") {
      assert.equal(
        connections,
        0,
        "prepared, cancelled and refused requests must not open a socket",
      );
      before = true;
    } else if (step === "stored-unread-anchor-arrived") {
      await anchorArrival.promise;
    } else if (step === "stored-unread-anchor-release") {
      anchorRelease.resolve();
    } else if (step === "managed-category-config") {
      assert(!awaitingManagedCategoryConfig && !visits.includes(step));
      awaitingManagedCategoryConfig = true;
    } else if (step === "managed-category-complete") {
      assert.equal(
        visits.filter((visit) => visit === "managed-category-config").length,
        1,
      );
      assert.equal(
        visits.filter((visit) => visit === "managed-category-mappings").length,
        1,
      );
      console.log(
        "Signed native managed category read used one config and one team request",
      );
    } else if (step === "first-team-empty" || step === "first-team-invite") {
      assert.equal(emptyBrowserTeams, step === "first-team-invite");
      emptyBrowserTeams = step === "first-team-empty";
      visits.push(step);
    } else if (step === "first-team-back") {
      assert(emptyBrowserTeams && pressWorkspaceBack && !visits.includes(step));
      visits.push(step);
      if (!(await press(pressWorkspaceBack))) return;
    } else if (step?.startsWith("collection-back-")) {
      assert(
        collectionBackSteps.includes(step) &&
          pressWorkspaceBack &&
          !visits.includes(step),
        "Unexpected collection Back: " + step,
      );
      visits.push(step);
      if (!(await press(pressWorkspaceBack))) return;
    } else if (step === "allow-design-posts") {
      assert(visits.includes("live-roles") && !visits.includes(step));
      visits.push(step);
    } else if (step === "reconnect-design-roles") {
      assert(visits.includes("allow-design-posts") && !visits.includes(step));
      reconnectingDesignRoles = true;
      visits.push(step);
    } else if (step?.startsWith("copy-")) {
      const action = clipboardPolicySteps.find(
        (action) => step === `copy-${action}`,
      );
      assert(clipboard && action);
      await clipboard(action);
      visits.push(step);
    } else if (step === "arm-search-step") {
      assert(!searchStep && !visits.includes(step));
      searchStep = {
        arrival: fixtureReceipt(),
        close: fixtureReceipt(),
      };
      visits.push(step);
    } else if (step === "search-step-pending-back") {
      assert(searchStep && pressWorkspaceBack && !visits.includes(step));
      await searchStep.arrival.promise;
      if (!(await press(pressWorkspaceBack))) return;
      await searchStep.close.promise;
      searchStep = null;
      visits.push(step);
    } else if (step === "presence-back") {
      assert(pressWorkspaceBack);
      assert.equal(name, ["warning", "form"][presenceBack.length]);
      if (!(await press(pressWorkspaceBack))) return;
      presenceBack.push(name);
    } else if (
      step === "account-language-start" ||
      step === "account-language-finish"
    ) {
      assert(!visits.includes(step));
      if (step === "account-language-start") {
        liveVisibility.accountLanguage = {
          locale: "es",
          updatedAt: 200,
          writes: 0,
        };
      } else {
        assert(visits.includes("live-account-language-read"));
        assert.equal(liveVisibility.accountLanguage?.locale, "en");
        assert.equal(liveVisibility.accountLanguage?.writes, 3);
        delete liveVisibility.accountLanguage;
      }
      visits.push(step);
    } else if (
      step === "account-notifications-start" ||
      step === "account-notifications-finish"
    ) {
      assert(!visits.includes(step));
      if (step === "account-notifications-start") {
        liveVisibility.accountNotifications = {
          desktop: "mention",
          desktop_sound: "true",
          desktop_notification_sound: "Bing",
          "plugin.fixture": "unchanged",
        };
      } else {
        assert.equal(
          liveVisibility.accountNotifications?.desktop_notification_sound,
          "Ripple",
        );
        delete liveVisibility.accountNotifications;
      }
      visits.push(step);
    } else if (
      step === "custom-status-start" ||
      step === "custom-status-finish"
    ) {
      assert(!visits.includes(step));
      assert.equal(
        Boolean(liveVisibility.customStatusActive),
        step === "custom-status-finish",
      );
      liveVisibility.customStatusActive = step === "custom-status-start";
      visits.push(step);
    } else if (step === "own-profile-start" || step === "own-profile-finish") {
      assert(!visits.includes(step));
      assert.equal(
        Boolean(liveVisibility.ownProfileActive),
        step === "own-profile-finish",
      );
      liveVisibility.ownProfileActive = step === "own-profile-start";
      visits.push(step);
    } else if (
      step === "custom-status-suggestion" ||
      step === "custom-status-palette-tap"
    ) {
      const tap = tapAndroid;
      const verify = assertAndroidIme;
      const point = /^([1-9]\d{0,3}),([1-9]\d{0,3})$/u.exec(name);
      assert(
        tap &&
          verify &&
          point &&
          liveVisibility.customStatusActive &&
          !visits.includes(step),
      );
      if (
        !(await press(async () => {
          await tap(Number(point[1]), Number(point[2]));
          await verify(false, "after " + step);
        }))
      )
        return;
      visits.push(step);
    } else if (step === "own-profile-ime") {
      const ime = androidIme;
      const point = /^([1-9]\d{0,3}),([1-9]\d{0,3})$/u.exec(name);
      assert(ime && point && !visits.includes(step));
      if (!(await press(() => ime.show(Number(point[1]), Number(point[2])))))
        return;
      visits.push(step);
    } else if (step === "own-profile-ime-back") {
      const ime = androidIme;
      const verify = assertAndroidIme;
      assert(
        ime &&
          verify &&
          visits.includes("own-profile-ime") &&
          !visits.includes(step),
      );
      if (
        !(await press(async () => {
          await verify(true, "before the own-profile keyboard Back");
          await ime.back(1);
          await verify(false, "after the own-profile keyboard Back");
        }))
      )
        return;
      visits.push(step);
    } else if (
      step === "own-profile-dialog-back" ||
      step === "custom-status-palette-back"
    ) {
      const send = pressWorkspaceBack;
      assert(send && !visits.includes(step));
      if (!(await press(() => send(androidIme ? "Activity" : undefined))))
        return;
      visits.push(step);
    } else if (step === "search-result-back") {
      const marker = "android-" + step;
      assert(
        pressWorkspaceBack && !visits.includes(marker),
        "expected one Android Back at " + step,
      );
      visits.push(marker);
      if (!(await press(pressWorkspaceBack))) return;
    } else if (step === "thread-reply-ime") {
      const ime = androidIme;
      const point = /^([1-9]\d{0,3}),([1-9]\d{0,3})$/u.exec(name);
      assert(ime && point);
      if (!(await press(() => ime.show(Number(point[1]), Number(point[2])))))
        return;
    } else if (step === "table-back") {
      assert(swipeAndroid && pressWorkspaceBack && !tableBack);
      if (!(await press(pressWorkspaceBack))) return;
      tableBack = true;
    } else if (step === "recipient-picker-confirm") {
      await recipientWindow.confirmRemote();
    } else if (
      step === "composer-media-back" ||
      step === "composer-media-select"
    ) {
      const drive = driveAndroidMedia;
      assert(drive && (name === "gallery" || name === "camera"));
      const expiresAt = Number(url.searchParams.get("expiresAt"));
      assert(Number.isSafeInteger(expiresAt) && expiresAt > 0);
      if (
        !(await press(() =>
          drive(name, step === "composer-media-select", expiresAt),
        ))
      )
        return;
    } else if (step === "recipient-picker-complete") {
      recipientWindow.verify();
      console.log(
        "Verified the recipient picker, its signed requests and its single creation across a failed sidebar read.",
      );
    } else if (
      step === "recipient-picker-ime-back" ||
      step === "search-ime-back" ||
      step === "composer-ime-back" ||
      step === "emoji-ime-back" ||
      step === "directory-ime-back" ||
      step === "directory-handoff-back"
    ) {
      const ime = androidIme;
      const point = /^([1-9]\d{0,3}),([1-9]\d{0,3})$/u.exec(name);
      assert(ime && point);
      if (step === "search-ime-back")
        assert(backSteps[stepIndex] === "dialog" && !searchImeClosed);
      if (step === "composer-ime-back")
        assert(backSteps[stepIndex] === "composer-emoji" && !composerImeClosed);
      if (step === "emoji-ime-back")
        assert(backSteps[stepIndex] === "composer-emoji" && !emojiImeClosed);
      const directory =
        step === "directory-ime-back" || step === "directory-handoff-back";
      if (directory)
        assert(
          backSteps[stepIndex - (step === "directory-handoff-back" ? 1 : 0)] ===
            "directory-dialog" && directoryImeSteps[directoryImeStep] === step,
        );
      if (
        !(await press(async () => {
          await ime.show(Number(point[1]), Number(point[2]));
          await ime.back(step === "directory-handoff-back" ? 2 : 1);
        }))
      )
        return;
      if (step === "search-ime-back") searchImeClosed = true;
      if (step === "composer-ime-back") composerImeClosed = true;
      if (step === "emoji-ime-back") emojiImeClosed = true;
      if (directory) directoryImeStep++;
    } else if (step && quickSwitchImeSteps.includes(step)) {
      const ime = androidIme;
      assert(
        ime &&
          backSteps[stepIndex] === "quick-switch" &&
          quickSwitchImeSteps[quickSwitchImeStep] === step,
      );
      if (step === "quick-switch-ime-ready") {
        const verify = assertAndroidIme;
        assert(verify && !name);
        if (!(await press(() => verify(false, "before tapping Quick Switch"))))
          return;
      } else if (step === "quick-switch-ime-show") {
        const point = /^([1-9]\d{0,3}),([1-9]\d{0,3})$/u.exec(name);
        assert(point);
        if (
          !(await press(() =>
            ime.show(Number(point[1]), Number(point[2]), "docked"),
          ))
        )
          return;
      } else if (step === "quick-switch-ime-back") {
        if (!(await press(() => ime.back()))) return;
      } else {
        const swipe = swipePreviewAndroid;
        const verify = assertAndroidIme;
        const gesture = /^([1-9]\d{0,3}),([1-9]\d{0,3}),([1-9]\d{0,3})$/u.exec(
          name,
        );
        assert(swipe && verify && gesture);
        const [, x, start, end] = gesture.map(Number);
        assert(start > end, "Quick Switch needs an upward swipe");
        if (
          !(await press(async () => {
            await verify(true, `before ${step}`);
            await swipe(x, start, end);
            await verify(true, `after ${step}`);
          }))
        )
          return;
      }
      quickSwitchImeStep++;
      visits.push(step);
    } else if (step === "directory-tap-result") {
      const tap = tapAndroid;
      const point = /^([1-9]\d{0,3}),([1-9]\d{0,3})$/u.exec(name);
      assert(tap && point && directoryImeSteps[directoryImeStep] === step);
      if (!(await press(() => tap(Number(point[1]), Number(point[2]))))) return;
      directoryImeStep++;
    } else if (
      step === "recipient-picker-back" ||
      step === "reaction-profile-back-list" ||
      step === "reaction-profile-back-post"
    ) {
      const back = pressWorkspaceBack;
      assert(back);
      if (
        !(await press(async () => {
          // The cached card is visible while the exact lookup awaits local storage.
          if (step === "reaction-profile-back-list")
            await recipientWindow.waitForParticipantRead();
          await back();
        }))
      )
        return;
    } else if (
      step === "attachment-search-input" ||
      step === "attachment-search-submit"
    ) {
      const tap = tapAndroid;
      const verify = assertAndroidIme;
      const point = /^([1-9]\d{0,3}),([1-9]\d{0,3})$/u.exec(name);
      assert(tap && verify && point);
      assert.equal(backSteps[stepIndex], "attachment-search");
      const opening = step === "attachment-search-input";
      assert.equal(attachmentSearch, opening ? "idle" : "typing");
      if (
        !(await press(async () => {
          if (!opening)
            await verify(true, "before submitting the attachment query");
          await tap(Number(point[1]), Number(point[2]));
          if (opening)
            await verify(true, "after tapping the attachment search query");
        }))
      )
        return;
      attachmentSearch = opening ? "typing" : "submitted";
    } else if (step === "attachment-search-results") {
      const verify = assertAndroidIme;
      assert(verify);
      assert.equal(attachmentSearch, "submitted");
      if (
        !(await press(() =>
          verify(false, "when attachment search results open"),
        ))
      )
        return;
      attachmentSearch = "results";
    } else if (step && channelDrawerBackSteps.includes(step)) {
      assert.equal(step, channelDrawerBackSteps[channelDrawerBackStep]);
      const sendBack = pressWorkspaceBack;
      assert(androidIme && sendBack, "expected Android Back input");
      if (!(await press(() => sendBack("Activity")))) return;
      channelDrawerBackStep++;
    } else if (step?.startsWith("back-")) {
      assert.equal(step, "back-" + backSteps[stepIndex]);
      const sendBack = pressWorkspaceBack;
      assert(sendBack, "expected the active platform's key input driver");
      if (step === "back-attachment-search" && assertAndroidIme)
        assert.equal(attachmentSearch, "results");
      if (step === "back-dialog" && androidIme)
        assert(
          searchImeClosed,
          "Close the Android IME before the search dialog",
        );
      if (step === "back-directory-dialog" && androidIme)
        assert.equal(
          directoryImeSteps[directoryImeStep],
          "directory-handoff-back",
        );
      const quickSwitchBack = step === "back-quick-switch" && androidIme;
      if (quickSwitchBack)
        assert.equal(quickSwitchImeStep, quickSwitchImeSteps.length);
      if (
        !(await press(async () => {
          if (step === "back-reopened" && !androidIme) {
            // The saved draft is visible before the signed forward refresh.
            // Covering the thread with search preserves its window; reopening it refreshes once.
            const refresh = "live-thread-from-reply-down";
            const signal = AbortSignal.timeout(10_000);
            while (!visits.includes(refresh))
              await once(events, refresh, { signal });
          }
          await sendBack(quickSwitchBack ? "Activity" : undefined);
        }))
      )
        return;
      stepIndex++;
    } else if (step === "format-right" || step === "format-right-up") {
      const releasing = step === "format-right-up";
      const send = releasing ? releaseRight : sendRight;
      assert(send, "Missing native keyboard driver");
      assert.equal(name, formatKeyCases[formatKeys.length]);
      assert.equal(heldFormatKey, releasing ? name : undefined);
      if (!releasing) console.log(`Sending native ArrowRight to ${name}.`);
      if (!(await press(send))) return;
      if (!releasing && releaseRight) heldFormatKey = name;
      else {
        heldFormatKey = undefined;
        formatKeys.push(name);
      }
    } else if (step === "desktop-find") {
      assert(sendFind, "Missing desktop Find driver");
      if (!(await press(sendFind))) return;
    } else if (step === "format-link") {
      assert(
        sendEnter &&
          !linkActivated &&
          formattingTimes.length === formattingWidths.length,
      );
      if (!(await press(sendEnter))) return;
      linkActivated = true;
    } else if (step === "code-tap") {
      const tap = tapAndroid;
      assert(tap);
      const match = /^(preview|copy),([1-9]\d{0,3}),([1-9]\d{0,3})$/u.exec(
        name,
      );
      assert(match);
      assert.equal(match[1], codeTaps[codeTap]);
      if (!(await press(() => tap(Number(match[2]), Number(match[3]))))) return;
      codeTap++;
    } else if (step === "code-back") {
      assert(codeRotated && !codeBack && pressWorkspaceBack);
      if (!(await press(pressWorkspaceBack))) return;
      codeBack = true;
    } else if (step === "code-rotation") {
      const rotate = rotateAndroid;
      assert(rotate && codeTap === codeTaps.length);
      assert(name === "landscape" || name === "portrait");
      assert.equal(name, codeRotated ? "portrait" : "landscape");
      assert.equal(codeBack, codeRotated);
      if (!(await press(() => rotate(name)))) return;
      codeRotated = name === "landscape";
    } else if (step === "table-swipe") {
      const swipe = swipeAndroid;
      const swipePreview = swipePreviewAndroid;
      assert(swipe && swipePreview);
      const match =
        /^(preview|horizontal|vertical),([1-9]\d{0,3}),([1-9]\d{0,3}),([1-9]\d{0,3}),([1-9]\d{0,3})$/u.exec(
          name,
        );
      assert(match);
      const [, axis, x1, y1, x2, y2] = match;
      assert.equal(axis, tableGestures[tableGesture]);
      if (axis === "preview") {
        assert.equal(x1, x2);
        if (
          !(await press(() => swipePreview(Number(x1), Number(y1), Number(y2))))
        )
          return;
      } else if (
        !(await press(() =>
          swipe(Number(x1), Number(y1), Number(x2), Number(y2)),
        ))
      )
        return;
      tableGesture++;
    } else if (step === "table-selection") {
      const swipe = swipeAndroid;
      const setPolicy = clipboard;
      assert(swipe && setPolicy);
      const [action] = name.split(",");
      assert.equal(action, selectionSteps[selectionStep]);
      if (action === "press") {
        const point = /^press,([1-9]\d{0,3}),([1-9]\d{0,3})$/u.exec(name);
        assert(point);
        const x = Number(point[1]);
        const y = Number(point[2]);
        if (!(await press(() => swipe(x, y, x, y, 700)))) return;
      } else {
        assert(name === "deny" || name === "allow");
        if (!(await press(() => setPolicy(name === "deny" ? "true" : "false"))))
          return;
      }
      selectionStep++;
    } else if (step === "table-rotation") {
      const rotate = rotateAndroid;
      assert(rotate);
      assert(name === "landscape" || name === "portrait");
      assert.equal(name, tableGestures[tableGesture++]);
      if (!(await press(() => rotate(name)))) return;
    } else if (step === "format-times") {
      const widths = swipeAndroid
        ? formattingWidths
        : [formattingWidths[formattingTimes.length]];
      const completed = formattingTimes.length + widths.length;
      assert(
        completed <= formattingWidths.length,
        "Duplicate formatting report",
      );
      assert.deepEqual(formatKeys, formatKeyCases.slice(0, completed * 2));
      assert.equal(tableGesture, swipeAndroid ? tableGestures.length : 0);
      assert.equal(selectionStep, swipeAndroid ? selectionSteps.length : 0);
      const data = JSON.parse(url.searchParams.get("case") ?? "null");
      assert.ok(Array.isArray(data));
      assert.deepEqual(
        data.map((row) => row.width),
        widths,
      );
      for (const row of data) {
        assert.ok(Number.isFinite(row.first) && row.first >= 0);
        assert.ok(Number.isFinite(row.unchanged) && row.unchanged >= 0);
      }
      formattingTimes.push(...data);
      if (completed === formattingWidths.length)
        console.log(
          "Verified native code-block and table scrolling at both widths.",
        );
    } else if (step === "release-remote-recipient") {
      events.emit("release-remote-recipient");
    } else if (step === "release-schedule-team-a") {
      events.emit("release-schedule-team-a");
    } else if (step === "schedule-attempt") {
      scheduleAttempt.control(name);
    } else if (step === "release-synced-draft-storage") {
      events.emit("release-synced-draft-storage");
    } else if (step === "release-conversation-visibility-stale") {
      events.emit("release-conversation-visibility-stale");
    } else if (step === "release-conversation-visibility-open-time") {
      events.emit("release-conversation-visibility-open-time");
    } else if (step === "release-duplicate-visibility") {
      assert(duplicateVisibilityReleases.has(name));
      events.emit(`release-${name}`);
    } else if (step === "check-conversation-visibility-open-time") {
      assert.equal(
        name,
        groupOpenedAt,
        "The reserved reopen lost the confirmed timestamp",
      );
    } else if (step === "release-typing-stale") {
      events.emit("release-typing-stale");
    } else if (step === "release-history") {
      if (name && name !== "refresh-late") cardRace.release(name);
      else refresh.release();
    } else if (step === "release-submission") {
      submissions.release(name);
    } else if (step === "release-draft-upload") {
      draftWorkspace.release();
    } else if (step === "disconnect") {
      const socket =
        name === "profile-image-network" ? profileImageSocket : disconnect;
      assert(socket);
      socket.destroy();
    } else {
      const wait = held.get(name);
      assert(wait);
      assert(step === "received" || step === "closed");
      if (name === "window") {
        if (step === "received") {
          assert(!windowReceivedSocket, "duplicate window received receipt");
          windowReceivedSocket = req.socket;
        } else {
          assert(
            windowReceivedSocket && req.socket !== windowReceivedSocket,
            "window closed receipt must follow received on a fresh control socket",
          );
        }
      }
      await wait[step];
      if (name === "reload" && step === "closed" && prepareKeyboard) {
        const sendTab = prepareKeyboard;
        prepareKeyboard = undefined;
        // Hold the fixture response until the input reaches the reloaded Activity.
        await sendTab();
      }
    }
    res.writeHead(204).end(() => {
      if (controlId === controlRequests)
        controlProgress = `${controlId} ${marker} replied`;
      if (knownStep) onMacStep?.(marker);
    });
  });
  let untrustedRequests = 0;
  const foreign = https.createServer(untrusted, (_req, res) => {
    untrustedRequests++;
    res.end();
  });
  const pixels = attachmentImages(trusted);
  const cacheRestart = cachedFileRestart(trusted);
  return {
    servers: [data, control, foreign, cacheRestart.server, pixels.server],
    progress: () =>
      `control=${controlProgress}, window data=${windowDataProgress}, data visits=${visits.length} [${visits.slice(-6).join(", ")}], completed Back steps=${stepIndex}, favorite writes=${liveVisibility.favoriteWrites ?? 0}, Town Square favorite=${Boolean(liveVisibility.townFavorite)}`,
    onMacFullscreenPointerReady(pointer: FullscreenPointer) {
      assert(
        before,
        "Fullscreen launched before the zero-connection acknowledgement",
      );
      assert(
        !macFullscreenPointer,
        "A macOS fixture already owns pointer input",
      );
      macFullscreenPointer = pointer;
      return () => {
        assert.equal(macFullscreenPointer, pointer);
        macFullscreenPointer = undefined;
      };
    },
    onMacInputReady: ((send, completed?: (stage: string) => void) => {
      assert(!pressWorkspaceBack, "A macOS fixture already owns input");
      const back = () => send("escape");
      onMacStep = completed;
      pressWorkspaceBack = back;
      sendFind = () => send("find");
      sendRight = () => send("right-down");
      releaseRight = () => send("right-up");
      sendEnter = () => send("enter");
      return () => {
        assert.equal(
          pressWorkspaceBack,
          back,
          "Only the active fixture can release input",
        );
        pressWorkspaceBack = undefined;
        sendFind = undefined;
        sendRight = undefined;
        releaseRight = undefined;
        sendEnter = undefined;
        onMacStep = undefined;
      };
    }) satisfies KeyDriver,
    onAndroidInputReady(
      send: SendAndroidKey,
      swipe: SwipeAndroid,
      rotate: RotateAndroid,
      runClipboardStep: ClipboardPolicyStep,
      swipePreview: PreviewSwipeAndroid,
      tap: TapAndroid,
      ime: AndroidIme,
      assertIme?: AssertAndroidIme,
      foreground?: AndroidForeground,
      driveMedia?: DriveAndroidMedia,
    ) {
      clipboard = runClipboardStep;
      swipeAndroid = swipe;
      swipePreviewAndroid = swipePreview;
      rotateAndroid = rotate;
      tapAndroid = tap;
      androidIme = ime;
      assertAndroidIme = assertIme;
      foregroundAndroid = foreground;
      driveAndroidMedia = driveMedia;
      prepareKeyboard = () => send("KEYCODE_TAB");
      pressWorkspaceBack = (owner) => send("KEYCODE_BACK", owner);
      sendRight = () => send("KEYCODE_DPAD_RIGHT");
      sendEnter = () => send("KEYCODE_ENTER");
    },
    verify(platform: "macos" | "android") {
      pixels.verify();
      cacheRestart.verify(platform);
      viewer.verify(platform);
      assert.deepEqual(
        exportRequests,
        platform === "macos" &&
          process.env.UMMKA_CHECK_MACOS_FILE_EXPORT === "1"
          ? ["q", "z", "r"]
          : [],
      );
      emojiCatalog.verify();
      originalAcquisition.verify(platform);
      assert.equal(liveVisibility.ownPresence, "dnd");
      assert(
        liveVisibility.checkedOwnPresence,
        "Missing signed owner-only presence readback",
      );
      assert.deepEqual(presenceBack, ["warning", "form"]);
      assert.deepEqual(liveVisibility.ownProfile, {
        reads: 5,
        writes: 3,
        nickname: "Trail",
        lastName: "Lake",
        position: "",
      });
      assert.deepEqual(originalRestartRequests, [
        ...(platform === "android" ? [originalRestartPolicy] : []),
        originalRestartFile,
      ]);
      if (platform === "android") {
        assert(systemPostReads.has("dismissed"), "Missing system-link Back");
        assert(
          systemPostReads.has("system-classic-back"),
          "Missing consent Back",
        );
        assert(searchImeClosed, "Missing Android search keyboard Back");
        assert(composerImeClosed, "Missing Android composer keyboard Back");
        assert(emojiImeClosed, "Missing Android emoji picker keyboard Back");
        assert.equal(directoryImeStep, directoryImeSteps.length);
        console.log(
          "Android Directory checked Back with the IME shown and hidden.",
        );
        assert(
          systemPostReads.has("published-link-notice-back") &&
            systemPostReads.has("published-link-denied-back") &&
            systemPostReads.has("published-link-table-back"),
          "Missing table link refusal Back",
        );
        for (const step of ["notice", "table", "return", "close-thread"])
          assert(
            systemPostReads.has(`published-link-reading-${step}-back`),
            `Missing physical Android Back in published reading: ${step}`,
          );
        assert(
          codeTap === codeTaps.length && codeBack && !codeRotated,
          "Missing Android code tap, rotation or Back",
        );
        assert(
          tableBack,
          "Missing Android Back from the table into the thread",
        );
      }

      assert.deepEqual(systemRequestCalls, [
        "GET",
        "GET",
        "POST",
        "GET",
        "DELETE",
      ]);
      assert.equal(systemRequestPending, false);
      for (const method of ["POST", "DELETE"])
        for (const phase of ["back", "resume"])
          assert(systemPostReads.has(`system-request-${method}-${phase}`));
      assert(linkActivated, "Missing native link activation");
      refresh.verify();
      cardRace.verify();
      for (const read of [
        "channel-bookmarks",
        "live-search-destination",
        "live-search-post-anchor",
        "system-design-channel",
        "system-classic-channel",
        "system-empty-history",
        "system-group-identity",
        "system-group-membership",
        "system-group-profiles",
        "system-empty-group",
        "system-direct-profile",
        "system-personal-history",
        "system-show-direct",
        "system-show-group",
        "system-personal-visibility-committed",
        "system-named-team",
        "system-named-channel",
        "system-reply-destination",
        "system-reply-anchor",
        "live-window-thread",
      ])
        assert(
          systemPostReads.has(read),
          "Missing native system-link request " + read,
        );
      // A prepared channel head already positions the signed reply's parent.
      // A cold anchor reads both neighboring pages before displaying the reply.
      const beforeParent = systemPostReads.has("system-neighbors-before");
      const afterParent = systemPostReads.has("system-neighbors-after");
      assert.equal(
        beforeParent,
        afterParent,
        "Incomplete signed parent neighborhood",
      );
      assert(
        beforeParent || systemPostReads.has("system-channel-head"),
        "Missing the signed parent channel history",
      );
      windowEvents.verify(platform);
      postAcknowledgements.verify();
      storedAcknowledgements.verify();
      storedReminders.verify();
      postReminder.verify();
      scheduledPosts.verify();
      scheduleAttempt.verify();
      storedSchedule.verify();
      openSchedule.verify();
      syncedDrafts.verify();
      draftEvents.verify();
      reminderReceipts.verify();
      eventWindow.verify(platform === "macos");
      assert.equal(
        offlineHistoryRequests,
        1,
        "only the online control may reach the offline fixture",
      );
      assert(before);
      assert.deepEqual(
        formattingTimes.map(({ width }) => width),
        formattingWidths,
      );
      console.log(
        `Rendered 60 formatted posts in the ${platform} WebView (milliseconds): ${JSON.stringify(formattingTimes)}`,
      );
      assert.equal(settings.size, 2);
      assert.equal(entrySettings.size, 2);
      assert.equal(untrustedRequests, 0);
      const expected = [
        "command-catalog-readable",
        "command-catalog-readable",
        "command-catalog-refused",
        "command-catalog-secondary",
        "command-suggestions-channel",
        "command-suggestions-thread",
        "command-suggestions-empty",
        "command-suggestions-cancelled",
        "signed-link-identifier",
        ...collectionBackSteps,
        "create-channel-bookmark",
        "account-bookmark-create",
        "account-bookmark-edit",
        "account-bookmark-replace",
        "account-bookmark-move",
        "account-bookmark-delete",
        "account-bookmark-forbidden",
        "signed-single-channel",
        "signed-single-channel",
        "own-channel-join-POST",
        "own-channel-join-GET",
        "own-channel-join-DELETE",
        "absent-own-request-GET",
        "absent-own-request-GET",
        "absent-own-request-DELETE",
        "own-channel-join-error-403",
        "own-channel-join-error-404",
        "signed-named-channel",
        "signed-named-team",
        "signed-named-team",
        "my-team-members",
        "signed-named-team",
        "my-team-members",
        "signed-requestable-channel",
        "directory-channel-members",
        "private-admission-config",
        "signed-named-team",
        "my-team-members",
        "signed-single-channel",
        "signed-group-link-membership",
        "signed-named-channel",
        "directory-channel-members",
        "public-directory-page",
        "archived-directory-page",
        "public-directory-denied",
        "archived-directory-denied",
        "managed-category-config",
        "managed-category-mappings",
        "create-team-channel",
        "patch-team-channel",
        "archive-team-channel",
        "restore-team-channel",
        "team-channel-search",
        "account-directory-search",
        "bytes",
        "204",
        "205",
        "304",
        "401",
        "503",
        "redirect",
        "disconnect",
        "headers",
        "body",
        "owner",
        "reload",
        "ping-root",
        "user-me",
        "user-profile",
        "profiles-by-name",
        "profile-former-alias-owner",
        "profile-batch-name-saved",
        "profile-batch-id-omitted",
        "profile-batch-name-failed",
        "profile-exact-refused",
        "exact-username",
        "remote-username",
        "exact-email",
        "exact-email-with-punctuation",
        "exact-email-with-percent",
        "recipient-by-email",
        "new-recipient-by-name",
        "user-profile",
        "user-profile",
        "known-remote-recipient",
        "unseen-remote-recipient",
        "recipient-hold",
        "mention-denied",
        "mention-cancel-body",
        "mention-close",
        "mention-response:И +&",
        "mention-response:",
        "mention-response:malformed",
        "mention-response:unsafe",
        "recipient-search-federated",
        "recipient-search-root-federated",
        "recipient-search-federated-hold",
        "recipient-search-federated-replacement",
        "recipient-search-federated-expired",
        "remote-recipient-allowed",
        "remote-recipient-refused",
        "remote-recipient-absent",
        "remote-recipient-cancel",
        "remote-recipient-expired",
        "account-recipient-page",
        "account-recipient-search",
        "recipient-page",
        "recipient-search",
        "profile-image",
        "account-profile-image",
        "profile-image-cancel",
        "profile-image-retire",
        "profile-image-network",
        "team-image-resource",
        "invalid-team-image-28",
        "invalid-team-image-29",
        "denied-team-image",
        "stale-team-image",
        "removed-team-image",
        "retired-team-image",
        "owner-team-image-generation",
        "peer-team-image-generation",
        "revoked-team-resource",
        "account-logout-confirmed",
        "account-logout-unconfirmed",
        "account-first",
        "account-second",
        "account-denied",
        "account-expired",
        "show-known-group",
        "directory-teams",
        "my-team-members",
        "sidebar-preferences",
        "hide-known-group-denied",
        "hide-known-group-incomplete",
        "hide-known-group-unconfirmed",
        "directory-teams",
        "my-team-members",
        "sidebar-preferences",
        "hide-known-group-confirmed",
        "hide-known-group-retire",
        "sidebar-display-setting-10",
        "sidebar-display-setting-15",
        "sidebar-display-setting-20",
        "sidebar-display-setting-false",
        "sidebar-display-setting-40",
        "directory-teams",
        "my-team-members",
        "sidebar-preferences",
        "directory-teams",
        "my-team-members",
        "sidebar-preferences",
        "read-known-visibility-direct",
        "read-known-visibility-group",
        "read-known-visibility-missing",
        "read-known-visibility-denied",
        "read-known-visibility-invalid",
        "read-known-visibility-abort",
        "read-known-visibility-signed-out",
        "read-known-visibility-group-after-sign-out",
        "read-known-visibility-stale",
        "read-known-visibility-before-open-ack",
        "read-known-visibility-reconcile-retired",
        "read-known-visibility-while-reserved",
        "read-known-visibility-direct-duplicate-held",
        "read-known-visibility-direct-duplicate-first",
        "read-known-visibility-group-duplicate-held",
        "read-known-visibility-group-duplicate-first",
        "show-stored-group",
        "hide-stored-group",
        "show-stored-group",
        "hide-stored-group",
        "show-stored-group-held",
        "hide-stored-group",
        ...workspaceReads.flatMap(() => [
          "workspace-config",
          "workspace-license",
        ]),
        "account-html",
        "account-large",
        "account-truncated",
        "account-error-body",
        "account-retire",
        "my-teams",
        "my-team-members",
        "directory-teams",
        "my-team-members",
        "sidebar-preferences",
        "team-channels",
        "directory-channels",
        "directory-channel-members",
        "directory-channel-members",
        "directory-channel-members",
        "directory-channels",
        "directory-channel-members",
        "sidebar-categories",
        "sidebar-categories",
        "team-memberships",
        "sidebar-categories",
        "sidebar-preferences",
        "create-post-root",
        "submit-root",
        "submit-refused",
        "submit-corrected",
        "submit-unknown",
        "submit-unknown-retry",
        "submit-wrong-author",
        "submit-expired",
        "submit-file-reordered",
        "submit-file-unknown",
        "submit-file-retry",
        "submit-file-only-reply",
        "submit-file-refused",
        "submit-file-retire",
        "bridge-slow-1",
        "bridge-fast-1",
        "bridge-retry-1",
        "bridge-retry-2",
        "bridge-denied-1",
        "bridge-hold-1",
        "bridge-hold-2",
        "edit-owned-read",
        "edit-owned-read",
        "edit-owned-read",
        "bridge-fast-2",
        "edit-owned-published-files",
        "bridge-denied-2",
        "bridge-slow-2",
        "bridge-hold-3",
        "composer-slow-1",
        "composer-ready-1",
        "composer-ready-thumbnail",
        "composer-ready-info",
        "composer-ready-preview",
        "composer-held-1",
        "composer-held-thumbnail",
        "composer-reply-1",
        "composer-reply-2",
        "composer-send-post",
        "composer-send-reply",
        "composer-reply-follow-source",
        "create-post-reply",
        "save-post-reaction",
        "delete-post-reaction",
        "list-pins",
        "list-pins",
        "list-pins",
        "list-saved",
        "list-saved",
        "remove-pin",
        "remove-saved",
        "sidebar-preferences",
        "sidebar-preferences",
        "list-saved-more",
        "remote-dm-capability-denied",
        "remote-dm-capability-allowed",
        "custom-emoji-by-name",
        "custom-emoji-by-name",
        "custom-emoji-by-name",
        "empty-post-reactions",
        "post-reactions",
        "read-thread",
        "read-team-threads",
        "unread-thread-reply",
        "unread-thread-root",
        "unread-thread-reply",
        "unread-thread-root",
        "read-thread",
        "read-team-threads",
        "observe-thread-compact",
        "observe-thread-extended",
        "observe-thread-missing",
        "observe-thread-headers",
        "observe-thread-body",
        "observe-account-thread",
        "observe-account-dm",
        "observe-thread-missing",
        "observe-account-thread-body",
        "account-direct-conversation",
        "account-group-conversation",
        "open-self-conversation",
        "open-group-conversation",
        "follow-thread",
        "unfollow-thread",
        "collapse-sidebar-category",
        "create-custom-category",
        "full-personal-categories",
        "edit-personal-category",
        "full-personal-categories",
        "move-personal-channels",
        "full-personal-categories",
        "order-personal-categories",
        "remove-sidebar-category",
        "thread-list-page",
        "thread-list-totals",
        "thread-list-empty",
        "account-thread-page",
        "account-thread-empty",
        "inbox-thread-false",
        "inbox-thread-true",
        "account-thread-totals",
        "account-thread-totals",
        "read-thread",
        "account-thread-totals",
        "follow-thread",
        "unfollow-thread",
        "patch-post",
        "post-edit-history",
        "post-edit-history",
        "signed-patch-post",
        "signed-replace-post-files",
        "signed-partial-post-files",
        "signed-clear-post-files",
        "delete-post",
        "delete-own-root",
        "unread-channel-page",
        "stored-unread-window",
        "stored-unread-cutoff",
        "stored-unread-held-anchor",
        "bulk-channel-view",
        "single-channel-view",
        "clear-channel-view",
        "signed-slash-command",
        "saved-slash-command",
        "channel-stats",
        "channel-stats",
        "broadcast-timezones",
        "channel-timezones",
        "team-group-associations-all",
        "team-group-associations-empty",
        "channel-group-associations-all",
        "channel-group-associations-all",
        "channel-group-associations-empty",
        "group-directory-page",
        "group-directory-empty",
        "group-audience-empty",
        "group-audience-timezones",
        "group-audience-timezones",
        "member-notifications",
        "scope-absent-info",
        "scope-joined-info",
        "scope-linked-post",
        "scoped-channel-join",
        "scoped-channel-join",
        "scoped-channel-leave",
        "own-team-join",
        "own-team-leave",
        "member-add",
        "member-remove",
        "member-self",
        "member-id",
        "members-page",
        "signed-single-channel",
        "private-roster-members",
        "private-roster-profiles",
        "members-batch",
        "account-role-owner",
        "saved-role-definitions",
        "role-definitions",
        "absent-roles",
        "set-post-unread",
        "history-root",
        "history-prefixed",
        "history-focused-after",
        "history-focused-before",
        "history-anonymous",
        "saved-room-history",
        "single-file-info",
        "single-file-info",
        "single-file-info",
        "single-file-info",
        "single-file-retention",
        "post-file-infos",
        "post-file-infos",
        "post-files-denied",
        "single-post-reply",
        "single-post-reply",
        "single-post-reply",
        "single-post-retention",
        "post-info-root",
        "post-info-prefixed",
        "post-info-prefixed",
        "post-thread-archive",
        "post-thread-reply",
        "batch-signed",
        "batch-presence",
        "update-own-presence",
        "batch-presence",
        "account-own-presence",
        "presence-headers",
        "presence-write-headers",
        "own-presence-unconfirmed-write",
        "own-presence-readback",
        "batch-anonymous",
        "batch-text",
        "batch-headers",
        "batch-body",
        "ping-prefix",
        "ping-prefix",
        "ping-unhealthy",
        "ping-error",
        "ping-redirect",
        "ping-headers",
        "ping-body",
      ];
      expected.push(
        "custom-status-start",
        ...(platform === "android"
          ? [
              "custom-status-suggestion",
              "custom-status-palette-tap",
              "custom-status-palette-back",
            ]
          : []),
        "custom-status-finish",
        "live-own-status-put",
        "live-own-status-clear",
        // Each status editor reads on entry and confirms its write. The
        // account menu opens both editors directly, without a profile read.
        ...Array.from({ length: 4 }, () => "live-own-status-read"),
        ...Array.from({ length: 2 }, () => "live-own-status-recent"),
        "account-notifications-start",
        "account-notifications-finish",
        "account-language-start",
        "account-language-finish",
        "live-timezones",
        "live-account-language-read",
        ...Array.from({ length: 3 }, () => "live-account-language-write"),
        ...Array.from({ length: 2 }, () => [
          "emoticon-display-setting-write",
          "browser-entry-users/me/preferences",
          "browser-entry-users/me/teams",
          "browser-entry-users/me/teams/members",
        ]).flat(),
        "browser-action-confirmed",
        "browser-action-confirmed",
        "post-presence-search",
        "post-presence-search",
        "post-presence-peer-profile",
        "post-presence-peer-read",
        "post-presence-setting-write",
        "browser-entry-users/me/preferences",
        "browser-entry-users/me/teams",
        "browser-entry-users/me/teams/members",
        "live-notification-write",
        ...Array.from({ length: 3 }, () => "live-notification-read"),
        "own-profile-start",
        "own-profile-finish",
        ...Array.from({ length: 5 }, () => "live-own-profile-read"),
        "live-own-profile-write",
        "live-own-profile-lost",
        "live-own-profile-refused",
        "own-profile-dialog-back",
        ...(platform === "android"
          ? ["own-profile-ime", "own-profile-ime-back"]
          : []),
      );
      if (platform === "macos")
        expected.push(
          ...Array.from({ length: 2 }, () => [
            "click-to-reply-setting-write",
            "browser-entry-users/me/preferences",
            "browser-entry-users/me/teams",
            "browser-entry-users/me/teams/members",
          ]).flat(),
          "window",
          "browser-action-confirmed",
          "browser-action-confirmed",
          "browser-entry-users/me/preferences",
          "browser-entry-users/me/teams",
          "browser-entry-users/me/teams/members",
          "live-authors",
          "live-categories",
          "live-channels",
          "live-config/client",
          "live-license/client",
          "live-members",
          `live-posts-${"c".repeat(26)}`,
          "live-roles",
          "live-search-posts",
          "live-search-posts",
          "live-search-files",
          "live-search-file-anchor",
          "browser-action-confirmed",
          `live-posts-${"c".repeat(26)}`,
          "live-search-destination",
          "live-search-post-anchor",
          // Entry reads the signed state of the exact root, including an unfollowed visit.
          "unfollowed-town-thread",
          "followed-town-thread",
          // Reopening this reply window verifies its last saved reply in the forward page.
          "live-window-thread",
          "live-thread-from-reply-down",
        );
      if (platform === "android")
        expected.push(
          "account-logout-local-failure",
          "allow-design-posts",
          "first-team-empty",
          "first-team-back",
          "first-team-invite",
          "browser-entry-users/me/preferences",
          "browser-entry-users/me/teams",
          "browser-entry-users/me/teams/members",
          // The empty directory and the later manual check each open a live account policy.
          "live-config/client",
          "live-license/client",
          // The explicit reconnect reloads account teams and workspace policy.
          "browser-entry-users/me/preferences",
          "browser-entry-users/me/teams",
          "browser-entry-users/me/teams/members",
          "live-config/client",
          "live-license/client",
        );
      expected.push(
        "live-composer-mention-people",
        "live-composer-channel-search",
        "directory-page",
        "directory-query",
        "directory-join",
        "directory-posts",
        "browser-action-confirmed",
        "live-roles",
        "live-channels",
        "live-members",
        "live-categories",
        "directory-teams",
        "my-team-members",
        "sidebar-preferences",
      );
      if (platform === "android")
        expected.push(
          "directory-query",
          "browser-action-confirmed",
          "browser-action-confirmed",
          "browser-action-confirmed",
          "reconnect-design-roles",
          "design-reconnect-profile",
          "design-reconnect-roles",
          "live-roles",
          "browser-entry-unconfirmed",
          "browser-entry-unconfirmed",
          "live-config/client",
          "live-license/client",
          "live-channels",
          "live-members",
          "live-categories",
          "live-channels",
          "live-members",
          "live-categories",
          // Reopening the hidden conversation publishes the confirmed local preference.
          "live-show-personal-conversation",
          // Settings shows and hides the newly visible direct conversation badge.
          ...Array.from({ length: 2 }, () => [
            "post-presence-setting-write",
            "browser-entry-users/me/preferences",
            "browser-entry-users/me/teams",
            "browser-entry-users/me/teams/members",
          ]).flat(),
          "live-posts-" + "s".repeat(26),
          "live-posts-" + "d".repeat(26),
          "live-window-send",
          "live-window-thread",
          ...clipboardPolicySteps.map((action) => `copy-${action}`),
          "copy-true",
          "copy-false",
          "copy-unset",
          ...quickSwitchImeSteps,
          "android-search-result-back",
          "arm-search-step",
          "search-step-pending-read",
          "search-step-pending-back",
          "browser-action-confirmed",
          "live-search-posts",
          // Opening a thread refreshes membership. Folding search keeps the current thread mounted.
          "unfollowed-town-thread",
          "unfollowed-town-thread",
          "unfollowed-town-thread",
          "followed-town-thread",
          "live-thread-from-reply-down",
          "live-thread-from-reply-down",
          "live-window-send-reply",
          "live-window-follow-source",
          "own-reply-patch-lost",
          "own-reply-verify",
          "own-reply-patch-confirmed",
          "own-reply-edits",
          "own-reply-delete",
          "live-window-command-repeat",
          "browser-action-confirmed",
          "live-search-posts",
          "live-search-files",
          "live-search-file-anchor",
          "live-search-destination",
          "live-search-post-anchor",
          "live-search-reply-destination",
          "live-search-reply-anchor",
          "live-thread-from-reply-down",
          "live-posts-" + "c".repeat(26),
          "live-search-destination",
          "live-search-post-anchor",
          "live-posts-" + "c".repeat(26),
          "live-posts-" + "c".repeat(26),
          "browser-action-confirmed",
          "live-search-posts",
          "live-posts-" + "c".repeat(26),
          "live-posts-" + "d".repeat(26),
          "live-posts-" + "d".repeat(26),
          "live-authors",
          "live-authors",
          "browser-entry-config/client",
          "browser-entry-license/client",
          ...[
            "config/client",
            "license/client",
            "users/me/teams",
            "users/me/teams/members",
            "users/me/preferences",
          ].map((path) => "browser-entry-" + path),
        );
      expected.push(
        "info-channel-members",
        "notification-member",
        "notification-member",
        "browser-action-confirmed",
        "browser-action-confirmed",
        "notification-member",
        "notification-member",
        "notification-member",
        "notification-reject",
        "notification-save",
        "live-roles",
        "browser-action-confirmed",
        "browser-action-confirmed",
        "browser-action-confirmed",
        "browser-action-confirmed",
        "live-categories",
        "live-channels",
        "live-members",
      );
      assert.equal(liveVisibility.favoriteWrites, 2);
      assert.equal(liveVisibility.townFavorite, false);
      assert.equal(liveVisibility.customCategoryWrites, 2);
      const categoryCreate = visits.indexOf("live-category-create");
      const categoryDelete = visits.indexOf("live-category-delete");
      assert.ok(categoryCreate >= 0 && categoryDelete > categoryCreate);
      assert.equal(
        visits
          .slice(categoryCreate, categoryDelete)
          .filter((visit) => visit === "live-categories").length,
        platform === "macos" ? 6 : 4,
        "each write matches the reads from the signed category catalog",
      );
      assert.equal(liveVisibility.customCategoryPresent, false);
      const move = visits.indexOf("live-category-move");
      assert.ok(move > categoryCreate && move < categoryDelete);
      expected.push(
        "live-category-move",
        "live-categories",
        "live-categories",
        "live-channels",
        "live-members",
      );
      if (platform === "macos") {
        const drag = visits.indexOf("live-category-drag");
        assert.ok(drag > move && drag < categoryDelete);
        expected.push(
          "live-category-drag",
          "live-categories",
          "live-categories",
          "live-channels",
          "live-channels",
          "live-members",
        );
      }
      expected.push(
        "live-category-create",
        "live-category-delete",
        ...Array.from({ length: 3 }, () => [
          "live-categories",
          "live-channels",
          "live-members",
        ]).flat(),
      );
      expected.push(
        // The signed favorite controller reads the team's assignments on entry.
        "live-config/client",
        "live-favorite-write",
        "live-favorite-write",
        "live-categories",
        "live-categories",
        "live-categories",
        "live-categories",
        "live-channels",
        "live-channels",
        "live-channels",
        "live-members",
        "live-members",
      );
      assert.equal(stepIndex, backSteps.length);
      if (platform === "android")
        assert.equal(channelDrawerBackStep, channelDrawerBackSteps.length);
      expected.push(
        "composer-emoji-catalog",
        "composer-emoji-catalog",
        "composer-emoji-search",
      );
      // Each uncached original checks the Android export policy.
      if (platform === "android")
        expected.push("live-config/client", "live-config/client");
      expected.push("published-reply-video");
      const rasters = visits.filter(
        (step) => step === "published-reply-raster",
      );
      assert(
        rasters.length > 0,
        "Reply picture must load through the signed image route",
      );
      expected.push(
        ...rasters,
        ...visits.filter((step) => step === "published-pdf-original"),
      );
      // One sidebar mount and ten menu opens share the same URL. Android
      // Wry may issue another GET per menu mount even while the sidebar is visible.
      const teamGets = visits.filter(
        (step) => step === "signed-team-image",
      ).length;
      assert(teamGets >= 1 && teamGets <= (platform === "android" ? 11 : 1));
      expected.push(...Array<string>(teamGets).fill("signed-team-image"));
      const count = (rows: string[], name: string) =>
        rows.filter((row) => row === name).length;
      expected.push("status-emoji-catalog");
      const statusImageReads = count(visits, "status-emoji-image");
      // The fixture's custom emoji may appear in recent items and the preview.
      assert(
        statusImageReads <= 2,
        "Unexpected status picker image reads: " + statusImageReads,
      );
      expected.push(
        ...Array<string>(statusImageReads).fill("status-emoji-image"),
      );
      // Android Wry allows the WebView to refetch a previously unmounted image.
      const emojiGets = visits.filter(
        (step) => step === "composer-emoji-image",
      ).length;
      assert(
        emojiGets >= 1 && emojiGets <= (platform === "android" ? 3 : 2),
        "Unexpected number of signed picker image reads: " + emojiGets,
      );
      expected.push(...Array<string>(emojiGets).fill("composer-emoji-image"));
      recipientWindow.verify();
      console.log(
        `${platform} verified native return through search, the quick switcher and the thread with both composer drafts intact.`,
      );
      // Both offline registry restarts can still reach the loopback fixture
      // in WKWebView and in the Android emulator through ADB reverse.
      const restoredDirectory = [
        "directory-teams",
        "my-team-members",
        "sidebar-preferences",
      ];
      expected.push(...restoredDirectory, ...restoredDirectory);
      if (platform === "macos") {
        // Both the Dock and background history read the Release team directory.
        // Only a Dock snapshot requests its signed totalsOnly thread count.
        const snapshots = count(visits, releaseThreadTotalsVisit);
        assert(
          snapshots > 0,
          "The Dock must include the unselected Release team",
        );
        for (let i = 0; i < snapshots; i++)
          expected.push(...dockSnapshotVisits);
        // Each per-channel Dock refresh reads the channel and its signed membership together.
        const town = count(visits, "dock-town-channel");
        const other = count(visits, "dock-other-channel");
        assert(town > 0);
        expected.push(
          ...Array<string>(town).fill("dock-town-channel"),
          ...Array<string>(town).fill("notification-member"),
          ...Array<string>(other).fill("dock-other-channel"),
          ...Array<string>(other).fill("dock-other-member"),
        );
      }
      const openings = count(visits, "channel-visit-open");
      const exits = count(visits, "channel-visit-clear");
      assert(
        openings > 0 && exits > 0,
        "Opening and leaving a visible channel must reach Mattermost",
      );
      const memberReads = count(visits, "channel-visit-member");
      assert(
        memberReads > 0 && memberReads <= openings,
        "Expected a scoped signed membership read after visiting a joined channel",
      );
      expected.push(
        ...Array<string>(openings).fill("channel-visit-open"),
        ...Array<string>(exits).fill("channel-visit-clear"),
        ...Array<string>(memberReads).fill("channel-visit-member"),
      );
      if (platform === "android") {
        const bareMentions = count(visits, "live-composer-mention-empty");
        assert(bareMentions >= 1 && bareMentions <= 4);
        expected.push(
          ...Array<string>(bareMentions).fill("live-composer-mention-empty"),
        );
        // Each external media activity resumes the app and refreshes the signed sidebar.
        for (let i = 0; i < 3; i++)
          expected.push("live-categories", "live-channels", "live-members");
        for (let slot = 1; slot <= 8; slot++)
          expected.push("composer-slot" + slot + "-1");
        expected.push("composer-video-1");
        for (const media of ["gallery", "camera"]) {
          expected.push(`composer-${media}-1`);
          const thumb = `composer-${media}-thumbnail`;
          const reads = count(visits, thumb);
          assert(reads <= 1);
          if (reads) expected.push(thumb);
        }
      }
      if (
        platform === "macos" &&
        isGitHubHostedMac(process.platform, process.env)
      ) {
        expected.push(
          "composer-paste-1",
          "composer-paste-2",
          "composer-paste-3",
          "composer-paste-4",
          "composer-paste-5",
          "composer-paste-6",
        );
        const thumbs = count(visits, "composer-paste-thumbnail");
        assert(thumbs <= 3);
        expected.push(
          ...Array<string>(thumbs).fill("composer-paste-thumbnail"),
        );
      }
      // Each live account may prepare its joined channels while the fixture
      // switches windows, resumes Android or replaces its socket. Those signed
      // reads share endpoints with foreground navigation. Keep every expected
      // foreground read, and check the shape of the additional catalog sweeps.
      const extraReads = (name: string) =>
        count(visits, name) - count(expected, name);
      if (platform === "android") {
        // The socket can refresh the signed workspace policy after a resume.
        const policy = ["live-config/client", "live-license/client"];
        const [config, license] = policy.map(extraReads);
        assert(
          config === license && config >= 0 && config <= 1,
          `Unexpected Android workspace policy refreshes: ${config},${license}`,
        );
        if (config === 1) expected.push(...policy);
      }
      const accountRoster = [
        "users/me/teams",
        "users/me/teams/members",
        "users/me/preferences",
      ].map((path) => `browser-entry-${path}`);
      const checkSweep = (names: string[]) => {
        const extras = names.map(extraReads);
        assert(
          Math.min(...extras) >= 0,
          `Missing signed catalog request in ${names}`,
        );
        assert(
          Math.max(...extras) - Math.min(...extras) <= 1,
          `Unpaired signed catalog requests ${names}: ${extras}`,
        );
      };
      const peerChannels = `browser-entry-users/me/teams/${"b".repeat(26)}/channels`;
      const peerCatalog = [
        peerChannels,
        `${peerChannels}/members`,
        `${peerChannels}/categories`,
      ];
      const primaryCatalog = [
        "live-channels",
        "live-members",
        "live-categories",
      ];
      const [teams, memberships, preferences] = accountRoster;
      for (const group of [[teams, memberships], peerCatalog, primaryCatalog])
        checkSweep(group);
      // Composer recovery can read preferences independently of the team roster.
      assert(
        extraReads(preferences) >=
          Math.max(0, Math.min(extraReads(teams), extraReads(memberships)) - 1),
        "Missing signed preferences in the extra account catalog sweeps",
      );
      const sharedReads = [
        ...accountRoster,
        ...peerCatalog,
        ...primaryCatalog,
        // Focus can refresh the signed profile alongside the foreground action.
        "browser-action-confirmed",
        "design-reconnect-profile",
        "live-account-language-read",
        "live-notification-read",
        "live-own-status-read",
        "live-own-profile-read",
        "empty-room-posts",
        "account-channel-delta",
        ...["c", "d", "s"].map((id) => `live-posts-${id.repeat(26)}`),
      ];
      for (const name of sharedReads) {
        const extra = extraReads(name);
        assert(extra >= 0, `Missing required signed request: ${name}`);
        expected.push(...Array<string>(extra).fill(name));
      }
      assert.deepEqual(visits.sort(), expected.sort());
      console.log(
        `Signed recipient partial page, ordering, refusal, cancellation and isolation verified in the ${platform} WebView.`,
      );
      console.log(
        `Signed bookmark creation, editing, reordering, deletion and refusal verified in the ${platform} WebView.`,
      );
    },
  };
}
