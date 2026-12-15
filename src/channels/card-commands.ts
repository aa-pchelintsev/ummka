import type { LocalPost } from "../mattermost/local-history.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Target = Pick<LocalPost, "id" | "channelId" | "updateAt">;
type Outcome = "accepted" | "unconfirmed" | "unavailable";
type Phase =
  | "sending"
  | "checking"
  | "failed"
  | "offline"
  | "accepted"
  | "unavailable"
  | "changed"
  | "unchanged";
type State = {
  phase: Phase;
  action: string;
  target: Target;
  outcome?: Outcome;
};

function pending(state?: State) {
  return (
    state?.phase === "sending" ||
    state?.phase === "checking" ||
    state?.phase === "failed"
  );
}

function retain(state?: State) {
  return (
    pending(state) || state?.phase === "changed" || state?.phase === "unchanged"
  );
}

// One owner per account connection. The thread and channel can show the same
// message at once. Claim it synchronously, before React commits either view.
type Account = Pick<
  WorkspaceConnection,
  "executeCardAction" | "readPermalinkPost" | "lifetime"
>;
type SessionIssue = (issue: "session" | "unauthorized") => void;
const byAccount = new WeakMap<Account, ReturnType<typeof createCardCommands>>();

export function cardCommandsFor(account: Account, sessionIssue: SessionIssue) {
  let owner = byAccount.get(account);
  if (!owner) {
    owner = createCardCommands(account, sessionIssue);
    byAccount.set(account, owner);
  }
  return owner;
}

function createCardCommands(account: Account, sessionIssue: SessionIssue) {
  const states = new Map<string, State>();
  // Only keep the verified timestamp, never the post or its controls. An
  // inactive team can paint a retained older row before reading the new one.
  const verified = new Map<string, number>();
  function blocked({ id, updateAt }: Target) {
    return pending(states.get(id)) || (verified.get(id) ?? 0) > updateAt;
  }
  const listeners = new Map<string, Set<() => void>>();
  function publish(id: string, state?: State) {
    if (state && (listeners.has(id) || retain(state))) states.set(id, state);
    else states.delete(id);
    for (const notify of listeners.get(id) ?? []) notify();
  }
  async function check(target: Target, action: string, outcome: Outcome) {
    const { id, channelId } = target;
    publish(id, { target, action, phase: "checking", outcome });
    try {
      const current = await account.readPermalinkPost(
        channelId,
        id,
        true,
        account.lifetime,
      );
      // A history write notifies each surface before its async projection has
      // necessarily caught up. Older rows must not execute a second command.
      const phase =
        !current || outcome === "unavailable"
          ? "unavailable"
          : outcome === "accepted"
            ? "accepted"
            : current.updateAt === target.updateAt
              ? "unchanged"
              : "changed";
      if (current)
        verified.set(id, Math.max(current.updateAt, verified.get(id) ?? 0));
      publish(id, { target, action, phase });
    } catch (error) {
      const issue = workspaceFailure(error, "network");
      if (account.lifetime.aborted) {
        publish(id);
        return;
      }
      if (issue === "session" || issue === "unauthorized") {
        publish(id);
        sessionIssue(issue);
      } else publish(id, { target, action, phase: "failed", outcome });
    }
  }
  return {
    subscribe(id: string, notify: () => void) {
      const group = listeners.get(id) ?? new Set();
      group.add(notify);
      listeners.set(id, group);
      return () => {
        group.delete(notify);
        if (!group.size) {
          listeners.delete(id);
          // Keep the warning until the user can see it on a return visit.
          if (!retain(states.get(id))) states.delete(id);
        }
      };
    },
    blocked,
    state: (id: string) => states.get(id),
    async send(
      { id, channelId, updateAt }: Target,
      action: string,
      online: boolean,
    ) {
      const target = { id, channelId, updateAt };
      if (account.lifetime.aborted || blocked(target)) return;
      if (!online) {
        publish(id, { target, action, phase: "offline" });
        return;
      }
      publish(id, { target, action, phase: "sending" });
      const result = await account
        .executeCardAction(id, action)
        .catch(() => ({ kind: "unconfirmed" }) as const);
      if (account.lifetime.aborted) {
        publish(id);
        return;
      }
      if (result.kind === "unauthorized") {
        publish(id);
        sessionIssue(result.kind);
        return;
      }
      await check(target, action, result.kind);
    },
    retryRead(id: string) {
      const state = states.get(id);
      if (state?.phase === "failed" && state.outcome)
        return check(state.target, state.action, state.outcome);
    },
  };
}
