import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { mergePostObservation } from "../mattermost/channel-post-records.ts";
import type {
  LocalPost,
  LocalThreadWindow,
} from "../mattermost/local-history.ts";
import { inspectPostTarget } from "./inspect-post-target.ts";
import { readEventChannelHistory } from "./open-channel-events.ts";
import {
  affectsThreadAccess,
  readSavedThread,
  savedThreadPosition,
  type ThreadOpeningResult,
} from "./read-saved-thread.ts";
import {
  openThreadInbox,
  type ThreadInboxPlace,
  type ThreadVisitPlace,
} from "./thread-inbox.ts";
import type { RemovedThreadRoot } from "./thread-reply-window.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

export type ThreadInboxModel = ReturnType<typeof openThreadInbox>;
export type ThreadInboxRow = NonNullable<
  ReturnType<ThreadInboxModel["getSnapshot"]>["page"]["rows"]
>[number];
type Selection = {
  id: string;
  row?: ThreadInboxRow;
  post?: LocalPost | null;
  opening?: boolean;
  localReady?: boolean;
  localOpening?: ThreadOpeningResult;
  confirmedRoot?: LocalPost;
  parked?: ThreadVisitPlace;
  refreshing?: boolean;
  restoreFocus?: boolean;
  selectionOffset?: number;
  retainedAccessRevoked?: boolean;
  removedRoot?: RemovedThreadRoot;
  issue: ReturnType<typeof workspaceFailure> | "limited" | null;
};
type Denial = "limited" | "forbidden";
type Opening = { id: string; channelId: string; controller: AbortController };
function deniedSelection(selection: Selection, issue: Denial): Selection {
  return {
    id: selection.id,
    issue,
    ...(selection.localReady || selection.retainedAccessRevoked
      ? { retainedAccessRevoked: true }
      : {}),
  };
}

const noSubscription = () => () => {};
const empty = () => null;

