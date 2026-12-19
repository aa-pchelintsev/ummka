import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type CollectionReading,
  type CollectionReadingPlace,
  collectionReadingPlace,
} from "./CollectionScroll.tsx";
import { atListStart } from "./list-viewport.ts";
import { openMentionList } from "./mention-list.ts";
import { openPostCollection, returnedPostRemoved } from "./post-collection.ts";
import { openReactionList, waitingForReactionRows } from "./reaction-list.ts";
import type { measureTimeline } from "./timeline-viewport.ts";

type CollectionsAccount = Parameters<typeof openPostCollection>[0] &
  Parameters<typeof openMentionList>[0] &
  Parameters<typeof openReactionList>[0];
type Collection = ReturnType<typeof openPostCollection>;
type Remembered<Model> = {
  model: Model;
  place?: CollectionReadingPlace;
  currentId?: string;
};
type RestoredRow = {
  id: string;
  scroll: number;
  offset?: number;
  index?: number;
  neighbor?: number;
  openingOrder?: readonly string[];
};
type Source =
  | { kind: "all"; returnRow?: RestoredRow }
  | { kind: "pins"; channelId: string };
type Mentions = {
  kind: "mentions";
  archivedChannels: boolean;
  standalone: boolean;
};
type Reactions = { kind: "reactions"; standalone: boolean; teamId: string };
export type CollectionSource = Source | Mentions | Reactions;
type View = { key: number; opener: HTMLButtonElement } & (
  | (Source & { model: ReturnType<typeof openPostCollection> })
  | (Reactions & { model: ReturnType<typeof openReactionList> })
  | (Mentions & { model: ReturnType<typeof openMentionList> })
);
export type RowOrigin = RestoredRow & {
  channelId: string | null;
  ids: readonly string[];
  partial: boolean;
  reading: ReturnType<typeof measureTimeline> | null;
};
function reactionReadingIds(place?: CollectionReadingPlace) {
  return [place?.anchor?.id, place?.focusedId].filter((id) => id !== undefined);
}

const subscribeToNothing = () => () => {};
const empty = () => null;

