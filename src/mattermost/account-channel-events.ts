import { hash } from "@stablelib/sha256";
import { Channel, invoke } from "@tauri-apps/api/core";
import { isMobile } from "../build-platform.ts";
import { withAbortSignals } from "../device/abort-signal.ts";
import type { ChannelPostChange, postActivity } from "./channel-post-event.ts";
import type { PostReactionAddress } from "./live-post-reactions.ts";
import {
  type PersonalSender,
  takePersonalActions,
} from "./personal-card-actions.ts";

// The server sorts usernames independently from IDs. Match through a profile.
export type OutsideMentions = {
  userIds: string[];
  usernames: string[];
  restrictedUsernames: string[];
};

export type IncomingVisitPost = {
  own: boolean;
  type: string;
  fromWebhook: boolean;
  addedSelf: boolean;
};

export type {
  ChannelPostChange,
  PostNotificationMetadata,
} from "./channel-post-event.ts";

export type ChannelHistoryNotice =
  | { kind: "posts"; changes: ChannelPostChange[]; activityDelivered?: true }
  | {
      kind: "reconcile";
      joinedTeams?: string[];
      replayedMembership?: true;
      recoverUnreadChannel?: string;
    };

export type ChannelReactionNotice = {
  kind: "reactions";
  addresses: PostReactionAddress[];
};

export type MembershipAudienceChange =
  | {
      kind: "membership";
      channelId: string;
      own?: "joined" | "left";
      departedUserId?: string;
      replayedMembership?: true;
    }
  | {
      kind: "teamDeparture";
      teamId: string;
      own: boolean;
      departedUserId?: string;
      replayedMembership?: true;
    }
  | { kind: "readingPaused" }
  | { kind: "activeMembersChanged" };
type ChannelAudienceChange =
  | MembershipAudienceChange
  | { kind: "policyChanged"; freshQueue?: boolean; policyGeneration: number };

type OwnReadChange =
  | { scope: "channelViews"; channelTimes: Record<string, number> }
  | {
      scope: "channelUnread";
      channelId: string;
      postId: string;
      lastViewedAt: number;
      msgCount: number;
      msgCountRoot: number;
      mentionCount: number;
      mentionCountRoot: number;
      urgentMentionCount: number;
    }
  | {
      scope: "thread";
      teamId: string | null;
      channelId: string;
      threadId: string;
      timestamp: number;
      unreadReplies: number;
      unreadMentions: number;
      previousUnreadReplies: number;
      previousUnreadMentions: number;
    }
  | { scope: "channelThreads"; channelId: string; timestamp: number }
  | { scope: "teamThreads"; teamId: string; timestamp: number | null };

export type ChannelEventNotice =
  | {
      kind: "persistentNotification";
      eventId: string;
      change: Extract<ChannelPostChange, { kind: "created" }>;
    }
  | ({ kind: "ownReadChange" } & OwnReadChange)
  | ({ kind: "channelReadIntent" } & Extract<
      OwnReadChange,
      { scope: "channelViews" | "channelUnread" }
    >)
  | ChannelHistoryNotice
  | ChannelReactionNotice
  | {
      kind: "typing";
      channelId: string;
      userId: string;
      rootId: string | null;
      ageMs: number;
    }
  | {
      kind: "followedThreadsChanged";
      change: "updated";
      address?: { threadId: string; channelId: string };
    }
  | {
      kind: "followedThreadsChanged";
      change: "following";
      threadId: string;
      following: boolean;
    }
  | (ReturnType<typeof postActivity> & {
      post?: Pick<ChannelPostChange, "postId" | "rootId" | "channelId"> & {
        kind: "created" | "deleted";
        visit?: IncomingVisitPost;
      };
    })
  | { kind: "channelStateChanged"; channelId: string; archived: boolean }
  | { kind: "channelPrivacyChanged"; teamId: string; channelId: string }
  | { kind: "threadModeChanged" }
  | { kind: "directoryAccessChanged" }
  | { kind: "directoryExpanded" }
  | { kind: "collapsePreference"; collapsed: boolean }
  | {
      kind: "profileChanged";
      userId: string;
      username?: string;
      lastPictureUpdate?: number;
      updateAt?: number;
      customStatus?: string;
    }
  | {
      kind: "ownChannelMembership";
      change: "joined";
      replayedMembership?: true;
      channelId: string;
      teamId: string | null;
    }
  | {
      kind: "ownChannelMembership";
      change: "left";
      channelId: string;
      replayedMembership?: true;
    }
  | {
      kind: "ownDraftChange";
      change: "upserted" | "deleted";
      channelId: string;
      rootId: string | null;
    }
  | {
      kind: "ownScheduledPostChange";
      change: "upserted" | "deleted";
      scheduledPostId: string;
      channelId: string;
      rootId: string | null;
    }
  | { kind: "personalPost"; change: "deleted"; postId: string }
  | {
      kind: "personalPost";
      change: "created" | "edited";
      postId: string;
      channelId: string;
      rootId: string | null;
      userId: string | null;
      username: string | null;
      at: number;
      message: string;
      attachments: Record<string, unknown>[];
      commands?: ReturnType<typeof takePersonalActions>;
      outsideMentions?: OutsideMentions;
    }
  | {
      kind: "ownPostReminderReceipt";
      receiptId: string;
      channelId: string;
      postId: string;
      teamName: string;
      username?: string;
      targetTime: number;
    };

