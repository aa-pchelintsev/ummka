import { invoke } from "@tauri-apps/api/core";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { NotificationReadingAddress } from "../channels/use-account-post-observer.ts";
import type { EntryLanguage } from "../entry/language.ts";
import type {
  ChannelEventNotice,
  ChannelPostChange,
} from "./account-channel-events.ts";
import {
  directoryProblem,
  releaseErrorBody,
  rethrowWithoutBody,
} from "./account-directory-error.ts";
import type {
  AccountEventListener,
  AccountEventSource,
} from "./account-event-connections.ts";
import { desktopNotificationAudio } from "./desktop-notification-audio.ts";
import type { DesktopDeliveryReason } from "./desktop-post.ts";
import { type DesktopUnread, dockLabel } from "./desktop-unread.ts";

import { missingThreadMembership } from "./thread-read-coordination.ts";

type Created = Extract<ChannelPostChange, { kind: "created" }>;
type Reading = (
  address: Omit<NotificationReadingAddress, "account">,
) => boolean;
type Changes = {
  channels: Set<string>;
  threads: boolean;
  full: boolean;
  reconcileCards: boolean;
  peers: boolean;
};
const empty = (): Changes => ({
  channels: new Set(),
  threads: false,
  full: false,
  reconcileCards: false,
  peers: false,
});
type DeliveryMark = { run: string; sequence: number };
type ClearFilter = {
  deliveredThrough?: DeliveryMark;
  channel?: string;
  post?: string;
  root?: string;
  through?: number;
  visitedThrough?: number;
  thread?: string;
  threadsOnly?: boolean;
  views?: Record<string, number>;
};
type Connection = AccountEventSource["connection"];
type Card = Exclude<
  Awaited<ReturnType<Connection["prepareDesktopPost"]>>,
  string
>;
type Thread = Parameters<Connection["readFollowedThreadState"]>[0];

export type DesktopNotificationPlatform = {
  titleSource: "siteName" | "address";
  availability: "perDelivery" | "untilFocus";
  authorize(): Promise<boolean>;
  badgesEnabled(): Promise<boolean>;
  setBadgeLabel(label: string | undefined): Promise<void>;
  hasOtherLogin(rid: number): Promise<boolean>;
  currentAccountId(server: string): Promise<string | null>;
  canPlayAudio(): Promise<boolean>;
  post(
    rid: number,
    notice: Card & { delivery: DeliveryMark },
  ): Promise<boolean>;
  clear(server: string, user: string, filter?: ClearFilter): Promise<void>;
  deliveredPosts(rid: number): Promise<(Thread & { postId: string })[]>;
  deliveredRecipients(): Promise<{ server: string; user: string }[]>;
};

export type RegisterNotificationReading = (
  server: string,
  user: string,
  reading: Reading,
) => () => void;

type UpdateCenter = <T>(
  operation: () => Promise<T>,
  prepare?: () => Promise<void>,
) => Promise<T>;

async function bannerTitle(
  platform: DesktopNotificationPlatform,
  account: AccountEventSource,
  title: string,
  siteName: string,
) {
  if (!(await platform.hasOtherLogin(account.connection.rid))) return title;
  const server = new URL(account.serverUrl);
  const origin =
    platform.titleSource === "address" && server.protocol === "http:"
      ? server.origin
      : server.host;
  const address = origin + server.pathname.replace(/\/$/u, "");
  const name = siteName?.trim();
  const label =
    platform.titleSource === "siteName" &&
    name &&
    name.toLowerCase() !== "mattermost"
      ? name
      : address;
  return `${label} · ${title}`;
}

