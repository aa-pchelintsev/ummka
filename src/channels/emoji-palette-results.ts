import { ResponseError } from "../../vendor/mattermost/index.js";
import { releaseAbortSignal } from "../device/abort-signal.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

export type EmojiCatalogAccount = Pick<
  WorkspaceConnection,
  "readCustomEmojiPage" | "searchCustomEmoji"
> &
  Partial<Pick<WorkspaceConnection, "lifetime">>;
type Catalog = Awaited<ReturnType<EmojiCatalogAccount["readCustomEmojiPage"]>>;
type EmojiEntry = { kind: "custom"; id: string; name: string };
type Results = {
  entries: readonly EmojiEntry[];
  phase: "idle" | "loading" | "ready" | "failed" | "disabled";
};
type Browse = Results & { nextPage: number | null };
type Search = Results & { term: string };
type PageRead = { page: number; refresh?: true };

const pageSize = 48;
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
  let failed: PageRead | undefined;
  const pages: (readonly EmojiEntry[])[] = [];
  const listeners = new Set<() => void>();

  function publish(next: Browse) {
    browse = next;
    for (const listener of listeners) listener();
  }

  function revoke() {
    request?.abort();
    request = undefined;
    failed = undefined;
    pages.length = 0;
    lastSearch = undefined;
    denied = true;
    revision++;
    publish(retiredBrowse);
  }

  account.lifetime?.addEventListener("abort", revoke, { once: true });
  if (denied) browse = retiredBrowse;

  async function read(input: PageRead) {
    if (request || account.lifetime?.aborted) return;
    const owner = new AbortController();
    request = owner;
    failed = undefined;
    publish({ ...browse, phase: "loading" });
    const { page, refresh } = input;
    try {
      const answer = await account.readCustomEmojiPage(
        { page, perPage: pageSize },
        owner.signal,
      );
      if (owner.signal.aborted) return;
      request = undefined;
      if (answer.kind === "disabled") {
        revoke();
        return;
      }
      denied = false;
      const incoming = entriesOf(answer);
      const before = pages[page];
      const unchanged =
        before?.length === incoming.length &&
        incoming.every(
          ({ id, name }, index) =>
            id === before[index].id && name === before[index].name,
        );
      const last = answer.emoji.length < pageSize;
      if (refresh && unchanged && (!last || pages.length === page + 1)) {
        publish({ ...browse, phase: "ready" });
        return;
      }
      pages[page] = incoming;
      if (last) pages.length = page + 1;
      const byId = new Map(pages.flat().map((entry) => [entry.id, entry]));
      // A recheck can insert names ahead of visible tiles in the server's sorted page.
      const entries = browse.entries.flatMap(({ id }) => {
        const entry = byId.get(id);
        byId.delete(id);
        return entry ? [entry] : [];
      });
      entries.push(...byId.values());
      publish({
        entries,
        phase: "ready",
        nextPage: last ? null : page + 1,
      });
    } catch (error) {
      if (owner.signal.aborted) return;
      request = undefined;
      if (accessRefused(error)) {
        revoke();
        return;
      }
      failed = input;
      publish({ ...browse, phase: "failed" });
    }
  }

  return {
    browse: () => browse,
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
      return read({ page: 0, refresh: true });
    },
    readNext({ retry = false } = {}) {
      const page = browse.nextPage;
      if (retry) return failed && read(failed);
      if (!failed && page !== null) return read({ page });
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
    readNext(options?: { retry?: boolean }) {
      if (!closed) return catalog.readNext(options);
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
