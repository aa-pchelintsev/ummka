import { hash } from "@stablelib/sha256";
import type { ChannelPostChange } from "../mattermost/channel-post-records.ts";
import { compareCardRevisions } from "../mattermost/integration-cards.ts";
import {
  type LocalPost,
  localHistoryWindowLimit,
} from "../mattermost/local-history.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

export type DirectorySelection = {
  kind: "users" | "channels";
  id: string;
  handle: string;
};
type Selection = number | DirectorySelection;
type Target = Pick<LocalPost, "id" | "channelId" | "updateAt"> &
  Partial<Pick<LocalPost, "createAt" | "rootId">>;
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
type Result = {
  outcome: Outcome;
  integrationError?: boolean;
  gotoLocation?: string;
};
type State = {
  phase: Phase;
  action: string;
  target: Target;
  result?: Result;
  before?: Version;
  selection?: Selection;
  offlinePress?: boolean;
  unresolved?: ReadonlySet<string>;
  // Preserve the last visible notice while the next request is pending.
  previous?: Pick<
    State,
    "phase" | "before" | "action" | "unresolved" | "result"
  >;
};

function pending(state?: State) {
  return (
    state?.phase === "sending" ||
    state?.phase === "checking" ||
    state?.phase === "failed"
  );
}

function withoutSource(state?: State): State | undefined {
  if (!state) return;
  return {
    ...state,
    result: state.phase === "accepted" ? undefined : state.result,
    previous: state.previous?.phase === "accepted" ? undefined : state.previous,
  };
}

function retain(state?: State) {
  return (
    pending(state) ||
    Boolean(state?.unresolved?.size || state?.result?.gotoLocation)
  );
}

// One owner per account connection. The thread and channel can show the same
// message at once. Claim it synchronously, before React commits either view.
type Account = Pick<
  WorkspaceConnection,
  | "executeCardAction"
  | "readPermalinkPost"
  | "readSavedPost"
  | "lifetime"
  | "subscribeToChannelHistory"
>;
type SessionIssue = (issue: "session" | "unauthorized") => void;
type PersonalActions = NonNullable<
  ReturnType<
    typeof import("../mattermost/personal-card-actions.ts").takePersonalActions
  >
>;
type Commands = ReturnType<typeof createCardCommands>;
const byAccount = new WeakMap<
  Account,
  Commands & { personal(actions: PersonalActions): Commands }
>();

export function cardCommandsFor(account: Account, sessionIssue: SessionIssue) {
  let owner = byAccount.get(account);
  if (!owner) {
    // Each event revision has its own command lifetime, even if the labels
    // and timestamps stayed the same. Never key these by a public post ID.
    const pending = new WeakMap<PersonalActions, Commands>();
    owner = {
      ...createCardCommands(account, sessionIssue),
      personal(actions) {
        let local = pending.get(actions);
        if (!local) {
          local = createCardCommands(account, sessionIssue, actions);
          pending.set(actions, local);
        }
        return local;
      },
    };
    byAccount.set(account, owner);
  }
  return owner;
}

