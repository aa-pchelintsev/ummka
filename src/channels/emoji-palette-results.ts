import { ResponseError } from "../../vendor/mattermost/index.js";
import { releaseAbortSignal } from "../device/abort-signal.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

export type EmojiCatalogAccount = Pick<
  WorkspaceConnection,
  "readCustomEmojiPage" | "searchCustomEmoji"
> &
  Partial<Pick<WorkspaceConnection, "lifetime" | "imageSources">>;
type Catalog = Awaited<ReturnType<EmojiCatalogAccount["readCustomEmojiPage"]>>;
type EmojiEntry = { kind: "custom"; id: string; name: string };
type Results = {
  entries: readonly EmojiEntry[];
  phase: "idle" | "loading" | "ready" | "failed" | "disabled";
};
type Browse = Results & {
  nextPage: number | null;
  missing?: ReadonlySet<string>;
};
type Search = Results & { term: string };

const pageSize = 200;
const empty: Results = { entries: [], phase: "idle" };
const disabled: Results = { entries: [], phase: "disabled" };
const initialBrowse: Browse = { ...empty, nextPage: 0 };
const retiredBrowse: Browse = { ...disabled, nextPage: null };
const initialSearch: Search = { ...empty, term: "" };
const catalogs = new WeakMap<
  EmojiCatalogAccount,
  ReturnType<typeof createCatalog>
>();

function entriesOf(answer: Extract<Catalog, { kind: "ready" }>) {
  const entries = new Map<string, EmojiEntry>();
  for (const { id, name } of answer.emoji)
    entries.set(id, { kind: "custom", id, name });
  return [...entries.values()];
}

function accessRefused(error: unknown) {
  return (
    error instanceof ResponseError &&
    (error.response.status === 401 || error.response.status === 403)
  );
}

