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

export function blocked(state?: State) {
  return (
    state?.phase === "sending" ||
    state?.phase === "checking" ||
    state?.phase === "failed"
  );
}

// One owner per account connection. The thread and channel can show the same
// message at once. Claim it synchronously, before React commits either view.
export function createCardCommands(
  account: Pick<
    WorkspaceConnection,
    "executeCardAction" | "readPermalinkPost" | "lifetime"
  >,
  sessionIssue: (issue: "session" | "unauthorized") => void,
) {
  const states = new Map<string, State>();
  const listeners = new Map<string, Set<() => void>>();
  function publish(id: string, state?: State) {
    if (state && (listeners.has(id) || blocked(state))) states.set(id, state);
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
      if (!current || outcome === "unavailable") {
        publish(id, { target, action, phase: "unavailable" });
        return;
      }
      const changed = current.updateAt !== target.updateAt;
      if (outcome === "accepted" && changed) publish(id);
      else
        publish(id, {
          target,
          action,
          phase:
            outcome === "accepted"
              ? "accepted"
              : changed
                ? "changed"
                : "unchanged",
        });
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
          // An unresolved read still guards the next visit to this message.
          if (!blocked(states.get(id))) states.delete(id);
        }
      };
    },
    state: (id: string) => states.get(id),
    async send(
      { id, channelId, updateAt }: Target,
      action: string,
      online: boolean,
    ) {
      const target = { id, channelId, updateAt };
      if (blocked(states.get(id))) return;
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
