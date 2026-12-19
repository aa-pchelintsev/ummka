import type { Preference } from "../../vendor/mattermost/index.js";
import { type EntryLanguage, isEntryLanguage } from "../entry/language.ts";
import { DirectoryValueError } from "./account-directory-error.ts";
import { locksTeammateName, normalizedNameFormat } from "./channel-profiles.ts";
import {
  assertAccountPreference,
  isMattermostId,
  isMattermostTime,
} from "./model-fields.ts";

type LicenseSettings = {
  LockTeammateNameDisplay?: string;
  IsLicensed?: string;
  GuestAccounts?: string;
  LDAPGroups?: string;
  Compliance?: unknown;
};

type Settings = {
  Version?: unknown;
  AvailableLocales?: string;
  DefaultClientLocale?: string;
  EnableLatex?: string;
  EnableInlineLatex?: string;
  EnableLinkPreviews?: string;
  EnableEmojiPicker?: string;
  SendPushNotifications?: string;
  SendEmailNotifications?: string;
  EnableEmailInvitations?: string;
  EnableGuestAccounts?: string;
  EnableUserStatuses?: string;
  EnablePostUsernameOverride?: unknown;
  EnablePostIconOverride?: unknown;
  EnableCustomUserStatuses?: string;
  EnableLastActiveTime?: string;
  HideGuestTags?: string;
  RestrictDirectMessage?: string;
  EnableCrossTeamSearch?: string;
  MinimumHashtagLength?: string;
  EnableFileAttachments?: string;
  EnableFileSearch?: string;
  EnableMobileFileUpload?: unknown;
  EnableMobileFileDownload?: unknown;
  MaxFileSize?: string;
  ExperimentalViewArchivedChannels?: string;
  DelayChannelAutocomplete?: string;
  UniqueEmojiReactionLimitPerPost?: string;
  PostEditTimeLimit?: string;
  MaxNotificationsPerChannel?: string;
  MaxPostSize?: string;
  EnableConfirmNotificationsToChannel?: string;
  EnableCustomGroups?: string;
  ScheduledPosts?: unknown;
  FeatureFlagRecurringScheduledPosts?: unknown;
  CollapsedThreads?: string;
  FeatureFlagEnableSharedChannelsDMs?: string;
  ExperimentalGroupUnreadChannels?: string;
  TeammateNameDisplay?: string;
  LockTeammateNameDisplay?: string;
};

function count(value: string, field: "sidebar.limit" | "sidebar.time-value") {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0)
    throw new DirectoryValueError(field, "Invalid Mattermost sidebar number.");
  return parsed;
}

function legacyUnreads(value: string) {
  const previous: unknown = JSON.parse(value);
  return (
    previous !== null &&
    typeof previous === "object" &&
    "unreads_at_top" in previous &&
    previous.unreads_at_top === "true"
  );
}

