import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { EntryLanguage } from "../entry/language.ts";
import { WriteSuperseded } from "../mattermost/mutation-error.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import type { SidebarPreferences } from "../mattermost/workspace-preferences.ts";
import { sidebarCategoryCopy } from "./sidebar-category-copy.ts";
import type { SidebarCategoryCatalog } from "./use-sidebar-category-catalog.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import type { ReportWorkspaceFeedback } from "./WorkspaceFeedback.tsx";

type Data = TeamSidebar["data"];
type Category = Data["categories"][number];
type Channel = Data["channels"][number];
type Preview = (data: Data, snapshot?: TeamSidebar) => Data;
type Runtime = {
  captureFocus: () => void;
  catalog: SidebarCategoryCatalog;
  report: ReportWorkspaceFeedback;
  language: EntryLanguage;
  reloadPreferences: () => Promise<Awaited<
    ReturnType<WorkspaceConnection["readWorkspaceSettings"]>
  > | null>;
};
type Action = {
  target: "team" | "conversation" | "preferences";
  keys: string[];
  preview?: Preview;
  verifyBeforeFeedback?: boolean;
  onWriteFailure?: () => void;
  onVerified?: () => void;
  retainPreview?: () => boolean;
  departure?: { channelId: string; confirmed: () => boolean };
  previewPreferences?: (current: SidebarPreferences) => SidebarPreferences;
  receiptTimeout?: number;
  write: (signal: AbortSignal, dispatch: () => void) => Promise<unknown>;
  verify?: (
    signal: AbortSignal,
    runtime: Runtime,
    publish: () => void,
  ) => Promise<unknown>;
};
type Pending = Action & {
  phase: "writing" | "checking" | "retry";
  waitingForReceipt?: "queued" | "sent";
  projected: boolean;
  controller: AbortController;
  signal: AbortSignal;
};

export function previewCategory(
  id: string,
  change: Partial<Category>,
): Preview {
  return (data) => ({
    ...data,
    categories: data.categories.map((row) =>
      row.id === id ? { ...row, ...change } : row,
    ),
  });
}
export function previewChannel(id: string, change: Partial<Channel>): Preview {
  return (data) => ({
    ...data,
    channels: data.channels.map((row) =>
      row.id === id ? { ...row, ...change } : row,
    ),
  });
}

// A signed catalog may already include the mark-read while its write is in flight.
function reachedReadBoundary(
  current: number | null,
  old: number | null,
  boundary: number | null,
) {
  return (
    current !== null &&
    boundary !== null &&
    current > (old ?? 0) &&
    current >= boundary
  );
}

// Keep the read boundary captured at click time. Messages arriving during a
// delayed write must still appear unread.
export function previewRead(
  channels: Channel[],
  observedOrders: NonNullable<TeamSidebar["memberOrders"]>,
  receipt?: { order: string; times: Record<string, number> },
): Preview {
  const atClick = new Map(channels.map((room) => [room.id, room]));
  return (data, snapshot) => ({
    ...data,
    channels: data.channels.map((row) => {
      const before = atClick.get(row.id);
      if (
        !before ||
        BigInt(snapshot?.memberOrders?.[row.id] ?? 0) >
          BigInt(receipt?.order ?? observedOrders[row.id] ?? 0)
      )
        return row;
      const at = receipt?.times[row.id];
      if (receipt && at === undefined) return row;
      const allRead = at === undefined || at >= (before.lastPostAt ?? 0);
      const rootsRead = at === undefined || at >= (before.lastRootPostAt ?? 0);
      const mentions = (root: boolean) => {
        const mention = root ? "mentionCountRoot" : "mentionCount";
        const read = root ? "msgCountRoot" : "msgCount";
        const total = root ? "totalMsgCountRoot" : "totalMsgCount";
        const latest = root ? "lastRootPostAt" : "lastPostAt";
        const count = row[mention] ?? 0;
        if (
          reachedReadBoundary(row[read], before[read], before[total]) ||
          reachedReadBoundary(
            row.lastViewedAt,
            before.lastViewedAt,
            before[latest],
          )
        )
          return count;
        return Math.max(0, count - (before[mention] ?? 0));
      };
      return {
        ...row,
        lastViewedAt:
          at === undefined
            ? row.lastViewedAt
            : Math.max(row.lastViewedAt ?? 0, at),
        msgCount: allRead
          ? Math.max(row.msgCount ?? 0, before.totalMsgCount ?? 0)
          : row.msgCount,
        msgCountRoot: rootsRead
          ? Math.max(row.msgCountRoot ?? 0, before.totalMsgCountRoot ?? 0)
          : row.msgCountRoot,
        mentionCount: allRead ? mentions(false) : row.mentionCount,
        mentionCountRoot: rootsRead ? mentions(true) : row.mentionCountRoot,
      };
    }),
  });
}

export const writeMismatch = Symbol("signed preference differs");

export function verifyChannelMute(
  id: string,
  muted: boolean,
): NonNullable<Action["verify"]> {
  return async (signal, { catalog }) => {
    const sidebar = await catalog.refresh(signal);
    if (!sidebar) return false;
    return (
      sidebar.data.channels.find((row) => row.id === id)?.muted === muted ||
      writeMismatch
    );
  };
}

