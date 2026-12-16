import type { EntryLanguage } from "../entry/language.ts";
import { channelMemberManagementCopy } from "./channel-member-management-copy.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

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
  account: Pick<
    WorkspaceConnection,
    "changeChannelMember" | "readChannelMemberState"
  >;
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
  try {
    for (const userId of held ? checking : targets) {
      if (signal.aborted || !available(userId)) break;
      const address = { channelId, userId };
      if (held || checkInvitation) {
        const state = await account.readChannelMemberState(address, signal);
        if (state.kind === "member") {
          confirmed.add(userId);
          onMember?.();
          unresolved.delete(userId);
          continue;
        }
        if (held) {
          stopped = t.notApplied;
          unresolved.delete(userId);
          continue;
        }
        if (signal.aborted || !available(userId)) break;
        if (checkInvitation && !(await checkInvitation(signal))) break;
        if (signal.aborted || !available(userId)) break;
      }
      const result = await account.changeChannelMember(
        address,
        postRootId ? { kind: "add", postRootId } : { kind: "add" },
        signal,
      );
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