// The signed connection retains confirmed names and owns the single paged read.
function createCatalog(account: EmojiCatalogAccount) {
  let browse = initialBrowse;
  let lastSearch: Search | undefined;
  let revision = 0;
  let denied = account.lifetime?.aborted ?? false;
  let request: AbortController | undefined;
  const received = new Map<string, EmojiEntry>();
  const pending = new Set<string>();
  let near: string[] = [];
  const active = new Set<string>();
  let resume: ReturnType<typeof setTimeout> | undefined;
  let resumeAt = 0;
  const prefetch = account.imageSources?.prefetchEmoji;
  const verify = account.imageSources?.confirmMissingEmoji;
  const checks = new Set<string>();
  const checked = new Set<string>();
  function checkOmissions(ids: Iterable<string>) {
    if (!verify || browse.phase !== "ready") return;
    for (const id of ids) {
      if (received.has(id) || checked.has(id) || browse.missing?.has(id))
        continue;
      checked.add(id);
      checks.add(id);
    }
    pump();
  }

  function markMissing(id: string) {
    if (account.lifetime?.aborted || browse.missing?.has(id)) return;
    received.delete(id);
    pending.delete(id);
    checks.delete(id);
    publish({
      ...browse,
      entries: browse.entries.filter((entry) => entry.id !== id),
      missing: new Set(browse.missing).add(id),
    });
  }

  async function load(id: string, verifyAbsence: boolean) {
    if (!verifyAbsence) return prefetch?.(id);
    const started = revision;
    if ((await verify?.(id)) && started === revision) markMissing(id);
  }

  // Leave two native transfers available for tiles even before the first paint.
  function pump() {
    if (resume !== undefined) return;
    while (active.size < 4 && (pending.size || checks.size)) {
      const id =
        checks.values().next().value ??
        near.shift() ??
        pending.values().next().value;
      if (!id) break;
      const verifyAbsence = checks.delete(id);
      if (!verifyAbsence && !pending.delete(id)) continue;
      if (active.has(id)) {
        if (verifyAbsence) checks.add(id);
        break;
      }
      active.add(id);
      const started = revision;
      void load(id, verifyAbsence)
        .catch((error: unknown) => {
          if (
            started !== revision ||
            !error ||
            typeof error !== "object" ||
            !("emoji_retry_after" in error) ||
            typeof error.emoji_retry_after !== "number"
          )
            return;
          const delay = error.emoji_retry_after;
          (verifyAbsence ? checks : pending).add(id);
          const until = Date.now() + delay;
          if (until <= resumeAt) return;
          clearTimeout(resume);
          resumeAt = until;
          resume = setTimeout(() => {
            resume = undefined;
            resumeAt = 0;
            pump();
          }, delay);
        })
        .finally(() => {
          active.delete(id);
          pump();
        });
    }
  }

  const listeners = new Set<() => void>();

  function publish(next: Browse) {
    browse = next;
    for (const listener of listeners) listener();
  }

  function revoke() {
    clearTimeout(resume);
    resume = undefined;
    resumeAt = 0;
    request?.abort();
    request = undefined;
    received.clear();
    pending.clear();
    checks.clear();
    checked.clear();
    lastSearch = undefined;
    denied = true;
    revision++;
    publish({ ...retiredBrowse, missing: browse.missing });
  }

  account.imageSources?.onMissingEmoji?.(markMissing);
  account.lifetime?.addEventListener("abort", revoke, { once: true });
  if (denied) browse = retiredBrowse;

  async function read(page: number) {
    if (request || account.lifetime?.aborted) return;
    const owner = new AbortController();
    request = owner;
    if (page === 0) {
      received.clear();
      pending.clear();
      checks.clear();
      checked.clear();
      near = [];
    }
    publish({ ...browse, phase: "loading", nextPage: page });
    try {
      while (!owner.signal.aborted) {
        const missingAtStart = browse.missing;
        const answer = await account.readCustomEmojiPage(
          { page, perPage: pageSize },
          owner.signal,
        );
        if (owner.signal.aborted) return;
        if (answer.kind === "disabled") {
          revoke();
          return;
        }
        denied = false;
        const entries = entriesOf(answer);
        // A first page may also correct a persisted miss from an earlier login.
        // Exclude any ID that disappeared while this page was in flight.
        const listed = entries
          .map(({ id }) => id)
          .filter((id) => !browse.missing?.has(id) || missingAtStart?.has(id));
        if (listed.length && account.imageSources?.restoreListedEmoji) {
          try {
            await account.imageSources.restoreListedEmoji(listed);
          } catch {
            // An unavailable local store must not interrupt remote paging.
            listed.length = 0;
          }
          if (owner.signal.aborted) return;
        }
        let missing = browse.missing;
        if (missingAtStart?.size && listed.length) {
          const retained = new Set(missing);
          for (const id of listed) {
            if (missingAtStart.has(id)) retained.delete(id);
          }
          missing = retained;
        }
        const before = received.size;
        for (const entry of entries) {
          if (missing?.has(entry.id)) continue;
          if (prefetch && !received.has(entry.id) && !active.has(entry.id))
            pending.add(entry.id);
          received.set(entry.id, entry);
        }
        const last = answer.emoji.length < pageSize;
        // A proxy that ignores page offsets must not start an endless request loop.
        if (!last && before === received.size) {
          publish({ ...browse, phase: "failed", nextPage: page });
          return;
        }
        // Keep omitted rows until a signed ID lookup confirms deletion.
        const merged = new Map<string, EmojiEntry>();
        for (const old of browse.entries) {
          const updated = received.get(old.id);
          merged.set(old.id, updated ?? old);
        }
        for (const [id, entry] of received) merged.set(id, entry);
        publish({
          entries: [...merged.values()],
          phase: last ? "ready" : "loading",
          nextPage: last ? null : page + 1,
          missing,
        });
        if (last) checkOmissions(merged.keys());
        pump();
        if (last) return;
        page++;
      }
    } catch (error) {
      if (owner.signal.aborted) return;
      if (accessRefused(error)) revoke();
      else publish({ ...browse, phase: "failed", nextPage: page });
    } finally {
      if (request === owner) request = undefined;
    }
  }

  return {
    browse: () => browse,
    checkOmissions,
    access: () => ({ denied, revision }),
    cachedSearch: (term: string) =>
      lastSearch?.term === term ? lastSearch.entries : empty.entries,
    rememberSearch(search: Search) {
      lastSearch = search;
    },
    revoke,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh() {
      return read(0);
    },
    retry() {
      if (browse.phase === "failed" && browse.nextPage !== null)
        return read(browse.nextPage);
    },
    prioritize(ids: string[]) {
      near = ids.filter((id) => pending.has(id));
    },
  };
}