type Packet =
  | {
      kind: "activity";
      generation: number;
      notice: Extract<
        ChannelEventNotice,
        {
          kind: "postActivity" | "followedThreadsChanged" | "channelReadIntent";
        }
      >;
    }
  | { kind: "reader"; generation: number; active: boolean }
  | {
      kind: "notice";
      membershipId?: string;
      receipt: string;
      generation: number;
      notice:
        | Exclude<
            ChannelEventNotice,
            { kind: "typing" | "postActivity" | "channelReadIntent" }
          >
        | (Extract<ChannelEventNotice, { kind: "typing" }> & {
            decodedOffsetMs: number;
          });
    }
  | { kind: "cancel"; receipt: string }
  | {
      kind: "socket";
      generation: number;
      socket: string | null;
      policyGeneration?: number;
    }
  | {
      kind: "audience";
      membershipId?: string;
      generation: number;
      socket: string | null;
      revision: number;
      change:
        | MembershipAudienceChange
        | { kind: "policyChanged"; freshQueue?: boolean };
      policyGeneration?: number;
    };
type HistoryObserver = { online: (ready: boolean) => void; notice: Apply };
type ActivityMode = "channelVisits" | "workspace";

type Apply = (
  notice: ChannelEventNotice,
  attemptSignal: AbortSignal,
) => Promise<void>;

// Both supported Mattermost versions retain at most 128 sent events for replay.
const RECENT_RECEIPT_LIMIT = 256;

function remember(recent: Set<string>, id: string) {
  recent.add(id);
  if (recent.size > RECENT_RECEIPT_LIMIT) {
    const oldest = recent.values().next().value;
    if (oldest !== undefined) recent.delete(oldest);
  }
}

function personalCommands() {
  const handles = new Map<
    string,
    {
      channelId: string;
      rootId: string | null;
      lastEdit: number;
      retire: () => void;
    }
  >();
  function revoke(channelId?: string, rootId?: string) {
    for (const entry of handles.values())
      if (
        (!channelId || entry.channelId === channelId) &&
        (!rootId || entry.rootId === rootId)
      )
        entry.retire();
  }

  // The reader announces an early invalidation while the ordered receipt
  // may still be behind buffered posts. Apply each phase once per event.
  const seen = new Set<string>();
  const pending = new Map<string, string | undefined>();
  function blocked(channelId: string) {
    for (const channel of pending.values())
      if (!channel || channel === channelId) return true;
    return false;
  }
  function freshQueue() {
    pending.clear();
    seen.clear();
    revoke();
  }
  function departure(
    id: string | undefined,
    phase: "early" | "ordered",
    channelId?: string,
  ) {
    if (id !== undefined) {
      const key = phase + id;
      if (seen.has(key)) return false;
      if (phase === "early") remember(seen, key);
      pending.set(id, channelId);
    }
    revoke(channelId);
    return true;
  }
  function appliedMembership(id: string) {
    pending.delete(id);
    remember(seen, "ordered" + id);
  }
  return {
    handles,
    revoke,
    departure,
    blocked,
    freshQueue,
    appliedMembership,
    replayed: (id: string) => seen.has("ordered" + id),
  };
}

