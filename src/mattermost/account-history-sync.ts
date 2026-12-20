import { ResponseError } from "../../vendor/mattermost/index.js";
import type { ChannelEventNotice } from "./account-channel-events.ts";
import {
  directoryErrorCause,
  releaseErrorBody,
} from "./account-directory-error.ts";
import { backgroundQuotes, type QuoteLoad } from "./background-quotes.ts";
import { accountPostReceipts } from "./channel-event-receipts.ts";
import { historyPageSize } from "./channel-history-page.ts";
import type {
  ChannelRefreshRequest,
  HistoryPageReceipt,
} from "./channel-history-refresh.ts";
import type {
  applyPostEventHistory,
  HistoryPostAddress,
  PostEventWrite,
} from "./channel-post-event-history.ts";
import type { ChannelPostChange } from "./channel-post-records.ts";
import { temporaryHistoryFailure } from "./history-read-failure.ts";
import { PostObservationSuperseded } from "./message-anchors.ts";
import { waitForActiveRead } from "./read-reconciliation.ts";
import {
  historyRetryAfter,
  type ThreadHistoryAddress,
} from "./thread-history-sync.ts";

type UnreadContinuation = {
  postId: string | null;
  oldest: number;
  windowId: string;
};
type Catalog = {
  collapsed: boolean;
  channels: Map<string, string>;
  sharedTeams?: Map<string, string[]>;
  visits: Map<string, { at: number; unread: boolean }>;
  threads: Map<string, ThreadHistoryAddress>;
};
function activityTeams(state: Catalog, id: string) {
  const first = state.channels.get(id);
  return first ? (state.sharedTeams?.get(id) ?? [first]) : [];
}
type MembershipProbe = { signal: AbortSignal; accepted?: string };
function rateLimitedResponse(error: unknown) {
  return error instanceof ResponseError && error.response.status === 429;
}
type Work = HistoryPostAddress & { revision: string };
type Boundary = {
  updated: number;
  ids: string[];
  incomplete?: boolean;
  threads?: Record<string, number>;
};
export type QueuedHistory = {
  revision: string;
  deletions: Record<string, PostEventWrite>;
};
export type ReactionWork = Pick<Work, "channelId" | "postId" | "revision"> & {
  action: "done" | "dirty" | "hidden" | "exact" | "body";
  peer: boolean;
};
type ReactionBaseline = {
  captured: number;
  recovered: number;
  membership: string;
};
type Store = {
  pendingReactions(
    except: string[],
    exceptPosts: string[],
  ): Promise<ReactionWork[]>;
  finishReaction(row: ReactionWork, ownershipOnly?: boolean): Promise<boolean>;
  queue(changes: HistoryPostAddress[]): Promise<QueuedHistory>;
  pending(except: string[]): Promise<Work[]>;
  finish(row: Work): Promise<unknown>;
  forget(channelId: string): Promise<unknown>;
  retain(channels: string[]): Promise<unknown>;
  checkpoint(channelId: string, collapsed: boolean): Promise<Boundary | null>;
  advance(
    channelId: string,
    collapsed: boolean,
    expected: Boundary | null,
    next: Boundary,
  ): Promise<boolean>;
  unreadContinuation(
    channelId: string,
    collapsed: boolean,
    lastViewedAt: number,
  ): Promise<UnreadContinuation | null>;
  oldestMember(channelId: string, collapsed: boolean): Promise<number | null>;
  oldestThreadMember(address: ThreadHistoryAddress): Promise<number | null>;
  members(
    channelId: string,
    rootId: string | null,
    after: string,
  ): Promise<SavedBody[]>;
};
type SavedBody = { id: string; reply: boolean };
type Owner = {
  quote: QuoteLoad;
  probeReaction(
    row: ReactionWork,
    signal: AbortSignal,
    onPeer: () => void,
  ): Promise<boolean>;
  reaction(row: ReactionWork, signal: AbortSignal): Promise<void>;
  captureActivity(teamId: string): Promise<ReactionBaseline | undefined>;
  initializeActivity(
    teamId: string,
    snapshot: ReactionBaseline,
  ): Promise<boolean>;
  catalog(signal: AbortSignal): Promise<Catalog>;
  isMember(
    teamId: string,
    channelId: string,
    signal: AbortSignal,
  ): Promise<boolean>;
  confirmAbsent(
    teamId: string,
    channelId: string,
    signal: AbortSignal,
  ): Promise<boolean>;
  following(
    address: ThreadHistoryAddress,
    signal: AbortSignal,
  ): Promise<boolean>;
  page(
    request: ChannelRefreshRequest,
    signal: AbortSignal,
  ): Promise<HistoryPageReceipt & { cutoff?: number }>;
  post(
    channelId: string,
    changes: HistoryPostAddress[],
    signal: AbortSignal,
  ): ReturnType<typeof applyPostEventHistory>;
  tail(channelId: string, collapsed: boolean): Promise<string | undefined>;
  verifyPost(
    channelId: string,
    postId: string,
    signal: AbortSignal,
  ): Promise<void>;
  thread(
    address: ThreadHistoryAddress,
    refresh: boolean,
    verify?: boolean,
  ): Promise<void>;
  summary(address: ThreadHistoryAddress, owner?: AbortSignal): Promise<void>;
  resumeVisit(address: ThreadHistoryAddress): Promise<void>;
  cancel(
    test: (address: ThreadHistoryAddress, fromVisit: boolean) => boolean,
  ): ThreadHistoryAddress[];
};

