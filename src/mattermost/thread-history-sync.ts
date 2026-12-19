import { ResponseError } from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import { temporaryHistoryFailure } from "./history-read-failure.ts";
import type { LocalThreadWindow, ThreadWindowQuery } from "./local-history.ts";
import { PostObservationSuperseded } from "./message-anchors.ts";
import { waitForActiveRead } from "./read-reconciliation.ts";
import type { ThreadPageRequest } from "./thread-page.ts";

export type ThreadHistoryAddress = Omit<
  ThreadWindowQuery,
  "position" | "limit"
>;
type Cursor = NonNullable<ThreadPageRequest["cursor"]>;
type Page = { kind: "inaccessible" } | { kind: "page"; next: Cursor | null };
export type VisitReconciliation = {
  verify: boolean;
  checkNext?: () => Promise<boolean>;
  refresh?: boolean;
  afterFill?: () => Promise<void>;
};
type SummaryRead = (
  address: ThreadHistoryAddress,
  signal: AbortSignal,
) => Promise<void>;
type Job = {
  readSummary?: SummaryRead;
  summaryOwner?: AbortSignal;
  address: ThreadHistoryAddress;
  signal: AbortController;
  refresh: boolean;
  fromVisit: boolean;
  checkVisit: boolean;
  checkNext?: VisitReconciliation["checkNext"];
  afterFill?: () => Promise<void>;
  forward?: Cursor;
  olderTurn?: boolean;
  previous?: string;
  repeatedPendingTail?: boolean;
  verify?: boolean;
  older?: Cursor;
  retryAt: number;
  backoff: number;
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
};

export function historyRetryAfter(error: unknown) {
  if (!(error instanceof ResponseError) || error.response.status !== 429)
    return 0;
  const value = error.response.headers.get("retry-after");
  if (!value) return 0;
  return Math.max(
    0,
    /^\d+$/.test(value)
      ? Number(value) * 1000
      : Date.parse(value) - Date.now() || 0,
  );
}

const backgroundPages = new Map<string, Promise<void>>();
const quoteReads = new Map<string, Promise<void>>();
const rateLimits = new Map<string, Promise<void>>();

// The workspace and account observer can own different REST connections to
// one login. Interactive positioning still goes directly through shareThreadPage.
export function accountBackgroundPages(server: string, user: string) {
  const account = JSON.stringify([server, user]);
  // Shared reaction GETs may overlap a page, but the server deadline
  // applies to both paths on all connections belonging to this login.
  async function concurrent<T>(signal: AbortSignal, read: () => Promise<T>) {
    for (
      let wait = rateLimits.get(account);
      wait;
      wait = rateLimits.get(account)
    )
      await waitForActiveRead(signal, wait);
    signal.throwIfAborted();
    try {
      return await read();
    } catch (error) {
      const delay = historyRetryAfter(error);
      if (delay) {
        const wait = Promise.all([
          rateLimits.get(account),
          new Promise<void>((resolve) => setTimeout(resolve, delay)),
        ]).then(() => {
          if (rateLimits.get(account) === wait) rateLimits.delete(account);
        });
        rateLimits.set(account, wait);
      }
      throw error;
    }
  }
  function enqueue<T>(
    queue: Map<string, Promise<void>>,
    signal: AbortSignal,
    read: () => Promise<T>,
  ) {
    const previous = queue.get(account) ?? Promise.resolve();
    const page = previous.then(read);
    const release = () => {
      if (queue.get(account) === tail) queue.delete(account);
    };
    const tail: Promise<void> = page.then(release, release);
    queue.set(account, tail);
    return waitForActiveRead(signal, page);
  }
  function pageRead<T>(signal: AbortSignal, read: () => Promise<T>) {
    return enqueue(backgroundPages, signal, () => concurrent(signal, read));
  }
  // A single optional GET may overlap the next mandatory page. Wait for
  // queued pages first, but never make a thread continuation wait for a quote.
  function quote<T>(
    signal: AbortSignal,
    read: (beforeDispatch: () => void) => Promise<T>,
  ) {
    return enqueue(quoteReads, signal, async () => {
      // A concurrent page can install a deadline while SQLite is reading
      // the parent or reserving the history ticket. Repeat both after waiting.
      // The generated client wraps dispatch failures. Track deferral on
      // this attempt independently of the transport's error representation.
      let deferred = false;
      function beforeDispatch() {
        if (!rateLimits.has(account)) return;
        deferred = true;
        throw new Error("Quote deferred by the account rate limit");
      }
      for (;;) {
        // Pages can queue during Retry-After and supply the original.
        const pending = backgroundPages.get(account) ?? rateLimits.get(account);
        if (pending) {
          await waitForActiveRead(signal, pending);
          continue;
        }
        try {
          deferred = false;
          return await concurrent(signal, () => read(beforeDispatch));
        } catch (error) {
          if (!deferred) throw error;
        }
      }
    });
  }
  return Object.assign(pageRead, { concurrent, quote });
}