function available() {
  return (
    navigator.onLine !== false &&
    (!isMobile || document.visibilityState !== "hidden")
  );
}

async function observe(
  rid: number,
  apply: Apply,
  signal: AbortSignal,
  recentReceipts: Set<string>,
  {
    handles,
    revoke,
    departure,
    blocked,
    freshQueue,
    appliedMembership,
    replayed,
  }: ReturnType<typeof personalCommands>,
  sender: PersonalSender | undefined,
  onSocket?: (socket: string | null) => void,
  onAudience?: (change: ChannelAudienceChange, revision: number) => void,
  onReader?: (active: boolean) => void,
  postedAck?: boolean,
  liveActivity?: ActivityMode,
  history?: HistoryObserver,
) {
  if (signal.aborted) return;
  let active = available();
  const observer = await invoke<string>("prepare_channel_observer", {
    rid,
    active,
  });
  const owner = { rid, observer };
  let generation = 0;
  let socket: string | null = null;
  let audienceRevision = 0;
  function publishSocket(next: string | null) {
    if (socket === next) return;
    socket = next;
    audienceRevision = 0;
    onSocket?.(next);
  }
  let activityScope = new AbortController();
  let current: { receipt: string; attempt: AbortController } | undefined;
  let closed: Promise<void> | undefined;
  function close() {
    revoke();
    activityScope.abort();
    current?.attempt.abort();
    onReader?.(false);
    publishSocket(null);
    closed ??= invoke<void>("close_channel_observer", owner).catch(
      (error: unknown) => {
        // Retiring the login or destroying its window releases all native resources.
        if (error !== "unknown_connection" && error !== "cancelled")
          throw error;
      },
    );
    return closed;
  }
  let fail!: (error: unknown) => void;
  const failure = new Promise<never>((_, reject) => {
    fail = reject;
  });
  const stop = () => {
    void close().catch(fail);
  };
  let transitions = Promise.resolve();
  function availabilityChanged() {
    const next = available();
    if (active === next || closed) return;
    active = next;
    history?.online(next);
    activityScope.abort();
    activityScope = new AbortController();
    current?.attempt.abort();
    onReader?.(false);
    publishSocket(null);
    const args = { ...owner, active, generation: ++generation };
    transitions = transitions
      .then(() => invoke<void>("set_channel_observer_active", args))
      .catch(fail);
  }

  let applying = Promise.resolve();
  let projecting = Promise.resolve();
  let observerStart = 0;
  function receive(packet: Packet) {
    if (packet.kind === "cancel") {
      if (current?.receipt === packet.receipt) current.attempt.abort();
      return;
    }
    if (closed || !active || signal.aborted || generation !== packet.generation)
      return;
    if (packet.kind === "activity") {
      const delivery = activityScope.signal;
      void apply(packet.notice, delivery).catch((error) => {
        if (!delivery.aborted) fail(error);
      });
      return;
    }
    if (packet.kind === "reader") {
      onReader?.(packet.active);
      return;
    }
    if (packet.kind === "socket") {
      publishSocket(packet.socket);
      try {
        if (packet.socket !== null && packet.policyGeneration !== undefined)
          onAudience?.(
            {
              kind: "policyChanged",
              policyGeneration: packet.policyGeneration,
            },
            audienceRevision,
          );
      } catch (error) {
        fail(error);
      }
      return;
    }
    if (packet.kind === "audience") {
      if (packet.socket !== socket) return;
      if (packet.socket !== null && packet.revision <= audienceRevision) return;
      const expectedRevision =
        packet.socket === null ? 0 : audienceRevision + 1;
      if (packet.revision !== expectedRevision) {
        fail(new Error("Missing channel audience revision"));
        return;
      }
      // Audience invalidation cannot wait for an earlier history receipt.
      try {
        audienceRevision = packet.revision;
        if (packet.change.kind === "membership" && packet.change.own === "left")
          if (!departure(packet.membershipId, "early", packet.change.channelId))
            packet.change.replayedMembership = true;
        if (
          packet.change.kind === "teamDeparture" &&
          packet.change.own &&
          !departure(packet.membershipId, "early")
        )
          packet.change.replayedMembership = true;
        if (packet.change.kind === "policyChanged") {
          if (packet.change.freshQueue) freshQueue();
          if (packet.policyGeneration === undefined)
            throw new Error("Missing workspace policy generation");
          onAudience?.(
            {
              ...packet.change,
              policyGeneration: packet.policyGeneration,
            },
            packet.revision,
          );
        } else onAudience?.(packet.change, packet.revision);
      } catch (error) {
        fail(error);
      }
      return;
    }
    const attempt = new AbortController();
    current = { receipt: packet.receipt, attempt };
    const wire = packet.notice;
    // A resumed queue can replay several same-time edits, even after
    // dismissal. Remember completed deliveries separately from live handles.
    let presented = false;
    let personalRevision: string | undefined;
    if (
      wire.kind === "reconcile" &&
      wire.joinedTeams &&
      !departure(packet.membershipId, "ordered")
    )
      wire.replayedMembership = true;
    if (wire.kind === "ownChannelMembership" && wire.change === "left")
      if (!departure(packet.membershipId, "ordered", wire.channelId))
        wire.replayedMembership = true;
    if (
      wire.kind === "ownChannelMembership" &&
      wire.change === "joined" &&
      packet.membershipId &&
      replayed(packet.membershipId)
    )
      wire.replayedMembership = true;
    if (wire.kind === "personalPost") {
      const { postId } = wire;
      const previous = handles.get(postId);
      if (wire.change === "deleted") previous?.retire();
      else {
        const { channelId, rootId, at } = wire;
        personalRevision = hash(
          new TextEncoder().encode(JSON.stringify(wire)),
        ).join(".");
        const revision = personalRevision;
        const replace =
          !blocked(channelId) &&
          !recentReceipts.has(revision) &&
          (!previous ||
            (wire.change === "edited" &&
              previous.channelId === channelId &&
              previous.rootId === rootId &&
              at >= previous.lastEdit));
        if (replace) previous?.retire();
        const commands = takePersonalActions(
          postId,
          wire.attachments,
          replace ? sender : undefined,
          () => handles.delete(postId),
          {
            signal: attempt.signal,
            accept: () => {
              if (presented) remember(recentReceipts, revision);
            },
          },
        );
        if (commands) {
          wire.commands = commands;
          handles.set(postId, {
            channelId,
            rootId,
            lastEdit: wire.change === "edited" ? at : 0,
            retire: commands.retire,
          });
        }
      }
    }
    // The WebView can suspend channel callbacks after Rust sends the packet.
    const notice: ChannelEventNotice =
      wire.kind === "typing"
        ? {
            kind: wire.kind,
            channelId: wire.channelId,
            userId: wire.userId,
            rootId: wire.rootId,
            ageMs: Math.max(
              wire.ageMs,
              Math.trunc(
                performance.now() - observerStart - wire.decodedOffsetMs,
              ),
            ),
          }
        : wire;
    const receivedAt = notice.kind === "typing" ? performance.now() : 0;
    // Resumption can arrive while the cancelled handler is releasing an HTTP request.
    applying = applying.then(async () => {
      try {
        if (signal.aborted || attempt.signal.aborted) return;
        await withAbortSignals([signal, attempt.signal], async (delivery) => {
          await history?.notice(notice, delivery);
          if (delivery.aborted) return;
          const receiptId =
            notice.kind === "ownPostReminderReceipt"
              ? notice.receiptId
              : personalRevision;
          if (
            history &&
            liveActivity === "workspace" &&
            notice.kind === "posts"
          ) {
            // The journal now owns recovery. Preserve projection order without
            // holding the native cursor on a foreground REST read.
            const active = activityScope.signal;
            projecting = projecting
              .then(async () => {
                if (!active.aborted)
                  await apply({ ...notice, activityDelivered: true }, active);
              })
              .catch((error) => {
                if (!active.aborted) fail(error);
              });
          } else if (
            !(
              liveActivity === "workspace" &&
              notice.kind === "followedThreadsChanged"
            ) &&
            (receiptId === undefined || !recentReceipts.has(receiptId))
          ) {
            presented = true;
            await apply(
              notice.kind === "typing"
                ? {
                    ...notice,
                    ageMs:
                      notice.ageMs + Math.trunc(performance.now() - receivedAt),
                  }
                : liveActivity === "workspace" && notice.kind === "posts"
                  ? { ...notice, activityDelivered: true }
                  : notice,
              delivery,
            );
            // Revocation starts on receipt. Clear the gate only once the
            // ordered invalidation actually reached the application.
            if (packet.membershipId && !delivery.aborted)
              appliedMembership(packet.membershipId);
            if (!delivery.aborted && receiptId !== undefined) {
              if (notice.kind === "personalPost" && notice.change !== "deleted")
                notice.commands?.accept();
              remember(recentReceipts, receiptId);
            }
          }
          if (!delivery.aborted) {
            await invoke<boolean>("acknowledge_channel_notice", {
              ...owner,
              receipt: packet.receipt,
            });
          }
        });
      } catch (error) {
        if (!signal.aborted && !attempt.signal.aborted) fail(error);
      } finally {
        if (current?.receipt === packet.receipt) current = undefined;
      }
    });
  }

  try {
    if (signal.aborted) return;
    signal.addEventListener("abort", stop, { once: true });
    if (isMobile)
      document.addEventListener("visibilitychange", availabilityChanged);
    window.addEventListener("offline", availabilityChanged);
    window.addEventListener("online", availabilityChanged);
    availabilityChanged();
    history?.online(active);
    // The Rust observer starts after this call. Using the sending side of the
    // boundary conservatively includes the initial IPC transit in the age.
    observerStart = performance.now();
    const stream = invoke<void>("run_channel_observer", {
      ...owner,
      ...(postedAck && { postedAck }),
      ...(liveActivity && { liveActivity }),
      events: new Channel(receive),
    });
    await Promise.race([stream, failure]);
  } finally {
    signal.removeEventListener("abort", stop);
    if (isMobile)
      document.removeEventListener("visibilitychange", availabilityChanged);
    window.removeEventListener("offline", availabilityChanged);
    window.removeEventListener("online", availabilityChanged);
    history?.online(false);
    await close();
  }
}