export function accountHistorySync(
  store: Store,
  owner: Owner,
  lifetime: AbortSignal,
) {
  const receipts = accountPostReceipts();
  const quotes = backgroundQuotes(owner.quote);
  let registration: Promise<void> = Promise.resolve();
  let catalog: Catalog | undefined;
  let catalogRevision = 0;
  let viewsDuringCatalog: Map<string, number> | undefined;
  let journalQueued = false;
  let reactionsPending = false;
  const waitingForHistory = new Set<string>();
  let historyRevision = 0;
  // Only a signed catalog requested after the event can confirm exclusion.
  let unknownThrough = 0n;
  let catalogThrough = 0n;
  let reactionTurn: AbortController | undefined;
  let sharedReaction: Promise<void> | undefined;
  let reactionRetry: ReturnType<typeof setTimeout> | undefined;
  const deferredReactions = new Map<
    string,
    {
      channelId: string;
      at: number;
      delay?: number;
      peer: boolean;
      ownershipRevision?: string;
    }
  >();
  let notifyCatalogWait: (() => void) | undefined;
  // The account stays online while a membership refresh replaces its worker.
  let connected = false;
  let connection: AbortController | undefined;
  let running: Promise<void> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let backoff = 1000;
  let retryAt = 0;
  let rateLimited = false;
  const channelChecks = new Map<
    string,
    { controller: AbortController; capped: boolean }
  >();
  function cancelChannelChecks(channelId: string) {
    channelChecks.get(channelId)?.controller.abort();
    channelChecks.delete(channelId);
  }
  function finishChannelChecks(channelId: string, controller: AbortController) {
    const check = channelChecks.get(channelId);
    if (check?.controller !== controller) return;
    channelChecks.delete(channelId);
    if (check.capped && baseline.size && !reactionsPending && !reactionTurn) {
      reactionsPending = true;
      wake();
    }
  }
  function retainChannelChecks(previous: Catalog | undefined, state: Catalog) {
    if (!channelChecks.size) return;
    // Both full deltas and capped scans partition work by subscription.
    // An unrelated catalog retry must not re-enqueue the same summaries.
    for (const id of channelChecks.keys()) {
      if (
        !state.collapsed ||
        !state.channels.has(id) ||
        state.channels.get(id) !== previous?.channels.get(id)
      )
        cancelChannelChecks(id);
    }
    if (!previous || !channelChecks.size) return;
    for (const [id, address] of previous.threads)
      if (!state.threads.has(id)) cancelChannelChecks(address.channelId);
    for (const [id, address] of state.threads)
      if (!previous.threads.has(id)) cancelChannelChecks(address.channelId);
  }
  let activeChannel: { id: string; controller: AbortController } | undefined;
  let journalHead: typeof activeChannel;
  let queueGeneration: number | undefined;
  let requested = false;
  let recover = false;
  // Keep the first snapshot across interruptions of this account sweep.
  const baseline = new Map<string, ReactionBaseline>();
  const interruptedVisits = new Map<string, ThreadHistoryAddress>();
  const refreshRoots = new Map<string, string>(); // root ID → channel ID
  const verifyRoots = new Set<string>();
  function discussion(state: Catalog, channelId: string, rootId: string) {
    const teamId = state.channels.get(channelId);
    if (!teamId || !state.collapsed || state.threads.has(rootId)) return;
    return { teamId, channelId, rootId, collapsedThreads: true };
  }
  function summary(
    state: Catalog,
    channelId: string,
    rootId: string,
    source: "live" | "recovery" = "live",
  ) {
    const address = discussion(state, channelId, rootId);
    if (!address) return;
    const active = connection;
    const pending = owner.summary(address);
    void pending.catch((error) => {
      if (
        !active ||
        active !== connection ||
        active.signal.aborted ||
        (source === "live" && error?.name === "AbortError") ||
        !catalog ||
        !discussion(catalog, channelId, rootId)
      )
        return;
      // Reconcile a cancelled batch after a root deletion while the channel
      // stays active. A disconnect instead leaves replay to the next catalog.
      if (source === "recovery") recover = true;
      else refreshRoots.set(rootId, channelId);
      later(error);
    });
    return pending;
  }
  const activeFills = new Map<string, Promise<void>>();
  function prepare(
    address: ThreadHistoryAddress,
    refresh = true,
    verify = false,
  ) {
    const active = connection;
    const pending = verify
      ? owner.thread(address, refresh, true)
      : owner.thread(address, refresh);
    if (activeFills.get(address.rootId) === pending) return pending;
    activeFills.set(address.rootId, pending);
    void pending
      .catch((error) => {
        if (
          active &&
          active === connection &&
          !active.signal.aborted &&
          catalog?.threads.has(address.rootId)
        ) {
          refreshRoots.set(address.rootId, address.channelId);
          if (verify) verifyRoots.add(address.rootId);
          later(error);
        }
      })
      .finally(() => {
        if (activeFills.get(address.rootId) === pending)
          activeFills.delete(address.rootId);
      });
    return pending;
  }
  async function saveThreadMark(
    address: ThreadHistoryAddress,
    mark: number,
    signal: AbortSignal,
  ) {
    const { channelId, collapsedThreads, rootId } = address;
    const previous = await store.checkpoint(channelId, collapsedThreads);
    signal.throwIfAborted();
    if (!previous || (previous.threads?.[rootId] ?? 0) >= mark) return;
    // Losing the compare-and-swap only widens the next signed delta.
    await store.advance(channelId, collapsedThreads, previous, {
      ...previous,
      threads: { ...previous.threads, [rootId]: mark },
    });
  }
  // A body can outlive its membership in the signed window. Keep one page of
  // IDs and advance only after a successful check so retries revisit that ID.
  function savedBodyChecks(
    channelId: string,
    rootId: string | null,
    confirmed: ReadonlySet<string>,
    signal: AbortSignal,
    channel?: {
      state: Catalog;
      summaries: boolean;
      yieldToJournal: () => Promise<void>;
    },
  ) {
    let after = "";
    let remaining: SavedBody[] = [];
    return async function checkNext() {
      signal.throwIfAborted();
      if (!remaining.length) {
        const rows = await store.members(channelId, rootId, after);
        signal.throwIfAborted();
        if (!rows.length) return true;
        after = rows[rows.length - 1].id;
        remaining = rows.filter(({ id, reply }) => {
          if (confirmed.has(id)) return false;
          if (!channel) return true;
          return (
            channel.summaries ===
            Boolean(!reply && discussion(channel.state, channelId, id))
          );
        });
      }
      if (remaining.length) {
        await channel?.yieldToJournal();
        signal.throwIfAborted();
        const { id } = remaining[0];
        if (channel?.summaries) {
          const address = discussion(channel.state, channelId, id);
          if (!address) {
            remaining.shift();
            return false;
          }
          try {
            await owner.summary(address, signal);
          } catch (error) {
            // Deleting this root cancels only its own check.
            if (
              signal.aborted ||
              !(error instanceof DOMException && error.name === "AbortError")
            )
              throw error;
          }
        } else await owner.verifyPost(channelId, id, signal);
        remaining.shift();
      }
      return false;
    };
  }
  async function verifyChannelBodies(
    channelId: string,
    state: Catalog,
    confirmed: ReadonlySet<string>,
    signal: AbortSignal,
    yieldToJournal: () => Promise<void>,
    generation: number | undefined,
  ) {
    // A replacement queue can arrive before this sweep registers a scan.
    // Only its own pages can exclude bodies from the new verification.
    if (generation !== queueGeneration) return;
    if (!state.collapsed) {
      const next = savedBodyChecks(channelId, null, confirmed, signal, {
        state,
        summaries: false,
        yieldToJournal,
      });
      while (!(await next())) signal.throwIfAborted();
      return;
    }
    const controller = new AbortController();
    channelChecks.set(channelId, { controller, capped: true });
    const active = AbortSignal.any([signal, controller.signal]);
    // Each cursor holds one SQLite page and one outstanding read. A retry
    // stays at that row even if the catalog or the other pass is unavailable.
    async function pass(summaries: boolean) {
      const next = savedBodyChecks(channelId, null, confirmed, active, {
        state,
        summaries,
        async yieldToJournal() {
          if (journalQueued && running) await running;
        },
      });
      let delay = 1000;
      let due = 0;
      while (!active.aborted) {
        const wait = Math.max(due, rateLimited ? retryAt : 0) - Date.now();
        if (wait > 0) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(done, wait);
            function done() {
              clearTimeout(timer);
              active.removeEventListener("abort", done);
              resolve();
            }
            active.addEventListener("abort", done, { once: true });
          });
          continue;
        }
        try {
          if (await next()) return;
          delay = 1000;
        } catch (error) {
          if (active.aborted) return;
          if (rateLimitedResponse(error)) later(error);
          else if (error instanceof ResponseError) {
            void releaseErrorBody(error);
            if ([403, 404].includes(error.response.status)) {
              recover = true;
              later();
            }
          }
          due = Date.now() + delay;
          delay = Math.min(delay * 2, 60000);
        }
      }
    }
    void Promise.all([pass(false), pass(true)]).then(() =>
      finishChannelChecks(channelId, controller),
    );
  }
  async function readRecoveryPage(
    state: Catalog,
    query: ChannelRefreshRequest,
    signal: AbortSignal,
  ) {
    const { channelId } = query;
    const receipt = await owner.page(query, signal);
    signal.throwIfAborted();
    // The persisted recovery cursor can be deliberately lower for a
    // disjoint cache or a cut page. Keep the signed page time separately.
    if (baseline.size)
      for (const team of activityTeams(state, channelId)) {
        const initial = baseline.get(team);
        if (initial)
          initial.recovered = Math.max(initial.recovered, receipt.updated);
      }
    return receipt;
  }

  // The oldest rows of the single window containing the signed channel head
  // are a durable continuation, even if a separate unread window exists.
  async function extendUnreadWindow(
    channelId: string,
    state: Catalog,
    previous: UnreadContinuation | null,
    signal: AbortSignal,
  ) {
    const at = state.visits.get(channelId)?.at;
    if (at === undefined) return;
    const edge = await store.unreadContinuation(channelId, state.collapsed, at);
    signal.throwIfAborted();
    if (
      !edge ||
      (previous?.windowId === edge.windowId &&
        edge.oldest === previous.oldest &&
        (edge.postId === null) === (previous.postId === null))
    )
      return;
    await readRecoveryPage(
      state,
      {
        channelId,
        collapsedThreads: state.collapsed,
        ...(edge.postId === null
          ? { kind: "latest" as const }
          : { kind: "before" as const, postId: edge.postId }),
        perPage: historyPageSize,
      },
      signal,
    );
    return edge;
  }

  async function refreshChannel(
    channelId: string,
    state: Catalog,
    signal: AbortSignal,
    yieldToJournal: () => Promise<void>,
  ) {
    if (channelChecks.has(channelId)) return;
    const generation = queueGeneration;
    const collapsedThreads = state.collapsed;
    const scope = { channelId, collapsedThreads };
    const readPage = async (query: ChannelRefreshRequest) => {
      await yieldToJournal();
      signal.throwIfAborted();
      return readRecoveryPage(state, query, signal);
    };
    let boundary = await store.checkpoint(channelId, collapsedThreads);
    const checkpoint = async (
      receipt: HistoryPageReceipt,
      threads?: Record<string, number>,
    ) => {
      const updated = Math.max(receipt.updated, boundary?.updated ?? 0);
      const ids = new Set(boundary?.updated === updated ? boundary.ids : []);
      for (const row of receipt.changes)
        if (row.version === updated) ids.add(row.id);
      const next: Boundary = { updated, ids: [...ids].sort() };
      if (threads && Object.keys(threads).length) next.threads = threads;
      signal.throwIfAborted();
      if (!(await store.advance(channelId, collapsedThreads, boundary, next)))
        throw new PostObservationSuperseded();
      return next;
    };
    let cutHead: HistoryPageReceipt | undefined;
    if (!boundary?.updated) {
      // Older formats may contain disjoint windows and separately saved point reads.
      const earliest = await store.oldestMember(channelId, collapsedThreads);
      const first = await readPage({ ...scope, kind: "latest" });
      if (first.limited) {
        signal.throwIfAborted();
        const open = { ...boundary, updated: 0, ids: [], incomplete: true };
        if (!(await store.advance(channelId, collapsedThreads, boundary, open)))
          throw new PostObservationSuperseded();
        boundary = open;
        cutHead = first;
      } else
        boundary = await checkpoint(
          {
            ...first,
            updated:
              earliest === null
                ? first.updated
                : Math.min(first.updated || earliest, earliest),
          },
          boundary?.threads,
        );
    }
    const threadMarks: Record<string, number> = Object.create(null);
    const fills = new Map<string, Promise<void>>();
    const ready = new Set<string>();
    function track(id: string, fill: Promise<void>) {
      ready.delete(id);
      fills.set(id, fill);
      void fill.then(
        () => {
          if (fills.get(id) === fill) ready.add(id);
        },
        () => {},
      );
    }
    for (const address of state.threads.values()) {
      if (address.channelId !== channelId) continue;
      const saved = boundary.threads?.[address.rootId];
      if (saved !== undefined) threadMarks[address.rootId] = saved;
      else {
        const earliest = await store.oldestThreadMember(address);
        threadMarks[address.rootId] = earliest ?? boundary.updated;
      }
      // A signed channel delta also covers replies. Its lower bound comes from
      // SQLite, so old thread pages can fill independently of channel recovery.
      signal.throwIfAborted();
      if (!state.threads.has(address.rootId)) continue;
      const fill = prepare(
        address,
        false,
        !boundary.updated || saved === undefined,
      );
      track(address.rootId, fill);
    }
    const mark = boundary.updated;
    // While the channel head is cut, the signed thread pages are the only
    // reconciliation evidence. A subsequent reconnect must check them again.
    if (!mark) {
      if (cutHead)
        await verifyChannelBodies(
          channelId,
          state,
          new Set(cutHead.changes.map((row) => row.id)),
          signal,
          yieldToJournal,
          generation,
        );
      return;
    }
    const tail = await owner.tail(channelId, collapsedThreads);
    const delta = await readPage({
      channelId,
      collapsedThreads: false,
      skipFetchThreads: true,
      kind: "since",
      since: Math.max(
        1,
        Object.values(threadMarks).reduce((min, t) => Math.min(min, t), mark) -
          1,
      ),
    });
    signal.throwIfAborted();
    const known = new Set(boundary.ids);
    const fresh = delta.changes.filter(
      (row) =>
        row.version > mark ||
        (row.version === mark && !known.has(row.id)) ||
        (threadMarks[row.rootId] !== undefined &&
          threadMarks[row.rootId] < mark &&
          row.version >= threadMarks[row.rootId]),
    );
    const expected = new Set(
      fresh
        .filter(
          (row) =>
            !row.deleted &&
            row.createAt >= mark &&
            (!collapsedThreads || row.id === row.rootId),
        )
        .map((row) => row.id),
    );
    const keepOpen = async () => {
      if (boundary?.incomplete || !boundary) return;
      const open = { ...boundary, incomplete: true };
      signal.throwIfAborted();
      if (!(await store.advance(channelId, collapsedThreads, boundary, open)))
        throw new PostObservationSuperseded();
      boundary = open;
    };
    // A flat capped delta confirms bodies but cannot prove that the last
    // reply of an older root was not deleted outside the returned rows.
    const confirmed = new Set<string>();
    if (delta.limited) {
      await keepOpen();
      for (const row of delta.changes)
        if (
          row.id !== row.rootId ||
          row.deleted ||
          !discussion(state, channelId, row.id)
        )
          confirmed.add(row.id);
    }
    if (delta.limited || expected.size) {
      let page = await readPage({ ...scope, kind: "latest" });
      let previousTime = Infinity;
      for (;;) {
        for (const row of page.changes) {
          expected.delete(row.id);
          if (delta.limited) confirmed.add(row.id);
        }
        if (
          page.limited ||
          page.order.length < historyPageSize ||
          (!expected.size && tail && page.order.includes(tail)) ||
          page.oldest < mark
        )
          break;
        // A channel cursor excludes all posts created in its millisecond.
        // Pivot inside the page to include older, already known members.
        const pivot = [...page.changes]
          .reverse()
          .find((row) => row.createAt > page.oldest);
        if (!pivot || pivot.createAt >= previousTime) break;
        previousTime = pivot.createAt;
        page = await readPage({ ...scope, kind: "before", postId: pivot.id });
      }
    }
    if (delta.limited) {
      await verifyChannelBodies(
        channelId,
        state,
        confirmed,
        signal,
        yieldToJournal,
        generation,
      );
      for (const address of state.threads.values())
        if (address.channelId === channelId) prepare(address, false, true);
      return;
    }
    if (generation !== queueGeneration || signal.aborted) return;
    const summaries: Promise<void>[] = [];
    if (collapsedThreads) {
      const changed = new Set(
        fresh
          .filter(
            (row) =>
              row.id !== row.rootId && (row.deleted || row.createAt >= mark),
          )
          .map((row) => row.rootId),
      );
      for (const id of changed) {
        const pending = summary(state, channelId, id, "recovery");
        if (pending) summaries.push(pending);
      }
    }
    for (const id of new Set(fresh.map((row) => row.rootId))) {
      const address = state.threads.get(id);
      if (address) track(id, prepare(address, true));
    }
    if (expected.size) {
      await keepOpen();
      return;
    }
    const nextMarks = { ...boundary.threads };
    async function finishRecovery() {
      // A replacement queue keeps the connection alive and can reuse the
      // same open checkpoint. Its gap needs its own signed verification.
      if (generation !== queueGeneration) return;
      for (const id of ready)
        nextMarks[id] = Math.max(threadMarks[id], mark, delta.updated);
      await checkpoint(delta, nextMarks);
      // A held or failed fill must neither block the channel journal nor certify
      // that root. A later successful completion can advance just its own mark.
      for (const [id, fill] of fills) {
        if (nextMarks[id] === Math.max(threadMarks[id], mark, delta.updated))
          continue;
        const address = state.threads.get(id);
        if (!address) continue;
        void fill
          .then(async () => {
            if (
              !signal.aborted &&
              generation === queueGeneration &&
              catalog?.threads.has(id)
            )
              await saveThreadMark(
                address,
                Math.max(threadMarks[id], mark, delta.updated),
                signal,
              );
          })
          .catch(() => {});
      }
    }
    // A slow summary must not block other channels or a live receipt. If the
    // account disconnects, replay this delta before advancing its watermark.
    if (!summaries.length) return finishRecovery();
    const controller = new AbortController();
    channelChecks.set(channelId, { controller, capped: false });
    void Promise.all(summaries)
      .then(
        async () => {
          if (signal.aborted || controller.signal.aborted) return;
          await finishRecovery();
          finishChannelChecks(channelId, controller);
        },
        () => {
          // The failed summary schedules its own recovery sweep.
          if (!controller.signal.aborted && !signal.aborted)
            cancelChannelChecks(channelId);
        },
      )
      .catch((error) => {
        if (!signal.aborted && !controller.signal.aborted) {
          cancelChannelChecks(channelId);
          recover = true;
          later(error);
        }
      });
  }
  // The directory can be waiting for a visible sidebar on a different team.
  // Keep one journal reader and recheck each prior membership before serving it.
  async function readCatalogWithJournal(
    signal: AbortSignal,
    previous: Catalog,
    readJournal: (active: AbortSignal, probe: MembershipProbe) => Promise<void>,
  ) {
    const controller = new AbortController();
    const active = AbortSignal.any([signal, controller.signal]);
    const request = owner.catalog(active);
    const checking = new AbortController();
    const probe: MembershipProbe = {
      signal: AbortSignal.any([signal, checking.signal]),
    };
    const accepted = new AbortController();
    const reading = AbortSignal.any([signal, accepted.signal]);
    let resume: (() => void) | undefined;
    const notify = () => resume?.();
    function finish(next?: Catalog) {
      if (
        !next ||
        next.collapsed !== previous.collapsed ||
        (probe.accepted && !next.channels.has(probe.accepted))
      )
        accepted.abort();
      checking.abort();
      notify();
    }
    void request.then(finish, () => finish());
    notifyCatalogWait = notify;
    signal.addEventListener("abort", notify, { once: true });
    try {
      while (!checking.signal.aborted) {
        signal.throwIfAborted();
        if (journalQueued) await readJournal(reading, probe);
        signal.throwIfAborted();
        if (!checking.signal.aborted && !journalQueued)
          await new Promise<void>((resolve) => {
            resume = resolve;
          });
      }
      return await request;
    } catch (error) {
      // The completed catalog owns the next pass over any unfinished rows.
      if (
        checking.signal.aborted &&
        !signal.aborted &&
        (error === probe.signal.reason || error === reading.reason)
      )
        return await request;
      throw error;
    } finally {
      if (!checking.signal.aborted) controller.abort();
      notifyCatalogWait = undefined;
      signal.removeEventListener("abort", notify);
    }
  }
  async function confirmJournalMembership(
    team: string,
    channel: string,
    signal: AbortSignal,
  ) {
    try {
      // The signed transport cancels a held request. Await its own result so a
      // rate limit already received by the generated client reaches the scheduler.
      return await owner.isMember(team, channel, signal);
    } catch (error) {
      if (rateLimitedResponse(error)) throw error;
      signal.throwIfAborted();
      const teamRefused =
        error instanceof ResponseError &&
        [403, 404].includes(error.response.status);
      if (!teamRefused && !temporaryHistoryFailure(error)) throw error;
      if (error instanceof ResponseError) void releaseErrorBody(error);
      return false;
    }
  }
  // A catalog sweep refreshes heads; a signed live head only needs its unread continuation.
  const work = new Map<string, UnreadContinuation | null | undefined>();
  async function drain(signal: AbortSignal) {
    while (requested) {
      signal.throwIfAborted();
      requested = false;
      const checking = recover;
      reactionsPending ||= checking;
      recover = false;
      let failure: { cause: unknown } | undefined;
      const deferredChannels = new Set<string>();
      const incompleteHeads = new Set<string>();
      const awaitingCatalog = new Set<string>();
      if (!catalog || checking) {
        const revision = catalogRevision;
        const viewTimes = new Map<string, number>();
        viewsDuringCatalog = viewTimes;
        const previous = catalog;
        const state = previous
          ? await readCatalogWithJournal(signal, previous, (active, probe) =>
              drainJournal(previous, active, probe),
            )
          : await owner.catalog(signal);
        signal.throwIfAborted();
        if (revision !== catalogRevision) continue;
        if (catalog && state.collapsed) {
          for (const address of catalog.threads.values()) {
            if (
              !state.threads.has(address.rootId) &&
              state.channels.has(address.channelId) &&
              (await owner.following(address, signal))
            ) {
              state.threads.set(address.rootId, address);
            }
          }
        }
        if (revision !== catalogRevision) continue;
        await store.retain([...state.channels.keys()]);
        signal.throwIfAborted();
        if (revision !== catalogRevision) continue;
        retainChannelChecks(previous, state);
        owner.cancel(
          (a, fromVisit) =>
            a.collapsedThreads !== state.collapsed ||
            (catalog?.channels.has(a.channelId) === true &&
              !state.channels.has(a.channelId)) ||
            (!fromVisit &&
              catalog?.threads.has(a.rootId) === true &&
              !state.threads.has(a.rootId)),
        );
        receipts.retain(state.channels);
        // The channel list may have been read before later websocket views.
        for (const [id, at] of viewTimes) {
          const visit = state.visits.get(id);
          if (visit) visit.at = Math.max(visit.at, at);
        }
        viewsDuringCatalog = undefined;
        catalogThrough = unknownThrough;
        catalog = state;
        quotes.retain(state.channels);
        for (const [rootId, address] of interruptedVisits) {
          interruptedVisits.delete(rootId);
          if (
            address.collapsedThreads === state.collapsed &&
            state.channels.has(address.channelId)
          )
            void owner.resumeVisit(address).catch(() => {});
        }
      }
      const state = catalog;
      if (checking) {
        const teams = new Set(
          [...state.channels.keys()].flatMap((id) => activityTeams(state, id)),
        );
        for (const teamId of baseline.keys())
          if (!teams.has(teamId)) baseline.delete(teamId);
        for (const teamId of teams) {
          if (baseline.has(teamId)) continue;
          signal.throwIfAborted();
          const snapshot = await owner.captureActivity(teamId);
          if (snapshot) baseline.set(teamId, snapshot);
        }
      }
      for (const [id, channelId] of refreshRoots) {
        refreshRoots.delete(id);
        const address = state.threads.get(id);
        const verify = verifyRoots.delete(id);
        if (address) prepare(address, true, verify);
        else summary(state, channelId, id);
      }
      async function recoverReaction(
        row: ReactionWork,
        active: AbortSignal,
        onPeer: () => void,
      ) {
        if (row.action === "body") {
          const result = await owner.probeReaction(row, active, onPeer);
          if (result) return;
        }
        active.throwIfAborted();
        try {
          // A mounted conversation may share the same exact read. Yield our
          // wait without cancelling that conversation's confirmation.
          const read = owner.reaction(row, signal);
          sharedReaction = read;
          const settle = (error?: unknown) => {
            if (sharedReaction !== read) return;
            sharedReaction = undefined;
            if (active.aborted && !signal.aborted) {
              if (rateLimitedResponse(error)) later(error);
              else {
                if (error instanceof ResponseError)
                  void releaseErrorBody(error);
                wake();
              }
            }
          };
          void read.then(() => settle(), settle);
          await waitForActiveRead(active, read);
        } catch (error) {
          if (
            !(error instanceof ResponseError) ||
            ![403, 404].includes(error.response.status)
          )
            throw error;
          await releaseErrorBody(error);
          // Access could have changed again between the two reads. A visible
          // post without a complete snapshot still needs its journal entry.
          const result = await owner.probeReaction(row, active, onPeer);
          if (!result) throw new PostObservationSuperseded();
        }
      }
      async function drainReactions(active: AbortSignal) {
        const skipped = new Set<string>();
        const failedPosts = new Set<string>();
        const unfinished = new Set<string>();
        function defer(
          postId: string,
          failed: { channelId: string; peer: boolean },
        ) {
          failedPosts.add(postId);
          // A cached peer post cannot contribute to received activity.
          if (!failed.peer)
            for (const team of activityTeams(state, failed.channelId))
              unfinished.add(team);
        }
        const checked = new Set<string>();
        const now = Date.now();
        for (const [postId, failed] of deferredReactions) {
          if (failed.at <= now || failed.ownershipRevision) continue;
          defer(postId, failed);
        }
        for (;;) {
          active.throwIfAborted();
          const revision = historyRevision;
          const rows = await store.pendingReactions(
            [...skipped],
            [...failedPosts],
          );
          active.throwIfAborted();
          if (!rows.length) {
            // A regular page may already have covered a deferred post.
            for (const id of deferredReactions.keys())
              if (!failedPosts.has(id)) deferredReactions.delete(id);
            return unfinished;
          }
          for (const row of rows) {
            active.throwIfAborted();
            const { channelId, action } = row;
            if (skipped.has(channelId)) continue;
            if (
              action !== "done" &&
              !state.channels.has(channelId) &&
              BigInt(row.revision) > catalogThrough
            ) {
              if (BigInt(row.revision) > unknownThrough)
                unknownThrough = BigInt(row.revision);
              recover = requested = true;
              skipped.add(channelId);
              continue;
            }
            const waiting = deferredReactions.get(row.postId);
            const joined = state.channels.has(channelId);
            let proof =
              joined &&
              action === "body" &&
              waiting?.ownershipRevision === row.revision
                ? waiting
                : undefined;
            try {
              if (joined && action !== "done") {
                if (action === "hidden" || (proof && proof.at > now)) {
                  // A channel commit can restore access or supply a missing body.
                  if (action === "hidden") deferredReactions.delete(row.postId);
                  failedPosts.add(row.postId);
                  waitingForHistory.add(channelId);
                  if (revision !== historyRevision)
                    reactionsPending = requested = true;
                  continue;
                }
                if (!proof && action === "body" && !checked.has(channelId)) {
                  checked.add(channelId);
                  const last = await store.checkpoint(
                    channelId,
                    state.collapsed,
                  );
                  if (last?.updated) {
                    // This probe does not establish a new channel boundary. Read
                    // the journal again to see which addresses the delta covered.
                    try {
                      await readRecoveryPage(
                        state,
                        {
                          kind: "since",
                          channelId,
                          collapsedThreads: false,
                          skipFetchThreads: true,
                          since: Math.max(1, last.updated - 1),
                        },
                        active,
                      );
                      break;
                    } catch (error) {
                      if (rateLimitedResponse(error)) throw error;
                      active.throwIfAborted();
                      if (error instanceof ResponseError)
                        void releaseErrorBody(error);
                      // The delta is an optimization. Verify this address directly.
                    }
                  }
                }
                if (!proof) {
                  await recoverReaction(row, active, () => {
                    // Ignore a late response from an abandoned turn. A result
                    // already observed survives preemption until disconnect.
                    if (active.aborted) return;
                    proof = {
                      channelId,
                      peer: true,
                      ownershipRevision: row.revision,
                      at: 0,
                    };
                    deferredReactions.set(row.postId, proof);
                  });
                }
              }
              active.throwIfAborted();
              if (proof) {
                if (!(await store.finishReaction(row, true))) {
                  // Reclassify immediately. Retry locally if the page is still pending.
                  proof.at = Date.now() + 1000;
                  continue;
                }
              } else await store.finishReaction(row);
              deferredReactions.delete(row.postId);
            } catch (error) {
              if (rateLimitedResponse(error)) throw error;
              active.throwIfAborted();
              const delay = Math.min(
                60000,
                (deferredReactions.get(row.postId)?.delay ?? 500) * 2,
              );
              // A local write failure does not invalidate the signed ownership proof.
              const failed = {
                channelId,
                peer: proof?.peer ?? row.peer,
                ownershipRevision: proof?.ownershipRevision,
                delay,
                at: Date.now() + delay,
              };
              defer(row.postId, failed);
              deferredReactions.set(row.postId, failed);
              if (error instanceof ResponseError) void releaseErrorBody(error);
            }
          }
        }
      }
      async function drainJournal(
        state: Catalog,
        signal: AbortSignal,
        probe?: MembershipProbe,
      ) {
        const skipped = probe ? awaitingCatalog : deferredChannels;
        journalQueued = false;
        for (;;) {
          signal.throwIfAborted();
          const pending = await store.pending([...skipped]);
          signal.throwIfAborted();
          if (!pending.length) break;
          const channels = new Map<string, Work[]>();
          for (const row of pending) {
            const group = channels.get(row.channelId) ?? [];
            group.push(row);
            channels.set(row.channelId, group);
          }
          for (const [channelId, rows] of channels) {
            try {
              if (probe) {
                if (probe.signal.aborted) return;
                probe.accepted = undefined;
                const team = state.channels.get(channelId);
                if (
                  !team ||
                  !(await confirmJournalMembership(
                    team,
                    channelId,
                    probe.signal,
                  ))
                ) {
                  skipped.add(channelId);
                  continue;
                }
                if (probe.signal.aborted) return;
                probe.accepted = channelId;
                signal.throwIfAborted();
              }
              if (state.channels.has(channelId)) {
                const written = await owner.post(channelId, rows, signal);
                signal.throwIfAborted();
                await registration;
                signal.throwIfAborted();
                let head: { collapsed: boolean; cutoff?: number } | undefined;
                if (
                  state.channels.has(channelId) &&
                  rows.some(
                    (r) =>
                      r.kind === "created" && (!state.collapsed || !r.rootId),
                  )
                ) {
                  const controller = new AbortController();
                  journalHead = { id: channelId, controller };
                  try {
                    const page = await owner.page(
                      {
                        kind: "latest",
                        channelId,
                        collapsedThreads: state.collapsed,
                      },
                      AbortSignal.any([signal, controller.signal]),
                    );
                    if (!controller.signal.aborted)
                      head = {
                        collapsed: state.collapsed,
                        cutoff: page.cutoff,
                      };
                  } catch (error) {
                    signal.throwIfAborted();
                    if (!controller.signal.aborted) {
                      // A refusal from the channel head applies to this workspace
                      // immediately, even while the remaining account sweep is busy.
                      if (
                        !(error instanceof ResponseError) ||
                        ![403, 404].includes(error.response.status)
                      )
                        throw error;
                      await releaseErrorBody(error);
                      receipts.commit(rows, {
                        result: { kind: "applied" },
                        changes: [],
                        refused: rows.map((r) => r.postId),
                        channelDenied: true,
                      });
                      for (const row of rows) await store.finish(row);
                      continue;
                    }
                  } finally {
                    journalHead = undefined;
                  }
                }
                signal.throwIfAborted();
                receipts.commit(rows, { ...written, head });
                // A signed head can replace the window that supplied the queued timestamp.
                if (head) work.set(channelId, null);
                for (const id of new Set(
                  rows.map((r) => r.rootId ?? r.postId),
                )) {
                  const a = state.threads.get(id);
                  if (rows.some((r) => r.postId === id && r.kind === "deleted"))
                    continue;
                  if (
                    !a &&
                    !rows.some((r) => r.rootId === id && r.kind === "created")
                  )
                    continue;
                  if (probe) refreshRoots.set(id, channelId);
                  else if (a) prepare(a);
                  else summary(state, channelId, id);
                }
              } else {
                await registration;
                receipts.commit(rows, {
                  result: { kind: "applied" },
                  changes: [],
                  refused: rows.map((r) => r.postId),
                  channelDenied: true,
                });
              }
              signal.throwIfAborted();
              for (const row of rows) await store.finish(row);
            } catch (error) {
              if (rateLimitedResponse(error)) throw error;
              signal.throwIfAborted();
              if (probe?.signal.aborted && error === probe.signal.reason)
                return;
              skipped.add(channelId);
              deferredChannels.add(channelId);
              if (error instanceof ResponseError) void releaseErrorBody(error);
              failure ??= { cause: error };
            }
          }
        }
      }
      // Preserve catalog order within each group. Live receipts are drained
      // before both, and unread continuations still rotate one page at a time.
      const heads = new Set(
        checking
          ? [...state.channels.keys()].sort(
              (a, b) =>
                Number(Boolean(state.visits.get(b)?.unread)) -
                Number(Boolean(state.visits.get(a)?.unread)),
            )
          : [],
      );
      for (const id of heads) {
        const fill = work.get(id) !== undefined || state.visits.get(id)?.unread;
        // Reinsert every head in current catalog priority. A retained fill
        // still needs its page even if another device has since read the room.
        work.delete(id);
        work.set(id, fill ? null : undefined);
      }
      await drainJournal(state, signal);
      async function yieldToJournal() {
        if (journalQueued) await drainJournal(state, signal);
      }
      for (const channelId of work.keys()) {
        await yieldToJournal();
        signal.throwIfAborted();
        if (!state.channels.has(channelId)) {
          work.delete(channelId);
          continue;
        }
        const controller = new AbortController();
        activeChannel = { id: channelId, controller };
        try {
          const active = AbortSignal.any([signal, controller.signal]);
          if (heads.delete(channelId))
            await refreshChannel(channelId, state, active, yieldToJournal);
          // Finish independent catalog checks, then let a failed live
          // receipt enter backoff before starting any more unread pages.
          if (deferredChannels.size) continue;
          const previousEdge = work.get(channelId);
          const next =
            previousEdge === undefined
              ? undefined
              : await extendUnreadWindow(
                  channelId,
                  state,
                  previousEdge,
                  active,
                );
          work.delete(channelId);
          if (next !== undefined) work.set(channelId, next);
        } catch (error) {
          signal.throwIfAborted();
          if (controller.signal.aborted) continue;
          incompleteHeads.add(channelId);
          if (error instanceof ResponseError && error.response.status === 429)
            throw error;
          if (
            error instanceof ResponseError &&
            [403, 404].includes(error.response.status)
          ) {
            await releaseErrorBody(error);
            const team = state.channels.get(channelId);
            if (team && (await owner.confirmAbsent(team, channelId, signal))) {
              signal.throwIfAborted();
              cancelChannelChecks(channelId);
              state.channels.delete(channelId);
              work.delete(channelId);
              for (const [id, a] of state.threads)
                if (a.channelId === channelId) state.threads.delete(id);
              owner.cancel((a) => a.channelId === channelId);
              await store.forget(channelId);
              receipts.retain(state.channels);
            } else {
              // A refused content read is scoped to this channel. Reconfirm
              // the catalog on retry without rejecting another channel's work.
              recover = true;
              later();
            }
            continue;
          }
          if (error instanceof ResponseError) void releaseErrorBody(error);
          failure ??= { cause: error };
        } finally {
          activeChannel = undefined;
        }
      }
      await finishReactions();
      if (failure) throw failure.cause;
      async function finishReactions() {
        // Post receipts, heads and unread continuations take precedence. A
        // reaction failure must never defer another channel or cancel receipts.
        if (requested || rateLimited || sharedReaction || !reactionsPending)
          return;
        reactionsPending = false;
        const turn = new AbortController();
        reactionTurn = turn;
        const active = AbortSignal.any([signal, turn.signal]);
        let unfinished: Set<string>;
        try {
          unfinished = await drainReactions(active);
          active.throwIfAborted();
        } catch (error) {
          signal.throwIfAborted();
          if (rateLimitedResponse(error)) throw error;
          if (turn.signal.aborted) reactionsPending = true;
          else retryReactions(Date.now() + 1000);
          return;
        } finally {
          reactionTurn = undefined;
        }
        retryReactions();
        if (requested && recover) return;
        // A complete delta already covers activity while summaries settle.
        for (const [id, check] of channelChecks)
          if (check.capped) incompleteHeads.add(id);
        // An unrelated page failure must not hold back a healthy team.
        for (const id of [...incompleteHeads, ...deferredChannels])
          for (const team of activityTeams(state, id)) unfinished.add(team);
        for (const [teamId, snapshot] of baseline) {
          if (unfinished.has(teamId)) continue;
          signal.throwIfAborted();
          const current = await owner.initializeActivity(teamId, snapshot);
          baseline.delete(teamId);
          if (!current) throw new PostObservationSuperseded();
        }
      }
    }
  }
  function retryReactions(deadline = Infinity) {
    clearTimeout(reactionRetry);
    if (deadline === Infinity) {
      for (const { at } of deferredReactions.values())
        deadline = Math.min(deadline, at);
    }
    if (deadline === Infinity) return;
    reactionRetry = setTimeout(
      () => {
        reactionRetry = undefined;
        reactionsPending = true;
        wake();
      },
      Math.max(0, deadline - Date.now()),
    );
  }
  function later(error?: unknown) {
    if (error instanceof ResponseError) void releaseErrorBody(error);
    if (!connection || lifetime.aborted) return;
    const serverWait = historyRetryAfter(error);
    const wait = Math.max(backoff, serverWait);
    const deadline = Date.now() + wait;
    if (retry && (!serverWait || deadline <= retryAt)) return;
    clearTimeout(retry);
    rateLimited = serverWait > 0;
    retryAt = deadline;
    backoff = Math.min(backoff * 2, 60000);
    retry = setTimeout(() => {
      retry = undefined;
      rateLimited = false;
      wake();
    }, wait);
  }
  function wake() {
    if (journalQueued || recover) reactionTurn?.abort();
    requested = true;
    if (running || !connection || retry) return;
    const signal = connection.signal;
    quotes.pause();
    running = drain(signal)
      .then(
        () => {
          if (!retry) backoff = 1000;
        },
        (failure) => {
          if (!signal.aborted) {
            const e = directoryErrorCause(failure);
            // The native cursor may already have acknowledged these journal
            // rows. Its open view keeps the same receipt through a retry.
            if (
              !(e instanceof PostObservationSuperseded) &&
              !(
                e instanceof ResponseError &&
                [403, 404].includes(e.response.status)
              ) &&
              !temporaryHistoryFailure(e)
            )
              receipts.cancel(e);
            recover = true;
            later(e);
          }
        },
      )
      .finally(() => {
        viewsDuringCatalog = undefined;
        running = undefined;
        if (requested && connection && !retry) wake();
        else if (connection && !rateLimited) quotes.resume();
      });
  }
  function stopDrain(departedChannel?: string) {
    quotes.invalidateCatalog();
    sharedReaction = undefined;
    clearTimeout(reactionRetry);
    // Rebuilding the catalog can restart the worker on the same connection.
    // Keep signed ownership for surviving channels, but reset retry deadlines.
    for (const [id, entry] of deferredReactions) {
      if (
        !connected ||
        !entry.ownershipRevision ||
        entry.channelId === departedChannel
      )
        deferredReactions.delete(id);
      else entry.at = 0;
    }
    waitingForHistory.clear();
    reactionRetry = undefined;
    if (!rateLimited || lifetime.aborted) {
      clearTimeout(retry);
      retry = undefined;
    }
    if (lifetime.aborted) receipts.cancel(lifetime.reason);
    connection?.abort();
    channelChecks.clear();
    connection = undefined;
  }
  function interruptRecovery() {
    stopDrain();
    for (const address of owner.cancel(() => true))
      interruptedVisits.set(address.rootId, address);
  }
  function disconnect() {
    connected = false;
    interruptRecovery();
    quotes.clear();
  }
  lifetime.addEventListener("abort", disconnect, { once: true });
  return {
    observeQuotes(changes: readonly ChannelPostChange[]) {
      if (connected) quotes.observe(changes);
    },
    historyChanged(channelId?: string) {
      if (!channelId || !connection) return;
      historyRevision++;
      if (waitingForHistory.delete(channelId)) {
        reactionsPending = true;
        wake();
      }
    },
    async reconcileVisit(address: ThreadHistoryAddress, signal: AbortSignal) {
      const { channelId, collapsedThreads, rootId } = address;
      const previous = await store.checkpoint(channelId, collapsedThreads);
      const since =
        previous?.threads?.[rootId] ??
        (await store.oldestThreadMember(address));
      if (!since) return { verify: false };
      const delta = await owner.page(
        {
          kind: "since",
          channelId,
          collapsedThreads: false,
          skipFetchThreads: true,
          since: Math.max(1, since - 1),
        },
        signal,
      );
      signal.throwIfAborted();
      if (delta.limited) {
        return {
          verify: true,
          checkNext: savedBodyChecks(
            channelId,
            rootId,
            new Set(delta.changes.map((row) => row.id)),
            signal,
          ),
        };
      }
      const updated = Math.max(since, delta.updated);
      return {
        verify: false,
        refresh: delta.changes.some(
          (row) => row.rootId === rootId && row.id !== rootId && !row.deleted,
        ),
        afterFill:
          updated !== previous?.threads?.[rootId]
            ? () => saveThreadMark(address, updated, signal)
            : undefined,
      };
    },
    freshQueue(generation: number) {
      if (queueGeneration === generation || lifetime.aborted) return;
      queueGeneration = generation;
      quotes.invalidateCatalog();
      for (const id of channelChecks.keys()) cancelChannelChecks(id);
      recover = true;
      wake();
    },
    online(ready: boolean) {
      if (!ready) {
        disconnect();
        return;
      }
      if (connected || lifetime.aborted) return;
      connected = true;
      connection = new AbortController();
      recover = true;
      wake();
    },
    async notice(notice: ChannelEventNotice) {
      if (notice.kind === "reactions") {
        // The native observer has already journaled this frame.
        reactionsPending = true;
      } else if (notice.kind === "posts") {
        const changes = notice.changes.map(
          ({ kind, rootId, postId, channelId }) => ({
            kind,
            rootId,
            postId,
            channelId,
          }),
        );
        const awaiting = receipts.track(notice.changes);
        const saving = store.queue(changes).then(
          ({ revision, deletions }) => {
            for (const receipt of awaiting) receipt.revision = revision;
            for (const [channelId, commit] of Object.entries(deletions)) {
              const rows = changes
                .filter(
                  (r) => r.channelId === channelId && r.kind === "deleted",
                )
                .map((r) => ({ ...r, revision }));
              receipts.commit(
                rows,
                commit.kind === "applied"
                  ? { result: { kind: "applied" }, changes: commit.changes }
                  : {
                      result: { kind: "applied" },
                      changes: [],
                      refused: rows.map((r) => r.postId),
                      channelDenied: true,
                    },
              );
              for (const r of rows)
                if (
                  r.rootId &&
                  (commit.kind === "applied" || catalog?.threads.has(r.rootId))
                )
                  refreshRoots.set(r.rootId, channelId);
            }
          },
          (error) => {
            receipts.cancel(error);
            throw error;
          },
        );
        registration = saving.catch(() => {});
        await saving;
        journalQueued = true;
        notifyCatalogWait?.();
        for (const r of changes)
          if (r.kind === "deleted" && !r.rootId) {
            refreshRoots.delete(r.postId);
            interruptedVisits.delete(r.postId);
            owner.cancel((a) => a.rootId === r.postId);
          }
      } else if (
        notice.kind === "ownChannelMembership" ||
        notice.kind === "threadModeChanged" ||
        notice.kind === "reconcile"
      ) {
        if (notice.kind === "ownChannelMembership") {
          stopDrain(notice.change === "left" ? notice.channelId : undefined);
          if (notice.change === "left") {
            catalog?.channels.delete(notice.channelId);
            for (const [id, address] of interruptedVisits)
              if (address.channelId === notice.channelId)
                interruptedVisits.delete(id);
            owner.cancel((a) => a.channelId === notice.channelId);
            await store.forget(notice.channelId);
          }
        } else {
          interruptRecovery();
        }
        recover = true;
        if (connected && !connection) connection = new AbortController();
      } else if (
        notice.kind === "ownReadChange" &&
        notice.scope === "channelViews"
      ) {
        for (const [id, at] of Object.entries(notice.channelTimes)) {
          if (viewsDuringCatalog)
            viewsDuringCatalog.set(
              id,
              Math.max(at, viewsDuringCatalog.get(id) ?? 0),
            );
          const visit = catalog?.visits.get(id);
          if (visit && at > visit.at) visit.at = at;
        }
        return;
      } else if (
        notice.kind === "ownReadChange" &&
        notice.scope === "channelUnread"
      ) {
        // Marking an older post unread changes the range even without a new post.
        catalogRevision++;
        recover = true;
      } else if (notice.kind === "channelStateChanged") {
        catalogRevision++;
        if (notice.archived) {
          cancelChannelChecks(notice.channelId);
          for (const task of [activeChannel, journalHead])
            if (task?.id === notice.channelId) task.controller.abort();
          catalog?.channels.delete(notice.channelId);
          quotes.retain();
          if (catalog)
            for (const [id, address] of catalog.threads)
              if (address.channelId === notice.channelId)
                catalog.threads.delete(id);
          owner.cancel(
            (a, fromVisit) => !fromVisit && a.channelId === notice.channelId,
          );
        }
        recover = true;
      } else if (notice.kind === "followedThreadsChanged") {
        if (
          notice.change === "updated" &&
          notice.address &&
          catalog?.threads.get(notice.address.threadId)?.channelId ===
            notice.address.channelId
        )
          refreshRoots.set(notice.address.threadId, notice.address.channelId);
        else {
          if (notice.change === "following") catalogRevision++;
          if (notice.change === "following" && !notice.following) {
            const address = catalog?.threads.get(notice.threadId);
            if (address) cancelChannelChecks(address.channelId);
            catalog?.threads.delete(notice.threadId);
            owner.cancel(
              (a, fromVisit) => !fromVisit && a.rootId === notice.threadId,
            );
          }
          recover = true;
        }
      } else return;
      wake();
    },
  };
}