export function verifyPreference(
  connection: Pick<WorkspaceConnection, "refreshJoinedTeams">,
  matches: (preferences: SidebarPreferences) => boolean | undefined,
): NonNullable<Action["verify"]> {
  return async (signal, runtime) => {
    if (!(await connection.refreshJoinedTeams(signal, "passive"))) return false;
    const snapshot = await runtime.reloadPreferences();
    const match = snapshot?.preferences
      ? matches(snapshot.preferences)
      : undefined;
    if (match === undefined) return false;
    return match || writeMismatch;
  };
}

function createActions(connection: WorkspaceConnection, teamId: string) {
  const listeners = new Set<() => void>();
  let pending: Pending[] = [];
  let active: Runtime | undefined;
  const lifetime = connection.lifetime;
  function publish() {
    active?.captureFocus();
    pending = [...pending];
    for (const listener of listeners) listener();
  }
  function finish(op: Pending) {
    if (op.controller.signal.aborted) return;
    op.controller.abort();
    pending = pending.filter((other) => other !== op);
    publish();
  }
  function blocked(keys: string[]) {
    return pending.find((op) => op.keys.some((key) => keys.includes(key)));
  }
  function reportWriteFailure(op: Pending) {
    if (!active) return;
    op.onWriteFailure?.();
    active.report(sidebarCategoryCopy[active.language].commandFailed, {
      tone: "error",
      scope: op.verifyBeforeFeedback ? "account" : undefined,
    });
  }
  async function check(op: Pending) {
    const { signal } = op;
    if (signal.aborted) return finish(op);
    const waiting = op.waitingForReceipt;
    const runtime = active;
    if (!runtime || signal.aborted) {
      op.phase = "retry";
      publish();
      return;
    }
    op.phase = "checking";
    publish();
    const teamRead = op.target !== "preferences";
    const reader = op.receiptTimeout ? new AbortController() : undefined;
    const readSignal = reader
      ? AbortSignal.any([signal, reader.signal])
      : signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const verificationRuntime: Runtime = op.verifyBeforeFeedback
        ? {
            ...runtime,
            report: (message, options) =>
              runtime.report(message, {
                ...options,
                scope: "account",
              }),
          }
        : runtime;
      const reading =
        op.verify && !waiting
          ? op.verify(readSignal, verificationRuntime, publish)
          : runtime.catalog.refresh(readSignal);
      const timeout = op.receiptTimeout;
      const result =
        timeout && reader
          ? await Promise.race([
              reading,
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                  const error = new Error("Channel read check timed out");
                  reader.abort(error);
                  reject(error);
                }, timeout);
              }),
            ])
          : await reading;
      if (waiting !== op.waitingForReceipt) return;
      readSignal.throwIfAborted();
      if (signal.aborted) return finish(op);
      if (!result) throw Error("Sidebar update was not verified");
      // A reopened workspace must publish the read through its own observer.
      if (active?.catalog.scope !== runtime.catalog.scope) {
        await check(op);
        return;
      }
      if (result === writeMismatch) {
        finish(op);
        reportWriteFailure(op);
        return;
      }
      if (typeof result === "function") result();
      if (waiting === "sent") {
        op.phase = "retry";
        publish();
      } else {
        finish(op);
        op.onVerified?.();
      }
    } catch (error) {
      if (waiting !== op.waitingForReceipt) return;
      if (signal.aborted) return finish(op);
      const issue = runtime.catalog.failure(error, signal, teamRead);
      // Losing this team does not undo a write or invalidate an account-wide
      // conversation. Keep its readback for the next accessible workspace.
      const deniedTeam =
        teamRead &&
        !signal.aborted &&
        error instanceof ResponseError &&
        [403, 404].includes(error.response.status);
      if (issue === "closed" && !deniedTeam) return finish(op);
      if (active && active.catalog.scope !== runtime.catalog.scope) {
        await check(op);
        return;
      }
      op.phase = "retry";
      op.projected = op.retainPreview?.() ?? op.departure?.confirmed() ?? false;
      publish();
    } finally {
      clearTimeout(timer);
      reader?.abort();
    }
  }
  async function send(op: Pending) {
    const { signal } = op;
    const origin = active?.catalog;
    const queued = new AbortController();
    let dispatched = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function armDeadline() {
      clearTimeout(timer);
      if (op.receiptTimeout)
        timer = setTimeout(() => {
          if (signal.aborted) return;
          if (!dispatched)
            queued.abort(new Error("Channel read timed out before dispatch"));
          op.waitingForReceipt = dispatched ? "sent" : "queued";
          op.projected = false;
          op.phase = "retry";
          publish();
        }, op.receiptTimeout);
    }
    function dispatch() {
      queued.signal.throwIfAborted();
      dispatched = true;
      armDeadline();
    }
    armDeadline();
    try {
      const written = await op.write(
        op.receiptTimeout ? AbortSignal.any([signal, queued.signal]) : signal,
        dispatch,
      );
      if (signal.aborted) return finish(op);
      if (written === false) {
        reportWriteFailure(op);
        finish(op);
        return;
      }
    } catch (error) {
      if (signal.aborted) return finish(op);
      if (error instanceof WriteSuperseded) return finish(op);
      if (queued.signal.aborted) return;
      op.projected = false;
      const issue = origin?.failure(error, signal);
      if (signal.aborted || issue === "closed") return finish(op);
      const refused =
        error instanceof ResponseError &&
        error.response.status >= 400 &&
        error.response.status < 500 &&
        error.response.status !== 408;
      if (refused || !op.verifyBeforeFeedback) reportWriteFailure(op);
      if (refused) return finish(op);
    } finally {
      clearTimeout(timer);
    }
    op.waitingForReceipt = undefined;
    op.projected ||= op.retainPreview?.() ?? false;
    await check(op);
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => pending,
    attach(runtime?: Runtime) {
      active = runtime;
    },
    blocked,
    retry(op: Pending) {
      if (op.phase === "retry") void check(op);
    },
    run(action: Action) {
      if (lifetime.aborted || blocked(action.keys)) return false;
      const controller = new AbortController();
      const signal = AbortSignal.any([lifetime, controller.signal]);
      const op: Pending = {
        ...action,
        controller,
        signal,
        phase: "writing",
        projected: true,
      };
      if (op.departure)
        connection.watchChannelLeave(
          teamId,
          op.departure.channelId,
          signal,
          () => finish(op),
        );
      pending = pending.concat(op);
      publish();
      void send(op);
      return true;
    },
  };
}

