import {
  type Configuration,
  SystemApi,
} from "../../vendor/mattermost/index.js";
import {
  readClientObject,
  selectStringFields,
} from "./installation-profile.ts";
import { readDirectory } from "./navigation-data.ts";
import { ownProfilePolicy } from "./own-profile-editability.ts";
import {
  channelNotificationLimit,
  fileSizeLimit,
  type WorkspacePolicyPlatform,
  workspaceServerPolicy,
} from "./workspace-preferences.ts";

export type AccountEventRoute = "sameInstallation" | "unsupported";

export type ChannelTypingPolicy = {
  enabled: boolean;
  intervalMs: string;
  maxMembers: string;
};

function readTypingPolicy(fields: {
  EnableUserTypingMessages?: string;
  TimeBetweenUserTypingUpdatesMilliseconds?: string;
  MaxNotificationsPerChannel?: string;
}): ChannelTypingPolicy | null {
  const enabled = fields.EnableUserTypingMessages;
  const intervalMs = fields.TimeBetweenUserTypingUpdatesMilliseconds;
  const maxMembers = channelNotificationLimit(
    fields.MaxNotificationsPerChannel,
  );
  if (enabled !== undefined && enabled !== "true" && enabled !== "false")
    throw TypeError("Invalid Mattermost typing flag.");
  if (
    intervalMs !== undefined &&
    (!/^[1-9][0-9]{3,18}$/.test(intervalMs) ||
      BigInt(intervalMs) > 9223372036854775807n)
  )
    throw TypeError("Invalid Mattermost typing interval.");
  if (
    enabled === undefined ||
    intervalMs === undefined ||
    maxMembers === undefined
  )
    return null;
  return { enabled: enabled === "true", intervalMs, maxMembers };
}

export function loadWorkspaceConfiguration(
  config: Configuration,
  signal?: AbortSignal,
  platform: WorkspacePolicyPlatform = "desktop",
) {
  return readDirectory(signal, async (request) => {
    const api = new SystemApi(config);
    const format = { format: "old" };
    const [settings, license] = await Promise.all([
      request(async (options) => {
        const response = await api.getClientConfigRaw(format, options);
        const data = await readClientObject(response);
        const policy = selectStringFields(data, [
          "AvailableLocales",
          "DefaultClientLocale",
          "EnableLinkPreviews",
          "EnableLatex",
          "EnableInlineLatex",
          "EnableEmojiPicker",
          "SendPushNotifications",
          "SendEmailNotifications",
          "EnableEmailInvitations",
          "EnableGuestAccounts",
          "EnableUserStatuses",
          "EnableCustomUserStatuses",
          "EnableLastActiveTime",
          "HideGuestTags",
          "MaxNotificationsPerChannel",
          "MaxPostSize",
          "EnableUserTypingMessages",
          "TimeBetweenUserTypingUpdatesMilliseconds",
          "UniqueEmojiReactionLimitPerPost",
          "PostEditTimeLimit",
          "EnableConfirmNotificationsToChannel",
          "EnableCustomGroups",
          "CollapsedThreads",
          "RestrictDirectMessage",
          "EnableCrossTeamSearch",
          "MinimumHashtagLength",
          "EnableFileSearch",
          "ExperimentalViewArchivedChannels",
          "DelayChannelAutocomplete",
          "FeatureFlagEnableSharedChannelsDMs",
          "ExperimentalGroupUnreadChannels",
          "TeammateNameDisplay",
          "LockTeammateNameDisplay",
        ] as const);
        return {
          siteName:
            typeof data.SiteName === "string" ? data.SiteName.trim() : "",
          ownProfileConfig: response.raw.status === 200 ? data : undefined,
          syncedDraftsAllowed:
            response.raw.status === 200 &&
            (data.AllowSyncedDrafts === undefined ||
              data.AllowSyncedDrafts === "false" ||
              data.AllowSyncedDrafts === "true")
              ? data.AllowSyncedDrafts === "true"
              : undefined,
          policy: {
            ...policy,
            Version: data.Version,
            EnablePostUsernameOverride: data.EnablePostUsernameOverride,
            EnablePostIconOverride: data.EnablePostIconOverride,
            ScheduledPosts: data.ScheduledPosts,
            FeatureFlagRecurringScheduledPosts:
              data.FeatureFlagRecurringScheduledPosts,
            EnableFileAttachments:
              typeof data.EnableFileAttachments === "string"
                ? data.EnableFileAttachments
                : undefined,
            EnableMobileFileUpload: data.EnableMobileFileUpload,
            EnableMobileFileDownload: data.EnableMobileFileDownload,
            MaxFileSize:
              typeof data.MaxFileSize === "string"
                ? data.MaxFileSize
                : undefined,
          },
          typing: readTypingPolicy(policy),
          eventAddress: {
            url:
              typeof data.WebsocketURL === "string" ? data.WebsocketURL : null,
            securePort:
              typeof data.WebsocketSecurePort === "string"
                ? data.WebsocketSecurePort
                : null,
          },
        };
      }),
      request(async (options) => {
        const response = await api.getClientLicenseRaw(format, options);
        const data = await readClientObject(response);
        return {
          ...selectStringFields(data, [
            "IsLicensed",
            "GuestAccounts",
            "LDAPGroups",
            "LockTeammateNameDisplay",
          ] as const),
          Compliance: data.Compliance,
          ...(response.raw.status === 200 && {
            LDAP: data.LDAP,
            SAML: data.SAML,
          }),
        };
      }),
    ]);
    const teamIconMaxBytes = fileSizeLimit(settings.policy.MaxFileSize);
    const server = workspaceServerPolicy(settings.policy, license, platform);
    return {
      server,
      ...(teamIconMaxBytes !== undefined && { teamIconMaxBytes }),
      ...((server.allowPostUsernameOverride || settings.siteName) && {
        desktopPresentation: {
          allowPostUsernameOverride: server.allowPostUsernameOverride === true,
          siteName: settings.siteName,
        },
      }),
      ...(settings.syncedDraftsAllowed !== undefined && {
        syncedDraftsAllowed: settings.syncedDraftsAllowed,
      }),
      eventAddress: settings.eventAddress,
      typing: settings.typing,
      ...(settings.ownProfileConfig && {
        ownProfilePolicy: ownProfilePolicy(settings.ownProfileConfig, license),
      }),
    };
  });
}

export async function loadWorkspaceServerPolicy(
  config: Configuration,
  signal?: AbortSignal,
  platform?: WorkspacePolicyPlatform,
) {
  return (await loadWorkspaceConfiguration(config, signal, platform)).server;
}
