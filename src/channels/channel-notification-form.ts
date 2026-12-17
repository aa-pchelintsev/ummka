import type {
  ChannelNotifyProps,
  UserNotifyProps,
} from "../../vendor/mattermost/index.js";
import type { NotificationSound } from "../device/notification-sounds.ts";
import { accountThreadLevel } from "../mattermost/channel-notifications.ts";
import { desktopNotificationSound } from "../mattermost/desktop-notification-sound.ts";

type Device = "desktop" | "push";
type Level = "all" | "mention" | "none";
type Threads = Exclude<Level, "none">;
type DesktopSound = "off" | NotificationSound;
type ChannelKind = "O" | "P" | "G";
type NotificationSource = {
  account: UserNotifyProps;
  channel: ChannelNotifyProps;
};
const threadField = {
  desktop: "desktopThreads",
  push: "pushThreads",
} as const;
const fieldDefault = {
  desktop: "default",
  push: "default",
  desktopThreads: "default",
  pushThreads: "default",
  markUnread: "all",
  ignoreChannelMentions: "default",
  desktopSound: "default",
  desktopNotificationSound: "default",
  channelAutoFollowThreads: "off",
} as const;
type Field = keyof typeof fieldDefault;

// A stored reply flag other than "all" or "mention" never enables replies.
function savedThreads(value: string) {
  return value === "all" || value === "mention" ? value : "default";
}

function choice(stored: string, account: string) {
  const inherited = stored === "default";
  return { value: inherited ? account : stored, account, inherited };
}

export class ChannelNotificationForm {
  private readonly account: UserNotifyProps;
  private readonly stored: ChannelNotifyProps;
  private readonly edits: ChannelNotifyProps = {};
  private readonly kind: ChannelKind;

  constructor(kind: ChannelKind, source: NotificationSource) {
    this.kind = kind;
    this.account = { ...source.account };
    this.stored = {
      ...source.channel,
      desktopSound: source.channel.desktopSound || fieldDefault.desktopSound,
      desktopNotificationSound:
        source.channel.desktopNotificationSound ||
        fieldDefault.desktopNotificationSound,
    };
  }

  get changes(): ChannelNotifyProps {
    return { ...this.edits };
  }

  private read(field: Field) {
    return this.edits[field] ?? this.stored[field] ?? fieldDefault[field];
  }

  private set(field: Field, value: string) {
    if (value === (this.stored[field] ?? fieldDefault[field]))
      delete this.edits[field];
    else this.edits[field] = value;
  }

  section(device: Device) {
    const account = this.account[device] ?? "all";
    return {
      level: choice(
        this.read(device),
        this.kind === "G" && account === "mention" ? "all" : account,
      ),
      threads: choice(
        this.read(threadField[device]),
        accountThreadLevel(this.account[threadField[device]]),
      ),
    };
  }

  /**
   * Followed-thread replies without a mention, as Mattermost 10.10.1 and
   * 12.1.0 decide them with collapsed threads (`shouldUserNotifyCRT`,
   * `shouldChannelMemberNotifyCRT`): an inherited level ignores the channel
   * flag, an own level ignores the account flag, and on desktop an account
   * set to "mention" also blocks the channel's own "all".
   */
  replies(device: Device) {
    const field = threadField[device];
    const saved = savedThreads(this.read(field));
    const raw = this.account[field];
    const account = raw === "all";
    const locked = device === "desktop" && raw === "mention";
    const inherited = this.section(device).level.inherited;
    const checked = inherited ? account : saved === "all" && !locked;
    const state = locked
      ? saved === "all"
        ? "lockedSaved"
        : "locked"
      : inherited
        ? saved !== "default" && (saved === "all") !== account
          ? "ignored"
          : "default"
        : saved === "default"
          ? account
            ? "unsetOwn"
            : "default"
          : "own";
    return {
      checked,
      account,
      saved,
      locked,
      state,
      mismatch:
        state === "ignored" || state === "unsetOwn" || state === "lockedSaved",
    } as const;
  }

  setLevel(device: Device, level: Level, collapsed: boolean) {
    const value =
      level === this.section(device).level.account ? "default" : level;
    this.set(device, value);
    // Group conversations mention every member, so reply flags have no effect.
    if (!collapsed || this.kind === "G") return;
    const field = threadField[device];
    if (value === "default") this.set(field, "default");
    else if (value === "mention" && this.replies(device).saved === "default") {
      // An own level reads "default" replies as off: keep them explicit.
      const stored = savedThreads(this.stored[field] ?? "default");
      const account = this.replies(device).account ? "all" : "mention";
      this.set(field, stored !== "default" ? stored : account);
    }
  }

  setThreads(device: Device, level: Threads) {
    if (this.replies(device).locked) return;
    const { level: current } = this.section(device);
    // The server reads a channel reply flag only with an own level.
    if (current.inherited) this.set(device, current.value);
    this.set(threadField[device], level);
  }

  resetSection(device: Device, collapsed: boolean) {
    this.set(device, "default");
    if (collapsed && this.kind !== "G")
      this.set(threadField[device], "default");
    if (device === "desktop") {
      this.set("desktopSound", "default");
      this.set("desktopNotificationSound", "default");
    }
  }

  get sound() {
    const sound = desktopNotificationSound(this.account, {
      desktopSound: this.read("desktopSound"),
      desktopNotificationSound: this.read("desktopNotificationSound"),
    });
    return {
      value: sound.enabled ? sound.melody : "off",
      account: sound.account.enabled ? sound.account.melody : "off",
      inherited: sound.inherited,
    };
  }

  setSound(value: DesktopSound) {
    if (value === this.sound.account) {
      this.set("desktopSound", "default");
      this.set("desktopNotificationSound", "default");
    } else if (value === "off") {
      this.set("desktopSound", "off");
      delete this.edits.desktopNotificationSound;
    } else {
      this.set("desktopSound", "on");
      this.set("desktopNotificationSound", value);
    }
  }

  get muted() {
    return this.read("markUnread") === "mention";
  }

  setMuted(muted: boolean) {
    this.set("markUnread", muted ? "mention" : "all");
  }

  get ignoreMentions() {
    const stored = this.read("ignoreChannelMentions");
    const blocked = this.account.channel === "false";
    return {
      value: blocked || (stored === "default" ? this.muted : stored === "on"),
      inherited: stored === "default",
      blocked,
    };
  }

  setIgnoreMentions(ignore: boolean) {
    if (this.ignoreMentions.blocked) return;
    this.set(
      "ignoreChannelMentions",
      ignore === this.muted ? "default" : ignore ? "on" : "off",
    );
  }

  get followThreads() {
    return this.read("channelAutoFollowThreads") === "on";
  }

  setFollowThreads(follow: boolean) {
    this.set("channelAutoFollowThreads", follow ? "on" : "off");
  }
}