function observeAccount(
  platform: DesktopNotificationPlatform,
  account: AccountEventSource,
  locale: EntryLanguage,
  publish: (value: DesktopUnread) => void,
  reading: Reading,
  authorize: () => Promise<boolean>,
  updateCenter: UpdateCenter,
  audio: ReturnType<typeof desktopNotificationAudio>,
) {
  const owner = new AbortController();
  const signal = AbortSignal.any([owner.signal, account.connection.lifetime]);
  const deliveryRun = crypto.randomUUID();
  let deliverySequence = 0;
  const seen = new Set<string>();
  let pending = empty();
  let collapsed = true;
  let policyRevision = 0;
  let unconfirmedViews: Map<string, number> | undefined = new Map();
  type LivePost = { bulkReads: number; cleared: ClearFilter[] };
  const evaluating = new Set<LivePost>();
  let lastPost = -Infinity;
  let burst = 0;
  let active = false;
  function cleared(card: Card, filters: ClearFilter[]) {
    return filters.some(
      (f) =>
        (!f.views ||
          (!card.force &&
            card.clearOnReadAt <= (f.views[card.channelId] ?? -1))) &&
        (!f.post || f.post === card.postId) &&
        (!f.root || f.root === card.rootId) &&
        (!f.channel || f.channel === card.channelId) &&
        (f.thread === undefined || f.thread === (card.rootId ?? "")) &&
        (!f.threadsOnly || Boolean(card.rootId)) &&
        (f.visitedThrough === undefined ||
          (!card.force && card.createAt <= f.visitedThrough)) &&
        (f.through === undefined ||
          (!card.force && card.clearOnReadAt <= f.through)),
    );
  }
  async function threadReadTime(address: Thread) {
    try {
      return (await account.connection.readFollowedThreadState(address, signal))
        .lastViewedAt;
    } catch (error) {
      if (await missingThreadMembership(error)) return 0;
      throw error;
    }
  }
  async function readAfterBulk(card: Card, batch: LivePost, checked: number) {
    if (!collapsed || !card.rootId || card.force) return false;
    while (checked !== batch.bulkReads) {
      checked = batch.bulkReads;
      const through = await threadReadTime({
        rootId: card.rootId,
        teamId: card.deliveryTeamId,
        channelId: card.channelId,
      });
      signal.throwIfAborted();
      if (collapsed && through >= card.clearOnReadAt) return true;
    }
    return false;
  }
  function confirmThreadReads() {
    for (const post of evaluating) post.bulkReads++;
    pending.reconcileCards = true;
  }
  async function reconcileCards(
    checkPosts: boolean,
    views: ClearFilter["views"],
  ) {
    const revision = policyRevision;
    const delivered = await platform.deliveredPosts(account.connection.rid);
    const checkedThreads = new Set<string>();
    const accessible = new Map<string, boolean>();
    let problem: { error: unknown } | undefined;
    for (const address of delivered) {
      signal.throwIfAborted();
      let scope: ClearFilter = { post: address.postId };
      try {
        if (checkPosts) {
          if (views && views[address.channelId] === undefined) {
            let joined = accessible.get(address.channelId);
            if (joined === undefined) {
              const [identity, destination] = await Promise.all([
                account.connection
                  .readChannelIdentity(address.channelId, signal)
                  .catch(rethrowWithoutBody),
                account.connection
                  .readPostDestination(address.postId, signal)
                  .catch(rethrowWithoutBody),
              ]);
              signal.throwIfAborted();
              if (destination.channel.id !== address.channelId) {
                dismiss(scope);
                continue;
              }
              joined = identity.deleteAt === 0 && destination.channel.joined;
              accessible.set(address.channelId, joined);
            }
            if (!joined) {
              dismiss(scope);
              continue;
            }
          }
          const anchor = await account.connection.readPostAnchor(
            address.postId,
            signal,
          );
          signal.throwIfAborted();
          if (!anchor.post || anchor.channelId !== address.channelId) {
            dismiss(scope);
            continue;
          }
        }
        if (!collapsed || !address.rootId || checkedThreads.has(address.rootId))
          continue;
        checkedThreads.add(address.rootId);
        scope = { channel: address.channelId, thread: address.rootId };
        const through = await threadReadTime(address);
        signal.throwIfAborted();
        if (revision === policyRevision && collapsed && through > 0)
          dismiss({ ...scope, through });
      } catch (error) {
        if (error instanceof ResponseError) void releaseErrorBody(error);
        signal.throwIfAborted();
        if (
          error instanceof ResponseError &&
          [403, 404].includes(error.response.status)
        ) {
          dismiss(scope);
        } else problem = { error };
      }
    }
    if (problem) throw problem.error;
  }
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = 1000;
  signal.addEventListener("abort", () => clearTimeout(retry), { once: true });
  function retrySnapshot() {
    if (signal.aborted || retry !== undefined) return;
    retry = setTimeout(() => {
      retry = undefined;
      pending.full = true;
      schedule();
    }, delay);
    delay = Math.min(delay * 2, 60_000);
  }
  type Receipt = { status: "success" | "not_sent" | "error"; reason?: string };
  async function report(change: Created, outcome: Receipt) {
    if (!change.notification.shouldAck || signal.aborted) return;
    try {
      const sent = await invoke<boolean>("report_post_notification", {
        rid: account.connection.rid,
        postId: change.postId,
        ...outcome,
      });
      if (!sent && !signal.aborted)
        console.warn("Could not send the notification receipt");
    } catch {
      if (!signal.aborted)
        console.warn("Could not send the notification receipt");
    }
  }
  async function deliver(
    change: Created,
    reason: DesktopDeliveryReason,
  ): Promise<Receipt> {
    const post: LivePost = { bulkReads: 0, cleared: [] };
    evaluating.add(post);
    let acceptedByCenter = false;
    try {
      if (!(await authorize()) || signal.aborted)
        return {
          status: "not_sent",
          reason: "notifications_permission_denied",
        };
      const content = await account.connection.prepareDesktopPost(
        change,
        locale,
        reason,
        signal,
      );
      signal.throwIfAborted();
      if (typeof content === "string")
        return {
          status: content === "no_member" ? "error" : "not_sent",
          reason: content,
        };
      let checked = 0;
      let playInApp = false;
      let delivered: Receipt | "verify-read";
      do {
        if (needsReadMode(content)) {
          const revision = policyRevision;
          const mode = await account.connection.readDesktopThreadMode(signal);
          signal.throwIfAborted();
          if (revision === policyRevision) confirmMode(mode);
        }
        if (checked !== post.bulkReads) {
          const previous = checked;
          checked = post.bulkReads;
          if (await readAfterBulk(content, post, previous))
            return { status: "not_sent", reason: "already_read" };
        }
        signal.throwIfAborted();
        let title: string;
        let waitForSound: Promise<void> | undefined;
        delivered = await updateCenter<Receipt | "verify-read">(
          async () => {
            if (signal.aborted || cleared(content, post.cleared))
              return { status: "not_sent", reason: "withdrawn" };
            // Release the native write queue before consulting the server.
            if (needsReadMode(content)) return "verify-read" as const;
            if (
              collapsed &&
              content.rootId &&
              !content.force &&
              checked !== post.bulkReads
            )
              return "verify-read" as const;
            if (!content.force && reading(content))
              return {
                status: "not_sent",
                reason:
                  collapsed && content.rootId
                    ? "thread_is_open"
                    : "channel_is_open",
              };
            const accepted = await audio.submit(
              playInApp ? undefined : content.sound,
              (sound) =>
                platform.post(account.connection.rid, {
                  ...content,
                  delivery: { run: deliveryRun, sequence: ++deliverySequence },
                  title,
                  sound,
                }),
            );
            if (typeof accepted !== "boolean") {
              waitForSound = accepted.waitForSound;
              return "verify-read" as const;
            }
            acceptedByCenter = accepted;
            if (accepted && signal.aborted) {
              await platform.clear(account.serverUrl, account.userId, {
                post: change.postId,
              });
            }
            return accepted
              ? { status: "success" }
              : { status: "error", reason: "notification_api" };
          },
          async () => {
            signal.throwIfAborted();
            title = await bannerTitle(
              platform,
              account,
              content.title,
              content.siteName,
            );
            if (content.sound) playInApp = await platform.canPlayAudio();
          },
        );
        // Release this recipient's queue before waiting for a competing system sound.
        if (waitForSound) await waitForSound;
      } while (delivered === "verify-read");
      // Check server reads outside the recipient's native write queue.
      while (delivered.status === "success" && !signal.aborted) {
        const revision = post.bulkReads;
        if (
          checked !== revision &&
          (await readAfterBulk(content, post, checked))
        ) {
          dismiss({ post: change.postId, through: content.clearOnReadAt });
          break;
        }
        checked = revision;
        const allowed = playInApp && (await platform.canPlayAudio());
        if (checked !== post.bulkReads) continue;
        if (
          allowed &&
          !signal.aborted &&
          !cleared(content, post.cleared) &&
          (content.force || !reading(content))
        ) {
          const pendingSound = audio.play(content.sound);
          if (pendingSound) {
            await pendingSound;
            continue;
          }
        }
        break;
      }
      return delivered;
    } catch (error) {
      if (error instanceof ResponseError) void releaseErrorBody(error);
      if (acceptedByCenter) {
        if (!signal.aborted)
          console.warn("Could not reconcile a delivered desktop notification");
        return { status: "success" };
      }
      if (!signal.aborted)
        console.warn("Could not deliver a Mattermost post notification");
      return { status: "error", reason: "notification_api" };
    } finally {
      evaluating.delete(post);
    }
  }
  async function flush() {
    active = true;
    try {
      while (
        !signal.aborted &&
        navigator.onLine !== false &&
        (pending.full ||
          pending.channels.size ||
          pending.threads ||
          pending.peers)
      ) {
        const batch = pending;
        pending = empty();
        try {
          const revision = policyRevision;
          const value = await account.connection.readDesktopUnread(
            batch.full
              ? null
              : {
                  channels: [...batch.channels],
                  threads: batch.threads,
                  ...(batch.peers && { peers: true }),
                },
            signal,
          );
          signal.throwIfAborted();
          if (revision !== policyRevision) continue;
          confirmMode(value.collapsed);
          publish(value);
          if (value.views)
            dismiss({ views: value.views, ...channelReadScope() });
          if (batch.full || batch.reconcileCards) {
            try {
              await reconcileCards(batch.full, value.views);
              if (batch.full) {
                clearTimeout(retry);
                retry = undefined;
                delay = 1000;
              }
            } catch {
              if (!signal.aborted) {
                retrySnapshot();
                console.warn(
                  "Could not reconcile delivered desktop notifications",
                );
              }
            }
          }
        } catch (error) {
          const issue = directoryProblem(error);
          if (!signal.aborted && typeof issue === "string") {
            publish({ mentions: 0, unread: false });
            dismiss({});
          } else retrySnapshot();
          if (!signal.aborted)
            console.warn("Could not synchronize the desktop unread count");
        }
      }
    } finally {
      active = false;
    }
  }
  function schedule() {
    if (!active) void flush();
  }
  function confirmMode(mode: boolean) {
    collapsed = mode;
    if (unconfirmedViews?.size)
      dismiss({
        views: Object.fromEntries(unconfirmedViews),
        ...channelReadScope(),
      });
    unconfirmedViews = undefined;
  }
  function needsReadMode(card: Card) {
    const cutoff = unconfirmedViews?.get(card.channelId);
    return (
      cutoff !== undefined &&
      card.rootId &&
      !card.force &&
      card.clearOnReadAt <= cutoff
    );
  }
  function channelReadScope(): ClearFilter {
    return collapsed ? { thread: "" } : {};
  }
  function channelViewed(id: string, time: number, local = false) {
    // A snapshot already in flight can contain an older cutoff.
    if (unconfirmedViews)
      unconfirmedViews.set(id, Math.max(time, unconfirmedViews.get(id) ?? 0));
    dismiss({
      channel: id,
      ...(local ? { visitedThrough: time } : { through: time }),
      ...channelReadScope(),
    });
  }
  function invalidatePolicy() {
    policyRevision++;
    unconfirmedViews ??= new Map();
    collapsed = true;
    pending.full = true;
    schedule();
  }
  function dismiss(filter: ClearFilter) {
    if (signal.aborted) return;
    for (const post of evaluating) post.cleared.push(filter);
    // Capture the first attempt's position in this observer's ordered writes.
    // A replacement may reuse both the post ID and the system notification ID.
    let boundary: DeliveryMark | undefined;
    const clear = () => {
      signal.throwIfAborted();
      const scope = boundary
        ? { ...filter, deliveredThrough: boundary }
        : filter;
      boundary ??= { run: deliveryRun, sequence: deliverySequence };
      return platform.clear(account.serverUrl, account.userId, scope);
    };
    void retryCenter(signal, () => updateCenter(clear)).catch(() => {
      if (!signal.aborted)
        console.warn("Could not clear desktop notifications");
    });
  }
  // Ordinary posts are unique by post ID. Reminders are unique by the server's event position.
  function remember(id: string) {
    if (seen.has(id)) return false;
    seen.add(id);
    if (seen.size > 256) {
      const first = seen.values().next();
      if (!first.done) seen.delete(first.value);
    }
    return true;
  }
  function notice(notice: ChannelEventNotice) {
    if (signal.aborted) return;
    switch (notice.kind) {
      case "persistentNotification":
        if (remember(notice.eventId)) void deliver(notice.change, "reminder");
        return;
      case "posts":
        for (const change of notice.changes) {
          pending.channels.add(change.channelId);
          pending.threads ||=
            change.rootId !== null || change.kind === "deleted";
          if (change.kind === "created") {
            const now = performance.now();
            if (now - lastPost >= 100) burst = 0;
            lastPost = now;
            burst++;
            if (remember(change.postId)) {
              if (burst <= 5)
                void deliver(change, "post").then((outcome) =>
                  report(change, outcome),
                );
              else
                void report(change, {
                  status: "not_sent",
                  reason: "too_many_posts",
                });
            }
          }
          if (change.kind === "deleted") {
            dismiss({ post: change.postId });
            if (!change.rootId)
              dismiss({ channel: change.channelId, root: change.postId });
          }
        }
        break;
      case "ownReadChange":
        if (notice.scope === "channelViews")
          for (const id of Object.keys(notice.channelTimes)) {
            pending.channels.add(id);
            channelViewed(id, notice.channelTimes[id]);
          }
        else if (notice.scope === "channelUnread") {
          pending.channels.add(notice.channelId);
          // Legacy clients can mark a reply unread through the channel endpoint.
          pending.threads ||= collapsed;
        } else if (collapsed) {
          pending.threads = true;
          if (notice.scope === "thread")
            dismiss({
              channel: notice.channelId,
              thread: notice.threadId,
              through: notice.timestamp,
            });
          else if (notice.scope === "channelThreads")
            dismiss({
              channel: notice.channelId,
              threadsOnly: true,
              through: notice.timestamp,
            });
          else confirmThreadReads();
        }
        break;
      case "followedThreadsChanged":
        pending.threads = true;
        pending.reconcileCards ||= notice.change === "following";
        break;
      case "channelStateChanged":
        if (notice.archived) {
          dismiss({ channel: notice.channelId });
          // A read started before archival can fill Mattermost's channel-by-ID
          // cache with the old state. The signed team snapshot reads membership.
          pending.full = true;
        } else pending.channels.add(notice.channelId);
        break;
      case "ownChannelMembership":
        if (notice.change === "left") dismiss({ channel: notice.channelId });
        pending.full = true;
        break;
      case "threadModeChanged":
        invalidatePolicy();
        return;
      case "reconcile":
        pending.full = true;
        break;
      default:
        return;
    }
    schedule();
  }
  // Keep the requested snapshot pending across a known offline start.
  window.addEventListener("online", schedule);
  signal.addEventListener(
    "abort",
    () => window.removeEventListener("online", schedule),
    { once: true },
  );
  const detach = account.connection.subscribeDesktopReads(
    (channels, threads, viewed) => {
      for (const id of channels) pending.channels.add(id);
      pending.threads ||= threads;
      if (collapsed && threads) confirmThreadReads();
      if (viewed)
        for (const [id, time] of Object.entries(viewed))
          channelViewed(id, time, true);
      schedule();
    },
  );
  return {
    notice,
    invalidatePolicy,
    refreshPeers() {
      pending.peers = true;
      schedule();
    },
    close: () => {
      owner.abort();
      detach();
    },
  };
}

