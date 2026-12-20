import { isMobile } from "../build-platform.ts";
import type { EntryLanguage } from "../entry/language.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import type { ServerPolicy } from "../mattermost/workspace-preferences.ts";
import type { ProfileAvatarIdentity } from "./profile-avatar-store.ts";

type AccountAuthor = {
  name: string;
  profile?: ProfileAvatarIdentity;
  isBot?: boolean;
};

export function postAuthor(
  post: Pick<LocalPost, "fromWebhook" | "webhookAuthor"> | undefined,
  account: AccountAuthor | undefined,
  policy: ServerPolicy | null | undefined,
) {
  const webhook = post?.fromWebhook === true;
  const bot = webhook || account?.isBot || account?.profile?.isBot;
  const icon = post?.webhookAuthor?.userIcon;
  return {
    name:
      (webhook &&
        policy?.allowPostUsernameOverride &&
        post.webhookAuthor?.username) ||
      account?.name,
    bot,
    statusProfile: bot ? undefined : account?.profile,
    showWebhookIcon:
      webhook &&
      policy?.allowPostIconOverride &&
      icon !== "always" &&
      (isMobile || icon !== "desktop"),
  };
}

export function BotBadge({ language }: { language: EntryLanguage }) {
  return (
    <span className="timeline-bot">{language === "ru" ? "Бот" : "Bot"}</span>
  );
}

export function WebhookIcon({ size }: { size: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M6 17 9.75 10.5A4.5 4.5 0 1 1 16.43 7.38M12 6.6l3.75 6.5a4.5 4.5 0 1 1-.64 7.35M18 17h-7.5a4.5 4.5 0 1 1-6.04-4.23" />
      <g fill="currentColor" stroke="none">
        <circle cx="12" cy="6.6" r="1.9" />
        <circle cx="6" cy="17" r="1.9" />
        <circle cx="18" cy="17" r="1.9" />
      </g>
    </svg>
  );
}