function createCardCommands(
  account: Account,
  sessionIssue: SessionIssue,
  personal?: PersonalActions,
) {
  const states = new Map<string, State>();
  type Verified = Version & { selections?: Map<string, Selection> };
  const verified = new Map<string, Verified & { generation: number }>();
  const generation = (id: string) => verified.get(id)?.generation ?? 0;
  // An edit and its restoration may both arrive before React renders.
  // An identical observation advances ordering but leaves an open menu valid.
  function record(id: string, next: Verified) {
    const last = verified.get(id);
    // A late empty confirmation describes the version that was sent.
    // It must not rewind a newer committed observation.
    if (last && order(next, last) < 0) return;
    const changed =
      last &&
      (last.updateAt !== next.updateAt || last.content !== next.content);
    verified.set(id, {
      ...next,
      generation: generation(id) + (changed ? 1 : 0),
    });
  }
  function order(
    post: Pick<Version, "updateAt" | "cardRevision">,
    latest: Version,
  ) {
    return (
      post.updateAt - latest.updateAt ||
      compareCardRevisions(post.cardRevision, latest.cardRevision)
    );
  }
  function selections(post: Displayed) {
    const latest = verified.get(post.id);
    return latest &&
      latest.updateAt === post.updateAt &&
      !cardChanged(post, latest)
      ? latest.selections
      : undefined;
  }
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
    result: Result,
    before: Version,
    selection?: Selection,
    temporary?: Displayed,
  ) {
    const { outcome } = result;
    const { id, channelId } = target;
    const prior = states.get(id);
    const previous = prior?.phase === "failed" ? prior : prior?.previous;
    if (!temporary)
      publish(id, { target, action, phase: "checking", result, previous });
    try {
      const snapshot =
        temporary ??
        (await account.readPermalinkPost(
          channelId,
          id,
          true,
          account.lifetime,
        ));
      if (states.get(id)?.target !== target) return;
      if (account.lifetime.aborted) {
        publish(id);
        return;
      }
      // A withdrawal leaves an empty observation at the withdrawn revision.
      // Only a newer publication can restore it. A snapshot taken before
      // withdrawal may finish after the history notification.
      const last = verified.get(id);
      const stale =
        snapshot &&
        last &&
        (order(snapshot, last) < 0 ||
          (!last.content &&
            snapshot.cards?.length &&
            order(snapshot, last) === 0));
      // Settle against the latest visible revision. A late snapshot can
      // confirm a command but cannot replace a newer card or a withdrawal.
      const current = stale
        ? last?.content
          ? last
          : null
        : snapshot && {
            ...version(snapshot),
            selections: selections(snapshot),
          };
      if (!stale) record(id, current ?? { ...before, content: "" });
      if (
        current?.content &&
        current.selections &&
        selection !== undefined &&
        outcome === "accepted" &&
        current.updateAt === before.updateAt &&
        current.content === before.content
      )
        current.selections.set(action, selection);
      const phase =
        outcome === "unconfirmed" && current && !temporary
          ? current.content !== before.content
            ? "changed"
            : "unchanged"
          : outcome;
      // The lock belongs to the message, but a receipt settles only its action.
      const unresolved = new Set(prior?.unresolved);
      if (outcome === "unconfirmed") unresolved.add(action);
      else if (outcome === "accepted") unresolved.delete(action);
      publish(id, {
        target,
        action,
        phase,
        before,
        unresolved,
        result: current?.content
          ? result
          : { outcome, integrationError: result.integrationError },
      });
    } catch (error) {
      const issue = workspaceFailure(error, "network");
      if (states.get(id)?.target !== target) return;
      if (account.lifetime.aborted) {
        publish(id);
        return;
      }
      if (issue === "session" || issue === "unauthorized") {
        publish(id);
        sessionIssue(issue);
      } else
        publish(id, {
          target,
          action,
          phase: "failed",
          result,
          before,
          selection,
        });
    }
  }
  // A bot can change a card and restore its previous contents at the
  // same timestamp. Advance the observation on identical reads too, so
  // a lagging second view cannot retire a still-current selection.
  function observe(post: Displayed & { cachedProjection?: true }) {
    const latest = verified.get(post.id);
    if (!latest) return;
    const next = publication(post, latest);
    const updateAt = next.updateAt ?? latest.updateAt;
    if (order({ updateAt, cardRevision: next.cardRevision }, latest) <= 0)
      return;
    record(post.id, {
      ...next,
      updateAt,
      selections:
        updateAt === latest.updateAt && next.content === latest.content
          ? latest.selections
          : undefined,
    });
    const state = states.get(post.id);
    publish(
      post.id,
      next.content ? state && { ...state } : withoutSource(state),
    );
  }
  // A point read can commit just the card. Its REST body timestamp
  // says nothing about the body stored in SQLite. Until a full row is
  // available, keep the card revision without inferring a body version.
  type Opening = Omit<Version, "updateAt"> & { updateAt?: number };
  function publication(
    change: Displayed & { cachedProjection?: true },
    prior?: Opening,
  ): Opening {
    const updateAt = change.cachedProjection
      ? prior?.updateAt
      : Math.max(change.updateAt, prior?.updateAt ?? change.updateAt);
    if (prior) {
      const cards = compareCardRevisions(
        change.cardRevision,
        prior.cardRevision,
      );
      if (cards < 0 || (cards === 0 && updateAt === prior.updateAt))
        return {
          content: prior.content,
          cardRevision: prior.cardRevision,
          updateAt,
        };
    }
    return { ...version(change), updateAt };
  }
  // The workspace can receive a commit while it is still resolving quotes
  // for the first row. Keep at most one history window per open channel.
  const opening = new Map<
    string,
    { rows: Map<string, Opening | null>; truncated: boolean }
  >();
  function openingChannel(channelId: string) {
    const rows = new Map<string, Opening | null>();
    opening.set(channelId, { rows, truncated: false });
    return () => {
      opening.delete(channelId);
    };
  }
  function committed(channelId: string, change: ChannelPostChange) {
    const window = opening.get(channelId);
    if (!window || verified.has(change.id)) return;
    const { rows } = window;
    if (change.kind === "remove") {
      rows.set(change.id, null);
    } else if (change.cardRevision || change.cards) {
      const prior = rows.get(change.id);
      if (prior !== null) rows.set(change.id, publication(change, prior));
    }
    if (rows.size > localHistoryWindowLimit) {
      const oldest = rows.keys().next();
      if (!oldest.done) rows.delete(oldest.value);
      window.truncated = true;
    }
  }
  // Subscriptions are owned by this connection's history and close with it.
  // A button-only post can become a picker after a command. Watch from
  // the first command or visible menu, including while the row is off screen.
  const watched = new Set<string>();
  function watch(channelId: string) {
    if (watched.has(channelId)) return;
    watched.add(channelId);
    function withdraw(id: string) {
      const latest = verified.get(id);
      if (!latest) return;
      record(id, { ...latest, content: "", selections: undefined });
      publish(id, withoutSource(states.get(id)));
    }
    function withdrawThread(id: string) {
      withdraw(id);
      for (const { target } of states.values())
        if (target.channelId === channelId && target.rootId === id)
          withdraw(target.id);
    }
    account.subscribeToChannelHistory(
      channelId,
      (_, changes, _order, _read, _reaction, access) => {
        for (const change of changes ?? []) {
          if (change.kind === "remove") withdrawThread(change.id);
          else if (change.cardRevision || change.cards) observe(change);
        }
        for (const loss of access ?? []) {
          if (loss.kind !== "cutoff") {
            if (loss.kind === "body") withdraw(loss.postId);
            else withdrawThread(loss.postId);
            continue;
          }
          for (const { target } of states.values()) {
            if (
              target.channelId === channelId &&
              (!loss.rootId || loss.rootId === (target.rootId || target.id)) &&
              (target.createAt ?? 0) <= loss.time
            )
              withdraw(target.id);
          }
        }
      },
      undefined,
      (change) => {
        if (change.kind !== "left") return;
        // A rejoin can load the same post ID and revision. Drop pending
        // targets too, so callbacks from the old membership cannot settle.
        for (const [id, state] of states)
          if (state.target.channelId === channelId) {
            verified.delete(id);
            publish(id);
          }
      },
    );
  }
  function track(post: Displayed, picker: boolean) {
    const { channelId, id } = post;
    if (!personal) watch(channelId);
    if (verified.has(id)) return;
    const window = opening.get(channelId);
    const prior = window?.rows.get(id);
    window?.rows.delete(id);
    if (prior) {
      record(id, { ...prior, updateAt: prior.updateAt ?? post.updateAt });
      return;
    }
    const checkLocal = picker && prior === undefined && window?.truncated;
    const before = version(post);
    record(
      id,
      prior === null || checkLocal ? { ...before, content: "" } : before,
    );
    if (!checkLocal) return;
    // A discarded entry may have removed every action. Keep the menu
    // blocked until SQLite confirms it. A concurrent commit wins.
    const pending = verified.get(id);
    void account.readSavedPost(channelId, id).then(
      (current) => {
        if (
          !current ||
          account.lifetime.aborted ||
          verified.get(id) !== pending
        )
          return;
        record(id, version(current));
        const state = states.get(id);
        publish(id, state && { ...state });
      },
      () => {
        /* A new committed observation can still restore the menu. */
      },
    );
  }
  return {
    openingChannel,
    committed,
    generation,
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
    observe(post: Displayed) {
      if (
        post.cards?.some((card) =>
          card.actions?.some((action) => action.kind !== "button"),
        )
      ) {
        track(post, true);
      }
      observe(post);
    },
    blocked,
    state: (id: string) => states.get(id),
    selection: (post: Displayed, action: string) =>
      selections(post)?.get(action),
    async send(
      post: Displayed,
      action: string,
      online: boolean,
      selection?: Selection,
    ) {
      const { id, channelId, updateAt } = post;
      const target = {
        id,
        channelId,
        updateAt,
        createAt: post.createAt,
        rootId: post.rootId,
      };
      if (account.lifetime.aborted) return;
      track(post, selection !== undefined);
      if (blocked(post)) return;
      let value: string | undefined;
      if (selection !== undefined) {
        const menu = post.cards
          ?.flatMap((card) => card.actions ?? [])
          .find((item) => item.id === action);
        if (!menu || menu.disabled) return;
        if (typeof selection === "number") {
          if (menu.kind !== "options") return;
          value = menu.options[selection]?.value;
        } else {
          if (menu.kind !== selection.kind) return;
          value = selection.id;
        }
        if (!value) return;
      }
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
      if (selection !== undefined && !selections(post)) {
        // An older row with identical contents may still launch the choice.
        // Never move the observation back to that row's dispatch.
        const latest = verified.get(id);
        const snapshot = latest && order(post, latest) < 0 ? latest : before;
        record(id, { ...snapshot, selections: new Map() });
      }
      publish(id, {
        target,
        action,
        phase: "sending",
        previous: states.get(id),
      });
      const result = await (personal
        ? personal.send(account, action, value)
        : value === undefined
          ? account.executeCardAction(id, action)
          : account.executeCardAction(id, action, value)
      ).catch(() => ({ kind: "unconfirmed" }) as const);
      if (states.get(id)?.target !== target) return;
      if (account.lifetime.aborted) {
        publish(id);
        return;
      }
      if (result.kind === "unauthorized") {
        publish(id);
        sessionIssue(result.kind);
        return;
      }
      const receipt: Result = { outcome: result.kind };
      if ("integrationError" in result && result.integrationError)
        receipt.integrationError = true;
      if (result.kind === "accepted" && result.gotoLocation)
        receipt.gotoLocation = result.gotoLocation;
      await check(
        target,
        action,
        receipt,
        before,
        selection,
        personal ? post : undefined,
      );
    },
    retryRead(id: string) {
      const state = states.get(id);
      if (state?.phase === "failed" && state.result && state.before)
        return check(
          state.target,
          state.action,
          state.result,
          state.before,
          state.selection,
        );
    },
  };
}
