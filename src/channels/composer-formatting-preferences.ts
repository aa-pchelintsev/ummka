import { createContext } from "react";
import type { FormattingBarContext } from "../mattermost/account-formatting-bar.ts";
import { mutationFailure } from "../mattermost/mutation-error.ts";
import { ComposerPreferenceBusyError } from "../mattermost/saved-composer-preferences.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

type Account = Pick<
  WorkspaceConnection,
  | "readSavedComposerPreferences"
  | "refreshComposerPreferences"
  | "subscribeToWorkspacePreferences"
  | "updateFormattingBarPreference"
>;

type AttemptKind =
  | "saving"
  | "slow"
  | "busy"
  | "offline"
  | "forbidden"
  | "refused"
  | "unauthorized"
  | "unknown"
  | "checking"
  | "unreachable"
  | "previous";

type Attempt = {
  kind: AttemptKind;
  source: symbol;
  /** Value sent to Mattermost. */
  hidden: boolean;
  /** Last click after dispatch, even if it matches the original write. */
  queued?: boolean;
};

export type FormattingPreference = {
  hidden: boolean | null;
  attempt: Attempt | null;
  announcement?: { source: symbol; hidden: boolean };
};

export const unknownFormatting: FormattingPreference = {
  hidden: null,
  attempt: null,
};

export function formattingNeedsRead(attempt: Attempt | null) {
  return attempt?.kind === "unknown" || attempt?.kind === "unreachable";
}

export function formattingIsSaving(
  attempt: Attempt | null,
): attempt is Attempt & { kind: "saving" | "slow" } {
  return attempt?.kind === "saving" || attempt?.kind === "slow";
}

const keys: readonly FormattingBarContext[] = ["post", "comment", "edit"];

function retired(error: unknown) {
  return (
    error === "cancelled" ||
    error === "unknown_connection" ||
    error === "session_unavailable"
  );
}

export const ComposerFormattingPreferences = createContext<ReturnType<
  typeof observeComposerFormatting
> | null>(null);