function catalogFor(account: EmojiCatalogAccount) {
  const existing = catalogs.get(account);
  if (existing) return existing;
  const catalog = createCatalog(account);
  catalogs.set(account, catalog);
  return catalog;
}

// The current query belongs to this dialog. It cannot publish after it closes.
export function openEmojiPaletteResults(account: EmojiCatalogAccount) {
  const catalog = catalogFor(account);
  const listeners = new Map<() => void, () => void>();
  let result = initialSearch;
  let searchRevision = catalog.access().revision;
  let searchRequest: AbortController | undefined;
  let closed = false;
  let snapshot = {
    browse: catalog.browse(),
    search: initialSearch,
    denied: catalog.access().denied,
  };

  function publish(search: Search) {
    result = search;
    for (const listener of listeners.keys()) listener();
  }

  function cancelSearch() {
    searchRequest?.abort();
    searchRequest = undefined;
  }

  async function search(term: string) {
    if (closed || account.lifetime?.aborted) return;
    cancelSearch();
    const request = new AbortController();
    const signal = account.lifetime
      ? AbortSignal.any([account.lifetime, request.signal])
      : request.signal;
    searchRequest = request;
    const { revision } = catalog.access();
    searchRevision = revision;
    const entries = catalog.cachedSearch(term);
    publish({ entries, term, phase: "loading" });
    try {
      const answer = await account.searchCustomEmoji(term, signal);
      if (signal.aborted || catalog.access().revision !== revision) return;
      searchRequest = undefined;
      if (answer.kind === "disabled") {
        catalog.revoke();
        return;
      }
      const ready: Search = {
        term,
        phase: "ready",
        entries: entriesOf(answer),
      };
      catalog.rememberSearch(ready);
      publish(ready);
    } catch (error) {
      if (signal.aborted || catalog.access().revision !== revision) return;
      searchRequest = undefined;
      if (accessRefused(error)) {
        catalog.revoke();
        return;
      }
      publish({ entries, term, phase: "failed" });
    } finally {
      releaseAbortSignal(signal);
    }
  }

  return {
    getSnapshot() {
      const browse = closed ? retiredBrowse : catalog.browse();
      const { denied, revision } = catalog.access();
      const search =
        closed || revision !== searchRevision ? initialSearch : result;
      if (
        browse !== snapshot.browse ||
        search !== snapshot.search ||
        denied !== snapshot.denied
      )
        snapshot = { browse, search, denied };
      return snapshot;
    },
    subscribe(listener: () => void) {
      if (closed) return () => {};
      const unsub = catalog.subscribe(listener);
      listeners.set(listener, unsub);
      return () => {
        listeners.delete(listener);
        unsub();
      };
    },
    refresh() {
      if (!closed) return catalog.refresh();
    },
    checkOmissions: catalog.checkOmissions,
    prioritize: catalog.prioritize,
    retry() {
      if (!closed) return catalog.retry();
    },
    search,
    cancelSearch,
    clearSearch() {
      cancelSearch();
      if (result.term) publish(initialSearch);
    },
    close() {
      closed = true;
      cancelSearch();
      for (const unsubscribe of listeners.values()) unsubscribe();
      listeners.clear();
    },
  };
}