export function signedSidebarPreferences(
  userId: string,
  rows: readonly Preference[],
) {
  if (!isMattermostId(userId)) throw TypeError("Invalid Mattermost account.");
  const directShown: Record<string, true> = {};
  const groupShown: Record<string, true> = {};
  const viewTimes: Record<string, number> = {};
  const preciseVisibility: ConversationVisibility = {
    directShown: {},
    groupShown: {},
    viewTimes: {},
  };
  let limit: number | null = null;
  let nameFormat: string | undefined;
  let threadMode: string | undefined;
  let unreads: string | undefined;
  let oldUnreads: string | undefined;
  let sendOnCtrlEnter = false;
  let codeBlockOnCtrlEnter = true;
  let useMilitaryTime = false;
  let collapsePreviews = false,
    linkPreviews = true;
  let oneClickReactionsEnabled = true;
  let showPostPresence = true;
  let clickToReply = true;
  let renderEmoticons = true;
  for (const row of rows) {
    assertAccountPreference(row, userId);
    const { category, name, value } = row;
    if (category === "display_settings") {
      if (name === "collapse_previews") collapsePreviews = value === "true";
      if (name === "link_previews") linkPreviews = value !== "false";
      if (name === "availability_status_on_posts")
        showPostPresence = value === "true";
      if (name === "click_to_reply") clickToReply = value === "true";
      if (name === "render_emoticons_as_emoji")
        renderEmoticons = value === "true";
      if (name === "name_format") nameFormat = value;
      if (name === "collapsed_reply_threads") threadMode = value;
      if (name === "use_military_time") useMilitaryTime = value === "true";
      if (name === "one_click_reactions_enabled")
        oneClickReactionsEnabled = value === "true";
    } else if (category === "advanced_settings") {
      if (name === "send_on_ctrl_enter") sendOnCtrlEnter = value !== "false";
      if (name === "code_block_ctrl_enter")
        codeBlockOnCtrlEnter = value !== "false";
    } else if (category === "sidebar_settings") {
      if (name === "limit_visible_dms_gms")
        limit = count(value, "sidebar.limit");
      if (name === "show_unread_section") unreads = value;
      if (name === "") oldUnreads = value;
    } else if (
      category === "direct_channel_show" ||
      category === "group_channel_show"
    ) {
      if (!isMattermostId(name))
        throw new DirectoryValueError(
          category === "direct_channel_show"
            ? "sidebar.direct-id"
            : "sidebar.group-id",
          "Invalid Mattermost conversation preference.",
        );
      const shown =
        category === "direct_channel_show" ? directShown : groupShown;
      if (value === "true") shown[name] = true;
      else delete shown[name];
      const exact =
        category === "direct_channel_show"
          ? preciseVisibility.directShown
          : preciseVisibility.groupShown;
      if (value === "true" || value === "false") exact[name] = value === "true";
      else delete exact[name];
    } else if (
      category === "channel_open_time" ||
      category === "channel_approximate_view_time"
    ) {
      // Mattermost reads these timestamps by channel.id. Other preference names cannot match a conversation.
      if (!isMattermostId(name)) continue;
      viewTimes[name] = Math.max(
        count(value, "sidebar.time-value"),
        viewTimes[name] ?? 0,
      );
    }
  }
  return {
    composerKeys: { sendOnCtrlEnter, codeBlockOnCtrlEnter },
    display: {
      useMilitaryTime,
      oneClickReactionsEnabled,
      ...(collapsePreviews && { collapsePreviews }),
      ...(!linkPreviews && { linkPreviews }),
      ...(!showPostPresence && { showPostPresence }),
      ...(!clickToReply && { clickToReply }),
      ...(!renderEmoticons && { renderEmoticons }),
    },
    nameFormat:
      nameFormat === undefined ? null : normalizedNameFormat(nameFormat),
    collapsedThreads: threadMode === undefined ? null : threadMode === "on",
    separateUnreads: unreads
      ? unreads === "true"
      : oldUnreads
        ? legacyUnreads(oldUnreads)
        : null,
    limit,
    directShown,
    groupShown,
    viewTimes,
    preciseVisibility,
  };
}

export function sidebarPreferences(
  userId: string,
  rows: readonly Preference[],
) {
  const { preciseVisibility: _, ...preferences } = signedSidebarPreferences(
    userId,
    rows,
  );
  return preferences;
}

type ConversationVisibility = {
  directShown: Record<string, boolean>;
  groupShown: Record<string, boolean>;
  viewTimes: Record<string, number>;
};

type FreshPreferences = ReturnType<typeof sidebarPreferences>;
export type SidebarPreferences = Omit<
  FreshPreferences,
  "composerKeys" | "display"
> & {
  composerKeys?: FreshPreferences["composerKeys"];
  display?: FreshPreferences["display"];
};

type MentionSettings = {
  confirmNotifications: boolean;
  maxNotificationsPerChannel: string;
  customGroups: boolean;
  ldapGroups: boolean;
};

function configFlag(value: string | undefined, field: string) {
  if (value === undefined) return undefined;
  if (value === "true" || value === "false") return value === "true";
  throw TypeError(`Invalid Mattermost ${field} flag.`);
}