const accounts = new WeakMap<
  WorkspaceConnection,
  Map<string, ReturnType<typeof createActions>>
>();
export function useSidebarActions(
  connection: WorkspaceConnection,
  teamId: string,
  online: boolean,
  runtime: Runtime,
  sidebar: TeamSidebar | null,
) {
  const scopes = useMemo(() => {
    const teams =
      accounts.get(connection) ??
      new Map<string, ReturnType<typeof createActions>>();
    accounts.set(connection, teams);
    function scope(id: string) {
      let store = teams.get(id);
      if (!store) {
        store = createActions(connection, id);
        teams.set(id, store);
      }
      return store;
    }
    return { team: scope(teamId), account: scope("") };
  }, [connection, teamId]);
  const teamPending = useSyncExternalStore(
    scopes.team.subscribe,
    scopes.team.snapshot,
  );
  const accountPending = useSyncExternalStore(
    scopes.account.subscribe,
    scopes.account.snapshot,
  );
  const pending = useMemo(
    () => [...teamPending, ...accountPending],
    [teamPending, accountPending],
  );
  useLayoutEffect(() => {
    scopes.team.attach(runtime);
    scopes.account.attach(runtime);
    return () => {
      scopes.team.attach();
      scopes.account.attach();
    };
  });
  useLayoutEffect(() => {
    if (online)
      for (const scope of [scopes.team, scopes.account]) {
        for (const op of scope.snapshot()) scope.retry(op);
      }
  }, [scopes, online]);
  function retry(op: Pending) {
    (op.target === "team" ? scopes.team : scopes.account).retry(op);
  }
  const departed = useMemo(
    () =>
      new Set(
        teamPending.flatMap((op) => {
          return op.departure?.confirmed() ? [op.departure.channelId] : [];
        }),
      ),
    [teamPending],
  );
  const available = useMemo(
    () => (source: TeamSidebar | null) => {
      if (
        !source ||
        !departed.size ||
        !source.data.channels.some((row) => departed.has(row.id))
      )
        return source;
      return {
        ...source,
        selectedChannel:
          source.selectedChannel && departed.has(source.selectedChannel)
            ? null
            : source.selectedChannel,
        selection:
          source.selection?.kind === "channel" &&
          departed.has(source.selection.channelId)
            ? undefined
            : source.selection,
        data: {
          ...source.data,
          channels: source.data.channels.filter((row) => !departed.has(row.id)),
        },
      };
    },
    [departed],
  );
  const projectPreferences = useMemo(
    () => (current: SidebarPreferences) => {
      for (const op of accountPending)
        if (op.projected && op.previewPreferences)
          current = op.previewPreferences(current);
      return current;
    },
    [accountPending],
  );
  const display = useMemo(() => {
    const current = available(sidebar);
    if (!current) return null;
    let data = current.data;
    for (const op of pending)
      if (op.projected && op.preview) data = op.preview(data, current);
    return data === current.data ? current : { ...current, data };
  }, [available, sidebar, pending]);
  return {
    run(action: Action) {
      if (
        scopes.team.blocked(action.keys) ||
        scopes.account.blocked(action.keys)
      )
        return false;
      return (action.target === "team" ? scopes.team : scopes.account).run(
        action,
      );
    },
    blocked: (keys: string[]) =>
      scopes.team.blocked(keys) ?? scopes.account.blocked(keys),
    retry,
    display,
    available,
    departed,
    needsCheck: pending.some((op) => op.phase === "retry"),
    retryAll() {
      for (const op of pending) retry(op);
    },
    projectPreferences,
  };
}
export type SidebarActions = ReturnType<typeof useSidebarActions>;