/** One subscription per signed window. A remount waits for its cancelled predecessor to close. */
export function accountChannelEvents(rid: number, sender?: PersonalSender) {
  let activeSocket: string | null = null;
  let appliedAudienceRevision = 0;
  let current: { signal: AbortSignal; done: Promise<void> } | undefined;
  // Keep recent applications across an observer restart for this signed window.
  const recentReceipts = new Set<string>();
  const personal = personalCommands();
  function observeChannelEvents(
    apply: Apply,
    signal: AbortSignal,
    onSocket?: (socket: string | null) => void,
    onAudience?: (change: ChannelAudienceChange) => void,
    onReader?: (active: boolean) => void,
    postedAck?: boolean,
    liveActivity?: ActivityMode,
    history?: HistoryObserver,
  ): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    const previous = current;
    if (previous && !previous.signal.aborted)
      return Promise.reject(
        new Error("This account already observes channel events"),
      );
    const done = (async () => {
      if (previous) {
        // Its failure was delivered to the previous subscriber.
        await previous.done.catch(() => undefined);
      }
      await observe(
        rid,
        apply,
        signal,
        recentReceipts,
        personal,
        sender,
        (socket) => {
          activeSocket = socket;
          appliedAudienceRevision = 0;
          onSocket?.(socket);
        },
        (change, revision) => {
          onAudience?.(change);
          appliedAudienceRevision = revision;
        },
        onReader,
        postedAck,
        liveActivity,
        history,
      );
    })().finally(() => {
      if (current?.done === done) current = undefined;
    });
    current = { signal, done };
    return done;
  }
  function sendTyping(
    channelId: string,
    rootId?: string,
    teamId?: string | null,
  ) {
    if (!activeSocket || !available()) return Promise.resolve(false);
    return invoke<boolean>("send_channel_typing", {
      rid,
      socket: activeSocket,
      revision: appliedAudienceRevision,
      channelId,
      teamId: teamId ?? null,
      rootId: rootId ?? null,
    });
  }
  function hasPersonal(channelId: string) {
    for (const entry of personal.handles.values())
      if (entry.channelId === channelId) return true;
    return false;
  }
  return {
    observeChannelEvents,
    sendTyping,
    revokePersonal: personal.revoke,
    hasPersonal,
  };
}