function positiveLimit(limit: string | undefined, field: string) {
  if (
    limit !== undefined &&
    (!/^[1-9][0-9]{0,18}$/.test(limit) || BigInt(limit) > 9223372036854775807n)
  )
    throw TypeError(`Invalid Mattermost ${field} limit.`);
  return limit;
}

export function channelNotificationLimit(limit: string | undefined) {
  return positiveLimit(limit, "channel notification");
}

function mentionSettings(
  config: Settings,
  license: LicenseSettings,
): MentionSettings | undefined {
  const limit = channelNotificationLimit(config.MaxNotificationsPerChannel);
  const confirmNotifications = configFlag(
    config.EnableConfirmNotificationsToChannel,
    "EnableConfirmNotificationsToChannel",
  );
  const customGroups = configFlag(
    config.EnableCustomGroups,
    "EnableCustomGroups",
  );
  const licensed = configFlag(license.IsLicensed, "IsLicensed");
  const ldap = configFlag(license.LDAPGroups, "LDAPGroups");
  if (
    limit === undefined ||
    confirmNotifications === undefined ||
    customGroups === undefined ||
    licensed === undefined
  )
    return undefined;
  return {
    confirmNotifications,
    maxNotificationsPerChannel: limit,
    customGroups,
    ldapGroups: licensed && ldap === true,
  };
}

function signedLimit(raw: string | undefined, field: string) {
  if (raw === undefined) return undefined;
  if (/^-?(?:0|[1-9][0-9]{0,18})$/.test(raw) && raw !== "-0") {
    const value = BigInt(raw);
    if (value >= -9223372036854775808n && value <= 9223372036854775807n)
      return raw;
  }
  throw TypeError(`Invalid Mattermost ${field} limit.`);
}

type FileUploadSettings =
  | { kind: "disabled" }
  | { kind: "enabled"; maxFileBytes: string };

export type WorkspacePolicyPlatform = "android" | "desktop";

export function fileSizeLimit(limit: string | undefined) {
  if (
    limit !== undefined &&
    /^(?:0|[1-9][0-9]{0,18})$/.test(limit) &&
    BigInt(limit) <= 9223372036854775807n
  )
    return limit;
}

function fileUploadSettings(
  {
    EnableFileAttachments: enabled,
    EnableMobileFileUpload: mobileUpload,
    MaxFileSize: limit,
  }: Settings,
  license: LicenseSettings,
  platform: WorkspacePolicyPlatform,
): FileUploadSettings | undefined {
  // Mattermost Mobile defaults an unset upload flag to enabled.
  if (
    enabled === "false" ||
    (platform === "android" &&
      license.IsLicensed === "true" &&
      license.Compliance === "true" &&
      Boolean(mobileUpload) &&
      mobileUpload !== "true")
  )
    return { kind: "disabled" };
  const maxFileBytes = fileSizeLimit(limit);
  if (enabled === "true" && maxFileBytes !== undefined)
    return { kind: "enabled", maxFileBytes };
}

export type ServerPolicy = {
  availableDisplayLanguages?: EntryLanguage[];
  defaultDisplayLanguage?: EntryLanguage;
  latex?: "block" | "inline";
  linkPreviewsEnabled?: boolean;
  emojiPickerEnabled?: boolean;
  notificationDelivery?: { push?: boolean; email?: boolean };
  emailInvitationsEnabled?: true;
  guestInvitationsEnabled?: true;
  scheduledPostsEnabled?: boolean;
  recurringScheduledPostsEnabled?: boolean;
  syncedDraftsAllowed?: boolean;
  userStatusesEnabled: boolean;
  allowPostUsernameOverride?: true;
  allowPostIconOverride?: true;
  lastActiveTimeEnabled?: boolean;
  customUserStatusesEnabled?: boolean;
  hideGuestTags?: boolean;
  dmRecipientScope?: "any" | "team";
  uniqueReactionLimit?: string;
  postEditLimitSeconds?: string;
  postEditWithoutPosting?: true;
  mentions?: MentionSettings;
  collapsedThreads: "disabled" | "always_on" | "default_on" | "default_off";
  separateUnreads: boolean;
  nameFormat: ReturnType<typeof normalizedNameFormat>;
  lockNameFormat: boolean;
  sharedChannelDMs?: boolean;
  delayChannelAutocomplete?: true;
  maxPostSize?: number;
  minimumHashtagLength?: number;
  search?: { allTeams: boolean; files: boolean; archivedChannels: boolean };
  fileUpload?: FileUploadSettings;
  mobileFileDownload?: boolean;
};

