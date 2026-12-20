import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
} from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { EntryLanguage } from "../entry/language.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { channelFavoriteCopy } from "./channel-favorite-copy.ts";
import type { SidebarCategoryCatalog } from "./use-sidebar-category-catalog.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import type { ReportWorkspaceFeedback } from "./WorkspaceFeedback.tsx";

type Connection = Pick<WorkspaceConnection, "moveSidebarChannels">;
type Operation = {
  step: "writing" | "checking" | "unknown";
  before: boolean;
  desired: boolean;
  acknowledged?: true;
};
type Owner = {
  connection: Connection;
  teamId: string;
  controller: AbortController | null;
  operations: Map<string, Operation>;
};

export type FavoriteControl = {
  label: string;
  title: string;
  detail?: string;
  busy?: boolean;
  disabled?: boolean;
  waiting?: boolean;
  pressed?: boolean | "mixed";
  filled?: boolean;
  activate: () => void;
};

function observedFavorite(channel: string, snapshot: TeamSidebar | null) {
  if (
    !snapshot?.data.channels.some(
      (room) => room.id === channel && room.deleteAt === 0,
    )
  )
    return undefined;
  const category = snapshot.data.categories.find(
    (item) => item.kind !== "managed" && item.channelIds.includes(channel),
  );
  return category ? category.kind === "favorites" : undefined;
}

export function supportsChannelFavorite(kind: string, archived: boolean) {
  return !archived && ["O", "P", "D", "G"].includes(kind);
}

