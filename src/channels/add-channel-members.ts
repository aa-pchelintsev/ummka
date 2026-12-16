import type { EntryLanguage } from "../entry/language.ts";
import { channelMemberManagementCopy } from "./channel-member-management-copy.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Account = Pick<
  WorkspaceConnection,
  "changeChannelMember" | "readChannelMemberState"
>;
type Outcome =
  | Awaited<ReturnType<Account["changeChannelMember"]>>
  | { kind: "absent" | "withdrawn" };

// The first warning owns the write (and its thread root). A concurrent
// warning shares the result, even if the original row has been unmounted.
const invitations = new WeakMap<
  Account,
  Map<string, Promise<Outcome> | "check">
>();

// A lost response must be reconciled with a read before another write.
export async function addChannelMembers({
  account,
  channelId,
  postRootId,
  checkInvitation,
  onMember,
  targets,
  checking,
  language,
  available,
  sessionIssue,
  signal,
}: {
  account: Account;
  channelId: string;
  postRootId?: string;
  checkInvitation?: (signal: AbortSignal) => Promise<boolean>;
  onMember?: () => void;
  targets: string[];
  checking: ReadonlySet<string>;
  language: EntryLanguage;
  available: (id: string) => boolean;
  sessionIssue: (issue: "session" | "unauthorized") => void;
  signal: AbortSignal;
}) {
  const t = channelMemberManagementCopy[language];
  const held = checking.size > 0;
  const confirmed = new Set<string>();
  const unresolved = new Set(checking);
  let stopped = "";
  const pending =
    invitations.get(account) ?? new Map<string, Promise<Outcome> | "check">();
  invitations.set(account, pending);

  async function apply(userId: string, readOnly: boolean): Promise<Outcome> {
    const address = { channelId, userId };
    if (readOnly || checkInvitation) {
      try {
        const state = await account.readChannelMemberState(address, signal);
        if (state.kind === "member") return { kind: "applied" };
        if (readOnly) return { kind: "absent" };
        if (
          signal.aborted ||
          !available(userId) ||
          !(await checkInvitation?.(signal))
        )
          return { kind: "withdrawn" };
      } catch (error) {
        // Only a failed preflight can be handed off. Never retry a write
        // or drop an outstanding readback when its owner leaves the view.
        const failure = workspaceFailure(error, "network");
        if (
          !readOnly &&
          !available(userId) &&
          !signal.aborted &&
          failure !== "session" &&
          failure !== "unauthorized"
        )
          return { kind: "withdrawn" };
        throw error;
      }
    }
    if (signal.aborted || !available(userId)) return { kind: "withdrawn" };
    return account.changeChannelMember(
      address,
      postRootId ? { kind: "add", postRootId } : { kind: "add" },
      signal,
    );
  }

  async function invite(userId: string) {
    const key = `${channelId}/${userId}`;
    let previous = pending.get(key);
    while (previous && previous !== "check") {
      const outcome = await previous;
      // Withdrawal is local to the row that left before dispatch. Another
      // visible row can still verify consent and send with its own root.
      if (outcome.kind !== "withdrawn" || signal.aborted || !available(userId))
        return outcome;
      previous = pending.get(key);
    }
    const readOnly = held || previous === "check";
    const request = apply(userId, readOnly);
    pending.set(key, request);
    let result: Outcome | undefined;
    try {
      result = await request;
      return result;
    } finally {
      if (
        result?.kind === "unconfirmed" ||
        (result === undefined && (readOnly || signal.aborted))
      )
        pending.set(key, "check");
      else pending.delete(key);
    }
  }

  try {
    for (const userId of held ? checking : targets) {
      if (signal.aborted || !available(userId)) break;
      const result = await invite(userId);
      if (signal.aborted || result.kind === "withdrawn") break;
      unresolved.delete(userId);
      if (result.kind === "absent") {
        stopped = t.notApplied;
        continue;
      }
      if (result.kind === "applied") {
        confirmed.add(userId);
        onMember?.();
      } else if (result.kind === "unconfirmed") {
        unresolved.add(userId);
        stopped = t.unconfirmed;
        break;
      } else if (result.kind === "unauthorized") {
        sessionIssue("unauthorized");
        stopped = t.permission;
        break;
      } else if (result.kind === "refused" && result.refusal.status === 403) {
        stopped = t.permission;
        break;
      } else stopped = t.failed;
    }
  } catch (error) {
    if (signal.aborted) return;
    const failure = workspaceFailure(error, "network");
    if (failure === "unauthorized" || failure === "session")
      sessionIssue(failure);
    stopped = held ? t.unconfirmed : t.failed;
  }
  if (!signal.aborted) return { confirmed, unresolved, stopped };
}