export function observeComposerFormatting(account: Account) {
  const preferences = {
    post: unknownFormatting,
    comment: unknownFormatting,
    edit: unknownFormatting,
  };
  const publishedRead = { post: 0, comment: 0, edit: 0 };
  const listeners = new Set<() => void>();
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let readVersion = 0;

  function publish(key: FormattingBarContext, snapshot: FormattingPreference) {
    if (signal.aborted) return;
    preferences[key] = snapshot;
    for (const listener of listeners) listener();
  }

  let latestRead: Promise<void>;
  function reload() {
    latestRead = readCache(++readVersion);
    return latestRead;
  }

  async function readCache(version: number) {
    try {
      const saved = await account.readSavedComposerPreferences();
      if (signal.aborted) return;
      for (const key of keys) {
        const hidden = saved.formattingBarHidden[key];
        if (hidden === null || version <= publishedRead[key]) continue;
        publishedRead[key] = version;
        if (hidden !== preferences[key].hidden)
          publish(key, { ...preferences[key], hidden });
      }
    } catch {
      // A delayed or unavailable local snapshot does not prevent composing.
    }
  }

  async function acceptReceipt(
    key: FormattingBarContext,
    hidden: boolean,
    before: number,
    settle: (value: boolean) => void,
  ) {
    if (signal.aborted) return;
    if (before === readVersion) {
      publishedRead[key] = before;
      settle(hidden);
      return;
    }

    await reconcile(key, hidden, settle);
  }

  async function reconcile(
    key: FormattingBarContext,
    hidden: boolean,
    finish: (value: boolean) => void,
  ) {
    // Older directory reads cannot undo this snapshot. If a newer one starts
    // before we resolve a queued click, compare the choice with that read too.
    let read = reload();
    const version = readVersion;
    await read;
    while (
      !signal.aborted &&
      preferences[key].attempt?.queued !== undefined &&
      read !== latestRead
    ) {
      read = latestRead;
      await read;
    }
    if (signal.aborted) return;
    const current = preferences[key].hidden;
    if (publishedRead[key] >= version && current !== null) {
      finish(current);
    } else {
      publishedRead[key] = version;
      finish(hidden);
    }
  }

  const unsubscribe = account.subscribeToWorkspacePreferences(() => {
    void reload();
  });
  void reload();

  function toggle(key: FormattingBarContext, source: symbol, online: boolean) {
    const { hidden, attempt } = preferences[key];
    if (
      signal.aborted ||
      hidden === null ||
      attempt?.kind === "checking" ||
      formattingNeedsRead(attempt)
    )
      return;

    if (formattingIsSaving(attempt)) {
      publish(key, {
        hidden,
        attempt: {
          ...attempt,
          source,
          queued: !(attempt.queued ?? attempt.hidden),
        },
      });
      return;
    }
    const change = { hidden: !hidden, source };
    if (!online) {
      publish(key, { hidden, attempt: { ...change, kind: "offline" } });
      return;
    }
    return save(key, change, hidden);
  }

  // Both a receipt and an explicit Check can confirm the in-flight write.
  function settle(key: FormattingBarContext, hidden: boolean) {
    const { attempt } = preferences[key];
    if (!attempt) return;
    const { source, queued } = attempt;
    if (queued !== undefined && queued !== hidden) {
      if (!navigator.onLine) {
        // The first write is confirmed. Keep the latest choice editable until
        // reconnect, then compare it with the most recent account snapshot.
        publish(key, { hidden, attempt: { ...attempt, kind: "slow" } });
        window.addEventListener(
          "online",
          () => {
            const current = preferences[key].hidden;
            if (current !== null)
              void reconcile(key, current, (value) => settle(key, value));
          },
          { once: true, signal },
        );
        return;
      }
      void save(key, { source, hidden: queued }, hidden);
    } else if (
      attempt.kind === "checking" &&
      hidden !== (queued ?? attempt.hidden)
    ) {
      publish(key, { hidden, attempt: { ...attempt, kind: "previous" } });
    } else {
      publish(key, { hidden, attempt: null, announcement: { source, hidden } });
    }
  }

  async function save(
    key: FormattingBarContext,
    change: Pick<Attempt, "hidden" | "source">,
    confirmed: boolean,
  ) {
    const show = (kind: AttemptKind) => {
      const { hidden, attempt } = preferences[key];
      if (attempt) publish(key, { hidden, attempt: { ...attempt, kind } });
    };
    publish(key, { hidden: confirmed, attempt: { ...change, kind: "saving" } });
    const slow = setTimeout(() => show("slow"), 1000);
    const cancelSlow = () => clearTimeout(slow);
    signal.addEventListener("abort", cancelSlow, { once: true });
    const version = readVersion;
    try {
      await account.updateFormattingBarPreference(key, change.hidden, signal);
      cancelSlow();
      await acceptReceipt(key, change.hidden, version, (current) =>
        settle(key, current),
      );
    } catch (error) {
      cancelSlow();
      if (signal.aborted) return;
      if (retired(error)) {
        show("unauthorized");
        return;
      }
      if (error instanceof ComposerPreferenceBusyError) {
        show("busy");
        return;
      }
      const result = await mutationFailure(error).catch((reason: unknown) => {
        return retired(reason) ? null : ({ kind: "unconfirmed" } as const);
      });
      if (signal.aborted) return;
      if (result === null || result.kind === "unauthorized")
        show("unauthorized");
      else if (result.kind === "unconfirmed") show("unknown");
      else if (result.refusal.status === 403) show("forbidden");
      else {
        // Never repeat the rejected value. A later, distinct click still owns
        // its choice if an account publication changed the rollback state.
        await acceptReceipt(
          key,
          preferences[key].hidden ?? confirmed,
          version,
          (current) => {
            const latest = preferences[key].attempt;
            if (latest?.queued !== undefined && latest.queued !== change.hidden)
              settle(key, current);
            else show("refused");
          },
        );
      }
    } finally {
      cancelSlow();
      signal.removeEventListener("abort", cancelSlow);
    }
  }

  async function verify(
    key: FormattingBarContext,
    source: symbol,
    online: boolean,
    restoreFocus: () => void,
  ) {
    const attempt = preferences[key].attempt;
    if (signal.aborted || !attempt || !formattingNeedsRead(attempt)) return;
    const show = (kind: AttemptKind) =>
      publish(key, {
        ...preferences[key],
        attempt: { ...attempt, source, kind },
      });
    show("checking");
    if (online) {
      const version = readVersion;
      try {
        const refreshed = await account.refreshComposerPreferences(signal);
        if (signal.aborted) return;
        const confirmed = refreshed.formattingBarHidden[key];
        if (confirmed !== null) {
          await acceptReceipt(key, confirmed, version, (hidden) => {
            restoreFocus();
            settle(key, hidden);
          });
          return;
        }
      } catch (error) {
        if (signal.aborted) return;
        const result = await mutationFailure(error).catch(() => null);
        if (
          !signal.aborted &&
          (retired(error) || result?.kind === "unauthorized")
        ) {
          restoreFocus();
          show("unauthorized");
          return;
        }
      }
    }
    show("unreachable");
  }

  return {
    snapshot: (key: FormattingBarContext) => preferences[key],
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    toggle,
    verify,
    close() {
      lifetime.abort("cancelled");
      unsubscribe();
      listeners.clear();
    },
  };
}