export function useChannelFavorites({
  connection,
  teamId,
  online,
  snapshot,
  catalog,
  confirmedCatalog,
  language,
  reportFeedback,
}: {
  connection: Connection;
  teamId: string;
  online: boolean;
  snapshot: TeamSidebar | null;
  catalog: SidebarCategoryCatalog;
  confirmedCatalog: TeamSidebar | null;
  language: EntryLanguage;
  reportFeedback: ReportWorkspaceFeedback;
}) {
  const text = channelFavoriteCopy[language];
  const { memberships, destinations } = useMemo(() => {
    const memberships = new Map<string, string>();
    const destinations = new Map<string, string>();
    for (const row of snapshot?.data.categories ?? []) {
      if (row.kind !== "managed") {
        destinations.set(row.kind, row.id);
        for (const channel of row.channelIds)
          memberships.set(channel, row.kind);
      }
    }
    return { memberships, destinations };
  }, [snapshot?.data.categories]);
  const owner = useMemo<Owner>(
    () => ({
      connection,
      teamId,
      controller: null,
      operations: new Map(),
    }),
    [connection, teamId],
  );
  const [, repaint] = useReducer((n: number) => n + 1, 0);
  const current = useRef({ online, text });
  useLayoutEffect(() => {
    current.current = { online, text };
  });
  const notify = useCallback(
    (message: string, success = false) =>
      reportFeedback(message, {
        check: success,
        tone: success ? "success" : "error",
      }),
    [reportFeedback],
  );

  useLayoutEffect(() => {
    const controller = new AbortController();
    owner.controller = controller;
    return () => {
      controller.abort();
      owner.controller = null;
      owner.operations.clear();
    };
  }, [owner]);

  useLayoutEffect(() => {
    if (!confirmedCatalog) return;
    // Reconnection can publish the result through the ordinary sidebar read.
    // Settle only a change actually present in that catalog.
    for (const [channel, op] of owner.operations) {
      if (op.step !== "unknown") continue;
      if (observedFavorite(channel, confirmedCatalog) !== op.desired) continue;
      owner.operations.delete(channel);
      const t = current.current.text;
      notify(op.desired ? t.added : t.removed, true);
      repaint();
    }
  }, [owner, confirmedCatalog, notify]);

  async function verify(channel: string, op: Operation, signal: AbortSignal) {
    try {
      if (!current.current.online)
        throw new TypeError("No connection.", { cause: "network" });
      const sidebar = await catalog.refresh(
        signal,
        (snapshot) => observedFavorite(channel, snapshot) === op.desired,
      );
      signal.throwIfAborted();
      const favorite = observedFavorite(channel, sidebar);
      const t = current.current.text;
      if (favorite === op.desired) {
        owner.operations.delete(channel);
        repaint();
        notify(favorite ? t.added : t.removed, true);
        return;
      }
      // With a signed write receipt, an older read cannot disprove the change.
      if (favorite !== undefined && !op.acknowledged) {
        owner.operations.delete(channel);
        repaint();
        notify(op.desired ? t.notAdded : t.notRemoved);
        return;
      }
    } catch (error) {
      if (catalog.failure(error, signal) === "closed") return;
    }
    op.step = "unknown";
    repaint();
    notify(current.current.text.unknown);
  }

  async function write(
    channel: string,
    target: string,
    op: Operation,
    signal: AbortSignal,
  ) {
    try {
      await connection.moveSidebarChannels(
        teamId,
        target,
        [channel],
        "menu",
        signal,
      );
    } catch (error) {
      const status =
        error instanceof ResponseError ? error.response.status : null;
      const issue = catalog.failure(error, signal);
      if (issue === "closed") return;
      if (status !== null && status >= 400 && status < 500 && status !== 408) {
        if (status === 403 && !(await catalog.recheckAssignments(signal)))
          return;
        owner.operations.delete(channel);
        repaint();
        const t = current.current.text;
        notify(
          catalog.isManaged(channel)
            ? t.managed
            : t.rejected(op.desired, t.server),
        );
        return;
      }
      op.step = "checking";
      repaint();
      notify(current.current.text.lost);
      await verify(channel, op, signal);
      return;
    }
    op.acknowledged = true;
    if (!signal.aborted) await verify(channel, op, signal);
  }

  function action(
    channel: string,
    kind: string,
    archived: boolean,
  ): FavoriteControl | undefined {
    if (!supportsChannelFavorite(kind, archived)) return;
    const category = memberships.get(channel);
    const favorite = category === "favorites";
    const op = owner.operations.get(channel);
    const simple = favorite ? text.remove : text.add;
    const title = !favorite && language === "ru" ? text.addStar : simple;
    const ordinary =
      kind === "D" || kind === "G" ? "direct_messages" : "channels";
    const destination = destinations.get(favorite ? ordinary : "favorites");
    const status = presentation();
    function presentation(): Omit<FavoriteControl, "activate"> {
      if (op?.step === "unknown")
        return {
          label: text.checkMenu,
          title: text.checkStar,
          pressed: "mixed",
          filled: op.before,
        };
      if (op) {
        const label =
          op.step === "checking"
            ? text.checking
            : op.desired
              ? text.adding
              : text.removing;
        return {
          label,
          title: label,
          disabled: true,
          busy: true,
          pressed: op.before,
        };
      }
      const access = catalog.movement([channel]);
      if (access === "managed")
        return {
          label: simple,
          title: text.managed,
          detail: text.managed,
          disabled: true,
        };
      if (access !== "allowed" || !category || !destination) {
        const cause =
          access === "network" ||
          access === "server" ||
          access === "unavailable"
            ? access
            : null;
        const label = cause ? text.failed(text[cause]) : text.loading;
        return {
          label,
          title: label,
          disabled: true,
          waiting: true,
          pressed: catalog.assignmentsKnown && category ? favorite : undefined,
        };
      }
      return { label: simple, title, pressed: favorite };
    }
    return {
      ...status,
      activate() {
        const signal = owner.controller?.signal;
        if (status.disabled || !signal || signal.aborted) return;
        const previous = owner.operations.get(channel);
        if (previous?.step === "unknown") {
          previous.step = "checking";
          repaint();
          void verify(channel, previous, signal);
        } else if (!previous && destination) {
          if (!current.current.online) {
            const t = current.current.text;
            notify(t.rejected(!favorite, t.network));
            return;
          }
          const next: Operation = {
            step: "writing",
            before: favorite,
            desired: !favorite,
          };
          owner.operations.set(channel, next);
          repaint();
          void write(channel, destination, next, signal);
        }
      },
    };
  }
  return {
    action,
    openMenu: catalog.readAssignments,
  };
}