// Each turn commits at most one REST page. Jobs rotate between turns; navigation
// may consume a committed window without waiting for the account queue to drain.
export function accountThreadHistorySync(
  lifetime: AbortSignal,
  read: (query: ThreadWindowQuery) => Promise<LocalThreadWindow>,
  fetch: (query: ThreadPageRequest, signal: AbortSignal) => Promise<Page>,
  reconcileVisit?: (
    address: ThreadHistoryAddress,
    signal: AbortSignal,
  ) => Promise<VisitReconciliation>,
) {
  const jobs = new Map<string, Job>();
  let running = false;
  let resumeAt = 0;
  let resumeTimer: ReturnType<typeof setTimeout> | undefined;
  let opening: string | undefined;
  // A rate-limit pause ends the drain, but not the queue's turn.
  let ordinaryTurn = false;
  // Direct and group conversations can appear under multiple teams.
  const keyOf = (a: ThreadHistoryAddress) =>
    JSON.stringify([a.channelId, a.rootId, a.collapsedThreads]);

  async function step(job: Job) {
    const { address, signal: controller } = job;
    const signal = controller.signal;
    if (job.readSummary) {
      job.refresh = false;
      await job.readSummary(address, signal);
      signal.throwIfAborted();
      return true;
    }
    if (job.checkVisit && reconcileVisit) {
      const { verify, refresh, afterFill, checkNext } = await reconcileVisit(
        address,
        signal,
      );
      signal.throwIfAborted();
      job.checkVisit = false;
      job.checkNext = checkNext;
      job.afterFill = afterFill;
      if (refresh) job.refresh = true;
      job.verify ||= verify;
      return false;
    }
    if (job.checkNext) {
      if (await job.checkNext()) job.checkNext = undefined;
      return false;
    }
    let query: ThreadPageRequest;
    let pendingTail = false;
    const verifying = job.verify;
    if (verifying) {
      query = { ...address, direction: "up", cursor: job.older };
    } else if (job.forward && !job.olderTurn) {
      query = { ...address, direction: "down", cursor: job.forward };
    } else {
      const refresh = job.refresh && !job.olderTurn;
      job.olderTurn = false;
      if (refresh) {
        job.refresh = false;
        job.previous = undefined;
      }
      const snapshot = await read({
        ...address,
        limit: 1,
        position: { kind: refresh ? "latest" : "oldestInLatest" },
      });
      signal.throwIfAborted();
      // A one-row slice at the start of a complete window cannot describe its
      // far edge. Check that edge before declaring the whole job complete.
      let down = snapshot.kind === "ready" ? snapshot.down : undefined;
      if (
        !refresh &&
        !job.forward &&
        !job.refresh &&
        snapshot.kind === "ready" &&
        (snapshot.up.kind === "end" || snapshot.up.kind === "restricted") &&
        down?.kind === "local"
      ) {
        const latest = await read({
          ...address,
          limit: 1,
          position: { kind: "latest" },
        });
        signal.throwIfAborted();
        if (latest.kind === "unavailable") {
          job.afterFill = undefined;
          return true;
        }
        if (latest.kind === "missing") {
          job.refresh = true;
          return false;
        }
        down = latest.down;
      }
      if (snapshot.kind === "unavailable") {
        job.afterFill = undefined;
        return true;
      }
      if (snapshot.kind === "missing") {
        query = { ...address, direction: "up" };
      } else if (down?.kind === "pendingTail") {
        pendingTail = true;
        query = {
          ...address,
          direction: "down",
          cursor: down.cursor ?? undefined,
        };
      } else if (refresh) {
        const last = snapshot.replies.at(-1);
        if (snapshot.down.kind === "restricted") {
          job.afterFill = undefined;
          return true;
        }
        query = last
          ? {
              ...address,
              direction: "down",
              cursor: { id: last.id, createAt: last.createAt },
            }
          : { ...address, direction: "up" };
      } else {
        const edge = snapshot.up;
        if (
          edge.kind === "end" ||
          edge.kind === "restricted" ||
          (snapshot.down.kind === "restricted" && !snapshot.replies.length)
        )
          return !job.forward && !job.refresh && !job.verify;
        if (edge.kind !== "remote" && edge.kind !== "time")
          throw Error("Expected the beginning of the stored thread window.");
        query = {
          ...address,
          direction: "up",
          ...(edge.kind === "time"
            ? { fromCreateAt: edge.fromCreateAt }
            : { cursor: edge.cursor }),
        };
      }
    }
    const token = JSON.stringify([
      query.direction,
      query.cursor,
      query.fromCreateAt,
    ]);
    const repeated = token === job.previous;
    // The first shared page may predate the reply that reopened the tail.
    if (repeated && (!pendingTail || job.repeatedPendingTail))
      throw Error("Thread synchronization did not advance.");
    job.repeatedPendingTail = repeated;
    job.previous = token;
    const page = await fetch(query, signal);
    signal.throwIfAborted();
    if (page.kind === "inaccessible") {
      job.afterFill = undefined;
      return true;
    }
    // A verification joining an in-flight older page still needs the signed head.
    if (
      verifying ||
      (job.verify &&
        query.direction === "up" &&
        !query.cursor &&
        query.fromCreateAt === undefined)
    ) {
      job.older = page.next ?? undefined;
      job.verify = !!page.next;
      return !job.verify && !job.refresh;
    }
    if (query.direction === "down") {
      if (
        page.next &&
        query.cursor?.id === page.next.id &&
        query.cursor.createAt === page.next.createAt
      )
        throw Error("Thread synchronization did not advance.");
      job.forward = page.next ?? undefined;
      job.olderTurn = true;
    }
    return false;
  }

  function canRefreshNow(job: Job) {
    if (
      !job.refresh ||
      job.readSummary ||
      job.checkNext ||
      (job.checkVisit && reconcileVisit)
    )
      return false;
    // A queued verification starts at the latest page. Its subsequent
    // pages walk the archive and must keep their signed cursor.
    return job.verify ? !job.older : !job.forward && !job.olderTurn;
  }

  async function drain() {
    if (running) return;
    running = true;
    try {
      while (jobs.size) {
        const now = Date.now();
        const eligible = [...jobs.entries()].filter(
          ([, job]) => job.retryAt <= now,
        );
        // Give a fresh tail one early turn. Leave the next ordinary turn
        // in queue order so a busy account still fills older pages.
        const visit = eligible.find(([key]) => key === opening);
        const refreshTurn: [string, Job] | undefined =
          visit || ordinaryTurn
            ? undefined
            : eligible.find(([, job]) => canRefreshNow(job));
        const first =
          visit ??
          refreshTurn ??
          eligible.find(([, job]) => !job.readSummary) ??
          eligible[0];
        if (!first || resumeAt > now) {
          const earliest = [...jobs.values()].reduce(
            (min, job) => Math.min(min, job.retryAt),
            Infinity,
          );
          clearTimeout(resumeTimer);
          resumeTimer = setTimeout(() => {
            resumeTimer = undefined;
            void drain();
          }, Math.max(resumeAt, earliest) - now);
          break;
        }
        const [key, job] = first;
        if (key === opening) opening = undefined;
        else ordinaryTurn = Boolean(refreshTurn);
        const refresh = job.refresh;
        const olderTurn = job.olderTurn;
        let complete: boolean;
        const summary = job.readSummary;
        try {
          complete = await step(job);
          // A new event or a full fill can join while the summary is in flight.
          if (summary && (!job.readSummary || job.refresh)) complete = false;
          if (complete && job.afterFill && jobs.get(key) === job) {
            await job.afterFill();
            job.afterFill = undefined;
            complete = !job.refresh && !job.forward && !job.verify;
          }
          job.backoff = 1000;
        } catch (error) {
          resumeAt = Math.max(resumeAt, Date.now() + historyRetryAfter(error));
          if (error instanceof ResponseError) await releaseErrorBody(error);
          if (jobs.get(key) !== job) continue;
          // A promoted fill must reconcile for itself, even when the previous
          // saved-root lookup failed. The account deadline still applies.
          if (summary && !job.readSummary) {
            job.refresh = true;
            continue;
          }
          // The signed page reader has already committed the loss of access.
          // This root is finished for this sweep and has no verified watermark.
          if (
            error instanceof ResponseError &&
            [403, 404].includes(error.response.status)
          ) {
            jobs.delete(key);
            job.resolve();
            continue;
          }
          const transient =
            error instanceof PostObservationSuperseded ||
            temporaryHistoryFailure(error);
          if (transient && !job.signal.signal.aborted) {
            job.retryAt = Date.now() + job.backoff;
            job.backoff = Math.min(job.backoff * 2, 60000);
            job.previous = undefined;
            job.olderTurn ||= olderTurn;
            job.refresh ||= refresh;
            continue;
          }
          jobs.delete(key);
          job.reject(error);
          continue;
        }
        if (jobs.get(key) !== job) continue;
        jobs.delete(key);
        if (complete && !(job.checkVisit && reconcileVisit)) job.resolve();
        else jobs.set(key, job);
      }
    } finally {
      running = false;
    }
  }

  function cancel(
    matches: (address: ThreadHistoryAddress, fromVisit: boolean) => boolean,
  ) {
    const visits: ThreadHistoryAddress[] = [];
    for (const [key, job] of jobs) {
      if (!matches(job.address, job.fromVisit)) continue;
      if (job.fromVisit) visits.push(job.address);
      jobs.delete(key);
      job.signal.abort();
      job.reject(job.signal.signal.reason);
    }
    return visits;
  }
  lifetime.addEventListener(
    "abort",
    () => {
      clearTimeout(resumeTimer);
      cancel(() => true);
    },
    { once: true },
  );
  function schedule(
    address: ThreadHistoryAddress,
    {
      refresh = true,
      verify = false,
      visit = false,
      readSummary,
    }: {
      refresh?: boolean;
      verify?: boolean;
      visit?: boolean;
      readSummary?: SummaryRead;
    },
  ) {
    lifetime.throwIfAborted();
    const key = keyOf(address);
    if (visit) opening = key;
    const existing = jobs.get(key);
    if (existing) {
      // Further callers give a capped check an independent lifetime.
      existing.summaryOwner = undefined;
      const promoted = !readSummary && existing.readSummary;
      if (visit || promoted) existing.address = address;
      if (promoted) {
        existing.readSummary = undefined;
        // A foreground read does its own reconciliation. Only the account
        // Retry-After deadline carries over from the failed summary.
        existing.retryAt = 0;
        existing.backoff = 1000;
      }
      if (visit && !existing.fromVisit) {
        existing.fromVisit = true;
        existing.checkVisit = true;
      }
      if (verify) existing.verify = true;
      if (refresh) existing.refresh = true;
      if (promoted) void drain();
      return existing.promise;
    }
    if (!jobs.size) ordinaryTurn = false;
    const promise: Promise<void> = new Promise<void>((resolve, reject) => {
      jobs.set(key, {
        address,
        readSummary,
        refresh,
        backoff: 1000,
        retryAt: 0,
        fromVisit: visit,
        checkVisit: visit,
        verify,
        signal: new AbortController(),
        resolve,
        reject,
        get promise() {
          return promise;
        },
      });
    });
    void drain();
    return promise;
  }
  return {
    ensure(
      address: ThreadHistoryAddress,
      refresh = true,
      verify = false,
      visit = false,
    ) {
      return schedule(address, { refresh, verify, visit });
    },
    summary(
      address: ThreadHistoryAddress,
      readSummary: SummaryRead,
      owner?: AbortSignal,
    ) {
      owner?.throwIfAborted();
      const key = keyOf(address);
      const shared = jobs.has(key);
      const work = schedule(address, { readSummary });
      if (!owner) return work;
      if (shared) return waitForActiveRead(owner, work);
      const job = jobs.get(key);
      if (!job) return work;
      job.summaryOwner = owner;
      const stop = () => {
        if (jobs.get(key) === job && job.summaryOwner === owner)
          cancel((a) => a === job.address);
      };
      owner.addEventListener("abort", stop, { once: true });
      if (owner.aborted) stop();
      return waitForActiveRead(owner, work).finally(() =>
        owner.removeEventListener("abort", stop),
      );
    },
    cancel,
  };
}
