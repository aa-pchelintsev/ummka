import { invoke } from "@tauri-apps/api/core";
import type { Configuration } from "../../vendor/mattermost/index.js";
import type { createChannelMembershipChanges } from "./channel-membership-changes.ts";
import { isMattermostId } from "./model-fields.ts";
import { readOwnChannelMembership } from "./own-channel-membership.ts";
import {
  changeOwnMembership,
  type MembershipChange,
} from "./own-membership.ts";

export type AccountMembershipTarget =
  | { kind: "team"; id: string }
  | { kind: "channel"; id: string; teamId: string };

type SourceMembership = (
  channelId: string,
  change: { kind: "left" | "joined" },
) => void;

type DeviceResult = { kind: "applied" } | { kind: "superseded" } | LocalPending;

export type LocalPending = {
  kind: "localPending";
  retryLocal: () => Promise<DeviceResult>;
  release: () => Promise<void>;
};

/** Native storage keeps a confirmed receipt retryable until its owner releases it. */
function membershipReceipt(
  rid: number,
  receipt: number,
  signal: AbortSignal,
  committed?: (applied: boolean) => void,
) {
  const args = { rid, receipt };
  let released: Promise<void> | undefined;
  let attempt: Promise<DeviceResult> | undefined;
  function release() {
    signal.removeEventListener("abort", onAbort);
    released ??= invoke<void>("release_channel_membership_change", args).catch(
      (error: unknown) => {
        // Closing the native account has already emptied its resource table.
        if (error !== "unknown_connection" && error !== "cancelled")
          throw error;
      },
    );
    return released;
  }
  function onAbort() {
    void release().catch(() => {});
  }
  const pending: LocalPending = { kind: "localPending", retryLocal, release };
  async function apply(): Promise<DeviceResult> {
    signal.throwIfAborted();
    if (released) throw "unknown_membership_change";
    try {
      const applied = await invoke<boolean>(
        "apply_channel_membership_change",
        args,
      );
      signal.throwIfAborted();
      committed?.(applied);
      return applied ? { kind: "applied" } : { kind: "superseded" };
    } catch (error) {
      signal.throwIfAborted();
      if (error !== "history_storage_unavailable" || released) throw error;
      signal.addEventListener("abort", onAbort, { once: true });
      return pending;
    }
  }
  function retryLocal(): Promise<DeviceResult> {
    attempt ??= apply()
      .then(async (result) => {
        if (result.kind !== "localPending") await release();
        return result;
      })
      .catch(async (error: unknown) => {
        await release();
        throw error;
      })
      .finally(() => {
        attempt = undefined;
      });
    return attempt;
  }
  return { retryLocal, release };
}

// A receipt is bound to a direction. Reserve that generation before verifying
// the observation again, so a newer membership attempt can supersede this one.
export async function observeChannelMembership(
  config: Configuration,
  rid: number,
  userId: string,
  teamId: string,
  channelId: string,
  expected: "member" | "absent",
  signal: AbortSignal,
  notify?: SourceMembership,
  onDeparture?: (channelId?: string) => void,
) {
  signal.throwIfAborted();
  const receipt = await invoke<number | null>(
    "begin_channel_membership_change",
    {
      rid,
      teamId,
      channelId,
      change: expected === "member" ? "join" : "leave",
    },
  );
  const local =
    receipt === null
      ? undefined
      : membershipReceipt(rid, receipt, signal, (applied) => {
          if (applied)
            notify?.(channelId, {
              kind: expected === "member" ? "joined" : "left",
            });
        });
  try {
    const state = await readOwnChannelMembership(
      config,
      userId,
      teamId,
      channelId,
      signal,
    );
    signal.throwIfAborted();
    if (state !== expected) return state;
    if (!local) {
      notify?.(channelId, { kind: state === "member" ? "joined" : "left" });
      return state;
    }
    const result = await local.retryLocal();
    if (state === "absent" && result.kind === "localPending")
      onDeparture?.(channelId);
    return result.kind === "applied" ? state : result.kind;
  } finally {
    await local?.release();
  }
}

