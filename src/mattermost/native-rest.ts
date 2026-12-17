import { invoke } from "@tauri-apps/api/core";
import {
  type ChannelMember,
  type ChannelNotifyProps,
  ChannelsApi,
  CommandsApi,
  Configuration,
  FilesApi,
  type PatchUserRequestLocaleEnum,
  type Post,
  PostsApi,
  ResponseError,
  SystemApi,
  TeamsApi,
  type UpdateUserCustomStatusRequest,
  UserNotifyPropsFromJSON,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import {
  hasDocumentPicker,
  isAndroid,
  targetPlatform,
} from "../build-platform.ts";
import { withAbortSignals } from "../device/abort-signal.ts";
import { accountBookmarkChanges } from "./account-bookmark-changes.ts";
import { accountChannelEvents } from "./account-channel-events.ts";
import { accountChannelJoinRequests } from "./account-channel-join-request.ts";
import { accountChannelReadState } from "./account-channel-read-state.ts";
import { accountCommandSuggestions } from "./account-command-suggestions.ts";
import {
  type CustomEmojiPage,
  readCustomEmoji,
  readCustomEmojiImage,
  readCustomEmojiPage,
  searchCustomEmoji,
} from "./account-custom-emoji.ts";
import {
  accountDelivery,
  type PublicationFields,
  type StoredPostFile,
} from "./account-delivery.ts";
import {
  atDirectoryStep,
  directoryProblem,
  releaseErrorBody,
  rethrowWithoutBody,
} from "./account-directory-error.ts";
import {
  patchAccountDisplayLanguage,
  readAccountDisplayLanguage,
} from "./account-display-language.ts";
import {
  type AccountDisplaySetting,
  writeAccountDisplaySetting,
} from "./account-display-setting.ts";
import {
  type AccountTimezone,
  accountDisplayTimezone,
  accountTimezoneWrites,
} from "./account-display-timezone.ts";
import {
  clearWorkingServerDraft,
  openDraftFileWorkspace,
  readDraftCollection,
  readWorkingDraft,
  readWorkingDrafts,
} from "./account-draft-files.ts";
import { updateEmojiTonePreference } from "./account-emoji-tone.ts";
import { accountFollowedThreads } from "./account-followed-threads.ts";
import {
  type FormattingBarContext,
  updateFormattingBarPreference,
} from "./account-formatting-bar.ts";
import { accountHistorySync } from "./account-history-sync.ts";
import {
  accountImageSources,
  type ImageSources,
  prepareProfileImage,
} from "./account-image-sources.ts";
import { readManagedChannelCategories } from "./account-managed-channel-categories.ts";
import {
  accountMembership,
  checkPermalinkRejoin,
  observeChannelMembership,
  reconcileChannelMembership,
} from "./account-membership.ts";
import { accountPostAcknowledgements } from "./account-post-acknowledgements.ts";
import { accountPostCollections } from "./account-post-collections.ts";
import { accountPostReactions } from "./account-post-reactions.ts";
import { accountPresence } from "./account-presence.ts";
import {
  type ProfileImageIdentity,
  readProfileImage,
} from "./account-profile-image.ts";
import {
  accountProfilesFor,
  type ProfileVisibility,
} from "./account-profile-observations.ts";
import {
  canonicalRecentEmoji,
  type RecentEmoji,
} from "./account-recent-emoji.ts";
import {
  isRecentSchedulePreference,
  type RecentSchedulePreference,
  updateRecentSchedulePreference,
} from "./account-recent-schedule.ts";
import { accountScheduleAttempts } from "./account-schedule-attempts.ts";
import { accountScheduledPosts } from "./account-scheduled-posts.ts";
import { accountSearch } from "./account-search.ts";
import { accountSidebarCategories } from "./account-sidebar-categories.ts";
import { accountSyncedDrafts } from "./account-synced-drafts.ts";
import { accountTeamChannelChanges } from "./account-team-channel-changes.ts";
import { readTeamImage, type TeamImageIdentity } from "./account-team-image.ts";
import { openAndroidOriginal } from "./android-original-viewer.ts";
import {
  type AttachmentImageRequest,
  readAttachmentImage,
} from "./attachment-image.ts";
import { openCachedPdf } from "./cached-pdf.ts";
import {
  type CardDirectoryQuery,
  readCardDirectory,
} from "./card-directory.ts";
import { type CardImageTarget, openCardImageView } from "./card-image-frame.ts";
import { accountChannelAudience } from "./channel-audience.ts";
import { readChannelBookmarks } from "./channel-bookmarks.ts";
import {
  type DirectoryPageQuery,
  readChannelDirectoryPage,
  readGuestInviteChannelPolicies,
  readGuestInvitePublicChannelEligibility,
  searchChannelDirectory,
  searchGuestInviteChannels,
} from "./channel-directory-page.ts";
import { readEventReceipt } from "./channel-event-receipts.ts";
import {
  type CheckedThreadPreviews,
  createChannelHistoryChanges,
} from "./channel-history-changes.ts";
import { historyPageSize } from "./channel-history-page.ts";
import {
  type ChannelRefreshRequest,
  type ChannelRefreshResult,
  committedPageReactions,
  type PageCommit,
  refreshChannelHistory,
} from "./channel-history-refresh.ts";
import { channelIdentity, readChannelIdentity } from "./channel-identity.ts";
import {
  type ChannelMemberQuery,
  readChannelMemberCandidates,
  readChannelMemberDirectory,
} from "./channel-member-directory.ts";
import { createChannelMembershipChanges } from "./channel-membership-changes.ts";
import {
  type ChannelMemberAction,
  changeChannelMember,
  readChannelMemberState,
} from "./channel-membership-write.ts";
import {
  type EmailInterval,
  type OwnNotificationChange,
  ownNotificationFields,
  readChannelNotifications,
  readOwnEmailInterval,
  readOwnNotificationSettings,
  updateChannelNotifications,
} from "./channel-notifications.ts";
import {
  fetchTeamRoleSnapshot,
  type TeamRoleSnapshot,
} from "./channel-permissions.ts";
import {
  applyPostEventHistory,
  coversReactions,
  isArchivedPostResponse,
  type PostEventWrite,
} from "./channel-post-event-history.ts";
import {
  attachCommittedPostFields,
  type ChannelPostChange as CommittedPostChange,
  channelPostChange,
  committedCards,
  type PostAcknowledgements,
  type StoredChannelMentions,
  type StoredPostReminder,
} from "./channel-post-records.ts";
import { type ChannelProfile, channelProfile } from "./channel-profiles.ts";
import type { ChannelsTarget } from "./channels-link.ts";
import { rememberComposerText } from "./composer-text-history.ts";
import { composerTyping } from "./composer-typing.ts";
import {
  type KnownChannelName,
  resolveConversationIdentifier,
} from "./conversation-link-identifier.ts";
import {
  type RecipientPage,
  type RecipientQuery,
  readConversationRecipients,
} from "./conversation-recipients.ts";
import { shareCustomEmojiImages } from "./custom-emoji-images.ts";
import type { StatusPerson } from "./custom-user-status.ts";
import { saveDesktopAttachment } from "./desktop-file-export.ts";
import {
  type DesktopDeliveryReason,
  prepareDesktopPost,
} from "./desktop-post.ts";
import { accountDesktopUnread } from "./desktop-unread.ts";
import { createEditorTyping } from "./editor-typing.ts";
import { executeAccountCommand } from "./execute-account-command.ts";
import { executeCardAction } from "./execute-card-action.ts";
import {
  type CommandIntent,
  executeSavedCommand,
} from "./execute-saved-command.ts";
import {
  clearImageDisclosure,
  disclosureScope,
  observeImageDefault,
} from "./image-disclosure.ts";
import type {
  CardRevision,
  CardSnapshot,
  IntegrationCard,
} from "./integration-cards.ts";
import { type JoinedTeams, projectJoinedTeams } from "./joined-teams.ts";
import {
  type ConversationRecipientTarget,
  readConversationRecipient,
} from "./link-recipient.ts";
import {
  type PostReactionAddress,
  queueLiveReactionReads,
  type ReactionPublication,
  type ReactionSnapshot,
} from "./live-post-reactions.ts";
import type {
  ChannelWindowQuery,
  LocalChannelWindow,
  LocalPost,
  LocalThreadWindow,
  ThreadWindowQuery,
} from "./local-history.ts";
import { withheldBodies } from "./local-history.ts";
import {
  accountMentionGroups,
  readOwnMentionGroups,
} from "./mention-group-reads.ts";
import { readMentionPeople } from "./mention-people.ts";
import {
  type PostAnchor,
  PostObservationSuperseded,
  readChannelFile,
  readFileAnchor,
  readPostAnchor,
  retryPostObservation,
} from "./message-anchors.ts";
import {
  MEDIA_OPEN_TIMEOUT_MS,
  messageMediaOperation,
  prepareMessageMedia,
  withMessageMediaOperation,
} from "./message-media-operation.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";
import { retainMutationFailure } from "./mutation-error.ts";
import {
  readGroupLinkDestination,
  readLinkTeamDestination,
  readNamedChannelDestination,
} from "./named-channel-destination.ts";
import { nativeFetch } from "./native-fetch.ts";
import {
  loadAccountDirectory,
  loadTeamDirectory,
  readOwnPreferences,
} from "./navigation-data.ts";
import { refreshNavigation } from "./navigation-refresh.ts";
import { createOriginalObservations } from "./observed-original.ts";
import {
  acquireAccountOriginal,
  type OriginalAcquisitionOptions,
} from "./original-acquisition.ts";
import { readOwnAccountSecurity } from "./own-account-security.ts";
import {
  type ExpectedChannelMembership,
  readOwnChannelMembership,
} from "./own-channel-membership.ts";
import {
  readOwnCustomStatus,
  StatusWriteRefusal,
  writeOwnCustomStatus,
} from "./own-custom-status.ts";
import {
  type OwnProfilePolicy,
  prepareOwnProfileEditability,
} from "./own-profile-editability.ts";
import {
  type OwnProfilePatch,
  patchOwnProfileFields,
} from "./own-profile-fields.ts";
import { pictureFormats, standardPictureFormats } from "./picture-formats.ts";
import { createPostActivity } from "./post-activity.ts";
import { readPostFiles } from "./post-attachments.ts";
import { accountCollectionActions } from "./post-collection-actions.ts";
import { readPostDestination } from "./post-destination.ts";
import { readPostEditHistory } from "./post-edit-history.ts";
import { readPrivateConversationRoster } from "./private-conversation-roster.ts";
import { publishedCustomEmojiIds } from "./published-custom-emoji.ts";
import {
  assertPublishedPostTarget,
  ConfirmedPostHistoryError,
  type ConfirmedPostHistoryRetry,
  deletePublishedPost,
  type PublishedPostEdit,
  type PublishedPostTarget,
  preparePublishedPostEdit,
} from "./published-post-mutation.ts";
import { reconcileReadScopes } from "./read-reconciliation.ts";
import { receivedReactionSearch } from "./received-reaction-search.ts";
import { recentCustomStatuses } from "./recent-custom-statuses.ts";
import { openRecentMentions } from "./recent-mentions.ts";
import { openRecipientConversation } from "./recipient-conversation.ts";
import {
  type ReadCatalogView,
  reconcileTeamCatalog,
} from "./reconcile-team-catalog.ts";
import { createRestTransport } from "./rest-transport.ts";
import {
  ComposerPreferenceBusyError,
  type ComposerPreferenceChange,
  projectComposerPreferences,
  type SavedComposerPreferences,
} from "./saved-composer-preferences.ts";
import { preparePermalinkQuotes } from "./saved-permalink-quotes.ts";
import {
  createSavedPostState,
  projectSavedPostMembership,
  type SavedPostMembership,
} from "./saved-post-state.ts";
import { readSearchProfile, readSearchTimezone } from "./search-timezone.ts";
import { canonicalServerUrl } from "./server-url.ts";
import { shareThreadPage } from "./shared-thread-page.ts";
import {
  type SidebarDisplaySetting,
  updateSidebarDisplaySetting,
} from "./sidebar-display-settings.ts";
import {
  bindAccountDirectoryReads,
  sidebarReadsFor,
} from "./sidebar-read-queue.ts";
import { unreadVisitTime } from "./sidebar-rows.ts";
import type { StandardEmojiTone } from "./standard-emoji-picker.ts";
import { storedCommandCatalog } from "./stored-command-catalog.ts";
import { storedConversationVisibility } from "./stored-conversation-visibility.ts";
import { storedScheduledPosts } from "./stored-scheduled-posts.ts";
import { storedSyncedDrafts } from "./stored-synced-drafts.ts";
import {
  patchTeamAccess,
  readTeamAccess,
  type TeamAccessDraft,
} from "./team-access.ts";
import { inviteTeamEmails, inviteTeamGuests } from "./team-email-invite.ts";
import {
  chooseTeamIcon,
  readTeamIconVersion,
  removeTeamIcon,
} from "./team-icon-write.ts";
import {
  readTeamInviteLink,
  regenerateTeamInviteLink,
} from "./team-invite-link.ts";
import {
  addTeamMembers,
  readTeamInviteMemberships,
  searchTeamMemberCandidates,
} from "./team-member-addition.ts";
import {
  readTeamMemberDirectory,
  type TeamMemberQuery,
} from "./team-member-directory.ts";
import {
  changeTeamMember,
  readTeamMemberState,
  type TeamMemberAction,
} from "./team-membership-write.ts";
import {
  patchTeamProfile,
  readTeamProfile,
  type TeamProfilePatch,
} from "./team-profile.ts";
import {
  type ChannelMemberObservation,
  type ChannelVisitReceipt,
  channelReadReceipt,
  projectChannelTotals,
  projectMemberCounts,
  projectTeamSidebar,
  type SidebarSelectionDestination,
  type SidebarSelectionReceipt,
  type StoredTeamSidebar,
} from "./team-sidebar.ts";
import {
  accountBackgroundPages,
  accountThreadHistorySync,
} from "./thread-history-sync.ts";
import { readThreadPage, type ThreadPageRequest } from "./thread-page.ts";
import {
  loadVisibleProfiles,
  type ObserveProfileAliases,
  type VisibleProfileQuery,
} from "./visible-profiles.ts";

import {
  effectiveWorkspacePreferences,
  type SavedWorkspaceSettings,
  type ServerPolicy,
  signedSidebarPreferences,
} from "./workspace-preferences.ts";
import {
  type AccountEventRoute,
  type ChannelTypingPolicy,
  loadWorkspaceConfiguration,
} from "./workspace-server.ts";

export async function getCurrentAccountId(
  serverUrl: string,
): Promise<string | null> {
  return invoke<string | null>("get_current_account_id", {
    serverUrl: canonicalServerUrl(serverUrl),
  });
}

export async function listAccountIds(serverUrl: string): Promise<string[]> {
  return invoke<string[]>("list_account_ids", {
    serverUrl: canonicalServerUrl(serverUrl),
  });
}

export async function forgetLocalAccount(
  serverUrl: string,
  userId: string,
): Promise<void> {
  await invoke<void>("forget_local_account", {
    serverUrl: canonicalServerUrl(serverUrl),
    userId,
  });
  clearImageDisclosure(disclosureScope(canonicalServerUrl(serverUrl), userId));
}

export function openNativeRestConnection(serverUrl: string) {
  return openConnection(serverUrl);
}

export type VideoFailure = "wholeFile" | "network" | "unknown";

export type SavedProfiles = {
  ownershipRevision?: string;
  profiles: Record<string, ChannelProfile>;
  usernames: Record<string, string>;
};

export type DraftLocation = { channelId: string; rootId?: string };
export type ComposerDraft = {
  message: string;
  revision: string | null;
  /** Present only when the cause of this empty revision is known. */
  clearedBySubmission?: boolean;
  /** The server may already have received the command from this revision. */
  commandPending?: true;
  adopted?: PublicationFields & { files: StoredPostFile[] };
};
export type DraftSave = { kind: "saved" | "conflict"; draft: ComposerDraft };

export type ReadStateCheck = (
  scope: `team/${string}` | `channel/${string}` | "teamDirectory",
  read: (signal: AbortSignal) => Promise<unknown>,
  delivery: AbortSignal,
  onDenied?: (error: ResponseError, active: AbortSignal) => void,
  completion?: "throughRetries" | "afterChannelWrites" | "postActivity",
) => Promise<void>;

export type AccountSignOut =
  | { status: "signed_out" }
  | { status: "unconfirmed" }
  | { status: "superseded" }
  | { status: "server_confirmed_local_removal_failed"; cause: string };

export async function openAccountRestConnection(
  serverUrl: string,
  userId: string,
) {
  if (typeof userId !== "string") {
    throw new TypeError("Missing Mattermost account ID");
  }
  const connection = await openConnection(serverUrl, userId);
  const { rid } = connection;
  const config = new Configuration(connection);
  const posts = new PostsApi(config);
  const channels = new ChannelsApi(config);
  const teamsApi = new TeamsApi(config);
  const files = new FilesApi(config);
  const activity = createPostActivity();
  const presence = accountPresence(config, userId);
  const historyChanges = createChannelHistoryChanges(
    JSON.stringify([connection.basePath, userId]),
  );
  const membershipChanges = createChannelMembershipChanges();
  const savedPosts = createSavedPostState();
  const workspacePreferenceListeners = new Set<() => void>();
  const draftListeners = new Set<() => void>();
  function notifyDraftChanges() {
    for (const listener of draftListeners) listener();
  }
  const accountLifetime = new AbortController();
  const permalinkMembership = new Map<string, Promise<boolean>>();
  function verifySourceChannel(team: string, channelId: string) {
    const key = JSON.stringify([team, channelId]);
    const pending = permalinkMembership.get(key);
    if (pending) return pending;
    const signal = accountLifetime.signal;
    const check = checkPermalinkRejoin(
      rid,
      team,
      channelId,
      signal,
      async () => {
        const member = await channels.getChannelMember(
          { channelId, userId },
          { signal },
        );
        return member.channelId === channelId && member.userId === userId;
      },
    ).finally(() => permalinkMembership.delete(key));
    permalinkMembership.set(key, check);
    return check;
  }
  const { retireEmoji, ...nativeImages } = accountImageSources(
    rid,
    accountLifetime.signal,
    (id): void => {
      readOwnedEmojiImage.invalidate(id);
      publishedEmoji.missingImage(id);
    },
  );
  const imageSources: ImageSources = nativeImages;
  const incomingTyping = createEditorTyping(accountLifetime.signal);
  let retired:
    | "unknown_connection"
    | "cancelled"
    | "session_unavailable"
    | undefined;
  function retire(reason: NonNullable<typeof retired>) {
    retired = reason;
    accountLifetime.abort("cancelled");
    activity.close();
    presence.close();
    historyChanges.close();
    savedPosts.close();
    workspacePreferenceListeners.clear();
    draftListeners.clear();
    originals.close();
  }
  // A dispatched account preference is a committed user action, even if its panel closes.
  // A confirmed profile is the response to this request. A prior unconfirmed
  // full-map write may still commit later on the server, including for this login.
  async function updateOwnNotification(
    change:
      | OwnNotificationChange
      | { kind: "emailInterval"; value: EmailInterval },
    signal?: AbortSignal,
  ) {
    if (retired) throw retired;
    signal?.throwIfAborted();
    try {
      const fields = await invoke<Record<string, string>>(
        "update_own_notification",
        { rid, change },
      );
      return ownNotificationFields(UserNotifyPropsFromJSON(fields));
    } catch (error) {
      if (
        typeof error === "object" &&
        error &&
        "status" in error &&
        typeof error.status === "number" &&
        error.status >= 400 &&
        error.status <= 599
      )
        throw new ResponseError(new Response(null, { status: error.status }));
      throw error;
    }
  }
  async function readWhileOpen<T>(
    read: () => Promise<T>,
    signal?: AbortSignal,
  ) {
    if (retired) throw retired;
    signal?.throwIfAborted();
    const result = await read();
    if (retired) throw "cancelled";
    signal?.throwIfAborted();
    return result;
  }
  function accountSignal(signal?: AbortSignal) {
    return signal
      ? AbortSignal.any([signal, accountLifetime.signal])
      : accountLifetime.signal;
  }
  function withAccountLifetime<T>(
    read: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ) {
    const active = accountSignal(signal);
    return readWhileOpen(() => read(active), active);
  }
  function runAccountRequest<T>(
    run: (active: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ) {
    if (!signal) return withAccountLifetime(run);
    return readWhileOpen(
      () => withAbortSignals([signal, accountLifetime.signal], run),
      signal,
    );
  }
  type DisplayLanguageObservation = Awaited<
    ReturnType<typeof readAccountDisplayLanguage>
  >;
  let latestDisplayLanguage:
    | { observed: DisplayLanguageObservation; request: number }
    | undefined;
  let displayLanguageRequest = 0;
  let displayLanguageCache = Promise.resolve();
  function rememberDisplayLanguage(
    observed: DisplayLanguageObservation,
    request: number,
  ) {
    if (
      latestDisplayLanguage &&
      (latestDisplayLanguage.observed.profileUpdatedAt >
        observed.profileUpdatedAt ||
        (latestDisplayLanguage.observed.profileUpdatedAt ===
          observed.profileUpdatedAt &&
          latestDisplayLanguage.request > request))
    )
      return latestDisplayLanguage;
    latestDisplayLanguage = { observed, request };
    return latestDisplayLanguage;
  }
  function cacheDisplayLanguage(
    observed: DisplayLanguageObservation,
    request: number,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const observation = rememberDisplayLanguage(observed, request);
    const store = displayLanguageCache.then(async () => {
      signal.throwIfAborted();
      // Earlier requests can return the same millisecond timestamp as a save.
      if (
        observation.request !== request ||
        latestDisplayLanguage !== observation
      )
        return;
      try {
        const saved = await readWhileOpen(
          () =>
            invoke<DisplayLanguageObservation>(
              "store_account_display_language",
              {
                rid,
                ...observed,
              },
            ),
          signal,
        );
        rememberDisplayLanguage(saved, request);
      } catch (error) {
        signal.throwIfAborted();
        if (error !== "history_storage_unavailable") throw error;
        // The signed result can still be applied to this session.
      }
    });
    displayLanguageCache = store.then(
      () => {},
      () => {},
    );
    return store.then(
      () => (latestDisplayLanguage ?? observation).observed.locale,
    );
  }
  function runWithStatusOnlyErrors<T>(
    read: (active: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ) {
    return runAccountRequest(async (active) => {
      try {
        return await read(active);
      } catch (error) {
        if (error instanceof ResponseError && error !== active.reason)
          await releaseErrorBody(error);
        active.throwIfAborted();
        throw error;
      }
    }, signal);
  }
  function readSearchSuggestions<T>(
    teamId: string,
    signal: AbortSignal | undefined,
    read: (active: AbortSignal) => Promise<T>,
  ) {
    return withAccountLifetime(async (active) => {
      if (!isMattermostId(teamId))
        throw new TypeError("Invalid Mattermost search team.");
      try {
        return await read(active);
      } catch (error) {
        // The caller owns its abort reason, even when it carries a response.
        if (error instanceof ResponseError && error !== active.reason)
          await releaseErrorBody(error);
        active.throwIfAborted();
        throw error;
      }
    }, signal);
  }
  type RecentScheduleLease = {
    reservation: number;
    choice: RecentSchedulePreference;
    action: "write" | "check" | "readBeforeWrite";
  };
  type PreferenceChange =
    | ComposerPreferenceChange
    | { kind: "recoverRecentSchedule" };
  const reserveComposerPreference = (change: PreferenceChange) =>
    invoke<number | RecentScheduleLease | "superseded" | null>(
      "begin_composer_preference_write",
      { rid, change },
    );
  const releaseComposerPreference = (reservation: number) =>
    invoke<void>("end_composer_preference_write", { rid, reservation });
  async function withComposerPreferenceWrite<T>(
    change: ComposerPreferenceChange,
    run: (
      lease: number | RecentScheduleLease,
      signal: AbortSignal,
    ) => Promise<T>,
    signal?: AbortSignal,
  ) {
    if (retired) throw retired;
    if (!signal) return reserveAndRun(accountLifetime.signal);
    return withAbortSignals([signal, accountLifetime.signal], (active) =>
      reserveAndRun(active).catch((error: unknown) =>
        retainMutationFailure(error, active),
      ),
    );

    async function reserveAndRun(active: AbortSignal) {
      active.throwIfAborted();
      const lease = await reserveComposerPreference(change);
      const reservation =
        typeof lease === "number"
          ? lease
          : lease && typeof lease === "object"
            ? lease.reservation
            : undefined;
      try {
        active.throwIfAborted();
        if (lease === null) throw new ComposerPreferenceBusyError();
        if (lease === "superseded") return lease;
        return await run(lease, active);
      } finally {
        if (reservation !== undefined)
          await releaseComposerPreference(reservation);
      }
    }
  }

  async function writeComposerPreference(
    change: ComposerPreferenceChange,
    write: (signal: AbortSignal) => Promise<"confirmed">,
    signal?: AbortSignal,
  ) {
    return withComposerPreferenceWrite(
      change,
      async (lease, active) => {
        if (typeof lease !== "number")
          throw new TypeError("Unexpected composer preference lease");
        const confirmed = await readWhileOpen(() => write(active), active);
        active.throwIfAborted();
        await readWhileOpen(() =>
          invoke<void>("store_composer_preference", {
            rid,
            reservation: lease,
          }),
        );
        return confirmed;
      },
      signal,
    );
  }

  async function readComposerPreferences(active: AbortSignal) {
    return projectComposerPreferences(
      await readOwnPreferences(config, userId, { signal: active }),
    );
  }

  function refreshPreferenceCatalog(
    active: AbortSignal,
    reserve?: () => Promise<number | undefined>,
    observe?: (preference: RecentSchedulePreference | null) => void,
  ) {
    return refreshNavigation(
      active,
      () => invoke<number>("begin_composer_preferences_read", { rid }),
      async () => {
        const recoveryCheck = await reserve?.();
        const preferences = await readComposerPreferences(active);
        observe?.(preferences.recentSchedule);
        return {
          preferences,
          ...(recoveryCheck !== undefined && { recoveryCheck }),
        };
      },
      (load, data) =>
        invoke<SavedComposerPreferences>("store_composer_preferences_read", {
          rid,
          load,
          ...data,
        }),
      (load) => invoke<void>("cancel_composer_preferences_read", { rid, load }),
    );
  }
  // These optional requests cannot change an already accepted result.
  function discardScheduleError(error: unknown, active: AbortSignal) {
    if (error instanceof ResponseError && error !== active.reason)
      return releaseErrorBody(error);
  }
  async function writeRecentSchedule(
    reservation: number,
    choice: RecentSchedulePreference,
    active: AbortSignal,
  ) {
    const outcome = await readWhileOpen(
      () =>
        updateRecentSchedulePreference(
          config,
          userId,
          choice,
          active,
          reservation,
        ),
      active,
    );
    if (outcome !== "confirmed") return outcome;
    const settled = await readWhileOpen(
      () => invoke<boolean>("store_composer_preference", { rid, reservation }),
      active,
    );
    if (!settled) {
      // Resolve an overlapping observation with a read after the ACK, without recovery.
      await refreshPreferenceCatalog(active).catch((error: unknown) =>
        discardScheduleError(error, active),
      );
      active.throwIfAborted();
    }
    return outcome;
  }

  function synchronizeRecentSchedule(
    wanted: RecentSchedulePreference,
    signal?: AbortSignal,
  ) {
    return withComposerPreferenceWrite(
      { kind: "recentSchedule", choice: wanted },
      async (lease, active) => {
        if (typeof lease === "number" || lease.action === "readBeforeWrite")
          throw new TypeError("Unexpected recent schedule lease");
        const { reservation, choice, action } = lease;
        if (action === "write")
          return writeRecentSchedule(reservation, choice, active);
        const preferences = await readWhileOpen(
          () => readComposerPreferences(active),
          active,
        );
        const published = await readWhileOpen(
          () =>
            invoke<boolean>("store_composer_preference", {
              rid,
              reservation,
              observed: preferences.recentSchedule,
            }),
          active,
        );
        const observed = published ? preferences.recentSchedule : undefined;
        if (
          observed?.updatedAt === wanted.updatedAt &&
          observed?.scheduledAt === wanted.scheduledAt
        )
          return "confirmed";
        const superseded =
          choice.updatedAt > wanted.updatedAt ||
          (choice.updatedAt === wanted.updatedAt &&
            choice.scheduledAt !== wanted.scheduledAt) ||
          Boolean(observed && observed.updatedAt > choice.updatedAt);
        return superseded ? "superseded" : "unconfirmed";
      },
      signal,
    );
  }
  async function finishRecentScheduleRecovery(
    { reservation, choice, action }: RecentScheduleLease,
    observed: RecentSchedulePreference | null | undefined,
    active: AbortSignal,
  ) {
    let sending = false;
    try {
      if (action !== "readBeforeWrite" || observed === undefined) return;
      active.throwIfAborted();
      const authorized = await readWhileOpen(
        () =>
          invoke<boolean>("store_composer_preference", {
            rid,
            reservation,
            authorizeRecovery: true,
            observed,
          }),
        active,
      );
      if (!authorized) return;
      sending = true;
      void writeRecentSchedule(reservation, choice, active)
        .catch((error: unknown) => discardScheduleError(error, active))
        .finally(() => releaseComposerPreference(reservation))
        .catch(() => undefined);
    } finally {
      if (!sending) await releaseComposerPreference(reservation);
    }
  }
  async function refreshWithRecentScheduleRecovery<T>(
    active: AbortSignal,
    refresh: (
      reserve: () => Promise<number | undefined>,
      observe: (preference: RecentSchedulePreference | null) => void,
    ) => Promise<T>,
    accepted: (result: T) => boolean,
  ) {
    let lease: RecentScheduleLease | undefined;
    let observed: RecentSchedulePreference | null | undefined;
    let published = false;
    try {
      const result = await refresh(
        async () => {
          // Reserve before the signed GET so other local writers cannot race the read.
          const reserved = await reserveComposerPreference({
            kind: "recoverRecentSchedule",
          }).catch(() => null);
          if (reserved && typeof reserved === "object") lease = reserved;
          active.throwIfAborted();
          return lease?.action === "check" ? lease.reservation : undefined;
        },
        (preference) => {
          observed = preference;
        },
      );
      published = accepted(result);
      return result;
    } finally {
      // The catalog read has its own outcome, even when the optional PUT fails.
      if (lease)
        await finishRecentScheduleRecovery(
          lease,
          published ? observed : undefined,
          active,
        ).catch(() => undefined);
    }
  }
  function assertKnownConversationIdentity(teamId: string, channelId: string) {
    if (![userId, teamId, channelId].every(isMattermostId))
      throw new TypeError("Invalid Mattermost conversation identity.");
  }
  const readJoinedTeams = async () => {
    const cached = await invoke<JoinedTeams | null>("read_joined_teams", {
      rid,
    });
    if (cached) historyChanges.roster(cached.teams, true);
    return cached;
  };
  const readStateTeams = (
    preferred: string,
    channels: readonly string[] | null,
  ) =>
    invoke<Record<string, string[]>>("read_state_teams", {
      rid,
      preferred,
      channels,
    });
  const readTeamSidebar = async (teamId: string) => {
    const cached = await invoke<StoredTeamSidebar | null>("read_team_sidebar", {
      rid,
      teamId,
    });
    if (cached)
      await historyChanges.sidebar(teamId, cached.data.channels, true);
    return cached;
  };
  function refreshTeamSidebar(
    teamId: string,
    signal?: AbortSignal,
    expected?: ExpectedChannelMembership,
  ) {
    return withAccountLifetime(async (active) => {
      const checks = await membershipChanges.verifyPendingJoins(
        teamId,
        async (channelId) => {
          const state = await observeChannelMembership(
            config,
            rid,
            userId,
            teamId,
            channelId,
            "member",
            active,
            historyChanges.sourceChanged,
            historyChanges.departed,
          );
          if (state === "localPending") throw "history_storage_unavailable";
          if (state === "superseded")
            throw Error("Channel membership check superseded");
          return state;
        },
      );
      const publishMembership = membershipChanges.beginCatalog(teamId, signal);
      return refreshNavigation(
        active,
        () =>
          sidebarReadsFor(accountLifetime.signal, teamId).reserve(active, () =>
            invoke<number | null>("begin_sidebar_load", { rid, teamId }),
          ),
        async () => {
          const data = projectTeamSidebar(
            await loadTeamDirectory(config, userId, teamId, active, expected),
          );
          checks.validate(data.channels);
          // A background refresh may be the first visit to this team.
          // Read before publication so a failed read releases the load.
          if (historyChanges.needsSidebarSeed(teamId))
            await readTeamSidebar(teamId);
          return data;
        },
        async (load, data) => {
          const stored = await invoke<boolean>("store_team_sidebar", {
            rid,
            load,
            data,
          });
          if (stored)
            await historyChanges.sidebar(
              teamId,
              data.channels,
              false,
              async (channelId) => {
                if (active.aborted) return undefined;
                try {
                  const member = await channels.getChannelMember(
                    { channelId, userId },
                    { signal: active },
                  );
                  return member.channelId === channelId &&
                    member.userId === userId
                    ? true
                    : undefined;
                } catch (error) {
                  if (error instanceof ResponseError) {
                    await releaseErrorBody(error);
                    if (active.aborted) return undefined;
                    if (
                      error.response.status === 403 ||
                      error.response.status === 404
                    )
                      return false;
                  }
                  return undefined;
                }
              },
            );
          if (stored && !active.aborted) {
            let snapshot: ReturnType<typeof readTeamSidebar> | undefined;
            const readStored = () => (snapshot ??= readTeamSidebar(teamId));
            await checks.stored(readStored);
            await publishMembership(data.channels, readStored);
          }
          return stored;
        },
        (load) => invoke<void>("cancel_sidebar_load", { rid, load }),
      );
    }, signal);
  }
  async function loadChannelMember(
    teamId: string,
    channelId: string,
    signal: AbortSignal,
    {
      request = () =>
        channels.getChannelMember({ userId, channelId }, { signal }),
      includeTotals = false,
      observation,
      onPrimaryRead,
    }: {
      request?: () => Promise<ChannelMember & { teamId?: string }>;
      includeTotals?: boolean;
      observation?: ChannelMemberObservation;
      onPrimaryRead?: (viewedAt: number | null) => void;
    } = {},
  ) {
    assertKnownConversationIdentity(teamId, channelId);
    const reserve = () =>
      invoke<number | null>("begin_channel_member_load", {
        rid,
        teamId,
        channelId,
      });
    async function cancel(load: number) {
      try {
        await invoke<void>("cancel_channel_member_load", { rid, load });
      } catch (error) {
        if (error !== "unknown_connection" && error !== "cancelled")
          throw error;
      }
    }
    let totalsLoad: number | null = null;
    try {
      const mark = await refreshNavigation(
        signal,
        reserve,
        async () => {
          const member = await request();
          if (
            member.channelId !== channelId ||
            member.userId !== userId ||
            (member.teamId && member.teamId !== teamId)
          )
            throw new TypeError("Invalid Mattermost channel membership.");
          const counts = projectMemberCounts(member);
          signal.throwIfAborted();
          onPrimaryRead?.(counts.lastViewedAt);
          if (!includeTotals) return { counts, teamId: member.teamId };
          signal.throwIfAborted();
          totalsLoad = await reserve();
          if (totalsLoad === null) return null;
          signal.throwIfAborted();
          const channel = await channels.getChannel({ channelId }, { signal });
          if (
            channel.id !== channelId ||
            channel.totalMsgCount === undefined ||
            channel.totalMsgCountRoot === undefined ||
            !(
              ((channel.type === "O" || channel.type === "P") &&
                channel.teamId === teamId) ||
              ((channel.type === "D" || channel.type === "G") &&
                channel.teamId === "")
            )
          )
            throw new TypeError("Invalid Mattermost channel for read counts.");
          return {
            counts,
            totals: projectChannelTotals(channel),
            teamId: member.teamId,
          };
        },
        async (load, row) => {
          if (!row) {
            await cancel(load);
            return null;
          }
          const { counts, totals, teamId: receiptTeam } = row;
          const totalsReservation = totalsLoad;
          totalsLoad = null;

          const stored = await invoke<
            Parameters<typeof channelReadReceipt>[0] | null
          >("store_channel_member_counts", {
            rid,
            load,
            ...(totalsReservation !== null && {
              totalsLoad: totalsReservation,
            }),
            data: {
              userId,
              channelId,
              ...counts,
              ...(totals && { totals }),
              ...(receiptTeam !== undefined && { teamId: receiptTeam }),
            },
          });
          if (!stored) return null;
          const mark = channelReadReceipt(stored);
          // A totals-only SQLite commit can carry membership from a team replica.
          if (
            observation?.channelId === channelId &&
            mark.counts.lastViewedAt === counts.lastViewedAt
          )
            observation.confirm(mark);
          return mark;
        },
        cancel,
      );
      return mark || null;
    } finally {
      if (totalsLoad !== null) await cancel(totalsLoad);
    }
  }
  function checkAddressedChannel(
    team: string,
    id: string,
    delivery: AbortSignal,
    check: ReadStateCheck,
    publish: (marks: readonly ChannelVisitReceipt[]) => void,
    observation?: ChannelMemberObservation,
  ) {
    let candidate = team;
    return check(
      `channel/${id}`,
      async (signal) => {
        const mark = await loadChannelMember(candidate, id, signal, {
          includeTotals: true,
          observation,
        });
        signal.throwIfAborted();
        if (mark) {
          publish([mark]);
          return;
        }
        // A newer count can supersede this read. Only a change of membership
        // requires another signed request, through the remaining joined catalog.
        const [retained] = Object.keys(await readStateTeams(candidate, [id]));
        signal.throwIfAborted();
        if (retained && retained !== candidate) {
          candidate = retained;
          return false;
        }
      },
      delivery,
    );
  }
  const channelReads = accountChannelReadState(config, userId, readWhileOpen);
  const visibility = storedConversationVisibility(
    config,
    userId,
    rid,
    readTeamSidebar,
  );
  const readWorkspaceSettings = () =>
    invoke<SavedWorkspaceSettings>("read_workspace_settings", { rid });
  const { submitStagedDraft, ...delivery } = accountDelivery(
    rid,
    readWhileOpen,
    posts,
    userId,
    activity,
    notifyDraftChanges,
    (id, message) => rememberComposerText(accountLifetime.signal, message, id),
  );
  const hasCachedOriginal = (fileId: string) =>
    readWhileOpen(() =>
      invoke<boolean>("has_cached_original", { rid, fileId }),
    );
  function acquireOriginal(
    fileId: string,
    options?: OriginalAcquisitionOptions,
  ) {
    if (retired) return Promise.reject(retired);
    return acquireAccountOriginal(rid, fileId, accountLifetime.signal, options);
  }
  const originals = createOriginalObservations(
    hasCachedOriginal,
    acquireOriginal,
  );
  const commands = new CommandsApi(config);
  type LocalReadChanged = (
    channels: readonly string[],
    threads: boolean,
    viewed?: Record<string, number>,
  ) => void;
  const readListeners = new Set<LocalReadChanged>();
  const notifyDesktopReads: LocalReadChanged = (channels, threads, viewed) => {
    for (const listener of readListeners) listener(channels, threads, viewed);
  };
  const followedThreads = accountFollowedThreads(config, readWhileOpen, () =>
    notifyDesktopReads([], true),
  );
  const desktopUnread = accountDesktopUnread(config, userId, followedThreads);
  async function readCheckedThreadPage(
    query: Parameters<typeof followedThreads.readFollowedThreads>[0],
    signal?: AbortSignal,
    publish?: (
      rows: Awaited<
        ReturnType<typeof followedThreads.readFollowedThreads>
      >["items"],
    ) => void,
  ) {
    const page = await followedThreads.readFollowedThreads(query, signal);
    const previews = page.items.flatMap(({ post }) =>
      post
        ? [
            {
              id: post.id,
              channelId: post.channelId,
              createAt: post.createAt,
              updateAt: post.updateAt,
            },
          ]
        : [],
    );

    return readWhileOpen(
      () =>
        historyChanges.publishAfterCommit(async () => {
          signal?.throwIfAborted();
          const checked = previews.length
            ? await invoke<Record<string, (typeof page.items)[number]["post"]>>(
                "check_thread_previews",
                { rid, previews },
              )
            : {};
          signal?.throwIfAborted();
          const checkedPage = {
            ...page,
            items: page.items.map((row) => {
              if (!row.post || !Object.hasOwn(checked, row.id)) return row;
              const post = checked[row.id];
              return post
                ? { ...row, post }
                : { ...row, post: null, limitedChannel: row.post.channelId };
            }),
          };
          publish?.(checkedPage.items);
          return checkedPage;
        }),
      signal,
    );
  }
  const search = accountSearch(config, readWhileOpen);
  const publishedEmoji = publishedCustomEmojiIds(
    (name, signal) => readCustomEmoji(config, name, signal),
    accountLifetime.signal,
  );
  const readOwnedEmojiImage = shareCustomEmojiImages(
    (id, signal) => readCustomEmojiImage(config, id, signal),
    accountLifetime.signal,
    retireEmoji,
  );
  const historyWriter = {
    publishAfterCommit: historyChanges.publishAfterCommit,
    begin: (channelId: string) =>
      invoke<number>("begin_channel_history_load", { rid, channelId }),
    async store<Result = ChannelRefreshResult>(
      load: number,
      page: {
        channelId: string;
        firstInaccessiblePostTime?: number;
        source: {
          kind: string;
          threadCutoff?: number;
          [field: string]: unknown;
        };
        [field: string]: unknown;
      },
    ) {
      const previews =
        page.firstInaccessiblePostTime || page.source.threadCutoff
          ? historyChanges.mountedPreviews(page.channelId)
          : [];
      const { previewAccess, ...result } = await invoke<
        {
          previewAccess?: CheckedThreadPreviews;
        } & Result &
          PageCommit
      >("store_channel_history_page", {
        rid,
        load,
        page: previews.length ? { ...page, mountedPreviews: previews } : page,
      });
      if (previewAccess) historyChanges.publishPreviews(previewAccess);
      return result as Result & PageCommit;
    },
    cancel: async (load: number) => {
      try {
        await invoke<void>("cancel_channel_history_load", { rid, load });
      } catch (error) {
        // A closed resource has already discarded all its pending loads.
        if (error !== "unknown_connection" && error !== "cancelled")
          throw error;
      }
    },
  };
  const postReactions = accountPostReactions(config, userId, readWhileOpen);
  function reactionReadTime(
    snapshot: ReactionSnapshot,
    received: ReactionSnapshot["reactions"] | undefined,
    signedReadStartedAt: number,
  ) {
    // A superseding snapshot only covers this read if it lists the same participants.
    if (
      received?.length === snapshot.reactions.length &&
      snapshot.reactions.every(
        ({ userId, emojiName }, index) =>
          received[index].userId === userId &&
          received[index].emojiName === emojiName,
      )
    )
      return signedReadStartedAt;
  }
  async function readAndPublishPostReactions(
    address: PostReactionAddress,
    signal: AbortSignal,
    exact: boolean,
    account = false,
  ) {
    signal.throwIfAborted();
    const read = await historyChanges.publishAfterCommit(async () => {
      signal.throwIfAborted();
      const observed = await invoke<
        | { kind: "unavailable" }
        | { kind: "confirmed"; snapshot: ReactionSnapshot }
        | { kind: "needed"; load: number }
      >("begin_live_reaction_load", { rid, address, exact });
      if (observed.kind === "confirmed" && !signal.aborted)
        historyChanges.notifyReaction(signal, {
          ...address,
          ...observed.snapshot,
        });
      return observed;
    });
    if (read.kind === "unavailable") return "unavailable" as const;
    if (read.kind === "confirmed") return read.snapshot;
    const { load } = read;
    let rows:
      | Awaited<ReturnType<typeof postReactions.readPostReactions>>
      | undefined;
    let signedReadStartedAt = 0;
    try {
      signal.throwIfAborted();
      if (navigator.onLine) {
        const get = () => {
          signedReadStartedAt = performance.now();
          return postReactions.readPostReactions(address.postId, signal);
        };
        // Another connection can receive Retry-After while this job is queued.
        rows = account
          ? await backgroundPage.concurrent(signal, get)
          : await get();
      }
      signal.throwIfAborted();
    } catch (error) {
      await historyWriter.cancel(load);
      throw error;
    }
    if (!rows) {
      await historyWriter.cancel(load);
      return;
    }
    return historyChanges.publishAfterCommit(async () => {
      if (signal.aborted) {
        await historyWriter.cancel(load);
        return;
      }
      const snapshot = await invoke<ReactionSnapshot | null>(
        "store_live_reactions",
        { rid, load, rows },
      );
      if (snapshot && !signal.aborted)
        historyChanges.notifyReaction(
          signal,
          { ...address, ...snapshot },
          reactionReadTime(snapshot, rows, signedReadStartedAt),
        );
      return snapshot;
    });
  }
  const queueReactionReads = queueLiveReactionReads(
    readAndPublishPostReactions,
    accountLifetime.signal,
    !isAndroid,
  );
  async function confirmAccountReaction(
    address: PostReactionAddress,
    signal: AbortSignal,
    exact: boolean,
  ) {
    const covered = await new Promise<boolean>((done, failed) => {
      queueReactionReads([address], signal, exact, undefined, { done, failed });
    });
    signal.throwIfAborted();
    if (!covered) throw new PostObservationSuperseded();
  }
  function publishPageReactions(
    reactions: readonly ReactionPublication[],
    signedReadStartedAt: number,
  ) {
    // A submitted commit can finish after the view that started it closes.
    if (accountLifetime.signal.aborted) return;
    for (const reaction of reactions)
      historyChanges.notifyReaction(
        accountLifetime.signal,
        reaction,
        signedReadStartedAt,
      );
  }
  function historyChangesForNotice(changes: readonly CommittedPostChange[]) {
    // Readers get the committed SQLite observations even if REST responses crossed.
    return changes.map((change) => {
      if (
        change.kind === "remove" ||
        (change.reactions === undefined &&
          change.acknowledgements === undefined &&
          (change.channelMentions === undefined ||
            change.channelMentionsObservation !== undefined) &&
          change.reminderTarget === undefined)
      )
        return change;
      const {
        reactions: _reactions,
        acknowledgements: _acknowledgements,
        channelMentions: _channelMentions,
        channelMentionsObservation: _channelMentionsObservation,
        reminderTarget: _reminderTarget,
        ...post
      } = change;
      return {
        ...post,
        ...(change.channelMentionsObservation !== undefined && {
          channelMentions: change.channelMentions,
          channelMentionsObservation: change.channelMentionsObservation,
        }),
      };
    });
  }
  let latestPolicyRead: symbol | undefined;
  let policyGeneration = 0;
  let workspaceConfirmed = false;
  let historyAvailable = false;
  let liveServerSettings: Pick<
    ServerPolicy,
    | "maxPostSize"
    | "delayChannelAutocomplete"
    | "fileUpload"
    | "mobileFileDownload"
    | "lastActiveTimeEnabled"
    | "minimumHashtagLength"
    | "latex"
    | "linkPreviewsEnabled"
    | "emojiPickerEnabled"
    | "notificationDelivery"
    | "emailInvitationsEnabled"
    | "guestInvitationsEnabled"
    | "customUserStatusesEnabled"
    | "postEditWithoutPosting"
  > = {};
  let liveSyncedDrafts: ServerPolicy["syncedDraftsAllowed"];
  let liveOwnProfilePolicy: OwnProfilePolicy | undefined;
  let liveTeamIconMaxBytes: string | undefined;
  let liveTyping: ChannelTypingPolicy | null = null;
  function sendCardAction(
    postId: string,
    actionId: string,
    selectedOption?: string,
    cookie?: string,
  ) {
    return readWhileOpen(() =>
      executeCardAction(posts, postId, actionId, selectedOption, cookie),
    );
  }
  const channelEvents = accountChannelEvents(rid, sendCardAction);
  historyChanges.subscribeToDepartures(
    channelEvents.revokePersonal,
    channelEvents.hasPersonal,
  );
  function refreshEventAfterDeletion(commit: { eventRoot?: string }) {
    const root = commit.eventRoot;
    if (!root) return;
    const signal = accountLifetime.signal;
    // The delete has committed. A disconnected reader can still open saved replies.
    void retryPostObservation(
      () => api.readPostAnchor(root, signal),
      signal,
    ).catch(() => {});
  }

  function retainedPublishedPostCommit(
    load: number,
    change: Extract<ReturnType<typeof channelPostChange>, { kind: "remove" }>,
  ): ConfirmedPostHistoryRetry {
    const { channelId } = change;
    const retry: ConfirmedPostHistoryRetry = {
      apply(signal) {
        return withAccountLifetime(
          (active) =>
            historyChanges.publishAfterCommit(async () => {
              active.throwIfAborted();
              let commit:
                | { kind: "removed" | "unavailable"; eventRoot?: string }
                | { retry: number };
              try {
                commit = await invoke("retry_published_post_history_change", {
                  rid,
                  load,
                });
              } catch (error) {
                active.throwIfAborted();
                if (error === "invalid_exchange_state")
                  throw new ConfirmedPostHistoryError(error, retry);
                if (
                  error === "unknown_history_load" ||
                  error === "session_unavailable"
                )
                  return "unavailable";
                throw new ConfirmedPostHistoryError(error);
              }
              if ("retry" in commit)
                throw new ConfirmedPostHistoryError(
                  "history_storage_unavailable",
                  retry,
                );
              if (commit.kind !== "removed") return "unavailable";
              historyChanges.notify(channelId, active, [change]);
              refreshEventAfterDeletion(commit);
              return "applied";
            }),
          signal,
        );
      },
      async dispose() {
        try {
          await historyWriter.cancel(load);
        } catch (error) {
          if (error !== "unknown_history_load") throw error;
        }
      },
    };
    return retry;
  }

  const desktopExport = ["darwin", "linux"].includes(
    import.meta.env.UMMKA_PLATFORM,
  );

  async function refreshAttachment(
    channel: unknown,
    postId: string | null,
    fileId: string,
    active: AbortSignal,
  ) {
    active.throwIfAborted();
    if (
      !postId ||
      !isMattermostId(channel) ||
      !(await refreshStoredPost(channel, postId, active, fileId).catch(
        rethrowWithoutBody,
      ))
    )
      throw "unavailable";
  }

  async function withAttachmentDescriptor<T>(
    read: () => Promise<T>,
    postId: string | null,
    fileId: string,
    online: boolean,
    signal: AbortSignal,
  ) {
    try {
      return await read();
    } catch (error) {
      if (
        !online ||
        !postId ||
        !error ||
        typeof error !== "object" ||
        !("refreshPost" in error) ||
        !isMattermostId(error.refreshPost)
      )
        throw error;
      await refreshAttachment(error.refreshPost, postId, fileId, signal);
      signal.throwIfAborted();
      return read();
    }
  }

  function exportFile(
    source: "server" | "cache",
    postId: string | null,
    fileId: string,
    online: boolean,
    suggestedName?: string,
    signal?: AbortSignal,
  ) {
    const active = signal
      ? AbortSignal.any([signal, accountLifetime.signal])
      : accountLifetime.signal;
    return saveDesktopAttachment({
      source,
      rid,
      postId,
      fileId,
      online,
      suggestedName,
      signal: active,
      refresh: (channel) => refreshAttachment(channel, postId, fileId, active),
    });
  }

  function publishStoredChanges(
    channelId: string,
    source: AbortSignal,
    committed: Extract<PostEventWrite, { kind: "applied" }>,
  ) {
    historyChanges.notify(
      channelId,
      source,
      committed.changes,
      undefined,
      undefined,
      withheldBodies(committed.archived),
    );
    // A mounted thread can already have this body at the same version.
    for (const post of committed.changes) {
      if (
        post.kind === "save" &&
        post.reactions &&
        post.reactionObservation &&
        committed.confirmedReactions?.includes(post.id)
      ) {
        historyChanges.notifyReaction(source, {
          channelId,
          postId: post.id,
          reactions: post.reactions,
          observation: post.reactionObservation,
        });
      }
    }
  }

  async function refreshStoredPost(
    channelId: string,
    postId: string,
    active: AbortSignal,
    requestedFile?: string,
    reactionProbe = false,
  ) {
    const load = await historyWriter.begin(channelId);
    const changes: ReturnType<typeof channelPostChange>[] = [];
    let denied = false;
    try {
      const post = await posts.getPost({ postId }, { signal: active });
      if (
        reactionProbe &&
        post.userId !== userId &&
        post.id === postId &&
        post.channelId === channelId
      ) {
        await historyWriter.cancel(load);
        return true;
      }
      changes.push(
        channelPostChange(channelId, postId, post, {
          embeds: "complete",
          reactionCoverage: reactionProbe ? "complete" : "partial",
          acknowledgementCoverage: "complete",
          reminderCoverage: "complete",
        }),
      );
    } catch (error) {
      if (
        error instanceof ResponseError &&
        [403, 404].includes(error.response.status)
      ) {
        denied = true;
        await releaseErrorBody(error);
      } else {
        await historyWriter.cancel(load);
        throw error;
      }
    }
    const change = changes[0];
    const attachments =
      change?.kind === "save" ? change.attachments : undefined;
    const ids = attachments?.fileIds ?? [];
    if (
      requestedFile &&
      attachments &&
      ids.some(
        (id) =>
          !attachments.files?.some(
            (file) =>
              file.id === id &&
              (file.archived || file.name || file.extension || file.mimeType),
          ),
      )
    ) {
      try {
        const files = await readPostFiles(posts, channelId, postId, active);
        attachments.files = files.filter((file) => ids.includes(file.id));
      } catch (error) {
        await historyWriter.cancel(load);
        throw error;
      }
    }
    return historyChanges.publishAfterCommit(async () => {
      if (active.aborted) {
        await historyWriter.cancel(load);
        active.throwIfAborted();
      }
      const committed = await invoke<PostEventWrite>(
        "store_channel_history_changes",
        { rid, load, changes, archived: denied ? [postId] : [] },
      );
      if (committed.kind === "applied")
        publishStoredChanges(channelId, active, committed);
      if (reactionProbe) {
        if (committed.kind === "superseded")
          throw new PostObservationSuperseded();
        return coversReactions(committed, postId);
      }
      // An older denial can lose to a newer signed observation. Only a
      // membership-checked permalink read may use the winning stored body.
      if (denied)
        return (
          !requestedFile &&
          committed.kind === "applied" &&
          !committed.archived?.includes(postId)
        );
      return (
        !requestedFile ||
        (ids.includes(requestedFile) &&
          committed.kind === "applied" &&
          committed.confirmed.includes(postId))
      );
    });
  }

  function deniesPost(error: unknown) {
    return (
      error instanceof ResponseError &&
      [403, 404].includes(error.response.status)
    );
  }

  async function finishPointRead(
    load: number,
    postId: string,
    denial: "body" | "unavailable" | null,
    signal?: AbortSignal,
    destination?: {
      channelId: string;
      channelJoined: boolean;
      team?: [string, boolean];
    },
  ) {
    await historyChanges.publishAfterCommit(async () => {
      const result = await invoke<
        | { kind: "archived"; channelId: string | null }
        | { kind: "superseded" }
        | null
      >("finish_cached_post_observation", {
        rid,
        load,
        observation: denial && !destination ? "archived" : null,
        ...(destination && { destination }),
      });
      if ((denial || destination) && result?.kind === "superseded")
        throw new PostObservationSuperseded();
      if (denial && result?.kind === "archived" && result.channelId)
        historyChanges.notifyAccess(result.channelId, signal, {
          kind: denial,
          postId,
        });
    });
  }

  async function changePublishedPostHistory(
    target: PublishedPostTarget,
    submit: (
      target: PublishedPostTarget,
      active: AbortSignal,
    ) => Promise<ReturnType<typeof channelPostChange>>,
    signal?: AbortSignal,
  ) {
    const { id, userId: authorId, channelId, rootId } = target;
    const address = { id, userId: authorId, channelId, rootId };
    return withAccountLifetime(async (active) => {
      active.throwIfAborted();
      assertPublishedPostTarget(address);
      const load = await invoke<number>("begin_published_post_history_change", {
        rid,
        target: address,
      });
      let change: ReturnType<typeof channelPostChange>;
      try {
        active.throwIfAborted();
        change = await submit(address, active);
      } catch (error) {
        await historyWriter.cancel(load).catch(() => {});
        throw error;
      }
      return historyChanges.publishAfterCommit(async () => {
        type PublishedPostCommit =
          | { kind: "current"; post: LocalPost }
          | { kind: "removed" | "unavailable"; eventRoot?: string }
          | { retry: number };
        let commit: PublishedPostCommit;
        try {
          active.throwIfAborted();
          commit = await invoke<PublishedPostCommit>(
            "store_published_post_history_change",
            {
              rid,
              load,
              change,
            },
          );
        } catch (error) {
          await historyWriter.cancel(load).catch(() => {});
          active.throwIfAborted();
          throw new ConfirmedPostHistoryError(error);
        }
        if ("retry" in commit && change.kind === "remove") {
          const retry = retainedPublishedPostCommit(commit.retry, change);
          if (active.aborted) {
            await retry.dispose().catch(() => {});
            active.throwIfAborted();
          }
          throw new ConfirmedPostHistoryError(
            "history_storage_unavailable",
            retry,
          );
        }
        if ("retry" in commit)
          throw new ConfirmedPostHistoryError("invalid_history_result");
        const saved =
          commit.kind === "current" && change.kind === "save"
            ? { ...commit.post, kind: "save" as const }
            : commit.kind === "removed" && change.kind === "remove"
              ? change
              : null;
        if (!saved) throw new ConfirmedPostHistoryError("unavailable");
        // The caller correlates its publication with the write it opened.
        // The combined signal still owns transport and SQLite cancellation.
        historyChanges.notify(channelId, signal ?? active, [
          saved.kind === "save" &&
          change.kind === "save" &&
          saved.updateAt !== change.updateAt
            ? { ...saved, cachedProjection: true }
            : saved,
        ]);
        if (commit.kind === "removed") refreshEventAfterDeletion(commit);
        return saved;
      });
    }, signal);
  }

  async function readStatusPeople<T>(
    read: (confirm: (people: readonly StatusPerson[]) => void) => Promise<T>,
    people: (result: T) => readonly StatusPerson[],
    signal?: AbortSignal,
    options?: { recheckDenied?: boolean },
  ) {
    const observation = accountProfilesFor(
      accountLifetime.signal,
    ).beginPeopleRead(options);
    const requiresGrant = new Set<string>();
    const confirm = (rows: readonly StatusPerson[]) => {
      signal?.throwIfAborted();
      accountLifetime.signal.throwIfAborted();
      for (const id of observation.confirm(rows)) requiresGrant.add(id);
      // These decoded rows can stay mounted after a visibility change.
      // The account observation remains the authority for their status.
      for (const row of rows) delete row.customStatus;
    };
    try {
      const result = await read(confirm);
      confirm(people(result));
      if (requiresGrant.size) {
        const reconciliation = new AbortController();
        const owners = [accountLifetime.signal, reconciliation.signal];
        if (signal) owners.push(signal);
        await withAbortSignals(owners, async (active) => {
          try {
            await reconcileReadScopes(
              active,
              [...requiresGrant].map((id) =>
                readSignedRecipient({ kind: "user-id", id }, active),
              ),
            );
            active.throwIfAborted();
          } catch (error) {
            active.throwIfAborted();
            if (typeof directoryProblem(error) === "string") throw error;
          } finally {
            // Session loss can finish reconciliation before sibling reads.
            reconciliation.abort();
          }
        });
      }
      return result;
    } finally {
      observation.stop();
    }
  }

  async function readSavedProfiles(
    query: VisibleProfileQuery,
    signal?: AbortSignal,
  ): Promise<SavedProfiles> {
    signal?.throwIfAborted();
    const authors = accountProfilesFor(accountLifetime.signal);
    const read = authors.begin(query.usernames.length ? null : query.ids);
    try {
      const {
        profiles,
        usernames,
        visibility,
        ambiguousUsernames,
        ownershipRevision,
      } = await readWhileOpen(
        () =>
          invoke<
            SavedProfiles & {
              visibility?: Record<string, ProfileVisibility>;
              ambiguousUsernames?: string[];
            }
          >("read_saved_profiles", { rid, query }),
        signal,
      );
      if (ambiguousUsernames && ownershipRevision === undefined)
        throw "invalid_directory";
      if (ownershipRevision !== undefined) {
        authors.observeSavedNames(
          query.usernames,
          usernames,
          ambiguousUsernames ?? [],
          BigInt(ownershipRevision),
        );
      }
      // Another connection can revoke or restore a profile during this
      // account's lifetime. SQLite reads its row and visibility atomically.
      if (visibility) {
        read.observeVisibility(visibility);
        for (const id of Object.keys(visibility)) {
          const profile = profiles[id];
          read.publish([id], () => profile, profile ? "saved" : "exact");
        }
      }
      const visible = Object.entries(profiles).filter(([, p]) =>
        read.canReadSaved(p),
      );
      const aliases = new Set(Object.values(usernames));
      read.publish(
        visible
          .filter(
            ([id, profile]) =>
              aliases.has(id) && profile.nameObservation !== undefined,
          )
          .map(([id]) => id),
        (id) => profiles[id],
        "saved",
      );
      if (visible.length === Object.keys(profiles).length)
        return { profiles, usernames, ownershipRevision };
      const accepted = Object.fromEntries(visible);
      return {
        profiles: accepted,
        ownershipRevision,
        usernames: Object.fromEntries(
          Object.entries(usernames).filter(([, id]) =>
            Object.hasOwn(accepted, id),
          ),
        ),
      };
    } finally {
      read.stop();
    }
  }
  const profileLoad = {
    begin: (scope: { exactId: string } | { ids: readonly string[] }) =>
      invoke<number>("begin_channel_profile_load", { rid, ...scope }),
    store: (load: number, profiles: ChannelProfile[]) =>
      invoke<{
        observation: string;
        nameClaims?: Record<string, string | null>;
        ownershipRevision?: string;
        survivingProfiles?: Record<string, ChannelProfile>;
        ambiguousUsernames?: string[];
        profiles: ChannelProfile[];
        visibility: Record<string, ProfileVisibility>;
      }>("store_channel_profiles", {
        rid,
        load,
        profiles,
      }),
    cancel: (load: number) =>
      invoke<void>("cancel_channel_profile_load", { rid, load }),
  };
  async function refreshAccountProfiles(
    scope: Parameters<typeof profileLoad.begin>[0],
    signal: AbortSignal,
    fetchProfiles: () => Promise<ChannelProfile[]>,
  ) {
    const authors = accountProfilesFor(accountLifetime.signal);
    // Any profile write can also establish a different ID as the surviving owner.
    const publication = authors.begin(
      null,
      "exactId" in scope ? [scope.exactId] : scope.ids,
    );
    try {
      return await refreshNavigation(
        signal,
        () => profileLoad.begin(scope),
        fetchProfiles,
        async (load, profiles) => {
          const card =
            "exactId" in scope ? profiles[0]?.cardDetails : undefined;
          const {
            profiles: stored,
            nameClaims,
            ownershipRevision,
            survivingProfiles,
            ambiguousUsernames,
            visibility,
            observation,
          } = await profileLoad.store(
            load,
            profiles.map(
              ({ cardDetails: _details, customStatus: _status, ...profile }) =>
                profile,
            ),
          );
          const addressed = Object.keys(visibility);
          if (
            (nameClaims && ownershipRevision === undefined) ||
            stored.some(({ id }) => !Object.hasOwn(visibility, id)) ||
            ("exactId" in scope &&
              (addressed.length !== 1 ||
                addressed[0] !== scope.exactId ||
                stored.length > 1))
          )
            throw "invalid_directory";
          const accepted = new Map(
            stored.map((profile) => [profile.id, profile]),
          );
          // A view can close while SQLite commits. The account still owns the
          // result until it retires and closes the common observation store.
          publication.observeVisibility(visibility);
          publication.observeMentionClaims(
            nameClaims ?? {},
            BigInt(ownershipRevision ?? observation),
            ambiguousUsernames,
            "exactId" in scope && !stored.length ? scope.exactId : undefined,
          );
          if (survivingProfiles)
            publication.publish(
              Object.keys(survivingProfiles),
              (id) => survivingProfiles[id],
              "saved",
            );
          publication.publish(
            addressed,
            (id) => accepted.get(id),
            "exactId" in scope ? "exact" : "server",
          );
          publication.publishStatuses(profiles, BigInt(observation));
          if (card && "exactId" in scope && accepted.has(scope.exactId))
            publication.publishCard(scope.exactId, card, BigInt(observation));
          return stored.flatMap(({ id }) => {
            const current = authors.observed(id);
            return current ? [current] : [];
          });
        },
        profileLoad.cancel,
      );
    } finally {
      publication.stop();
    }
  }

  function readSignedRecipient(
    target: ConversationRecipientTarget,
    active: AbortSignal,
    includeCardDetails = false,
  ) {
    return readConversationRecipient(
      new UsersApi(config),
      target,
      readSavedProfiles,
      active,
      async (id, read): Promise<ChannelProfile | null> => {
        await refreshAccountProfiles({ exactId: id }, active, async () => {
          const profile = await read();
          return profile ? [profile] : [];
        });
        // Another signed read may have changed visibility while the
        // committed result was in flight through the native bridge.
        const authors = accountProfilesFor(accountLifetime.signal);
        const profile = authors.confirmed(id);
        if (!profile && !authors.refused(id))
          throw TypeError(
            "The exact profile read did not confirm a recipient.",
          );
        return profile;
      },
      includeCardDetails,
    );
  }
  function readAccountRecipient(
    target: ConversationRecipientTarget,
    signal?: AbortSignal,
    includeCardDetails = false,
  ) {
    return runAccountRequest(
      (active) => readSignedRecipient(target, active, includeCardDetails),
      signal,
    );
  }
  const { readListForStorage, ...syncedDrafts } = accountSyncedDrafts(
    config,
    userId,
    runWithStatusOnlyErrors,
    () => invoke<string | null>("read_account_event_connection_id", { rid }),
  );
  const scheduledPosts = accountScheduledPosts(
    config,
    userId,
    runWithStatusOnlyErrors,
    () => invoke<string | null>("read_account_event_connection_id", { rid }),
    async (signal) =>
      (await readWhileOpen(readWorkspaceSettings, signal)).server,
  );
  const timezoneWrites = accountTimezoneWrites(
    config,
    userId,
    accountLifetime.signal,
  );
  const scheduleAttempts = accountScheduleAttempts(
    rid,
    userId,
    scheduledPosts,
    withAccountLifetime,
    notifyDraftChanges,
  );
  const commandSuggestions = accountCommandSuggestions(
    commands,
    withAccountLifetime,
  );
  const rosterReads = bindAccountDirectoryReads(
    canonicalServerUrl(serverUrl),
    userId,
    accountLifetime.signal,
  );
  async function refreshJoinedTeams(active: AbortSignal) {
    const finishImagePreferenceRead = observeImageDefault(
      disclosureScope(canonicalServerUrl(serverUrl), userId),
    );
    let ticket: number | undefined;
    let sourceTeams: JoinedTeams["teams"] = [];
    let membership: SavedPostMembership | undefined;
    try {
      const accepted = await readWhileOpen(() =>
        refreshWithRecentScheduleRecovery(
          active,
          (reserve, observe) =>
            refreshNavigation(
              active,
              () =>
                atDirectoryStep("begin", () =>
                  rosterReads.reserve(active, () =>
                    invoke<number>("begin_team_directory_load", { rid }),
                  ),
                ),
              async () => {
                const recoveryCheck = await reserve();
                ticket = savedPosts.beginRead();
                const directory = await loadAccountDirectory(
                  config,
                  userId,
                  active,
                  atDirectoryStep,
                );
                observe(directory.recentSchedule);
                membership = projectSavedPostMembership(
                  userId,
                  directory.preferences,
                );
                const teams = projectJoinedTeams(directory);
                sourceTeams = teams;
                return {
                  teams,
                  ...(recoveryCheck !== undefined && { recoveryCheck }),
                  preferences: {
                    ...(await atDirectoryStep("sidebar", () =>
                      signedSidebarPreferences(userId, directory.preferences),
                    )),
                    composerPreferences: {
                      formattingBarHidden: directory.formattingBarHidden,
                      emojiTone: directory.emojiTone,
                      recentSchedule: directory.recentSchedule,
                    },
                  },
                };
              },
              (load, data) =>
                atDirectoryStep("publish", () =>
                  invoke<boolean>("store_team_directory", {
                    rid,
                    load,
                    ...data,
                  }),
                ),
              (load) =>
                invoke<void>("cancel_team_directory_load", { rid, load }),
            ),
          (published) => published,
        ),
      );
      if (accepted) {
        historyChanges.roster(sourceTeams);
        discovery.retain(new Set(sourceTeams.map((team) => team.id)));
        historyChanges.reconcileSources({
          kind: "roster",
          teams: new Set(sourceTeams.map((team) => team.name)),
        });
        if (ticket !== undefined && membership && !active.aborted)
          savedPosts.publish(ticket, membership);
        finishImagePreferenceRead();
        // The account can retain a committed update after its route is left.
        for (const listener of workspacePreferenceListeners) listener();
      }
      return accepted;
    } catch (error) {
      if (ticket !== undefined && !active.aborted)
        savedPosts.finishRead(ticket, error);
      throw error;
    } finally {
      if (ticket !== undefined) savedPosts.finishRead(ticket);
    }
  }
  function fetchThreadHistoryPage(
    query: ThreadPageRequest,
    signal?: AbortSignal,
  ) {
    const signedReadStartedAt = performance.now();
    return readWhileOpen(async () => {
      signal?.throwIfAborted();
      const { channelId, rootId } = query;
      const load = await historyWriter.begin(channelId);
      let page: Awaited<ReturnType<typeof readThreadPage>>;
      let changes: ReturnType<typeof channelPostChange>[] = [];
      try {
        if (retired) throw "cancelled";
        page = await readThreadPage(posts, query, signal);
        signal?.throwIfAborted();
        if (page.kind === "page") {
          changes = [page.root, ...page.replies].map((post) =>
            channelPostChange(channelId, post.id, post, {
              collapsedThreads: query.collapsedThreads,
              reactionCoverage: "complete",
              acknowledgementCoverage: "complete",
              reminderCoverage: "complete",
            }),
          );
        }
      } catch (error) {
        if (!retired && !signal?.aborted && deniesPost(error)) {
          try {
            await historyChanges.publishAfterCommit(async () => {
              const result = await invoke<PostEventWrite>(
                "store_channel_history_changes",
                {
                  rid,
                  load,
                  changes: [],
                  archived: [rootId],
                },
              );
              if (
                result.kind === "superseded" ||
                !result.archived?.includes(rootId)
              ) {
                throw new PostObservationSuperseded();
              }
              historyChanges.notifyAccess(channelId, signal, {
                kind: "unavailable",
                postId: rootId,
              });
            });
          } catch (replacement) {
            if (error instanceof ResponseError) await releaseErrorBody(error);
            throw replacement;
          }
        } else await historyWriter.cancel(load);
        throw error;
      }
      return historyChanges.publishAfterCommit(async () => {
        if (retired || signal?.aborted) {
          await historyWriter.cancel(load);
          throw retired ?? signal?.reason;
        }
        if (page.kind === "inaccessible") {
          const result = await historyWriter.store(load, {
            channelId,
            collapsedThreads: false,
            source: { kind: "thread", rootId },
            order: [],
            changes: [],
            firstInaccessiblePostTime: page.firstInaccessiblePostTime,
          });
          const access = withheldBodies(result.withheld) ?? [];
          if (result.kind !== "superseded")
            access.push({
              kind: "cutoff",
              rootId,
              time: page.firstInaccessiblePostTime,
            });
          historyChanges.notify(
            channelId,
            signal,
            undefined,
            undefined,
            undefined,
            access.length ? access : undefined,
          );
          if (result.kind === "superseded")
            throw new PostObservationSuperseded();
          return page;
        }
        const stored = await historyWriter.store<
          | {
              kind: "thread";
              newerBodies?: Record<string, LocalPost>;
              pendingPostIds?: Record<string, string>;
              cards: (CardSnapshot | null)[];
              reactions: (ReactionSnapshot | null)[];
              acknowledgements: (PostAcknowledgements | null)[];
              reminders?: (StoredPostReminder | null)[];
            }
          | { kind: "superseded" }
        >(load, {
          channelId,
          collapsedThreads: false,
          source: {
            kind: "thread",
            rootId,
            page: {
              collapsed: query.collapsedThreads,
              direction: query.direction,
              cursor: query.cursor,
              fromCreateAt: query.fromCreateAt,
              limit: query.perPage ?? historyPageSize,
              next: page.next,
            },
          },
          order: [],
          changes,
        });
        const accepted = new Set(stored.confirmed);
        const superseded =
          stored.kind === "superseded" ||
          (!accepted.has(rootId) && !stored.newerBodies?.[rootId]);
        if (
          !superseded &&
          (stored.cards.length !== changes.length ||
            stored.reactions.length !== changes.length ||
            stored.acknowledgements.length !== changes.length ||
            (stored.reminders && stored.reminders.length !== changes.length))
        )
          throw new TypeError("Incomplete cached thread observations.");
        const confirmed = changes.flatMap((post, index) =>
          accepted.has(post.id)
            ? [
                attachCommittedPostFields(
                  post,
                  stored.channelMentionSnapshots,
                  stored.threadSummarySnapshots,
                  stored.kind === "thread"
                    ? stored.cards[index]
                    : stored.cardSnapshots?.[post.id],
                ),
              ]
            : [],
        );
        if (!superseded && !signal?.aborted)
          publishedEmoji.observePosts(
            [page.root, ...page.replies].filter((post) =>
              accepted.has(post.id),
            ),
          );
        if (!superseded || confirmed.length)
          historyChanges.notify(
            channelId,
            signal,
            historyChangesForNotice(confirmed),
            undefined,
            signedReadStartedAt,
          );
        if (stored.reactionUpdates)
          publishPageReactions(
            committedPageReactions(confirmed, stored.reactionUpdates),
            signedReadStartedAt,
          );
        if (superseded) throw new PostObservationSuperseded();
        const attachObservations = (
          post: typeof page.root,
          index: number,
        ): typeof post & {
          storedBody?: LocalPost;
          cards?: readonly IntegrationCard[];
          cardRevision?: CardRevision;
          reactionObservation?: string;
          acknowledgements?: PostAcknowledgements;
        } & Partial<StoredPostReminder & StoredChannelMentions> => {
          const snapshot = stored.cards[index];
          const reactions = stored.reactions[index];
          const winner = stored.newerBodies?.[post.id];
          const current = winner
            ? {
                ...winner,
                storedBody: winner,
                rootId: winner.rootId ?? "",
                messageSource: winner.messageSource ?? undefined,
                deleteAt: 0,
                isFollowing: post.isFollowing,
              }
            : post;
          return {
            ...current,
            pendingPostId: stored.pendingPostIds?.[post.id],
            reactions: reactions?.reactions,
            reactionObservation: reactions?.observation,
            acknowledgements: stored.acknowledgements[index] ?? undefined,
            ...stored.channelMentionSnapshots?.[post.id],
            ...(current.type === "reminder" && stored.reminders?.[index]),
            ...committedCards(snapshot),
          };
        };
        return {
          ...page,
          root: attachObservations(page.root, 0),
          replies: page.replies.flatMap((post, index) =>
            accepted.has(post.id) || stored.newerBodies?.[post.id]
              ? [attachObservations(post, index + 1)]
              : [],
          ),
        };
      });
    }, signal);
  }
  function prepareOpeningPosts(
    rows: LocalPost[],
    signal?: AbortSignal,
    isCurrent?: () => boolean,
  ) {
    return withAccountLifetime(
      (active) =>
        preparePermalinkQuotes(
          rows,
          (references) =>
            readWhileOpen(
              () =>
                invoke<(LocalPost | null)[]>("read_saved_quotes", {
                  rid,
                  references,
                }),
              active,
            ),
          async (ids) => {
            const { profiles } = await readSavedProfiles(
              { ids, usernames: [] },
              active,
            );
            const store = accountProfilesFor(accountLifetime.signal);
            return (id) => (store.isDenied(id) ? undefined : profiles[id]);
          },
          historyChanges.observeQuoteSource,
          isCurrent,
        ),
      signal,
    );
  }
  function readStoredThreadWindow(
    query: ThreadWindowQuery,
    signal?: AbortSignal,
  ) {
    return readWhileOpen(
      () => invoke<LocalThreadWindow>("read_thread_window", { rid, query }),
      signal,
    );
  }
  const sharedThreadPage = shareThreadPage(
    fetchThreadHistoryPage,
    accountLifetime.signal,
  );
  const backgroundPage = accountBackgroundPages(
    canonicalServerUrl(serverUrl),
    userId,
  );
  const threadHistorySync = accountThreadHistorySync(
    accountLifetime.signal,
    readStoredThreadWindow,
    async (query, signal) => {
      const page = await backgroundPage(signal, () =>
        sharedThreadPage(query, signal),
      );
      if (page.kind !== "page") return page;
      return {
        kind: page.kind,
        next: page.next,
      };
    },
    (address, signal) => historySync.reconcileVisit(address, signal),
  );
  function reactionActivity(
    teamId: string,
    operation:
      | { kind: "read" | "capture" }
      | { kind: "seen"; through: number; membership: string }
      | {
          kind: "initialize";
          captured: number;
          recovered: number;
          membership: string;
        }
      | { kind: "select"; tab: "mentions" | "reactions"; membership: string },
  ) {
    return readWhileOpen(() =>
      invoke<{
        membership: string;
        baseline?: number;
        seenThrough: number | null;
        hasNew: boolean;
        compactTab: "mentions" | "reactions";
      }>("reaction_activity", { rid, teamId, operation }),
    );
  }
  const discovery = receivedReactionSearch(
    {
      userId,
      sidebarChannels: historyChanges.sidebarChannels,
      profile: (signal) => readSearchProfile(config, userId, signal),
      archived: async () =>
        (await readWorkspaceSettings()).server?.search?.archivedChannels ??
        false,
      search: search.readPostSearchPage,
      begin: (teamId) =>
        invoke<number>("begin_reaction_search", { rid, teamId }),
      cancel: historyWriter.cancel,
      async store(load, changes) {
        const scope = accountLifetime.signal;
        const missing: PostReactionAddress[] = [];
        let superseded = false;
        await historyChanges.publishAfterCommit(async () => {
          if (scope.aborted) {
            await historyWriter.cancel(load);
            scope.throwIfAborted();
          }
          const results = await invoke<Record<string, PostEventWrite> | null>(
            "store_reaction_search",
            { rid, load, changes },
          );
          if (results === null) throw new PostObservationSuperseded();
          for (const [channelId, result] of Object.entries(results)) {
            if (result.kind !== "applied") {
              superseded = true;
              continue;
            }
            publishStoredChanges(channelId, scope, result);
            // A newer body can win independently of its reaction snapshot.
            for (const post of result.changes)
              if (post.kind === "save" && !coversReactions(result, post.id))
                missing.push({ channelId, postId: post.id });
          }
        });
        // These reads publish through the same serial queue as the search.
        for (const address of missing)
          await confirmAccountReaction(address, scope, true);
        if (superseded) throw new PostObservationSuperseded();
      },
    },
    accountLifetime.signal,
  );
  const api = {
    ...connection,
    imageSources,
    prepareProfileImage: (
      identity: { id: string; lastPictureUpdate: number },
      signal: AbortSignal,
    ) =>
      prepareProfileImage(
        imageSources,
        identity,
        AbortSignal.any([signal, accountLifetime.signal]),
      ),
    lifetime: accountLifetime.signal,
    needsChannelJoinCheck: membershipChanges.needsJoinCheck,
    watchChannelLeave: membershipChanges.watchLeave,
    presence,
    ...(isAndroid && {
      openOriginalInViewer(
        postId: string | null,
        fileId: string,
        signal?: AbortSignal,
      ) {
        if (retired) return Promise.reject(retired);
        const active = signal
          ? AbortSignal.any([signal, accountLifetime.signal])
          : accountLifetime.signal;
        return openAndroidOriginal(rid, postId, fileId, active);
      },
    }),
    resolveConversationIdentifier(
      target: Extract<ChannelsTarget, { kind: "conversation" }>,
      known?: KnownChannelName,
      signal?: AbortSignal,
    ) {
      return readWhileOpen(
        () =>
          resolveConversationIdentifier(config, userId, target, known, signal),
        signal,
      );
    },
    observeChannelEvents(
      apply: Parameters<typeof channelEvents.observeChannelEvents>[0],
      signal: AbortSignal,
      onSocket?: Parameters<typeof channelEvents.observeChannelEvents>[2],
      onAudience?: Parameters<typeof channelEvents.observeChannelEvents>[3],
      onReader?: (active: boolean) => void,
      viewChannel?: () => string | null,
      owner?: "desktop" | "workspace",
    ) {
      const observesHistory = owner !== undefined;
      let readerActive = false;
      let foregroundSince = -Infinity;
      const visibilityChanged = () => {
        if (document.visibilityState === "hidden") incomingTyping.clear();
        else foregroundSince = performance.now();
      };
      document.addEventListener("visibilitychange", visibilityChanged);
      return readWhileOpen(() =>
        withAbortSignals([signal, accountLifetime.signal], (active) =>
          channelEvents.observeChannelEvents(
            async (notice, delivery) => {
              if (
                notice.kind === "personalPost" &&
                notice.change !== "deleted" &&
                historyChanges.hasLeft(notice.channelId)
              ) {
                notice.commands?.retire();
                return;
              }
              if (
                notice.kind === "threadModeChanged" ||
                notice.kind === "reconcile" ||
                notice.kind === "ownChannelMembership"
              )
                desktopUnread.invalidatePolicy();
              if (notice.kind === "collapsePreference") {
                clearImageDisclosure(
                  disclosureScope(canonicalServerUrl(serverUrl), userId),
                  notice.collapsed,
                );
              } else if (notice.kind === "reconcile") {
                // The ordered departure follows the early audience change. A
                // buffered reply may have reached the account in between.
                if (notice.joinedTeams && !notice.replayedMembership)
                  historyChanges.teamLeft();
                historyChanges.reconcileSources(
                  notice.joinedTeams
                    ? { kind: "roster", teams: new Set(notice.joinedTeams) }
                    : { kind: "reconcile" },
                );
              } else if (notice.kind === "channelStateChanged") {
                historyChanges.invalidateChannelEligibility(notice.channelId);
              } else if (notice.kind === "ownChannelMembership") {
                if (!notice.replayedMembership)
                  historyChanges.invalidateChannelEligibility(notice.channelId);
                historyChanges.sourceChanged(
                  notice.channelId,
                  {
                    kind: notice.change,
                  },
                  notice.replayedMembership,
                );
              } else if (notice.kind === "posts") {
                for (const change of notice.changes) {
                  if (
                    (change.kind !== "created" || change.rootId) &&
                    !(observesHistory && change.kind === "deleted")
                  )
                    historyChanges.sourceChanged(change.channelId, {
                      kind: change.kind,
                      postId: change.postId,
                      rootId: change.rootId,
                    });
                }
              }
              // The native reader drains old receipts before opening the next socket.
              if (
                notice.kind !== "typing" ||
                (readerActive &&
                  document.visibilityState !== "hidden" &&
                  notice.ageMs <= performance.now() - foregroundSince)
              )
                incomingTyping.apply(
                  notice,
                  liveTyping?.enabled ? liveTyping.intervalMs : null,
                );
              return apply(notice, delivery);
            },
            active,
            onSocket,
            (change) => {
              if (change.kind === "policyChanged") {
                if (change.policyGeneration < policyGeneration) return;
                if (change.freshQueue && observesHistory)
                  historySync.freshQueue(change.policyGeneration);
                if (change.policyGeneration > policyGeneration) {
                  policyGeneration = change.policyGeneration;
                  liveTyping = null;
                  liveTeamIconMaxBytes = undefined;
                  incomingTyping.clear();
                }
              }
              if (
                change.kind === "policyChanged" ||
                (change.kind === "teamDeparture" && change.own)
              )
                desktopUnread.invalidatePolicy();
              if (
                change.kind === "teamDeparture" &&
                change.own &&
                !change.replayedMembership
              ) {
                historyChanges.teamLeft(change.teamId);
                discovery.depart(change.teamId);
              }
              onAudience?.(change);
            },
            (active) => {
              readerActive = active;
              onReader?.(active);
              if (!active) incomingTyping.clear();
            },
            owner === "desktop",
            viewChannel
              ? isAndroid
                ? "workspace"
                : "channelVisits"
              : undefined,
            observesHistory
              ? {
                  notice: historySync.notice,
                  online(ready) {
                    historyAvailable = ready;
                    historySync.online(ready && workspaceConfirmed);
                  },
                }
              : undefined,
          ),
        ),
      ).finally(() =>
        document.removeEventListener("visibilitychange", visibilityChanged),
      );
    },
    incomingTyping: incomingTyping.view,
    composerTyping: {
      enabled: () => !retired && liveTyping?.enabled === true,
      signal: composerTyping(
        () => (retired ? null : liveTyping),
        channelEvents.sendTyping,
      ),
    },
    ...syncedDrafts,
    ...scheduledPosts,
    readScheduleAttempt: scheduleAttempts.readScheduleAttempt,
    ...storedScheduledPosts(
      rid,
      scheduledPosts.readScheduledPosts,
      runAccountRequest,
    ),
    ...storedSyncedDrafts(rid, readListForStorage, runAccountRequest),
    hasCachedOriginal,
    observeOriginal: originals.observe,
    acquireOriginal,
    canReadImagePreviews:
      isAndroid || targetPlatform === "darwin" || targetPlatform === "linux",
    draftImageFormats:
      targetPlatform === "linux"
        ? standardPictureFormats
        : isAndroid || targetPlatform === "darwin"
          ? pictureFormats
          : [],
    canInferPublishedImagePreview: isAndroid || targetPlatform === "darwin",
    canReadPdf:
      isAndroid || targetPlatform === "darwin" || targetPlatform === "linux",
    async openDraftPreview(
      workspace: number,
      file: string,
      signal: AbortSignal,
    ) {
      signal.throwIfAborted();
      accountLifetime.signal.throwIfAborted();
      const target = await invoke<{ id: string; workspace?: number }>(
        "open_draft_preview",
        { rid, workspace, file },
      );
      const operation = target.workspace;
      if (operation !== undefined) {
        const close = () => {
          void invoke("close_message_media", { rid, operation }).catch(
            () => {},
          );
        };
        if (signal.aborted || accountLifetime.signal.aborted) close();
        else signal.addEventListener("abort", close, { once: true });
      }
      signal.throwIfAborted();
      accountLifetime.signal.throwIfAborted();
      return target;
    },
    async openMessageVideo(
      postId: string | null,
      fileId: string,
      mime: string,
      online: boolean,
      signal: AbortSignal,
      workspace?: number,
      expires = Date.now() + MEDIA_OPEN_TIMEOUT_MS,
    ): Promise<{
      url: string;
      local: boolean;
      failure?: (expired?: boolean) => Promise<VideoFailure | null>;
    }> {
      const deadline = new AbortController();
      const active = AbortSignal.any([accountSignal(signal), deadline.signal]);
      const remaining = () => Math.max(0, expires - Date.now());
      const arm = () => setTimeout(() => deadline.abort(), remaining());
      let timer = arm();
      let close: (() => Promise<unknown>) | undefined;
      try {
        const lease = await prepareMessageMedia(rid, active);
        close = lease.close;
        const grant = await withAttachmentDescriptor(
          async () => {
            active.throwIfAborted();
            clearTimeout(timer);
            try {
              return await invoke<{ url: string; local: boolean }>(
                "open_message_video",
                {
                  ...lease.owner,
                  file: {
                    postId,
                    fileId,
                    mime,
                    online,
                    workspace,
                    timeoutMs: remaining(),
                  },
                },
              );
            } finally {
              timer = arm();
            }
          },
          postId,
          fileId,
          online,
          active,
        );
        active.throwIfAborted();
        return {
          url: grant.url,
          local: grant.local,
          failure: async (expired = false) => {
            const status = await lease.close();
            return (
              status?.failure ??
              (expired && status?.readingRange ? "network" : null)
            );
          },
        };
      } catch (error) {
        await close?.();
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
    readMessageDocument(
      postId: string | null,
      fileId: string,
      online: boolean,
      signal: AbortSignal,
      workspace?: number,
    ) {
      return withAccountLifetime(
        (active) =>
          withMessageMediaOperation(rid, active, (owner) =>
            withAttachmentDescriptor(
              () =>
                invoke<string>("read_message_document", {
                  ...owner,
                  postId,
                  fileId,
                  online,
                  workspace,
                }),
              postId,
              fileId,
              online,
              active,
            ),
          ),
        signal,
      );
    },
    ...((isAndroid || desktopExport) && {
      saveMessageFile(
        postId: string | null,
        fileId: string,
        name: string,
        online: boolean,
        signal?: AbortSignal,
        workspace?: number,
      ) {
        const owners = signal
          ? [signal, accountLifetime.signal]
          : [accountLifetime.signal];
        return withAbortSignals(owners, async (active) => {
          if (isAndroid || workspace !== undefined)
            return messageMediaOperation<void>(
              rid,
              "save_message_media",
              {
                source:
                  workspace === undefined
                    ? { kind: "attachment", postId, fileId }
                    : { kind: "selected", workspace, file: fileId },
              },
              active,
            );
          return exportFile(
            online ? "server" : "cache",
            postId,
            fileId,
            online,
            name,
            active,
          );
        });
      },
    }),
    ...(desktopExport && {
      saveAttachment(
        postId: string | null,
        fileId: string,
        suggestedName?: string,
        signal?: AbortSignal,
      ) {
        return exportFile(
          "server",
          postId,
          fileId,
          true,
          suggestedName,
          signal,
        );
      },
      saveCachedAttachment(
        postId: string | null,
        fileId: string,
        suggestedName?: string,
        signal?: AbortSignal,
        online = false,
      ) {
        return exportFile(
          "cache",
          postId,
          fileId,
          online,
          suggestedName,
          signal,
        );
      },
    }),
    ...followedThreads,
    prepareDesktopPost(
      change: Parameters<typeof prepareDesktopPost>[2],
      locale: Parameters<typeof prepareDesktopPost>[3],
      reason: DesktopDeliveryReason,
      signal: AbortSignal,
    ) {
      return withAbortSignals(
        [signal, accountLifetime.signal],
        async (active) =>
          prepareDesktopPost(
            config,
            userId,
            change,
            locale,
            await desktopUnread.context(change.channelId, active),
            reason,
            active,
          ),
      );
    },
    subscribeDesktopReads(listener: LocalReadChanged) {
      readListeners.add(listener);
      return () => {
        readListeners.delete(listener);
      };
    },
    readDesktopThreadMode(signal: AbortSignal) {
      return withAbortSignals([signal, accountLifetime.signal], (active) =>
        desktopUnread.threadMode(active),
      );
    },
    readDesktopUnread(
      changes: Parameters<typeof desktopUnread.read>[0],
      signal: AbortSignal,
    ) {
      return withAbortSignals([signal, accountLifetime.signal], (active) =>
        desktopUnread.read(changes, active),
      );
    },
    readFollowedThreads: readCheckedThreadPage,
    publishFollowedThreads: readCheckedThreadPage,
    ...accountPostCollections(config, userId, readWhileOpen, savedPosts),
    ...accountCollectionActions(config, userId, readWhileOpen, savedPosts),
    getSavedPostPresentation: savedPosts.getPresentation,
    isSavedPostPending: savedPosts.isPending,
    subscribeToSavedPostState: savedPosts.subscribe,
    ...accountBookmarkChanges(config, userId, withAccountLifetime),
    ...accountSidebarCategories(config, userId, withAccountLifetime),
    readManagedChannelCategories(teamId: string, signal?: AbortSignal) {
      return withAccountLifetime(
        (active) => readManagedChannelCategories(config, teamId, active),
        signal,
      );
    },
    ...accountPostAcknowledgements(posts, userId, withAccountLifetime),
    setOwnPostReminder(
      { postId, targetTime }: { postId: string; targetTime: number },
      signal?: AbortSignal,
    ) {
      return withAccountLifetime(async (active) => {
        active.throwIfAborted();
        if (!isMattermostId(postId))
          throw TypeError("Invalid Mattermost post ID.");
        if (!isMattermostTime(targetTime, 1))
          throw TypeError("Invalid Mattermost reminder time.");
        try {
          const reply = await posts.setPostReminderRaw(
            { userId, postId, setPostReminderRequest: { targetTime } },
            { signal: active },
          );
          if (reply.raw.status !== 200) {
            void reply.raw.body?.cancel().catch(() => {});
            throw TypeError("Mattermost did not confirm the reminder.");
          }
          if ((await reply.value())?.status !== "OK")
            throw TypeError("Mattermost did not confirm the reminder.");
        } finally {
          active.throwIfAborted();
        }
      }, signal);
    },
    ...postReactions,
    refreshLivePostReactions(
      addresses: readonly PostReactionAddress[],
      scope: AbortSignal,
    ) {
      queueReactionReads(addresses, scope);
    },
    refreshAcknowledgedPostReactions(
      address: PostReactionAddress,
      settled?: (published: boolean) => void,
    ) {
      queueReactionReads([address], accountLifetime.signal, true, settled);
    },
    verifySelectedPostReactions(
      address: PostReactionAddress,
      signal?: AbortSignal,
    ) {
      return withAccountLifetime(async (active) => {
        const snapshot = await readAndPublishPostReactions(
          address,
          active,
          true,
        );
        active.throwIfAborted();
        if (!snapshot || snapshot === "unavailable")
          throw new Error(
            "The selected post reactions could not be confirmed.",
          );
        return snapshot.reactions;
      }, signal);
    },
    ...search,
    refreshReceivedReactions: discovery.refreshReceivedReactions,
    openRecentMentions(includeDeletedChannels: boolean, signal?: AbortSignal) {
      return readWhileOpen(
        () =>
          openRecentMentions(
            config,
            userId,
            search,
            includeDeletedChannels,
            signal,
          ),
        signal,
      );
    },
    async editPublishedPostMessage(
      target: PublishedPostTarget,
      edit: PublishedPostEdit,
      signal?: AbortSignal,
    ) {
      signal?.throwIfAborted();
      const submit = preparePublishedPostEdit(posts, userId, edit);
      const change = await changePublishedPostHistory(
        target,
        async (address, active) => {
          if (
            address.userId !== userId &&
            address.rootId &&
            !(await api.readSavedPost(address.channelId, address.id))
          ) {
            const root = await api.readPostAnchor(address.rootId, active);
            if (
              root.channelId !== address.channelId ||
              root.post?.id !== address.rootId ||
              root.post.rootId !== null
            )
              throw new TypeError(
                "Mattermost did not confirm the thread root.",
              );
          }
          return submit(address, active);
        },
        signal,
      );
      if (change.kind !== "save")
        throw new ConfirmedPostHistoryError("invalid_history_result");
      return change;
    },
    async deletePublishedPost(
      target: PublishedPostTarget,
      signal?: AbortSignal,
    ) {
      await changePublishedPostHistory(
        target,
        async (address, active) => {
          await deletePublishedPost(posts, address, active);
          return {
            kind: "remove",
            channelId: address.channelId,
            id: address.id,
          };
        },
        signal,
      );
    },
    readPostEditHistory(target: PublishedPostTarget, signal?: AbortSignal) {
      return readWhileOpen(
        () => readPostEditHistory(posts, userId, target, signal),
        signal,
      );
    },
    readThreadPage: sharedThreadPage,
    completeThreadHistory: (
      address: import("./thread-history-sync.ts").ThreadHistoryAddress,
      refresh = true,
    ) => threadHistorySync.ensure(address, refresh, false, true),
    readSearchTimezone(signal?: AbortSignal) {
      return readWhileOpen(
        () => readSearchTimezone(config, userId, signal),
        signal,
      );
    },
    readChannelIdentity(channelId: string, signal?: AbortSignal) {
      return readWhileOpen(
        () => readChannelIdentity(new ChannelsApi(config), channelId, signal),
        signal,
      );
    },
    readPostAnchor(
      postId: string,
      signal?: AbortSignal,
      focusedChannel?: string,
    ): Promise<PostAnchor> {
      return readWhileOpen(async () => {
        signal?.throwIfAborted();
        if (!isMattermostId(postId))
          throw new TypeError("Invalid Mattermost post ID.");
        const load = await invoke<number>("begin_cached_post_observation", {
          rid,
          postId,
          ...(focusedChannel && { focusedChannel }),
        });
        let anchor: Awaited<ReturnType<typeof readPostAnchor>>;
        let source: Post | undefined;
        try {
          if (retired) throw "cancelled";
          anchor = await readPostAnchor(posts, postId, signal, (post) => {
            source = post;
          });
          if (retired) throw "cancelled";
          signal?.throwIfAborted();
        } catch (error) {
          if (!retired) {
            try {
              await finishPointRead(
                load,
                postId,
                signal?.aborted
                  ? null
                  : isArchivedPostResponse(error)
                    ? "body"
                    : deniesPost(error)
                      ? "unavailable"
                      : null,
                signal,
              );
            } catch (cause) {
              if (cause !== "unknown_connection" && cause !== "cancelled") {
                if (error instanceof ResponseError)
                  await releaseErrorBody(error);
                throw cause;
              }
            }
          }
          throw error;
        }
        const { channelId, post } = anchor;
        if (!post) {
          await invoke("finish_cached_post_observation", {
            rid,
            load,
            observation: null,
          });
          return anchor;
        }
        return historyChanges.publishAfterCommit(async () => {
          const accepted = await invoke<
            | { kind: "uncached" }
            | { kind: "unavailable" }
            | { kind: "superseded" }
            | ({
                kind: "cached";
                changed: boolean;
                cards: CardSnapshot | null;
                acknowledgements: PostAcknowledgements | null;
              } & Partial<StoredPostReminder & StoredChannelMentions>)
          >("finish_cached_post_observation", {
            rid,
            load,
            observation: {
              ...(focusedChannel === channelId &&
                post.rootId && { focusedReply: post }),
              channelId,
              createAt: post.createAt,
              userId: post.userId,
              rootId: post.rootId,
              updateAt: post.updateAt,
              displayPriority: post.displayPriority,
              aiAttribution: post.aiAttribution,
              channelMentions: post.channelMentions,
              ...(post.channelEvent && { channelEvent: post.channelEvent }),
              ...(post.threadSummary && {
                eventReplyCount: post.threadSummary.replyCount,
              }),
              cards: post.cards,
              acknowledgements: post.acknowledgements,
              ...(post.reminderTarget !== undefined && {
                reminderTarget: post.reminderTarget,
              }),
            },
          });
          if (
            (accepted.kind === "uncached" || accepted.kind === "cached") &&
            !signal?.aborted &&
            source
          )
            publishedEmoji.observePosts([source]);
          switch (accepted.kind) {
            case "uncached":
              return anchor;
            case "unavailable":
              return { postId, channelId, post: null };
            case "superseded":
              throw new PostObservationSuperseded();
            case "cached": {
              const projected = {
                ...post,
                ...committedCards(accepted.cards),
                acknowledgements: accepted.acknowledgements ?? undefined,
                channelMentions:
                  accepted.channelMentions ?? post.channelMentions,
                channelMentionsObservation: accepted.channelMentionsObservation,
                ...(post.type === "reminder" && {
                  reminderTarget: accepted.reminderTarget,
                  reminderObservation: accepted.reminderObservation,
                  reminderUpdateAt: accepted.reminderUpdateAt,
                }),
              };
              // A point observation can advance cards independently of the body.
              if (accepted.changed)
                historyChanges.notify(
                  channelId,
                  signal,
                  accepted.cards
                    ? [{ ...projected, kind: "save", cachedProjection: true }]
                    : undefined,
                );
              return { ...anchor, post: projected };
            }
          }
        });
      }, signal);
    },
    readPostFiles(channelId: string, postId: string, signal?: AbortSignal) {
      return readWhileOpen(
        () => readPostFiles(posts, channelId, postId, signal),
        signal,
      );
    },
    readChannelFile(
      channelId: string | null,
      fileId: string,
      signal?: AbortSignal,
    ) {
      return readWhileOpen(
        () => readChannelFile(files, channelId, fileId, signal),
        signal,
      );
    },
    readFileAnchor(fileId: string, signal?: AbortSignal) {
      return readWhileOpen(() => readFileAnchor(files, fileId, signal), signal);
    },
    readCardDirectory(query: CardDirectoryQuery, signal: AbortSignal) {
      return readSearchSuggestions(query.teamId, signal, (active) =>
        readCardDirectory(config, query, active),
      );
    },
    searchChannelDirectory(teamId: string, name: string, signal?: AbortSignal) {
      return readWhileOpen(
        () => searchChannelDirectory(channels, teamId, name, signal),
        signal,
      );
    },
    readChannelDirectoryPage(query: DirectoryPageQuery, signal?: AbortSignal) {
      return readWhileOpen(
        () => readChannelDirectoryPage(channels, query, signal),
        signal,
      );
    },
    readGuestInviteChannelPolicies(teamId: string, signal?: AbortSignal) {
      return runWithStatusOnlyErrors(
        (active) => readGuestInviteChannelPolicies(channels, teamId, active),
        signal,
      );
    },
    readGuestInvitePublicChannelEligibility(
      teamId: string,
      channelId: string,
      signal?: AbortSignal,
    ) {
      return runWithStatusOnlyErrors(
        (active) =>
          readGuestInvitePublicChannelEligibility(
            channels,
            teamId,
            channelId,
            active,
          ),
        signal,
      );
    },
    searchGuestInviteChannels(
      teamId: string,
      name: string,
      signal?: AbortSignal,
    ) {
      return runWithStatusOnlyErrors(
        (active) => searchGuestInviteChannels(channels, teamId, name, active),
        signal,
      );
    },
    ...accountChannelAudience(config, readWhileOpen),
    ...accountTeamChannelChanges(channels, withAccountLifetime),
    ...commandSuggestions,
    ...storedCommandCatalog(
      rid,
      commandSuggestions.readCommandCatalog,
      withAccountLifetime,
    ),
    readChannelBookmarks(channelId: string, signal?: AbortSignal) {
      return readWhileOpen(
        () => readChannelBookmarks(config, channelId, signal),
        signal,
      );
    },
    readChannelMemberCandidates(
      teamId: string,
      channelId: string,
      query: ChannelMemberQuery,
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) =>
          readStatusPeople(
            () =>
              readChannelMemberCandidates(
                config,
                teamId,
                channelId,
                query,
                active,
              ),
            ({ profiles }) => profiles,
            active,
          ),
        signal,
      );
    },
    readChannelMemberDirectory(
      channelId: string,
      query: ChannelMemberQuery,
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) =>
          readStatusPeople(
            () => readChannelMemberDirectory(config, channelId, query, active),
            ({ members }) => members.map(({ profile }) => profile),
            active,
          ),
        signal,
      );
    },
    ...channelReads,
    recordChannelsRead(
      channelIds: readonly string[],
      signal?: AbortSignal,
      onNativeSend?: () => void,
    ) {
      return withAccountLifetime(async (active) => {
        // A member GET started during the POST can already include a later
        // remote mark-unread. Its signed counts stand until the next readback.
        const order = await invoke<string>("reserve_channel_read_order", {
          rid,
        });
        active.throwIfAborted();
        const times = await channelReads.markChannelsRead(
          channelIds,
          active,
          onNativeSend,
        );
        active.throwIfAborted();
        notifyDesktopReads(channelIds, false, times);
        return { order, times };
      }, signal);
    },
    recordChannelUnread(
      teamId: string,
      channelId: string,
      postId: string,
      collapsedThreads: boolean,
    ) {
      return withAccountLifetime(async (signal) => {
        const result = await loadChannelMember(teamId, channelId, signal, {
          request: () =>
            channelReads.markPostUnread(
              channelId,
              postId,
              signal,
              collapsedThreads,
            ),
        });
        notifyDesktopReads([channelId], true);
        return result;
      });
    },
    checkChannelMember(
      teamId: string,
      channelId: string,
      signal?: AbortSignal,
      onPrimaryRead?: (viewedAt: number | null) => void,
    ) {
      return withAccountLifetime(
        (active) =>
          loadChannelMember(teamId, channelId, active, { onPrimaryRead }),
        signal,
      );
    },
    recordChannelVisit(teamId: string, channelId: string | null) {
      return withAccountLifetime(async (signal) => {
        if (!isMattermostId(teamId))
          throw new TypeError("Invalid channel visit team.");
        const times = await channelReads.viewChannel(channelId, signal);
        if (channelId) notifyDesktopReads([channelId], false, times);
        return channelId ? loadChannelMember(teamId, channelId, signal) : null;
      });
    },
    ...accountChannelJoinRequests(config, userId, readWhileOpen),
    readOwnNotificationSettings(signal?: AbortSignal) {
      return withAccountLifetime(
        (active) => readOwnNotificationSettings(config, userId, active),
        signal,
      );
    },
    updateOwnNotification,
    readOwnEmailInterval(signal?: AbortSignal) {
      return withAccountLifetime(
        (active) => readOwnEmailInterval(config, userId, active),
        signal,
      );
    },
    updateOwnEmailInterval(value: EmailInterval, signal?: AbortSignal) {
      return updateOwnNotification({ kind: "emailInterval", value }, signal);
    },
    readChannelNotifications(channelId: string, signal?: AbortSignal) {
      return readWhileOpen(
        () => readChannelNotifications(config, userId, channelId, signal),
        signal,
      );
    },
    updateChannelNotifications(
      channelId: string,
      changes: ChannelNotifyProps,
      signal?: AbortSignal,
    ) {
      return readWhileOpen(async () => {
        const updated = await updateChannelNotifications(
          config,
          channelId,
          changes,
          signal,
        );
        notifyDesktopReads([channelId], false);
        return updated;
      }, signal);
    },
    ...accountMentionGroups(config, readWhileOpen),
    readOwnMentionGroups(signal?: AbortSignal) {
      return withAccountLifetime(
        (active) => readOwnMentionGroups(config, userId, active),
        signal,
      );
    },
    readSearchAuthors(teamId: string, prefix: string, signal?: AbortSignal) {
      return readSearchSuggestions(teamId, signal, async (active) => {
        const result = await readStatusPeople(
          () =>
            readMentionPeople(
              new UsersApi(config),
              teamId,
              undefined,
              prefix,
              active,
            ),
          ({ users }) => users,
          active,
        );
        return result.users;
      });
    },
    readSearchChannels(teamId: string, prefix: string, signal?: AbortSignal) {
      return readSearchSuggestions(teamId, signal, async (active) => {
        const response = await channels.autocompleteChannelsForTeamForSearchRaw(
          { teamId, name: prefix },
          { signal: active },
        );
        if (response.raw.status !== 200) {
          await response.raw.body?.cancel();
          throw new TypeError("Incomplete Mattermost channel suggestions.");
        }
        const rows = (await response.value()).map(channelIdentity);
        if (rows.some((room) => room.teamId && room.teamId !== teamId))
          throw new TypeError(
            "Unexpected team in Mattermost channel suggestions.",
          );
        return rows;
      });
    },
    readMentionPeople(
      teamId: string,
      channelId: string,
      prefix: string,
      signal?: AbortSignal,
    ) {
      return withAccountLifetime((active) => {
        active.throwIfAborted();
        assertKnownConversationIdentity(teamId, channelId);
        return readStatusPeople(
          () =>
            readMentionPeople(
              new UsersApi(config),
              teamId,
              channelId,
              prefix,
              active,
            ),
          ({ users, outOfChannel }) => [...users, ...outOfChannel],
          active,
        );
      }, signal);
    },
    readSavedProfiles,
    readConversationRecipient: readAccountRecipient,
    refreshVisiblePerson(id: string, signal?: AbortSignal) {
      return readAccountRecipient({ kind: "user-id", id }, signal, true);
    },
    refreshSavedProfiles(
      query: VisibleProfileQuery,
      signal?: AbortSignal,
      observeAliases?: ObserveProfileAliases,
    ) {
      return withAccountLifetime(
        (active) =>
          loadVisibleProfiles(
            config,
            query,
            active,
            (ids, fetchProfiles) =>
              refreshAccountProfiles({ ids }, active, fetchProfiles),
            observeAliases,
          ),
        signal,
      );
    },
    readTeamMemberDirectory(
      teamId: string,
      query: TeamMemberQuery,
      signal?: AbortSignal,
    ) {
      return runAccountRequest(async (active) => {
        const roster = await readTeamMemberDirectory(
          config,
          teamId,
          query,
          active,
        );
        const ids = roster.members.map(({ profile }) => profile.id);
        // Start status reconciliation after restoring any prior signed refusals.
        if (ids.length) await readSavedProfiles({ ids, usernames: [] }, active);
        active.throwIfAborted();
        return readStatusPeople(
          () => Promise.resolve(roster),
          ({ members }) => members.map(({ profile }) => profile),
          active,
          { recheckDenied: true },
        );
      }, signal);
    },
    readTeamMemberState(
      address: { teamId: string; userId: string },
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) => readTeamMemberState(teamsApi, address, active),
        signal,
      );
    },
    changeTeamMember(
      address: { teamId: string; userId: string },
      action: TeamMemberAction,
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) => changeTeamMember(teamsApi, userId, address, action, active),
        signal,
      );
    },
    readTeamImage(team: TeamImageIdentity, signal?: AbortSignal) {
      return withAccountLifetime(
        (active) => readTeamImage(config, team, active),
        signal,
      );
    },
    readTeamIconVersion(teamId: string, signal?: AbortSignal) {
      return runAccountRequest(
        (active) => readTeamIconVersion(teamsApi, teamId, active),
        signal,
      );
    },
    chooseTeamIcon(teamId: string, signal?: AbortSignal) {
      return runAccountRequest((active) => {
        if (!hasDocumentPicker || liveTeamIconMaxBytes === undefined)
          return Promise.resolve({ kind: "unavailable" } as const);
        return chooseTeamIcon(rid, teamId, liveTeamIconMaxBytes, active);
      }, signal);
    },
    removeTeamIcon(teamId: string, signal?: AbortSignal) {
      return runAccountRequest(
        (active) => removeTeamIcon(teamsApi, teamId, active),
        signal,
      );
    },
    readTeamInviteLink(teamId: string, signal?: AbortSignal) {
      return runAccountRequest(
        (active) => readTeamInviteLink(config, teamId, active),
        signal,
      );
    },
    regenerateTeamInviteLink(teamId: string, signal?: AbortSignal) {
      return runAccountRequest(
        (active) => regenerateTeamInviteLink(config, teamId, active),
        signal,
      );
    },
    readTeamProfile(teamId: string, signal?: AbortSignal) {
      return runAccountRequest(
        (active) => readTeamProfile(teamsApi, teamId, active),
        signal,
      );
    },
    readTeamAccess(teamId: string, signal?: AbortSignal) {
      return runAccountRequest(
        (active) => readTeamAccess(teamsApi, config.basePath, teamId, active),
        signal,
      );
    },
    patchTeamAccess(
      teamId: string,
      original: TeamAccessDraft,
      draft: TeamAccessDraft,
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) =>
          patchTeamAccess(
            teamsApi,
            config.basePath,
            teamId,
            original,
            draft,
            active,
          ),
        signal,
      );
    },
    patchTeamProfile(
      teamId: string,
      patch: TeamProfilePatch,
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) => patchTeamProfile(teamsApi, teamId, patch, active),
        signal,
      );
    },
    searchTeamMemberCandidates(
      teamId: string,
      term: string,
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) =>
          searchTeamMemberCandidates(config, userId, teamId, term, active),
        signal,
      );
    },
    readTeamInviteMemberships(
      teamId: string,
      userIds: readonly string[],
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) =>
          readTeamInviteMemberships(teamsApi, teamId, userIds, active),
        signal,
      );
    },
    addTeamMembers(
      teamId: string,
      userIds: readonly string[],
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) => addTeamMembers(teamsApi, userId, teamId, userIds, active),
        signal,
      );
    },
    inviteTeamEmails(
      teamId: string,
      emailAddresses: readonly string[],
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) => inviteTeamEmails(teamsApi, teamId, emailAddresses, active),
        signal,
      );
    },
    inviteTeamGuests(
      teamId: string,
      channelIds: readonly string[],
      emailAddresses: readonly string[],
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) =>
          inviteTeamGuests(
            teamsApi,
            teamId,
            channelIds,
            emailAddresses,
            active,
          ),
        signal,
      );
    },
    readProfileImage(profile: ProfileImageIdentity, signal?: AbortSignal) {
      return readWhileOpen(
        () => readProfileImage(config, profile, signal),
        signal,
      );
    },
    readPrivateConversationRoster(channelId: string, signal?: AbortSignal) {
      return withAccountLifetime(
        (active) =>
          readStatusPeople(
            () =>
              readPrivateConversationRoster(config, userId, channelId, active),
            ({ profiles }) => profiles,
            active,
          ),
        signal,
      );
    },
    readVisibleProfiles(query: VisibleProfileQuery, signal?: AbortSignal) {
      return readWhileOpen(
        () =>
          readStatusPeople(
            () => loadVisibleProfiles(config, query, signal),
            (profiles) => profiles,
            signal,
          ),
        signal,
      );
    },
    readCustomEmoji(emojiName: string, signal?: AbortSignal) {
      return readWhileOpen(() => readCustomEmoji(config, emojiName, signal));
    },
    readPublishedCustomEmojiId(name: string, signal?: AbortSignal) {
      return withAccountLifetime(
        (active) => publishedEmoji.read(name, active),
        signal,
      );
    },
    readCustomEmojiPage(page: CustomEmojiPage, signal?: AbortSignal) {
      return withAccountLifetime(
        (active) => readCustomEmojiPage(config, page, active),
        signal,
      );
    },
    searchCustomEmoji(term: string, signal?: AbortSignal) {
      return withAccountLifetime(
        (active) => searchCustomEmoji(config, term, active),
        signal,
      );
    },
    readCustomEmojiImage(id: string, signal?: AbortSignal) {
      if (retired) return Promise.reject(retired);
      // The shared reader owns cancellation through delivery, including cache hits.
      return readOwnedEmojiImage(id, signal);
    },
    openRecipientConversation(
      recipientIds: readonly string[],
      signal?: AbortSignal,
    ) {
      return withAccountLifetime(
        (active) =>
          openRecipientConversation(config, userId, recipientIds, active),
        signal,
      );
    },
    readOwnChannelMembership(
      teamId: string,
      channelId: string,
      signal?: AbortSignal,
    ) {
      return readWhileOpen(
        () =>
          readOwnChannelMembership(config, userId, teamId, channelId, signal),
        signal,
      );
    },
    reconcileChannelMembership(
      teamId: string,
      channelId: string,
      expected: "member" | "absent",
      signal?: AbortSignal,
    ) {
      return withAccountLifetime(
        (active) =>
          reconcileChannelMembership(
            config,
            rid,
            userId,
            teamId,
            channelId,
            expected,
            active,
            historyChanges.sourceChanged,
            historyChanges.departed,
          ),
        signal,
      );
    },
    readChannelMemberState(
      address: { channelId: string; userId: string },
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) => readChannelMemberState(channels, address, active),
        signal,
      );
    },
    changeChannelMember(
      address: { channelId: string; userId: string },
      action: ChannelMemberAction,
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) =>
          changeChannelMember(channels, userId, address, action, active),
        signal,
      );
    },
    changeOwnMembership: accountMembership(
      config,
      rid,
      userId,
      withAccountLifetime,
      membershipChanges,
      historyChanges.sourceChanged,
      historyChanges.departed,
    ),
    readLinkTeamDestination(teamName: string, signal?: AbortSignal) {
      return readWhileOpen(
        () => readLinkTeamDestination(config, userId, teamName, signal),
        signal,
      );
    },
    readGroupLinkDestination(
      teamName: string,
      groupName: string,
      knownId?: string,
      signal?: AbortSignal,
    ) {
      return readWhileOpen(
        () =>
          readGroupLinkDestination(
            config,
            userId,
            teamName,
            groupName,
            knownId,
            signal,
          ),
        signal,
      );
    },
    readNamedChannelDestination(
      teamName: string,
      channelName: string,
      signal?: AbortSignal,
    ) {
      return withAccountLifetime(
        (active) =>
          readNamedChannelDestination(
            config,
            userId,
            teamName,
            channelName,
            active,
          ),
        signal,
      );
    },
    readPostDestination(postId: string, signal?: AbortSignal) {
      return readWhileOpen(async () => {
        signal?.throwIfAborted();
        const load = await invoke<number>("begin_cached_post_observation", {
          rid,
          postId,
        });
        let destination: Awaited<ReturnType<typeof readPostDestination>>;
        try {
          destination = await readPostDestination(posts, postId, signal);
        } catch (error) {
          if (!retired) {
            try {
              await finishPointRead(
                load,
                postId,
                !signal?.aborted && deniesPost(error) ? "unavailable" : null,
                signal,
              );
            } catch (cause) {
              if (error instanceof ResponseError) await releaseErrorBody(error);
              throw cause;
            }
          }
          throw error;
        }
        const { channel, team } = destination;
        const left = !channel.joined || team?.joined === false;
        await finishPointRead(
          load,
          postId,
          left ? "unavailable" : null,
          signal,
          {
            channelId: channel.id,
            channelJoined: channel.joined,
            ...(team && { team: [team.id, team.joined] as [string, boolean] }),
          },
        );
        if (left) {
          historyChanges.sourceChanged(channel.id, { kind: "left" });
          if (team && !team.joined) {
            historyChanges.teamLeft(team.id);
            discovery.depart(team.id);
            const roster = await readJoinedTeams();
            if (roster)
              historyChanges.reconcileSources({
                kind: "roster",
                teams: new Set(roster.teams.map((t) => t.name)),
              });
          }
        }
        return destination;
      }, signal);
    },
    readRecentCustomStatuses(signal?: AbortSignal) {
      return withAccountLifetime(async (active) => {
        const preferences = await readOwnPreferences(config, userId, {
          signal: active,
        });
        return recentCustomStatuses(preferences);
      }, signal);
    },
    readOwnCustomStatus(signal?: AbortSignal) {
      return withAccountLifetime(async (active) => {
        const result = await readStatusPeople(
          () => readOwnCustomStatus(config, userId, active),
          (read) => [read.person],
          active,
        );
        return result.status;
      }, signal);
    },
    writeOwnCustomStatus(
      value: UpdateUserCustomStatusRequest | null,
      signal?: AbortSignal,
    ) {
      return withAccountLifetime(async (active) => {
        try {
          await writeOwnCustomStatus(config, value, active);
        } catch (error) {
          if (
            error instanceof StatusWriteRefusal &&
            error.reason === "disabled"
          ) {
            latestPolicyRead = undefined;
            liveServerSettings = {
              ...liveServerSettings,
              customUserStatusesEnabled: false,
            };
          }
          throw error;
        }
      }, signal);
    },
    patchOwnProfileFields(changes: OwnProfilePatch, signal?: AbortSignal) {
      return withAccountLifetime(
        (active) => patchOwnProfileFields(config, userId, changes, active),
        signal,
      );
    },
    async readOwnProfileEditability(signal?: AbortSignal) {
      const active = accountSignal(signal);
      const project = await readWhileOpen(
        () =>
          prepareOwnProfileEditability(
            config,
            userId,
            () => liveOwnProfilePolicy,
            active,
          ),
        active,
      );
      active.throwIfAborted();
      // The policy may change while the completed read is being delivered.
      return project(liveOwnProfilePolicy);
    },
    readOwnAccountSecurity(signal?: AbortSignal) {
      const active = accountSignal(signal);
      return readWhileOpen(
        () => readOwnAccountSecurity(config, userId, active),
        active,
      );
    },
    async readAccountDirectory(signal?: AbortSignal) {
      signal?.throwIfAborted();
      const ticket = savedPosts.beginRead();
      try {
        const directory = await readWhileOpen(
          () => loadAccountDirectory(config, userId, signal),
          signal,
        );
        if (!signal?.aborted)
          savedPosts.publish(
            ticket,
            projectSavedPostMembership(userId, directory.preferences),
          );
        return directory;
      } catch (error) {
        if (!signal?.aborted) savedPosts.finishRead(ticket, error);
        throw error;
      } finally {
        savedPosts.finishRead(ticket);
      }
    },
    readJoinedTeams() {
      return readWhileOpen(readJoinedTeams);
    },
    readRecentEmoji() {
      return readWhileOpen(() =>
        invoke<RecentEmoji[]>("read_recent_emoji", { rid }),
      );
    },
    rememberRecentEmoji(choice: RecentEmoji) {
      return withAccountLifetime(async (active) => {
        const canonical = await canonicalRecentEmoji(choice);
        active.throwIfAborted();
        return invoke<void>("remember_recent_emoji", {
          rid,
          choice: canonical,
        });
      });
    },
    readRecentTeamSearches(teamId: string) {
      return readWhileOpen(() =>
        invoke<string[]>("read_recent_team_searches", { rid, teamId }),
      );
    },
    rememberTeamSearch(teamId: string, term: string) {
      return readWhileOpen(() =>
        invoke<boolean>("remember_team_search", { rid, teamId, term }),
      );
    },
    forgetTeamSearch(teamId: string, term: string) {
      return readWhileOpen(() =>
        invoke<void>("forget_team_search", { rid, teamId, term }),
      );
    },
    selectJoinedTeam(teamId: string) {
      return readWhileOpen(() =>
        invoke<boolean>("select_joined_team", { rid, teamId }),
      );
    },
    refreshJoinedTeams(
      signal?: AbortSignal,
      priority: "action" | "passive" | "background" = "action",
    ) {
      return rosterReads[priority](accountSignal(signal), refreshJoinedTeams);
    },
    ...delivery,
    subscribeToDraftChanges(listener: () => void) {
      if (!retired) draftListeners.add(listener);
      return () => {
        draftListeners.delete(listener);
      };
    },
    readDraftCollection(teamId: string) {
      return readWhileOpen(() => readDraftCollection(rid, teamId));
    },
    readWorkingDrafts(teamId: string) {
      return readWhileOpen(() => readWorkingDrafts(rid, teamId));
    },
    readWorkingDraft(teamId: string, draft: DraftLocation) {
      return readWhileOpen(() => readWorkingDraft(rid, teamId, draft));
    },
    clearWorkingServerDraft(
      teamId: string,
      draft: DraftLocation,
      expectedLocalRevision: string | null,
      serverVersion: string,
    ) {
      return readWhileOpen(() =>
        clearWorkingServerDraft(
          rid,
          teamId,
          draft,
          expectedLocalRevision,
          serverVersion,
        ),
      );
    },
    async openDraftFileWorkspace() {
      const workspace = await openDraftFileWorkspace(
        rid,
        readWhileOpen,
        notifyDraftChanges,
        scheduleAttempts.attach,
      );
      return {
        ...workspace,
        async choose(...args: Parameters<typeof workspace.choose>) {
          const selected = await workspace.choose(...args);
          if (selected.some((file) => file.kind === "added"))
            notifyDraftChanges();
          return selected;
        },
        async remove(...args: Parameters<typeof workspace.remove>) {
          await workspace.remove(...args);
          notifyDraftChanges();
        },
        submit(
          draft: DraftLocation,
          revision: string | null,
          selected: readonly string[],
        ) {
          return submitStagedDraft(() =>
            workspace.stage(draft, revision, selected),
          );
        },
      };
    },
    submitDraftCommand(
      location: DraftLocation & { teamId: string },
      revision: string,
      intent?: CommandIntent,
    ) {
      return readWhileOpen(() =>
        executeSavedCommand(
          commands,
          delivery.transitionDraftCommand,
          location,
          revision,
          intent,
        ),
      );
    },
    executeCardAction: sendCardAction,
    executeServerCommand(
      location: DraftLocation & { teamId: string },
      text: string,
    ) {
      return readWhileOpen(() =>
        executeAccountCommand(commands, location, text),
      );
    },
    readWorkspaceSettings() {
      return readWhileOpen(async (): Promise<SavedWorkspaceSettings> => {
        const saved = await readWorkspaceSettings();
        return {
          ...saved,
          ...(saved.server && {
            server: { ...saved.server, ...liveServerSettings },
          }),
          ...(liveSyncedDrafts !== undefined && {
            syncedDraftsAllowed: liveSyncedDrafts,
          }),
        };
      });
    },
    readCachedAccountDisplayLanguage() {
      return readWhileOpen(async () => {
        const saved = await invoke<DisplayLanguageObservation | null>(
          "read_account_display_language",
          { rid },
        );
        return saved
          ? rememberDisplayLanguage(saved, 0).observed.locale
          : (latestDisplayLanguage?.observed.locale ?? null);
      });
    },
    refreshAccountDisplayLanguage(signal?: AbortSignal) {
      const request = ++displayLanguageRequest;
      return runAccountRequest(async (active) => {
        const observed = await readAccountDisplayLanguage(
          config,
          userId,
          active,
        );
        return cacheDisplayLanguage(observed, request, active);
      }, signal);
    },
    updateAccountDisplayLanguage(
      locale: PatchUserRequestLocaleEnum,
      signal?: AbortSignal,
    ) {
      const request = ++displayLanguageRequest;
      return runAccountRequest(async (active) => {
        const observed = await patchAccountDisplayLanguage(
          config,
          userId,
          locale,
          active,
        );
        await cacheDisplayLanguage(observed, request, active);
        return observed.locale;
      }, signal);
    },
    readSupportedTimezones(signal?: AbortSignal) {
      return runAccountRequest(async (active) => {
        const zones = await new SystemApi(config).getSupportedTimezone({
          signal: active,
        });
        if (
          !Array.isArray(zones) ||
          zones.some((zone) => typeof zone !== "string")
        )
          throw new TypeError("Invalid time zone list.");
        return zones;
      }, signal);
    },
    refreshAccountDisplayTimezone(signal?: AbortSignal, synchronize = false) {
      return runAccountRequest(async (active) => {
        let timezone: AccountTimezone | undefined;
        await refreshAccountProfiles({ ids: [userId] }, active, async () => {
          const user = await (synchronize
            ? timezoneWrites.synchronize(active)
            : readSearchProfile(config, userId, active));
          timezone = accountDisplayTimezone(user);
          return [channelProfile(user)];
        });
        active.throwIfAborted();
        if (!timezone) throw new TypeError("Account timezone was not read.");
        return timezone;
      }, signal);
    },
    updateAccountDisplayTimezone(selection: string, signal?: AbortSignal) {
      return runAccountRequest(async (active) => {
        await timezoneWrites.select(selection, active);
      }, signal);
    },
    subscribeToWorkspacePreferences(listener: () => void) {
      if (retired) return () => {};
      workspacePreferenceListeners.add(listener);
      return () => {
        workspacePreferenceListeners.delete(listener);
      };
    },
    refreshComposerPreferences(signal?: AbortSignal) {
      return withAccountLifetime(
        (active) =>
          refreshWithRecentScheduleRecovery(
            active,
            (reserve, observe) =>
              refreshPreferenceCatalog(active, reserve, observe),
            () => true,
          ),
        signal,
      );
    },
    readSavedComposerPreferences() {
      return readWhileOpen(() =>
        invoke<SavedComposerPreferences>("read_composer_preferences", { rid }),
      );
    },
    updateFormattingBarPreference(
      context: FormattingBarContext,
      hidden: boolean,
      signal?: AbortSignal,
    ) {
      return writeComposerPreference(
        { kind: "formattingBar", context, hidden },
        (active) =>
          updateFormattingBarPreference(
            config,
            userId,
            context,
            hidden,
            active,
          ),
        signal,
      );
    },
    updateEmojiTonePreference(tone: StandardEmojiTone, signal?: AbortSignal) {
      return writeComposerPreference(
        { kind: "emojiTone", tone },
        (active) => updateEmojiTonePreference(config, userId, tone, active),
        signal,
      );
    },
    // The scheduling caller opts in after a confirmed, manual selection.
    async rememberRecentManualSchedule(
      choice: RecentSchedulePreference,
      signal?: AbortSignal,
    ) {
      signal?.throwIfAborted();
      if (!isRecentSchedulePreference(choice))
        throw new TypeError("Invalid Mattermost recent schedule preference.");
      return synchronizeRecentSchedule(choice, signal);
    },
    updateAccountDisplaySetting(
      setting: AccountDisplaySetting,
      signal?: AbortSignal,
    ) {
      return withAccountLifetime(
        (active) => writeAccountDisplaySetting(config, userId, setting, active),
        signal,
      );
    },
    updateSidebarDisplaySetting(
      setting: SidebarDisplaySetting,
      signal?: AbortSignal,
    ) {
      return withAccountLifetime(
        (active) =>
          updateSidebarDisplaySetting(config, userId, setting, active),
        signal,
      );
    },
    readConversationRecipients(
      teamId: string,
      query: RecipientQuery,
      signal?: AbortSignal,
      onLocalPage?: (page: RecipientPage) => void,
    ) {
      return withAccountLifetime(
        (active) =>
          readStatusPeople(
            (confirm) =>
              readConversationRecipients(
                config,
                userId,
                teamId,
                query,
                async () =>
                  (await readWhileOpen(readWorkspaceSettings, active)).server ??
                  undefined,
                active,
                onLocalPage &&
                  ((page) => {
                    confirm(page.profiles);
                    onLocalPage(page);
                  }),
              ),
            ({ profiles }) => profiles,
            active,
          ),
        signal,
      );
    },
    async refreshWorkspaceServerPolicy(
      signal?: AbortSignal,
      onEventRoute?: (
        route: AccountEventRoute,
        typing: ChannelTypingPolicy | null,
      ) => void,
    ) {
      signal?.throwIfAborted();
      const read = Symbol();
      const generation = policyGeneration;
      latestPolicyRead = read;
      liveOwnProfilePolicy = undefined;
      liveTeamIconMaxBytes = undefined;
      liveTyping = null;
      incomingTyping.clear();
      const published = await readWhileOpen(
        () =>
          refreshNavigation(
            signal,
            () => invoke<number>("begin_workspace_policy_load", { rid }),
            () =>
              loadWorkspaceConfiguration(
                config,
                signal,
                isAndroid ? "android" : "desktop",
              ),
            async (
              load,
              {
                server: {
                  maxPostSize,
                  delayChannelAutocomplete,
                  fileUpload,
                  mobileFileDownload,
                  lastActiveTimeEnabled,
                  customUserStatusesEnabled,
                  notificationDelivery,
                  emailInvitationsEnabled,
                  guestInvitationsEnabled,
                  emojiPickerEnabled,
                  latex,
                  linkPreviewsEnabled,
                  minimumHashtagLength,
                  postEditWithoutPosting,
                  ...server
                },
                syncedDraftsAllowed,
                eventAddress,
                typing,
                ownProfilePolicy,
                teamIconMaxBytes,
              },
            ) => {
              // These settings govern live server requests. Keep them out of the stored policy.
              const route = await invoke<AccountEventRoute | null>(
                "store_workspace_policy",
                {
                  rid,
                  load,
                  server,
                  eventAddress,
                },
              );
              return (
                route && {
                  route,
                  liveSettings: {
                    minimumHashtagLength: minimumHashtagLength ?? 3,
                    ...(maxPostSize && { maxPostSize }),
                    ...(delayChannelAutocomplete && {
                      delayChannelAutocomplete,
                    }),
                    ...(fileUpload && { fileUpload }),
                    ...(mobileFileDownload && { mobileFileDownload }),
                    ...(lastActiveTimeEnabled && { lastActiveTimeEnabled }),
                    ...(emojiPickerEnabled !== undefined && {
                      emojiPickerEnabled,
                    }),
                    ...(latex && { latex }),
                    ...(linkPreviewsEnabled !== undefined && {
                      linkPreviewsEnabled,
                    }),
                    ...(notificationDelivery && { notificationDelivery }),
                    ...(emailInvitationsEnabled && { emailInvitationsEnabled }),
                    ...(guestInvitationsEnabled && { guestInvitationsEnabled }),
                    ...(customUserStatusesEnabled && {
                      customUserStatusesEnabled,
                    }),
                    ...(postEditWithoutPosting && { postEditWithoutPosting }),
                  },
                  syncedDraftsAllowed,
                  typing,
                  ownProfilePolicy,
                  teamIconMaxBytes,
                }
              );
            },
            (load) =>
              invoke<void>("cancel_workspace_policy_load", { rid, load }),
          ),
        signal,
      );
      if (!published || generation !== policyGeneration) return false;
      if (!retired && latestPolicyRead === read && !signal?.aborted) {
        workspaceConfirmed = true;
        if (historyAvailable) historySync.online(true);
        liveServerSettings = published.liveSettings;
        liveSyncedDrafts = published.syncedDraftsAllowed;
        liveOwnProfilePolicy = published.ownProfilePolicy;
        liveTeamIconMaxBytes = published.teamIconMaxBytes;
        liveTyping =
          published.route === "sameInstallation" ? published.typing : null;
        onEventRoute?.(published.route, published.typing);
      }
      return true;
    },
    refreshReadSidebars(
      teamId: string,
      channels: readonly string[] | null,
      signal: AbortSignal,
      publish: (marks: readonly ChannelVisitReceipt[]) => void,
      check: ReadStateCheck,
      viewFor?: (id: string) => ReadCatalogView | undefined,
      observation?: ChannelMemberObservation,
    ) {
      return withAccountLifetime(async (lifetime) => {
        const owner = new AbortController();
        const active = AbortSignal.any([lifetime, owner.signal]);
        const targets = await readStateTeams(teamId, channels);
        active.throwIfAborted();
        const checks =
          channels === null
            ? Object.keys(targets).map((id) =>
                reconcileTeamCatalog(
                  {
                    lifetime: accountLifetime.signal,
                    refreshTeamSidebar,
                    readTeamSidebar,
                    readJoinedTeams,
                  },
                  id,
                  active,
                  check,
                  publish,
                  viewFor,
                ),
              )
            : Object.entries(targets).flatMap(([team, ids]) =>
                ids.map((id) =>
                  checkAddressedChannel(
                    team,
                    id,
                    active,
                    check,
                    publish,
                    observation,
                  ),
                ),
              );
        try {
          await reconcileReadScopes(active, checks);
        } finally {
          owner.abort();
        }
      }, signal);
    },
    readTeamSidebar(teamId: string) {
      return readWhileOpen(() => readTeamSidebar(teamId));
    },
    reopenKnownConversation(
      teamId: string,
      channelId: string,
      signal?: AbortSignal,
    ) {
      return withAccountLifetime((active) => {
        active.throwIfAborted();
        assertKnownConversationIdentity(teamId, channelId);
        return visibility.change(teamId, channelId, "open", active);
      }, signal);
    },
    closeKnownConversation(
      teamId: string,
      channelId: string,
      signal?: AbortSignal,
      beforeWrite?: () => Promise<void>,
    ) {
      return withAccountLifetime(async (active) => {
        active.throwIfAborted();
        assertKnownConversationIdentity(teamId, channelId);
        await visibility.change(
          teamId,
          channelId,
          "closed",
          active,
          beforeWrite,
        );
        return "confirmed" as const;
      }, signal);
    },
    readKnownConversationVisibility(
      teamId: string,
      channelId: string,
      signal?: AbortSignal,
    ) {
      return withAccountLifetime((active) => {
        active.throwIfAborted();
        assertKnownConversationIdentity(teamId, channelId);
        return visibility.read(teamId, channelId, active);
      }, signal);
    },
    selectSidebarChannel(teamId: string, channelId: string) {
      return readWhileOpen(() =>
        invoke<SidebarSelectionReceipt | null>("select_sidebar_channel", {
          rid,
          teamId,
          channelId,
        }),
      );
    },
    replaceSidebarSelection(
      teamId: string,
      expectedVersion: string,
      destination: SidebarSelectionDestination,
      mode: "chooseActive" | "restorePrevious" = "chooseActive",
    ) {
      return readWhileOpen(() =>
        invoke<boolean>("replace_sidebar_selection", {
          rid,
          teamId,
          expectedVersion,
          destination,
          mode,
        }),
      );
    },
    refreshTeamSidebar,
    refreshTeamRoles(teamId: string, signal?: AbortSignal) {
      return readWhileOpen(() =>
        refreshNavigation(
          signal,
          () =>
            invoke<{ load: number; roleNames: string[] } | null>(
              "begin_team_role_load",
              { rid, teamId },
            ),
          ({ roleNames }) =>
            fetchTeamRoleSnapshot(config, userId, roleNames, signal),
          ({ load }, data) =>
            invoke<boolean>("store_team_roles", { rid, load, data }),
          ({ load }) => invoke<void>("cancel_team_role_load", { rid, load }),
        ),
      );
    },
    readSavedTeamRoles(teamId: string) {
      return readWhileOpen(() =>
        invoke<TeamRoleSnapshot | null>("read_team_roles", { rid, teamId }),
      );
    },
    readTeamDirectory(teamId: string, signal?: AbortSignal) {
      return readWhileOpen(() =>
        loadTeamDirectory(config, userId, teamId, signal),
      );
    },
    async applyChannelPostEvents(
      channelId: string,
      addresses: readonly import("./channel-post-event-history.ts").HistoryPostAddress[],
      signal: AbortSignal,
    ) {
      const receipt = readEventReceipt(addresses, signal);
      if (receipt) return receipt;
      const deletedReplyRoots = [
        ...new Set(
          addresses.flatMap((row) =>
            row.kind === "deleted" && row.rootId ? [row.rootId] : [],
          ),
        ),
      ];
      return withAccountLifetime(
        (active) =>
          applyPostEventHistory(
            posts,
            {
              begin: historyWriter.begin,
              cancel: historyWriter.cancel,
              store: (load, changes, archived) =>
                historyChanges.publishAfterCommit(async () => {
                  if (active.aborted) {
                    await historyWriter.cancel(load).catch(() => {});
                    active.throwIfAborted();
                  }
                  const stored = await invoke<PostEventWrite>(
                    "store_channel_history_changes",
                    {
                      rid,
                      load,
                      changes,
                      ...(deletedReplyRoots.length && { deletedReplyRoots }),
                      ...(archived.length && { archived }),
                    },
                  );
                  // A committed change belongs to every reader, including the replacement view.
                  if (
                    stored.kind === "applied" &&
                    (stored.changes.length || stored.archived?.length)
                  )
                    historyChanges.notify(
                      channelId,
                      active,
                      stored.changes.map((row) =>
                        row.kind === "save" &&
                        !stored.confirmed.includes(row.id)
                          ? { ...row, cachedProjection: true }
                          : row,
                      ),
                      undefined,
                      undefined,
                      withheldBodies(stored.archived),
                    );
                  return stored;
                }),
            },
            channelId,
            addresses,
            active,
            publishedEmoji.observePosts,
          ),
        signal,
      );
    },
    async discardChannelHistory(channelId: string) {
      await readWhileOpen(() =>
        invoke<void>("discard_channel_history", { rid, channelId }),
      );
      historyChanges.notify(channelId);
    },
    subscribeToReactionActivity: historyChanges.subscribeActivity,
    subscribeToChannelHistory: historyChanges.subscribe,
    subscribeToDepartures: historyChanges.subscribeToDepartures,
    notifyChannelHistoryChanged(channelId: string) {
      if (!retired) historyChanges.notify(channelId);
    },
    async refreshChannelHistory(
      query: ChannelRefreshRequest,
      signal?: AbortSignal,
      onConfirmedCount?: (postId: string) => void,
      onReceipt?: (
        receipt: import("./channel-history-refresh.ts").HistoryPageReceipt,
      ) => void,
    ) {
      if (retired) return Promise.reject<ChannelRefreshResult>(retired);
      const signedReadStartedAt = performance.now();
      const { channelId } = query;
      return refreshChannelHistory(
        posts,
        historyWriter,
        query,
        signal,
        (changes, forwardOrder, access) => {
          if (onConfirmedCount)
            for (const change of changes)
              if (change.kind === "save" && change.threadSummary)
                onConfirmedCount(change.id);
          historyChanges.notify(
            channelId,
            signal,
            historyChangesForNotice(changes),
            forwardOrder,
            signedReadStartedAt,
            access,
          );
        },
        publishedEmoji.observePosts,
        (reactions) => publishPageReactions(reactions, signedReadStartedAt),
        onReceipt,
      );
    },
    close() {
      retire("unknown_connection");
      return connection.close();
    },
    readAttachmentImage(request: AttachmentImageRequest, signal?: AbortSignal) {
      return withAccountLifetime(
        (active) => readAttachmentImage(rid, request, active),
        signal,
      );
    },
    openCardImageView(target: CardImageTarget, signal?: AbortSignal) {
      return withAccountLifetime(
        (active) => openCardImageView(rid, target, active, imageSources),
        signal,
      );
    },
    openCachedPdf(fileId: string, workspace?: number, signal?: AbortSignal) {
      return openCachedPdf(rid, fileId, readWhileOpen, workspace, signal);
    },
    async readPermalinkPost(
      channelId: string,
      postId: string,
      online: boolean,
      signal: AbortSignal,
      sourceTeam?: string,
    ) {
      return runAccountRequest(async (active) => {
        const cached = () =>
          invoke<LocalPost | null>("read_saved_post", {
            rid,
            channelId,
            postId,
            requireMembership: true,
            sourceTeam,
          });
        if (!online) return cached();
        if (sourceTeam && !(await verifySourceChannel(sourceTeam, channelId)))
          return null;
        active.throwIfAborted();
        return (await refreshStoredPost(channelId, postId, active))
          ? cached()
          : null;
      }, signal);
    },
    readReactionActivity: (teamId: string, capture = false) =>
      reactionActivity(teamId, { kind: capture ? "capture" : "read" }),
    initializeReactionActivity: (
      teamId: string,
      snapshot: { captured: number; recovered: number; membership: string },
    ) => reactionActivity(teamId, { kind: "initialize", ...snapshot }),
    markReactionActivitySeen: (
      teamId: string,
      through: number,
      membership: string,
    ) => reactionActivity(teamId, { kind: "seen", membership, through }),
    setCompactActivityTab: (
      teamId: string,
      tab: "mentions" | "reactions",
      membership: string,
    ) => reactionActivity(teamId, { kind: "select", membership, tab }),
    readReceivedReactions(
      teamId: string,
      before: { at: number; id: string } | null = null,
      limit = 30,
      retained?: readonly string[],
    ) {
      return readWhileOpen(() =>
        invoke<{
          membership: string;
          items: { at: number; post: LocalPost }[];
          next: { at: number; id: string } | null;
        }>("read_received_reactions", { rid, teamId, before, limit, retained }),
      );
    },
    readSavedPost(channelId: string, postId: string) {
      return readWhileOpen(() =>
        invoke<LocalPost | null>("read_saved_post", { rid, channelId, postId }),
      );
    },
    prepareOpeningPosts,
    // A window can be a probe or one slice of a larger visited span.
    // The reader prepares quotes once, after selecting its display rows.
    readThreadWindow(
      query: ThreadWindowQuery,
      { signal }: { signal?: AbortSignal } = {},
    ) {
      return readStoredThreadWindow(query, signal);
    },
    readChannelWindow(
      query: ChannelWindowQuery,
      { signal }: { signal?: AbortSignal } = {},
    ) {
      return readWhileOpen(
        () =>
          invoke<LocalChannelWindow | null>("read_channel_window", {
            rid,
            query,
          }),
        signal,
      );
    },
    async signOut() {
      const result = await invoke<AccountSignOut>("sign_out_account", { rid });
      if (result.status !== "unconfirmed")
        clearImageDisclosure(
          disclosureScope(canonicalServerUrl(serverUrl), userId),
        );
      if (result.status === "server_confirmed_local_removal_failed") {
        // The server ended this session. Keep the native handle for retrying device cleanup.
        retire(retired ?? "session_unavailable");
      } else if (result.status !== "unconfirmed") {
        retire(retired === "unknown_connection" ? retired : "cancelled");
      }
      return result;
    },
    async signOutOnDevice() {
      const result = await invoke<"removed" | "superseded">(
        "sign_out_on_device",
        { rid },
      );
      clearImageDisclosure(
        disclosureScope(canonicalServerUrl(serverUrl), userId),
      );
      retire(retired === "unknown_connection" ? retired : "cancelled");
      return result;
    },
  };
  const syncState = <T>(operation: Record<string, unknown>) =>
    invoke<T>("history_sync", { rid, operation });
  const historySync = accountHistorySync(
    {
      queue: (changes) =>
        historyChanges.publishAfterCommit(async () => {
          const queued = await syncState<
            import("./account-history-sync.ts").QueuedHistory
          >({ kind: "queue", changes });
          for (const change of changes) {
            if (
              change.kind === "deleted" &&
              queued.deletions[change.channelId]?.kind === "applied"
            )
              historyChanges.sourceChanged(change.channelId, {
                kind: "deleted",
                postId: change.postId,
                rootId: change.rootId,
              });
          }
          for (const [channelId, result] of Object.entries(queued.deletions))
            if (result.kind === "applied")
              historyChanges.notify(
                channelId,
                accountLifetime.signal,
                result.changes.map((row) =>
                  row.kind === "save" && !result.confirmed.includes(row.id)
                    ? { ...row, cachedProjection: true }
                    : row,
                ),
              );
          return queued;
        }),
      pendingReactions: (except, exceptPosts) =>
        syncState({ kind: "pendingReactions", except, exceptPosts }),
      finishReaction: ({ channelId, postId, revision }) =>
        syncState({ kind: "finish", channelId, postId, revision }),
      pending: (except) => syncState({ kind: "pending", except }),
      finish: ({ channelId, postId, revision }) =>
        syncState({ kind: "finish", channelId, postId, revision }),
      forget: (channelId) => syncState({ kind: "forget", channelId }),
      retain: (channels) => syncState({ kind: "retain", channels }),
      unreadContinuation: (channelId, collapsed, lastViewedAt) =>
        syncState({
          kind: "unreadContinuation",
          channelId,
          collapsed,
          lastViewedAt,
        }),
      oldestMember: (channelId, collapsed) =>
        syncState({ kind: "oldestMember", channelId, collapsed }),
      oldestThreadMember: ({
        channelId,
        rootId,
        collapsedThreads: collapsed,
      }) =>
        syncState({ kind: "oldestThreadMember", channelId, rootId, collapsed }),
      members: (channelId, rootId, after) =>
        syncState({ kind: "members", channelId, rootId, after }),
      checkpoint: (channelId, collapsed) =>
        syncState({ kind: "checkpoint", channelId, collapsed }),
      advance: (channelId, collapsed, expected, next) =>
        syncState({ kind: "advance", channelId, collapsed, expected, next }),
    },
    {
      async catalog(signal) {
        if (!(await api.refreshJoinedTeams(signal, "background")))
          throw new PostObservationSuperseded();
        const [roster, settings] = await Promise.all([
          readJoinedTeams(),
          readWorkspaceSettings(),
        ]);
        if (!roster || !settings.server || !settings.preferences)
          throw Error("Missing signed workspace settings or team roster");
        const { collapsedThreads: collapsed } = effectiveWorkspacePreferences(
          settings.preferences,
          settings.server,
        );
        const channels = new Map<string, string>();
        const sharedTeams = new Map<string, string[]>();
        const visits = new Map<string, { at: number; unread: boolean }>();
        const threads = new Map<
          string,
          import("./thread-history-sync.ts").ThreadHistoryAddress
        >();
        for (const team of roster.teams) {
          const stored = await sidebarReadsFor(
            accountLifetime.signal,
            team.id,
          ).background(signal, (active) => refreshTeamSidebar(team.id, active));
          if (!stored) throw new PostObservationSuperseded();
          const sidebar = await readTeamSidebar(team.id);
          if (!sidebar) throw Error("Missing signed sidebar");
          for (const c of sidebar.data.channels) {
            if (c.deleteAt) continue;
            const first = channels.get(c.id);
            if (first) {
              const teams = sharedTeams.get(c.id) ?? [first];
              teams.push(team.id);
              sharedTeams.set(c.id, teams);
              continue;
            }
            channels.set(c.id, team.id);
            if (c.lastViewedAt !== null)
              visits.set(c.id, {
                at: c.lastViewedAt,
                unread: unreadVisitTime(c, collapsed) !== null,
              });
          }
          if (!collapsed) continue;
          let before: string | undefined;
          do {
            const page = await readCheckedThreadPage(
              { teamId: team.id, unread: false, before },
              signal,
            );
            for (const row of page.items)
              if (row.post && channels.has(row.post.channelId))
                threads.set(row.id, {
                  teamId: team.id,
                  channelId: row.post.channelId,
                  rootId: row.id,
                  collapsedThreads: collapsed,
                });
            if (before && before === page.nextBefore)
              throw Error("Followed thread list did not advance");
            before = page.nextBefore ?? undefined;
          } while (before);
        }
        return { collapsed, channels, sharedTeams, threads, visits };
      },
      isMember: async (teamId, channelId, signal) =>
        (await api.readOwnChannelMembership(teamId, channelId, signal)) ===
        "member",
      confirmAbsent: (teamId, channelId, signal) =>
        api.reconcileChannelMembership(teamId, channelId, "absent", signal),
      async following(address, signal) {
        try {
          const page = await backgroundPage(signal, () =>
            sharedThreadPage(
              { ...address, direction: "up", perPage: 1 },
              signal,
            ),
          );
          return page.kind === "page" && page.root.isFollowing === true;
        } catch (error) {
          if (!(error instanceof ResponseError) || !deniesPost(error))
            throw error;
          await releaseErrorBody(error);
          return false;
        }
      },
      async page(query, signal) {
        let receipt:
          | import("./channel-history-refresh.ts").HistoryPageReceipt
          | undefined;
        const result = await backgroundPage(signal, () =>
          api.refreshChannelHistory(query, signal, undefined, (r) => {
            receipt = r;
          }),
        );
        if (result.kind === "inaccessible")
          return {
            order: [],
            changes: [],
            updated: 0,
            oldest: Infinity,
            limited: true,
            cutoff: result.channelCutoff ?? result.firstInaccessiblePostTime,
          };
        if (!receipt || result.kind === "superseded")
          throw new PostObservationSuperseded();
        return { ...receipt, cutoff: result.firstInaccessiblePostTime };
      },
      async post(channel, changes, signal) {
        const result = await api.applyChannelPostEvents(
          channel,
          changes,
          signal,
        );
        if (result.result.kind === "superseded")
          throw new PostObservationSuperseded();
        for (const postId of result.refused ?? []) {
          try {
            await api.readPostAnchor(postId, signal);
          } catch (error) {
            if (!deniesPost(error)) throw error;
            if (error instanceof ResponseError) await releaseErrorBody(error);
          }
        }
        return result;
      },
      async tail(channelId, collapsedThreads) {
        const page = await api.readChannelWindow({
          kind: "latest",
          channelId,
          collapsedThreads,
          limit: 1,
        });
        return page?.posts[0]?.id;
      },
      async captureActivity(teamId) {
        const { baseline, membership } = await api.readReactionActivity(
          teamId,
          true,
        );
        return baseline === undefined
          ? undefined
          : { captured: baseline, recovered: 0, membership };
      },
      async initializeActivity(teamId, snapshot) {
        const saved = await api.initializeReactionActivity(teamId, snapshot);
        historyChanges.activityChanged();
        return saved.membership === snapshot.membership;
      },
      probeReaction({ channelId, postId }, signal) {
        return backgroundPage(signal, () =>
          refreshStoredPost(channelId, postId, signal, undefined, true),
        );
      },
      reaction({ channelId, postId, action }, signal) {
        return confirmAccountReaction(
          { channelId, postId },
          signal,
          action !== "dirty",
        );
      },
      async verifyPost(channelId, postId, signal) {
        await backgroundPage(signal, () =>
          refreshStoredPost(channelId, postId, signal),
        );
      },
      resumeVisit: api.completeThreadHistory,
      thread: threadHistorySync.ensure,
      cancel: threadHistorySync.cancel,
    },
    accountLifetime.signal,
  );
  return api;
}

async function openConnection(serverUrl: string, userId?: string) {
  const transport = createRestTransport(serverUrl, (input, init) =>
    nativeFetch(rid, input, init),
  );
  const rid = await invoke<number>("open_rest_connection", {
    basePath: transport.basePath,
    userId,
  });
  return {
    ...transport,
    rid,
    close: () => invoke<void>("close_rest_connection", { rid }),
  };
}
