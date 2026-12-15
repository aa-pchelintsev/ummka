import { hash } from "@stablelib/sha256";
import { compareCardRevisions } from "../mattermost/integration-cards.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Target = Pick<LocalPost, "id" | "channelId" | "updateAt">;
type Displayed = Target & Pick<LocalPost, "cards" | "cardRevision">;
type Version = Pick<Displayed, "updateAt" | "cardRevision"> & {
  content: string;
};

// Retain no card text in the account's command history. Both views use the
// same serialized public cards from SQLite, including labels and fields.
const fingerprints = new WeakMap<NonNullable<Displayed["cards"]>, string>();
function fingerprint({ cards }: Displayed) {
  if (!cards?.length) return "";
  let result = fingerprints.get(cards);
  if (!result) {
    result = hash(new TextEncoder().encode(JSON.stringify(cards))).join(".");
    fingerprints.set(cards, result);
  }
  return result;
}

function version(post: Displayed): Version {
  return {
    updateAt: post.updateAt,
    cardRevision: post.cardRevision,
    content: fingerprint(post),
  };
}

export function cardChanged(post: Displayed, before: Version) {
  return fingerprint(post) !== before.content;
}

type Outcome = "accepted" | "unconfirmed" | "unavailable";
type Phase =
  | "sending"
  | "checking"
  | "failed"
  | "offline"
  | "accepted"
  | "unavailable"
  | "unconfirmed"
  | "changed"
  | "unchanged";
type State = {
  phase: Phase;
  action: string;
  target: Target;
  outcome?: Outcome;
  before?: Version;
  offlinePress?: boolean;
  unresolved?: ReadonlySet<string>;
  // Preserve the last visible notice while the next request is pending.
  previous?: Pick<State, "phase" | "before" | "action" | "unresolved">;
};

function pending(state?: State) {
  return (
    state?.phase === "sending" ||
    state?.phase === "checking" ||
    state?.phase === "failed"
  );
}

function retain(state?: State) {
  return pending(state) || Boolean(state?.unresolved?.size);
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
  const verified = new Map<string, Version>();
  function blocked(post: Displayed) {
    if (pending(states.get(post.id))) return true;
    const latest = verified.get(post.id);
    if (!latest) return false;
    if (post.updateAt !== latest.updateAt)
      return post.updateAt < latest.updateAt;
    return (
      compareCardRevisions(post.cardRevision, latest.cardRevision) <= 0 &&
      cardChanged(post, latest)
    );
  }
  const listeners = new Map<string, Set<() => void>>();
  function publish(id: string, state?: State) {
    if (state && !state.unresolved)
      state.unresolved = states.get(id)?.unresolved;
    if (state && (listeners.has(id) || retain(state))) states.set(id, state);
    else states.delete(id);
    for (const notify of listeners.get(id) ?? []) notify();
  }
  async function check(
    target: Target,
    action: string,
    outcome: Outcome,
    before: Version,
  ) {
    const { id, channelId } = target;
    const prior = states.get(id);
    const previous = prior?.phase === "failed" ? prior : prior?.previous;
    publish(id, { target, action, phase: "checking", outcome, previous });
    try {
      const current = await account.readPermalinkPost(
        channelId,
        id,
        true,
        account.lifetime,
      );
      // A history write notifies each surface before its async projection has
      // necessarily caught up. Older rows must not execute a second command.
      verified.set(id, current ? version(current) : { ...before, content: "" });
      // Visibility answers whether the card can be read, not whether the
      // command ran. Only a visible card supports a content comparison.
      const phase =
        outcome === "unconfirmed" && current
          ? cardChanged(current, before)
            ? "changed"
            : "unchanged"
          : outcome;
      // The lock belongs to the message, but a receipt settles only its action.
      const unresolved = new Set(prior?.unresolved);
      if (outcome === "unconfirmed") unresolved.add(action);
      else if (outcome === "accepted") unresolved.delete(action);
      publish(id, { target, action, phase, before, unresolved });
    } catch (error) {
      const issue = workspaceFailure(error, "network");
      if (account.lifetime.aborted) {
        publish(id);
        return;
      }
      if (issue === "session" || issue === "unauthorized") {
        publish(id);
        sessionIssue(issue);
      } else publish(id, { target, action, phase: "failed", outcome, before });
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
    async send(post: Displayed, action: string, online: boolean) {
      const { id, channelId, updateAt } = post;
      const target = { id, channelId, updateAt };
      if (account.lifetime.aborted || blocked(post)) return;
      if (!online) {
        // An offline press sends nothing and cannot resolve an earlier receipt.
        const prior = states.get(id);
        publish(
          id,
          prior && retain(prior)
            ? { ...prior, offlinePress: true }
            : { target, action, phase: "offline" },
        );
        return;
      }
      const before = version(post);
      publish(id, {
        target,
        action,
        phase: "sending",
        previous: states.get(id),
      });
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
      await check(target, action, result.kind, before);
    },
    retryRead(id: string) {
      const state = states.get(id);
      if (state?.phase === "failed" && state.outcome && state.before)
        return check(state.target, state.action, state.outcome, state.before);
    },
  };
}