export function useWorkspaceCollections(
  account: CollectionsAccount,
  online: boolean,
  archivedChannels: boolean | undefined,
  sessionIssue: (issue: "session" | "unauthorized") => void,
  closeSavedSurface: () => void,
) {
  const generation = useRef(0);
  const [view, setView] = useState<View | null>(null);
  const owned = useRef(view);
  const saved = useRef<Remembered<Collection> | null>(null);
  const pins = useRef(new Map<string, Remembered<Collection>>());
  const previousReactions = useRef<
    | (Remembered<ReturnType<typeof openReactionList>> & { teamId: string })
    | null
  >(null);
  const previousMentions = useRef<
    | (Remembered<ReturnType<typeof openMentionList>> & {
        archivedChannels: boolean;
      })
    | null
  >(null);
  const [preparingReactions, setPreparingReactions] = useState(false);
  const preparing = useRef<ReturnType<typeof openReactionList> | null>(null);
  const cancelPreparation = useCallback(() => {
    if (!preparing.current) return;
    preparing.current.close();
    preparing.current = null;
    setPreparingReactions(false);
  }, []);
  useLayoutEffect(() => {
    if (!preparingReactions) return;
    // The tooltip consumes Escape during document capture. Let it hide too.
    function cancelOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing || !preparing.current)
        return;
      event.preventDefault();
      cancelPreparation();
    }
    window.addEventListener("keydown", cancelOnEscape, true);
    return () => window.removeEventListener("keydown", cancelOnEscape, true);
  }, [preparingReactions, cancelPreparation]);
  const mentionOpener = useRef<HTMLButtonElement>(null);
  const reactionOpener = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<
    HTMLButtonElement | "reactions" | "mentions" | null
  >(null);
  useLayoutEffect(() => {
    if (view || !returnFocus.current) return;
    const target = returnFocus.current;
    returnFocus.current = null;
    if (target === "reactions")
      (reactionOpener.current ?? mentionOpener.current)?.focus();
    else if (target === "mentions") mentionOpener.current?.focus();
    else target.focus();
  }, [view]);
  const activation = useRef<{ id: string; controller: AbortController } | null>(
    null,
  );
  const origin = useRef<RowOrigin | null>(null);
  const [restore, setRestore] = useState<RestoredRow | null>(null);
  const collection =
    view?.kind === "mentions" || view?.kind === "reactions" ? null : view;
  const deniedChannels = useRef(new Set<string>());
  const remembered = !view
    ? null
    : view.kind === "all"
      ? saved.current
      : view.kind === "mentions"
        ? previousMentions.current
        : view.kind === "reactions"
          ? previousReactions.current
          : pins.current.get(view.channelId);
  const reading = useMemo<CollectionReading | undefined>(() => {
    if (!remembered || !view) return;
    let viewport: HTMLElement | null = null;
    const readingPlace = (pane: HTMLElement): CollectionReadingPlace => {
      // The first visible match can be several raw pages past the head.
      // Only a window with newer pages above it needs an anchor at zero.
      if (atListStart(pane.scrollTop) && view.kind !== "pins") {
        const snapshot = view.model.getSnapshot();
        if (!("newer" in snapshot && snapshot.newer)) return { scroll: 0 };
      }
      return collectionReadingPlace(pane);
    };
    return {
      place: remembered.place,
      currentId: remembered.currentId,
      anchor() {
        return viewport
          ? readingPlace(viewport).anchor?.id
          : remembered.place?.anchor?.id;
      },
      attach(pane) {
        viewport = pane;
        if (view.kind === "reactions")
          view.model.trackReading(() => {
            const place = waitingForReactionRows(view.model.getSnapshot())
              ? remembered.place
              : collectionReadingPlace(pane);
            return reactionReadingIds(place);
          });
        return () => {
          viewport = null;
          if (view.kind === "reactions") {
            view.model.trackReading();
            const { items, status } = view.model.getSnapshot();
            if (!items.length && status !== "ready") return;
          }
          const snapshot = remembered.model.getSnapshot();
          if (!("value" in snapshot ? snapshot.value : snapshot.hasResponse))
            return;
          remembered.place = readingPlace(pane);
          if (
            "retainReading" in remembered.model &&
            view.kind !== "pins" &&
            owned.current !== view
          )
            remembered.model.retainReading(remembered.place.anchor?.id);
        };
      },
    };
  }, [view, remembered]);
  const mentions = view?.kind === "mentions" ? view : null;
  const state = useSyncExternalStore(
    collection?.model.subscribe ?? subscribeToNothing,
    collection?.model.getSnapshot ?? empty,
  );
  const mentionState = useSyncExternalStore(
    mentions?.model.subscribe ?? subscribeToNothing,
    mentions?.model.getSnapshot ?? empty,
  );
  const reactions = view?.kind === "reactions" ? view : null;
  const reactionState = useSyncExternalStore(
    reactions?.model.subscribe ?? subscribeToNothing,
    reactions?.model.getSnapshot ?? empty,
  );
  const failure =
    state?.status ?? mentionState?.status ?? reactionState?.status;
  useLayoutEffect(() => {
    if (
      remembered &&
      (failure === "forbidden" ||
        failure === "unauthorized" ||
        failure === "session")
    ) {
      remembered.place = undefined;
      remembered.currentId = undefined;
    }
  }, [remembered, failure]);
  const reported = useRef<View | null>(null);
  useEffect(() => {
    if (
      view &&
      view === owned.current &&
      view !== reported.current &&
      (failure === "session" || failure === "unauthorized") &&
      view.model.getSnapshot().status === failure
    ) {
      reported.current = view;
      sessionIssue(failure);
    }
  }, [view, failure, sessionIssue]);
  useLayoutEffect(() => {
    if (!online) {
      activation.current?.controller.abort();
      activation.current = null;
    }
  }, [online]);
  useEffect(() => {
    if (view?.kind === "reactions") {
      view.model.setOnline(online);
      return;
    }
    if (!view || !online) return;
    if (view.kind === "pins") {
      void view.model.refresh();
      return;
    }
    if (view.kind === "mentions" || !view.returnRow) {
      void view.model.revalidate(reading?.anchor());
      return;
    }
    const { model, returnRow } = view;
    const stop = model.subscribe(() => {
      if (owned.current !== view) return;
      const snapshot = model.getSnapshot();
      if (snapshot.status !== "ready") return;
      if (
        snapshot.value?.items.some(({ id }) => id === returnRow.id) ||
        returnedPostRemoved(snapshot, returnRow.id, returnRow.index) ||
        snapshot.continuation === "none"
      ) {
        stop();
      } else if (snapshot.continuation === "available") {
        void model.loadMore();
      }
    });
    void model.refresh(returnRow.id);
    return stop;
  }, [view, online, reading]);
  useLayoutEffect(
    () => () => {
      preparing.current?.close();
      preparing.current = null;
      activation.current?.controller.abort();
      owned.current = null;
      for (const { model } of pins.current.values()) model.close();
      pins.current.clear();
      saved.current?.model.close();
      previousReactions.current?.model.close();
      previousReactions.current = null;
      previousMentions.current?.model.close();
      saved.current = null;
      previousMentions.current = null;
      deniedChannels.current.clear();
    },
    [],
  );
  const abort = useCallback(() => {
    const active = activation.current;
    activation.current = null;
    active?.controller.abort();
    return active?.id;
  }, []);
  const close = useCallback(
    (focus = true) => {
      cancelPreparation();
      if (!owned.current) return;
      abort();
      const previous = owned.current;
      owned.current = null;
      previous.model.suspend();
      if (previous.kind === "all") closeSavedSurface();
      origin.current = null;
      setRestore(null);
      returnFocus.current = !focus
        ? null
        : previous.kind === "reactions" || previous.kind === "mentions"
          ? previous.kind
          : previous.opener;
      setView(null);
    },
    [abort, closeSavedSurface, cancelPreparation],
  );
  const retainPins = useCallback(
    (
      allowed: ReadonlySet<string> | undefined,
      deniedChannel: string | null,
    ) => {
      if (!allowed && !deniedChannel) return;
      for (const [channelId, entry] of pins.current) {
        if (channelId !== deniedChannel && (!allowed || allowed.has(channelId)))
          continue;
        pins.current.delete(channelId);
        entry.model.close();
        const active = owned.current;
        if (active?.kind === "pins" && active.channelId === channelId)
          close(false);
      }
    },
    [close],
  );
  useLayoutEffect(() => {
    const remembered = previousMentions.current;
    if (!remembered || remembered.archivedChannels === archivedChannels) return;
    if (owned.current?.kind === "mentions") close();
    remembered.model.close();
    previousMentions.current = null;
  });
  async function show(
    source: CollectionSource,
    opener: HTMLButtonElement,
    beforeOpen?: () => void,
  ) {
    cancelPreparation();
    const owner = { key: ++generation.current, opener };
    let next: View;
    if (source.kind === "reactions") {
      // The current model may still own a result's Back route. Prepare a
      // separate visit so cancellation leaves its rows and origin intact.
      const previous =
        previousReactions.current?.teamId === source.teamId
          ? previousReactions.current
          : undefined;
      const model = openReactionList(
        account,
        source.teamId,
        previous?.model.pageCount,
      );
      preparing.current = model;
      for (const id of deniedChannels.current) model.setChannelDenied(id, true);
      const local = model.beginVisit(
        online,
        reactionReadingIds(previous?.place),
      );
      // Keep the current surface during a quick SQLite read. A stalled read
      // must still let the user reach the panel and its close button.
      setPreparingReactions(true);
      let timer: number | undefined;
      await Promise.race([
        local,
        new Promise<void>((resolve) => {
          timer = window.setTimeout(resolve, 300);
        }),
      ]);
      window.clearTimeout(timer);
      if (preparing.current !== model) return false;
      preparing.current = null;
      setPreparingReactions(false);
      previousReactions.current?.model.close();
      previousReactions.current = { ...previous, teamId: source.teamId, model };
      next = { ...owner, ...source, model };
    } else if (source.kind === "mentions") {
      previousMentions.current ??= {
        archivedChannels: source.archivedChannels,
        model: openMentionList(account, source.archivedChannels),
      };
      next = { ...owner, ...source, model: previousMentions.current.model };
    } else if (source.kind === "all") {
      saved.current ??= { model: openPostCollection(account, { kind: "all" }) };
      next = { ...owner, ...source, model: saved.current.model };
    } else {
      let remembered = pins.current.get(source.channelId);
      if (!remembered) {
        remembered = { model: openPostCollection(account, source) };
        pins.current.set(source.channelId, remembered);
      }
      next = { ...owner, ...source, model: remembered.model };
    }
    beforeOpen?.();
    close(false);
    returnFocus.current = null;
    if (next.kind !== "pins" && next.kind !== "reactions") {
      for (const id of deniedChannels.current)
        next.model.setChannelDenied(id, true);
    }
    owned.current = next;
    if (source.kind === "all" && source.returnRow) setRestore(source.returnRow);
    setView(next);
    return true;
  }
  const setChannelDenied = useCallback((id: string, denied: boolean) => {
    if (denied) deniedChannels.current.add(id);
    else if (!deniedChannels.current.delete(id)) return;
    saved.current?.model.setChannelDenied(id, denied);
    previousReactions.current?.model.setChannelDenied(id, denied);
    preparing.current?.setChannelDenied(id, denied);
    previousMentions.current?.model.setChannelDenied(id, denied);
  }, []);
  async function activate(
    id: string,
    open: (signal: AbortSignal) => Promise<void>,
  ) {
    if (activation.current?.id === id) return;
    abort();
    const request = new AbortController();
    activation.current = { id, controller: request };
    try {
      await open(request.signal);
    } finally {
      if (activation.current?.controller === request) activation.current = null;
    }
  }
  function rememberRow(row: RowOrigin) {
    origin.current = row;
    if (view?.kind === "reactions") view.model.retainTraversal(row.ids);
  }

  function resumeRow(
    source: CollectionSource,
    row: RowOrigin,
    opener: HTMLButtonElement,
  ) {
    if (view?.kind !== source.kind) void show(source, opener);
    origin.current = row;
  }

  function restoreRow(id: string, neighbor?: number) {
    if (!origin.current) return null;
    const row = {
      ...origin.current,
      id,
      openingOrder: view?.kind === "reactions" ? origin.current.ids : undefined,
      neighbor,
      offset: id === origin.current.id ? origin.current.offset : undefined,
    };
    if (remembered && (view?.kind === "mentions" || view?.kind === "reactions"))
      remembered.currentId = id;
    setRestore(row);
    origin.current = null;
    return row;
  }
  return {
    view,
    activity: mentions ?? reactions,
    state,
    mentionState,
    reactionState,
    reading,
    mentionOpener,
    reactionOpener,
    retainPins,
    setChannelDenied,
    open: show,
    preparingReactions,
    cancelPreparation,
    close,
    abort,
    activate,
    restore,
    restoreRow,
    rememberRow,
    resumeRow,
    getOrigin: () => origin.current,
  };
}