export function useWorkspaceThreadInbox(
  connection: WorkspaceConnection,
  teamId: string,
  collapsedThreads: boolean | null,
  online: boolean,
  sessionIssue: (issue: "session" | "unauthorized") => void,
) {
  const [scope, setScope] = useState<{
    connection: WorkspaceConnection;
    teamId: string;
    collapsedThreads: boolean;
    model: ThreadInboxModel;
  } | null>(null);
  const [visible, setVisible] = useState(false);
  const [paused, setPaused] = useState(false);
  const [listReturn, setListReturn] = useState<{
    place: ThreadInboxPlace;
    viewportApplied: boolean;
  }>();
  const finishListReturn = useCallback((place: ThreadInboxPlace) => {
    setListReturn((current) =>
      current?.place === place ? undefined : current,
    );
  }, []);
  const didRestoreViewport = useCallback((place: ThreadInboxPlace) => {
    setListReturn((current) =>
      current?.place === place && !current.viewportApplied
        ? { place, viewportApplied: true }
        : current,
    );
  }, []);
  const [selection, setSelection] = useState<Selection | null>(null);
  const reopeningRow = useRef<ThreadInboxRow>(null);
  const [slowRoot, setSlowRoot] = useState<string>();
  const opening = useRef<Opening>(null);
  const preparing = useRef<Opening>(null);
  const cancelOpening = useCallback((id?: string) => {
    for (const owner of [preparing, opening]) {
      if (owner.current && (id === undefined || owner.current.id === id)) {
        owner.current.controller.abort();
        owner.current = null;
      }
    }
  }, []);
  const parkCurrent = useRef<{ id: string; capture: () => void }>(null);
  const registerWindow = useCallback((id: string, capture: () => void) => {
    const registration = { id, capture };
    parkCurrent.current = registration;
    return () => {
      if (parkCurrent.current !== registration) return;
      registration.capture();
      parkCurrent.current = null;
    };
  }, []);
  const visited = useRef(false);
  const connected = useRef(online);
  useLayoutEffect(() => {
    connected.current = online;
  }, [online]);
  useLayoutEffect(() => {
    setVisible(false);
    setPaused(false);
    setListReturn(undefined);
    setSelection(null);
    reopeningRow.current = null;
    visited.current = false;
    if (collapsedThreads === null) {
      setScope(null);
      return;
    }
    const checkOnline = () => {
      if (!connected.current) throw Error("Offline");
    };
    const next = openThreadInbox(
      {
        publishFollowedThreads(query, signal, publish) {
          checkOnline();
          return connection.publishFollowedThreads(query, signal, publish);
        },
        readFollowedThreadTotals(team, signal) {
          checkOnline();
          return connection.readFollowedThreadTotals(team, signal);
        },
      },
      teamId,
      connection.subscribeToChannelHistory,
    );
    const stop = next.subscribe(() => {
      const request = preparing.current;
      if (request && next.isRootUnavailable(request.id))
        cancelOpening(request.id);
    });
    setScope({ connection, teamId, collapsedThreads, model: next });
    return () => {
      stop();
      cancelOpening();
      parkCurrent.current = null;
      next.close();
    };
  }, [connection, teamId, collapsedThreads, cancelOpening]);
  const windows =
    scope?.connection === connection &&
    scope.teamId === teamId &&
    scope.collapsedThreads === collapsedThreads
      ? scope.model
      : null;
  const inbox = collapsedThreads ? windows : null;
  const state = useSyncExternalStore(
    inbox?.subscribe ?? noSubscription,
    inbox?.getSnapshot ?? empty,
  );
  const denied =
    selection &&
    !inbox?.removedRoot(selection.id) &&
    !inbox?.isRootLimited(selection.id) &&
    inbox?.isRootUnavailable(selection.id);
  const reopeningId = reopeningRow.current?.id;
  const reopeningDenied = reopeningId && inbox?.isRootUnavailable(reopeningId);
  const discardSelection = useCallback(
    (id?: string) => {
      if (id === undefined || reopeningRow.current?.id === id)
        reopeningRow.current = null;
      cancelOpening(id);
      if (id === undefined || parkCurrent.current?.id === id)
        parkCurrent.current = null;
    },
    [cancelOpening],
  );
  const hideRoot = useCallback(
    (id: string, issue: Denial) => {
      discardSelection(id);
      inbox?.revokeRoot(id);
      setSelection((prior) =>
        prior?.id === id ? deniedSelection(prior, issue) : prior,
      );
    },
    [discardSelection, inbox],
  );
  function removeOpenedRoot(root: RemovedThreadRoot) {
    discardSelection(root.id);
    inbox?.removeRoot(root);
    setSelection((prior) =>
      prior?.id === root.id && !prior.removedRoot
        ? {
            id: root.id,
            row: inbox
              ?.getSnapshot()
              .page.rows?.find(({ id }) => id === root.id),
            removedRoot: root,
            issue: null,
          }
        : prior,
    );
  }
  const selectionChannel =
    selection?.post?.channelId ?? selection?.removedRoot?.channelId;
  const selectionId = selection?.id;
  const invalidateChannel = useCallback(
    (channelId: string) => {
      if (preparing.current?.channelId === channelId)
        discardSelection(preparing.current.id);
      if (opening.current?.channelId === channelId)
        discardSelection(opening.current.id);
      windows?.revokeChannel(channelId);
      if (selectionId && selectionChannel === channelId)
        hideRoot(selectionId, "forbidden");
    },
    [windows, selectionId, selectionChannel, hideRoot, discardSelection],
  );
  useLayoutEffect(() => {
    if (reopeningDenied && reopeningRow.current?.id === reopeningId)
      reopeningRow.current = null;
    if (
      !denied ||
      selection?.issue === "forbidden" ||
      selection?.issue === "limited"
    )
      return;
    const id = selection?.id;
    if (!id) return;
    discardSelection(id);
    setSelection((prior) =>
      prior?.id === id ? deniedSelection(prior, "forbidden") : prior,
    );
  }, [
    denied,
    discardSelection,
    reopeningDenied,
    reopeningId,
    selection?.id,
    selection?.issue,
  ]);
  const accessDenied = [state?.page.status, state?.totals.status].some(
    (status) =>
      status === "forbidden" ||
      status === "unauthorized" ||
      status === "session",
  );
  useLayoutEffect(() => {
    if (!accessDenied) return;
    discardSelection();
    inbox?.select(null);
    setSelection(null);
    setListReturn(undefined);
  }, [accessDenied, discardSelection, inbox]);
  const followedUpdate = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    if (!online || !inbox) return;
    const owner = new AbortController();
    let running = false;
    let dirty = false;
    const refresh = async () => {
      dirty = true;
      if (running) return;
      running = true;
      try {
        while (dirty && !owner.signal.aborted) {
          dirty = false;
          await inbox.checkReadState(owner.signal);
        }
      } finally {
        running = false;
      }
    };
    followedUpdate.current = refresh;
    void refresh();
    return () => {
      followedUpdate.current = undefined;
      owner.abort();
      inbox.disconnect();
    };
  }, [online, inbox]);
  useEffect(() => {
    for (const status of [state?.page.status, state?.totals.status]) {
      if (status === "session" || status === "unauthorized") {
        sessionIssue(status);
        return;
      }
    }
  }, [state?.page.status, state?.totals.status, sessionIssue]);
  const leaveThread = useCallback(() => {
    parkCurrent.current?.capture();
    parkCurrent.current = null;
    cancelOpening();
    setSelection(null);
  }, [cancelOpening]);
  const closeThread = useCallback(() => {
    // Revealing the list preserves the return that is seeking its anchor.
    reopeningRow.current = null;
    leaveThread();
    inbox?.select(null);
  }, [inbox, leaveThread]);
  function close() {
    if (inbox && visible && !paused) {
      const row = selection?.row;
      reopeningRow.current =
        row && !accessDenied && !inbox.isRootUnavailable(row.id) ? row : null;
    }
    leaveThread();
    setListReturn(undefined);
    inbox?.hide(reopeningRow.current?.id);
    setVisible(false);
    setPaused(false);
  }
  function pause() {
    setListReturn(undefined);
    parkCurrent.current?.capture();
    parkCurrent.current = null;
    cancelOpening();
    inbox?.pause();
    setPaused(true);
  }
  function resume(post: LocalPost, place: ThreadInboxPlace) {
    if (!inbox || inbox.isRootUnavailable(post.id)) return false;
    if (selection?.id !== post.id) {
      parkCurrent.current?.capture();
      parkCurrent.current = null;
      cancelOpening();
    }
    setListReturn({ place, viewportApplied: false });
    if (
      !visible ||
      paused ||
      selection?.id !== post.id ||
      inbox.getSnapshot().tab !== place.tab
    ) {
      inbox.select(post.id);
      setVisible(true);
      visited.current = true;
      void inbox.show(place.tab);
    }
    // The point read verified the thread. The list may exclude it after it was read.
    const prior = visible && selection?.id === post.id ? selection : null;
    setSelection({
      id: post.id,
      ...(prior && { row: prior.row }),
      post,
      confirmedRoot: post,
      parked: inbox.readingPlace(post.channelId, post.id) ?? prior?.parked,
      restoreFocus: true,
      issue: null,
    });
    setPaused(false);
    return true;
  }
  const place = listReturn?.place;
  const page = state?.page;
  const needsReturnPage = Boolean(
    place &&
      !listReturn?.viewportApplied &&
      state?.tab === place.tab &&
      page?.status === "ready" &&
      page.nextBefore &&
      (page.rows?.length ?? 0) < place.restoreRowLimit &&
      !page.rows?.some((row) => row.id === (place.position.id ?? place.id)),
  );
  useEffect(() => {
    if (!place || !inbox || !state) return;
    if (state.tab !== place.tab) finishListReturn(place);
    else if (needsReturnPage) void inbox.loadMore();
  }, [inbox, place, state, needsReturnPage, finishListReturn]);
  function show(onPresent?: () => void) {
    if (!inbox || (visible && !paused)) return false;
    if (paused) {
      closeThread();
      inbox.hide();
      setPaused(false);
    }
    const present = () => {
      onPresent?.();
      setVisible(true);
    };
    const { page, tab } = inbox.getSnapshot();
    const previous = reopeningRow.current;
    const row =
      previous && !inbox.isRootUnavailable(previous.id)
        ? (page.rows?.find(({ id }) => id === previous.id) ?? previous)
        : null;
    if (row?.post) void choose(row, undefined, present, true);
    else {
      present();
      inbox.select(null);
    }
    void inbox.show(tab, visited.current);
    visited.current = true;
    return Boolean(row?.post);
  }
  const readRoot = useCallback(
    async (request: Opening) => {
      if (!inbox) return;
      const {
        id,
        channelId,
        controller: { signal },
      } = request;
      const observeRoot = inbox.beginRootRead();
      try {
        if (!connected.current) throw Error("Offline");
        const found = await inspectPostTarget(
          connection,
          { kind: "post", id },
          teamId,
          signal,
        );
        if (signal.aborted || inbox.isRootUnavailable(id)) return;
        if (
          found.kind !== "ready" ||
          found.teamId !== teamId ||
          found.post.id !== id ||
          found.post.channelId !== channelId ||
          found.post.rootId !== null
        ) {
          hideRoot(id, found.kind === "archived" ? "limited" : "forbidden");
          return;
        }
        observeRoot(found.post);
        setSelection((prior) =>
          prior?.id === id && prior.opening
            ? { ...prior, opening: false, confirmedRoot: found.post }
            : prior,
        );
      } catch (error) {
        if (signal.aborted) return;
        const issue = workspaceFailure(error, "network");
        if (issue === "session" || issue === "unauthorized") {
          discardSelection(id);
          setSelection((prior) => (prior?.id === id ? null : prior));
          sessionIssue(issue);
        } else if (issue === "forbidden") hideRoot(id, issue);
        else {
          setSelection((prior) => {
            if (prior?.id !== id || !prior.opening) return prior;
            return {
              ...prior,
              post: prior.localReady === false ? null : prior.post,
              opening: false,
              refreshing: false,
              issue,
            };
          });
        }
      } finally {
        if (opening.current === request) opening.current = null;
      }
    },
    [inbox, teamId, connection, hideRoot, discardSelection, sessionIssue],
  );
  function choose(
    row: ThreadInboxRow,
    offset?: number,
    onOpen?: () => void,
    returning = false,
  ) {
    if (!inbox) return;
    const removedRoot = row.removedRoot && inbox.removedRoot(row.id);
    const address = removedRoot ?? row.post;
    if (!address || (!removedRoot && inbox.isRootUnavailable(row.id))) return;
    if (preparing.current?.id === row.id) return;
    preparing.current?.controller.abort();
    preparing.current = null;
    if (
      selection?.id === row.id &&
      !selection.issue &&
      (selection.row || selection.confirmedRoot)
    )
      return;
    const present = () => {
      preparing.current = null;
      opening.current?.controller.abort();
      opening.current = request;
      onOpen?.();
      reopeningRow.current = null;
      parkCurrent.current?.capture();
      parkCurrent.current = null;
      setListReturn(undefined);
      inbox.select(row.id);
    };
    const { id, post } = row;
    const selectionOffset = selection?.id !== id ? offset : undefined;
    const request = {
      id,
      channelId: address.channelId,
      controller: new AbortController(),
    };
    if (removedRoot) {
      present();
      setSelection({ id, row, opening: true, issue: null, selectionOffset });
      if (!connected.current) {
        opening.current = null;
        setSelection({ id, row, issue: "network" });
        return;
      }
      const { signal } = request.controller;
      const current = () =>
        !signal.aborted &&
        opening.current === request &&
        inbox.removedRoot(id) === removedRoot;
      void (async () => {
        const page = await readEventChannelHistory(
          connection,
          {
            kind: "latest",
            channelId: address.channelId,
            collapsedThreads: true,
          },
          signal,
        );
        if (!current()) return;
        if ((page.firstInaccessiblePostTime ?? 0) >= removedRoot.createAt) {
          inbox.restrictRemovedRoots(
            removedRoot.channelId,
            page.firstInaccessiblePostTime,
          );
          hideRoot(id, "limited");
          return;
        }
        const snapshot = await connection.readThreadWindow(
          {
            teamId,
            channelId: address.channelId,
            rootId: id,
            collapsedThreads: true,
            position: { kind: "latest" },
            limit: 1,
          },
          { signal },
        );
        if (!current()) return;
        if (snapshot.kind !== "unavailable" || snapshot.reason !== "deleted") {
          hideRoot(id, "forbidden");
          return;
        }
        setSelection({ id, row, removedRoot, issue: null, selectionOffset });
      })()
        .catch((error: unknown) => {
          if (!current()) return;
          const issue = workspaceFailure(error, "network");
          if (issue === "session" || issue === "unauthorized")
            sessionIssue(issue);
          if (issue === "forbidden") {
            inbox.restrictRemovedRoots(removedRoot.channelId);
            hideRoot(id, issue);
          } else setSelection({ id, row, issue });
        })
        .finally(() => {
          if (opening.current === request) opening.current = null;
        });
      return;
    }
    if (returning && parkCurrent.current?.id === id)
      parkCurrent.current.capture();
    const parked =
      inbox.readingPlace(address.channelId, id) ??
      (selection?.id === id ? selection.parked : undefined);
    const open = (localOpening?: ThreadOpeningResult) => {
      if (request.controller.signal.aborted || inbox.isRootUnavailable(id))
        return;
      present();
      setSelection({
        id,
        row,
        post,
        opening: true,
        issue: null,
        selectionOffset,
        parked,
        localOpening,
      });
      return readRoot(request);
    };
    if (!returning && (!selection || selection.id === id)) return open();
    return prepare(request, parked, open, row);
  }
  const cancelPreparation = useCallback(() => {
    preparing.current?.controller.abort();
    preparing.current = null;
  }, []);
  async function prepare(
    request: Opening,
    parked: ThreadVisitPlace | undefined,
    show: (opening?: ThreadOpeningResult) => void | Promise<void>,
    cached?: ThreadInboxRow,
  ) {
    cancelPreparation();
    preparing.current = request;
    const { channelId, id: rootId, controller } = request;
    const { signal } = controller;
    const touched = new Set<string>();
    let updatedRoot: LocalPost | undefined;
    let changed = false;
    const unsubscribe = connection.subscribeToChannelHistory(
      channelId,
      (_source, rows, _order, _dispatch, reaction, access) => {
        if (
          affectsThreadAccess(rootId, access) ||
          (!access?.length && !rows && !reaction)
        )
          changed = true;
        if (reaction) touched.add(reaction.postId);
        for (const row of rows ?? []) {
          if (row.kind === "save" && row.rootId === rootId) changed = true;
          if (
            row.id === rootId &&
            row.kind === "save" &&
            !row.rootId &&
            !row.cachedProjection
          )
            updatedRoot = mergePostObservation<LocalPost>(
              updatedRoot,
              row,
              "refresh",
            );
          if (row.id === rootId && row.kind === "remove")
            updatedRoot = undefined;
          touched.add(row.id);
        }
      },
      undefined,
      (change) => {
        if ("postId" in change) {
          if (change.rootId === rootId) changed = true;
          touched.add(change.postId);
        } else changed = true;
      },
    );
    signal.addEventListener("abort", unsubscribe, { once: true });
    try {
      let opening: ThreadOpeningResult | undefined;
      do {
        changed = false;
        touched.clear();
        opening = undefined;
        const membership = inbox?.currentMembership(rootId);
        const superseded = (snapshot?: LocalThreadWindow) => {
          if (
            changed ||
            touched.has(rootId) ||
            (snapshot?.kind === "ready" &&
              snapshot.replies.some((post) => touched.has(post.id)))
          )
            return true;
          const current = inbox?.currentMembership(rootId);
          if (current === membership) return false;
          const position = (mark: typeof membership) =>
            savedThreadPosition(parked?.place, mark ?? cached, !!mark);
          const before = position(membership);
          const after = position(current);
          return (
            before.place !== after.place ||
            before.lastViewedAt !== after.lastViewedAt
          );
        };
        try {
          const result = await readSavedThread(
            connection,
            { channelId, rootId, teamId, collapsedThreads: !!collapsedThreads },
            parked?.place,
            undefined,
            membership ?? cached,
            signal,
            "prepare",
            !!membership,
            undefined,
            superseded,
          );
          changed = superseded(result.snapshot);
          const current = inbox?.currentMembership(rootId);
          if (
            result.snapshot.kind !== "unavailable" ||
            result.snapshot.reason === "deleted"
          )
            opening = {
              result,
              ...(current && { confirmedMark: current }),
              ...(result.snapshot.kind === "missing" &&
                updatedRoot && { updatedRoot }),
            };
        } catch (error) {
          opening = { error };
        }
        if (preparing.current !== request || signal.aborted) return;
      } while (changed);
      preparing.current = null;
      // Install the pane's history listener in the same turn as accepting the snapshot.
      return flushSync(() => show(opening));
    } finally {
      signal.removeEventListener("abort", unsubscribe);
      unsubscribe();
    }
  }

  const confirmFollowing = useCallback(
    (id: string, following: boolean) => {
      if (following) void inbox?.confirmFollow();
      else void inbox?.confirmUnfollow(id);
    },
    [inbox],
  );
  const active =
    inbox && visible && !paused && !accessDenied ? selection : null;
  const resumeAccessRead = useEffectEvent(() => {
    if (active?.localReady && active.issue === "network" && active.row)
      void choose(active.row);
  });
  useEffect(() => {
    if (online) resumeAccessRead();
  }, [online]);
  const refreshing =
    active?.localReady && active.refreshing !== false ? active.id : undefined;
  useEffect(() => {
    if (!refreshing) return;
    const timer = setTimeout(() => setSlowRoot(refreshing), 1_000);
    return () => {
      clearTimeout(timer);
      setSlowRoot(undefined);
    };
  }, [refreshing]);
  const localRead = useCallback((id: string, ready: boolean) => {
    setSelection((prior) =>
      prior?.id === id &&
      prior.post &&
      (prior.localReady !== ready || prior.localOpening)
        ? {
            ...prior,
            localReady: ready,
            localOpening: undefined,
            post: !ready && prior.issue ? null : prior.post,
          }
        : prior,
    );
  }, []);
  const finishOpening = useCallback((id: string) => {
    setSlowRoot(undefined);
    setSelection((prior) =>
      prior?.id === id && prior.refreshing !== false
        ? { ...prior, refreshing: false }
        : prior,
    );
  }, []);
  const selectedRowId =
    (paused ? selection : active)?.id ??
    (reopeningDenied ? undefined : reopeningId);
  const returnViewport: "waiting" | "ready" | "applied" =
    listReturn?.viewportApplied
      ? "applied"
      : page?.status === "ready" && !needsReturnPage
        ? "ready"
        : "waiting";
  return {
    model: inbox,
    refreshAfterActivity: () => followedUpdate.current?.(),
    windows,
    state,
    opened: Boolean(inbox && visited.current),
    visible: Boolean(inbox && visible && !paused),
    cancelPreparation,
    prepareChannelThread(
      post: LocalPost,
      show: (opening?: ThreadOpeningResult) => void,
    ) {
      const request = {
        id: post.id,
        channelId: post.channelId,
        controller: new AbortController(),
      };
      return prepare(
        request,
        windows?.readingPlace(post.channelId, post.id),
        show,
      );
    },
    paused: Boolean(inbox && visible && paused),
    selectedId: inbox && !accessDenied && !denied ? selectedRowId : undefined,
    returnPlace: listReturn?.place,
    returnViewport,
    didRestoreViewport,
    finishListReturn,
    selection:
      active && denied
        ? deniedSelection(
            active,
            active.issue === "limited" ? "limited" : "forbidden",
          )
        : active,
    closeThread,
    close,
    show,
    pause,
    resume,
    choose,
    slow: active?.id !== undefined && active.id === slowRoot,
    localRead,
    finishOpening,
    registerWindow,
    confirmFollowing,
    hideRoot,
    removeOpenedRoot,
    invalidateChannel,
  };
}