function supportsPostEditWithoutPosting(raw: unknown) {
  const version =
    typeof raw === "string" &&
    /^(10|11)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(raw);
  if (!version) return false;
  const [, major, minor, patch] = version.map(Number);
  // Mattermost backported the additional posting check to 10.11.14, 11.4.4 and 11.5.2.
  if (major === 10)
    return minor === 10 || (minor === 11 && patch < 14) || minor === 12;
  return minor < 4 || (minor === 4 && patch < 4) || (minor === 5 && patch < 2);
}

export function workspaceServerPolicy(
  config: Settings,
  license: LicenseSettings,
  platform: WorkspacePolicyPlatform = "desktop",
): ServerPolicy {
  const value = config.CollapsedThreads;
  // WebApp lets the user opt in to any defined mode other than disabled.
  const mode =
    value === undefined || value === "disabled"
      ? "disabled"
      : value === "always_on" || value === "default_on"
        ? value
        : "default_off";
  const emojiPickerEnabled = configFlag(
    config.EnableEmojiPicker,
    "EnableEmojiPicker",
  );
  const linkPreviewsEnabled = configFlag(
    config.EnableLinkPreviews,
    "EnableLinkPreviews",
  );
  const push = configFlag(
    config.SendPushNotifications,
    "SendPushNotifications",
  );
  const email = configFlag(
    config.SendEmailNotifications,
    "SendEmailNotifications",
  );
  const mentions = mentionSettings(config, license);
  const hideGuestTags = configFlag(config.HideGuestTags, "HideGuestTags");
  const fileUpload = fileUploadSettings(config, license, platform);
  const uniqueReactionLimit = signedLimit(
    config.UniqueEmojiReactionLimitPerPost,
    "reaction",
  );
  const editLimit = signedLimit(config.PostEditTimeLimit, "post edit");
  const postEditLimitSeconds =
    license.IsLicensed === "false"
      ? "-1"
      : license.IsLicensed === "true"
        ? editLimit
        : undefined;
  const defaultDisplayLanguage = config.DefaultClientLocale;
  return {
    ...(config.AvailableLocales && {
      availableDisplayLanguages:
        config.AvailableLocales.split(",").filter(isEntryLanguage),
    }),
    ...(emojiPickerEnabled !== undefined && { emojiPickerEnabled }),
    ...(config.EnableLatex === "true" && {
      latex: config.EnableInlineLatex === "true" ? "inline" : "block",
    }),
    ...(linkPreviewsEnabled !== undefined && { linkPreviewsEnabled }),
    ...((push !== undefined || email !== undefined) && {
      notificationDelivery: { push, email },
    }),
    ...(config.EnableLastActiveTime === "true" && {
      lastActiveTimeEnabled: true,
    }),
    ...(config.EnableEmailInvitations === "true" && {
      emailInvitationsEnabled: true,
    }),
    ...(config.EnableEmailInvitations === "true" &&
      config.EnableGuestAccounts === "true" &&
      license.IsLicensed === "true" &&
      license.GuestAccounts === "true" && {
        guestInvitationsEnabled: true,
      }),
    userStatusesEnabled: config.EnableUserStatuses !== "false",
    ...(config.EnablePostUsernameOverride === "true" && {
      allowPostUsernameOverride: true,
    }),
    ...(config.EnablePostIconOverride === "true" && {
      allowPostIconOverride: true,
    }),
    ...(config.EnableCustomUserStatuses === "true" && {
      customUserStatusesEnabled: true,
    }),
    scheduledPostsEnabled:
      config.ScheduledPosts === "true" && license.IsLicensed === "true",
    recurringScheduledPostsEnabled:
      config.FeatureFlagRecurringScheduledPosts === "true",
    ...(hideGuestTags !== undefined && { hideGuestTags }),
    ...(config.RestrictDirectMessage !== undefined && {
      dmRecipientScope: config.RestrictDirectMessage === "any" ? "any" : "team",
    }),
    ...(Number.isSafeInteger(Number(config.MaxPostSize)) &&
      Number(config.MaxPostSize) > 0 && {
        maxPostSize: Number(config.MaxPostSize),
      }),
    ...(config.DelayChannelAutocomplete === "true" && {
      delayChannelAutocomplete: true,
    }),
    ...(mentions && { mentions }),
    ...(fileUpload && { fileUpload }),
    ...(platform === "android" &&
      config.EnableMobileFileDownload === "true" && {
        mobileFileDownload: true,
      }),
    ...(postEditLimitSeconds !== undefined && { postEditLimitSeconds }),
    ...(supportsPostEditWithoutPosting(config.Version) && {
      postEditWithoutPosting: true,
    }),
    ...(uniqueReactionLimit !== undefined && { uniqueReactionLimit }),
    collapsedThreads: mode,
    separateUnreads: config.ExperimentalGroupUnreadChannels === "default_on",
    nameFormat: normalizedNameFormat(config.TeammateNameDisplay),
    lockNameFormat: locksTeammateName(config, license),
    ...(config.MinimumHashtagLength !== undefined && {
      minimumHashtagLength: Number(
        positiveLimit(config.MinimumHashtagLength, "hashtag length"),
      ),
    }),
    ...(defaultDisplayLanguage &&
      isEntryLanguage(defaultDisplayLanguage) && {
        defaultDisplayLanguage,
      }),
    search: {
      allTeams: config.EnableCrossTeamSearch === "true",
      files:
        config.EnableFileAttachments === "true" &&
        (config.EnableFileSearch === undefined ||
          config.EnableFileSearch === "true"),
      archivedChannels:
        config.ExperimentalViewArchivedChannels === undefined ||
        config.ExperimentalViewArchivedChannels === "true",
    },
    sharedChannelDMs: config.FeatureFlagEnableSharedChannelsDMs === "true",
  };
}