async function retryCenter<T>(
  signal: AbortSignal,
  operation: () => Promise<T>,
): Promise<T> {
  let delay = 1000;
  for (;;) {
    signal.throwIfAborted();
    try {
      return await operation();
    } catch {
      signal.throwIfAborted();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(finish, delay);
        function finish() {
          clearTimeout(timer);
          signal.removeEventListener("abort", finish);
          resolve();
        }
        signal.addEventListener("abort", finish, { once: true });
      });
      delay = Math.min(delay * 2, 60_000);
    }
  }
}

export function desktopNotifications(
  locale: EntryLanguage,
  platform: DesktopNotificationPlatform,
) {
  const audio = desktopNotificationAudio(platform.canPlayAudio);
  const accounts = new Map<string, ReturnType<typeof observeAccount>>();
  // Keep old-login removals ahead of subsequent additions for the same recipient.
  const centerWrites = new Map<string, Promise<void>>();
  let lifetime = new AbortController().signal;
  async function writeCenter<T>(
    server: string,
    user: string,
    operation: () => Promise<T>,
    prepare?: () => Promise<void>,
  ) {
    const key = JSON.stringify([server, user]);
    // Prepare against current saved identities without reserving the queue.
    // If a removal or another post takes the slot, prepare again after it finishes.
    if (prepare) {
      for (;;) {
        const previous = centerWrites.get(key);
        if (previous) await previous;
        else {
          await prepare();
          if (!centerWrites.has(key)) break;
        }
      }
    }
    const result = (centerWrites.get(key) ?? Promise.resolve()).then(operation);
    const settled = result.then(release, release);
    centerWrites.set(key, settled);
    function release() {
      if (centerWrites.get(key) === settled) centerWrites.delete(key);
    }
    return result;
  }
  const unread = new Map<string, DesktopUnread>();
  let status:
    | ((values: ReadonlyMap<string, DesktopUnread>) => void)
    | undefined;
  let focused: { server: string; user: string; reading: Reading } | undefined;
  let permission: Promise<boolean> | undefined;
  let badge: Promise<void> = Promise.resolve();
  // undefined is a successful clear. null means the last write failed.
  let label: string | undefined | null;
  let badgesAllowed = false;
  function checkPermission() {
    return platform
      .authorize()
      .then(async (allowed) => {
        badgesAllowed = await platform.badgesEnabled();
        update();
        return allowed;
      })
      .catch(() => false);
  }
  function authorize() {
    if (platform.availability === "perDelivery") return checkPermission();
    permission ??= checkPermission();
    return permission;
  }
  function update() {
    const next = badgesAllowed ? dockLabel(unread.values()) : undefined;
    if (label === next) return;
    label = next;
    const write = badge
      .then(async () => {
        if (badge === write) await platform.setBadgeLabel(next);
      })
      .catch(() => {
        if (badge === write) label = null;
        console.warn("Could not update the desktop badge");
      });
    badge = write;
  }
  const listener: AccountEventListener = {
    opened(account) {
      void authorize();
      const session = observeAccount(
        platform,
        account,
        locale,
        (value) => {
          const previous = unread.get(account.serverUrl);
          if (
            previous?.mentions !== value.mentions ||
            previous.unread !== value.unread
          ) {
            unread.set(account.serverUrl, value);
            status?.(new Map(unread));
          }
          // A previous Dock write may have failed even if the snapshot is identical.
          update();
        },
        (address) =>
          focused?.server === account.serverUrl &&
          focused.user === account.userId &&
          focused.reading(address),
        authorize,
        (operation, prepare) =>
          writeCenter(account.serverUrl, account.userId, operation, prepare),
        audio,
      );
      accounts.set(account.serverUrl, session);
      session.notice({ kind: "reconcile" });
    },
    notice(account, event) {
      accounts.get(account.serverUrl)?.notice(event);
    },
    audience(account, change) {
      const session = accounts.get(account.serverUrl);
      if (change.kind === "activeMembersChanged") session?.refreshPeers();
      if (change.kind === "policyChanged") session?.invalidatePolicy();
      if (change.kind === "teamDeparture" && change.own)
        session?.notice({ kind: "reconcile" });
    },
    closed(server, user, removed) {
      accounts.get(server)?.close();
      accounts.delete(server);
      if (unread.delete(server)) status?.(new Map(unread));
      update();
      if (removed) {
        const signal = lifetime;
        // Hold only this recipient's slot until its old cards have been withdrawn.
        void writeCenter(server, user, () =>
          retryCenter(signal, () => platform.clear(server, user)),
        ).catch(() => {
          if (!signal.aborted)
            console.warn(
              "Could not remove the signed-out account notifications",
            );
        });
      }
    },
  };
  return {
    listener,
    observeUnread(
      changed: (values: ReadonlyMap<string, DesktopUnread>) => void,
    ) {
      status = changed;
      changed(new Map(unread));
      return () => {
        if (status === changed) status = undefined;
      };
    },
    async reconcileRecipients(signal: AbortSignal) {
      lifetime = signal;
      const owners = await retryCenter(signal, () =>
        platform.deliveredRecipients(),
      );
      await Promise.all(
        owners.map(({ server, user }) =>
          retryCenter(signal, () =>
            writeCenter(server, user, async () => {
              signal.throwIfAborted();
              const current = await platform.currentAccountId(server);
              signal.throwIfAborted();
              if (current !== user) await platform.clear(server, user);
            }),
          ),
        ),
      );
    },
    windowFocused() {
      permission = undefined;
      if (accounts.size) void authorize();
      for (const session of accounts.values())
        session.notice({ kind: "reconcile" });
    },
    registerReading(server: string, user: string, reading: Reading) {
      const current = { server, user, reading };
      focused = current;
      return () => {
        if (focused === current) focused = undefined;
      };
    },
  };
}