// A prior leave can outlive a closed client. Verify the exact membership under
// the same ordered receipt used by local joins before reopening source history.
export async function checkPermalinkRejoin(
  rid: number,
  permalinkTeam: string,
  channelId: string,
  signal: AbortSignal,
  confirm: () => Promise<boolean>,
) {
  const receipt = await invoke<number | null>(
    "begin_channel_membership_change",
    {
      rid,
      channelId,
      permalinkTeam,
      change: "join",
    },
  );
  if (receipt === null) return true;
  const local = membershipReceipt(rid, receipt, signal);
  try {
    signal.throwIfAborted();
    if (!(await confirm())) return false;
    return (await local.retryLocal()).kind === "applied";
  } finally {
    await local.release();
  }
}

export async function reconcileChannelMembership(
  config: Configuration,
  rid: number,
  userId: string,
  teamId: string,
  channelId: string,
  expected: "member" | "absent",
  signal: AbortSignal,
  notify?: SourceMembership,
  onDeparture?: (channelId?: string) => void,
) {
  const observed = await observeChannelMembership(
    config,
    rid,
    userId,
    teamId,
    channelId,
    expected,
    signal,
    notify,
    onDeparture,
  );
  return observed === expected;
}

export function accountMembership(
  config: Configuration,
  rid: number,
  userId: string,
  whileOpen: <T>(
    operation: (active: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>,
  changes: ReturnType<typeof createChannelMembershipChanges>,
  notify?: SourceMembership,
  onDeparture?: (channelId?: string) => void,
) {
  return (
    target: AccountMembershipTarget,
    change: MembershipChange,
    signal?: AbortSignal,
    beforeWrite?: () => Promise<void>,
  ) =>
    whileOpen(async (active) => {
      active.throwIfAborted();
      if (target.kind === "team") {
        const result = await changeOwnMembership(
          config,
          userId,
          target,
          change,
          active,
        );
        if (!active.aborted && change === "leave" && result.kind === "applied")
          onDeparture?.();
        return result;
      }
      if (
        target.kind !== "channel" ||
        !isMattermostId(target.teamId) ||
        !isMattermostId(target.id) ||
        (change !== "join" && change !== "leave")
      )
        throw new TypeError("Invalid channel membership scope.");
      const channel = { kind: "channel", id: target.id } as const;
      const write = changes.beginWrite(target.teamId, channel.id);
      const appliedJoin = change === "join" ? write.markJoined : undefined;
      let local: ReturnType<typeof membershipReceipt> | undefined;
      let preserve = false;
      try {
        const receipt = await invoke<number | null>(
          "begin_channel_membership_change",
          {
            rid,
            teamId: target.teamId,
            channelId: channel.id,
            change,
          },
        );
        local =
          receipt === null
            ? undefined
            : membershipReceipt(rid, receipt, active, (applied) => {
                appliedJoin?.();
                if (applied)
                  notify?.(channel.id, {
                    kind: change === "join" ? "joined" : "left",
                  });
              });
        if (beforeWrite) await beforeWrite();
        active.throwIfAborted();
        const result = await changeOwnMembership(
          config,
          userId,
          channel,
          change,
          active,
        );
        active.throwIfAborted();
        if (result.kind !== "applied") {
          if (change === "join" && result.kind === "unconfirmed")
            write.requireJoinCheck();
          return result;
        }
        if (!local) {
          appliedJoin?.();
          notify?.(channel.id, { kind: change === "join" ? "joined" : "left" });
          return { kind: "applied", local: "notTracked" } as const;
        }
        const completion = await local.retryLocal();
        preserve = completion.kind === "localPending";
        // A superseded receipt must not undo a newer join. A server-confirmed
        // leave waiting for local retry is already effective for personal replies.
        if (preserve && change === "leave") onDeparture?.(channel.id);
        if (preserve && change === "join") write.requireJoinCheck();
        return completion;
      } finally {
        write.finish();
        if (!preserve) await local?.release();
      }
    }, signal);
}