export function postEditWindow(
  server: ServerPolicy | null,
  createAt: number,
  now: number,
) {
  if (!isMattermostTime(createAt, 0) || !isMattermostTime(now, 0))
    throw TypeError("Invalid Mattermost post edit timestamp.");
  const limit = server?.postEditLimitSeconds;
  if (limit === undefined) return "unknown";
  if (limit === "-1") return "open";
  return BigInt(createAt) + BigInt(limit) * 1000n > BigInt(now)
    ? "open"
    : "expired";
}

export type SavedWorkspaceSettings = {
  syncedDraftsAllowed?: boolean;
  conversationVisibility?: ConversationVisibility;
  preferences: SidebarPreferences | null;
  server: ServerPolicy | null;
};

export function effectiveWorkspacePreferences(
  user: SidebarPreferences,
  server: ServerPolicy,
) {
  const mode = server.collapsedThreads;
  return {
    ...user,
    nameFormat: server.lockNameFormat
      ? server.nameFormat
      : (user.nameFormat ?? server.nameFormat),
    collapsedThreads:
      mode === "always_on" ||
      (mode !== "disabled" && (user.collapsedThreads ?? mode === "default_on")),
    separateUnreads: user.separateUnreads ?? server.separateUnreads,
  };
}

export function workspacePreferences(
  userId: string,
  rows: readonly Preference[],
  config: Settings,
  license: LicenseSettings,
) {
  return effectiveWorkspacePreferences(
    sidebarPreferences(userId, rows),
    workspaceServerPolicy(config, license),
  );
}

export type WorkspacePreferences = ReturnType<typeof workspacePreferences>;

export function visibleConversationLimit(
  preferences: Pick<WorkspacePreferences, "limit">,
  compact: boolean,
) {
  return preferences.limit ?? (compact ? 20 : 40);
}
