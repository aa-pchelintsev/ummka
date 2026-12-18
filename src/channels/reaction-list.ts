import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import { mayKeepCache, workspaceFailure } from "./workspace-data.ts";

type Account = Pick<
  Awaited<ReturnType<typeof openAccountRestConnection>>,
  | "readReceivedReactions"
  | "refreshReceivedReactions"
  | "subscribeToReactionActivity"
>;
type Page = Awaited<ReturnType<Account["readReceivedReactions"]>>;
export type ReceivedPost = Page["items"][number]["post"] & {
  receivedAt: number;
  membership: string;
};
type State = {
  items: ReceivedPost[];
  hasResponse: boolean;
  status:
    | "idle"
    | "loading"
    | "ready"
    | "refreshing"
    | ReturnType<typeof workspaceFailure>;
  next: Page["next"];
  edge: "idle" | "loading" | "storage";
};

export function waitingForReactionRows(state: State) {
  return (
    !state.items.length &&
    (state.status === "idle" ||
      state.status === "loading" ||
      state.status === "refreshing")
  );
}

export function reactionAuthors(post: ReceivedPost) {
  const latest = new Map<string, number>();
  for (const { userId, updateAt } of post.reactions ?? [])
    latest.set(userId, Math.max(latest.get(userId) ?? 0, updateAt));
  return [...latest.keys()].sort(
    (a, b) => (latest.get(b) ?? 0) - (latest.get(a) ?? 0) || (a < b ? -1 : 1),
  );
}

export function openReactionList(
  account: Account,
  teamId: string,
  initialPages = 1,
) {
  const listeners = new Set<() => void>();
  const denied = new Set<string>();
  const initial: State = {
    items: [],
    hasResponse: false,
    status: "idle",
    next: null,
    edge: "idle",
  };
  let state = initial;
  let visit: AbortController | undefined;
  let connected = false;
  let revision = 0;
  let pages = initialPages;
  let stop: (() => void) | undefined;
  let received = false;
  let refreshing: Promise<void> | undefined;
  let rebuilding: Promise<void> | undefined;
  let readingMore = false;
  let changed = false;
  let traversal = new Set<string>();
  let reading: (() => readonly string[]) | undefined;

  function rebuild() {
    if (readingMore || rebuilding) {
      changed = true;
      return rebuilding;
    }
    changed = false;
    const task = read();
    rebuilding = task;
    void task.then(() => {
      if (rebuilding !== task) return;
      rebuilding = undefined;
      // Give a queued continuation the refreshed cursor before the next rebuild.
      if (changed && state.edge !== "loading") void rebuild();
    });
    return task;
  }
  function failed(error: unknown, source: "storage" | "network", more = false) {
    const status = workspaceFailure(error, source);
    if (!mayKeepCache(status)) {
      suspend();
      publish({
        status,
        items: [],
        next: null,
        hasResponse: false,
        edge: "idle",
      });
    } else publish(more ? { edge: "storage" } : { status });
  }
  function publish(patch: Partial<State>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }
  function restartForMembership(): Promise<void> {
    pages = 1;
    traversal.clear();
    received = false;
    publish({ ...initial, status: "loading" });
    return read();
  }
  async function read(more = false, beforeAppend?: (count: number) => void) {
    const current = ++revision;
    const items: ReceivedPost[] = more ? [...state.items] : [];
    let next = more ? state.next : null;
    const count = more ? 1 : pages;
    try {
      for (let i = 0; i < count; i++) {
        const page = await account.readReceivedReactions(teamId, next);
        if (current !== revision) return;
        if (next && items.length && items[0].membership !== page.membership)
          return restartForMembership();
        items.push(
          ...page.items.map(({ at, post }) => ({
            ...post,
            receivedAt: at,
            membership: page.membership,
          })),
        );
        next = page.next;
        if (!next) break;
      }
      // A newer head can push a focused or opened row past the cursor. Recheck
      // only displaced IDs with the same access rules as the page itself.
      if (
        !more &&
        next &&
        (traversal.size || reading) &&
        items.length &&
        (!state.hasResponse ||
          items[0].membership === state.items[0]?.membership)
      ) {
        const checked = new Set(items.map((post) => post.id));
        let inspected: Set<string> | undefined;
        const missing: string[] = [];
        function retain(id: string) {
          if (checked.has(id)) return;
          checked.add(id);
          missing.push(id);
        }
        // The user can move focus or open a row during each SQLite read.
        for (let i = 0; ; ) {
          for (const id of reading?.() ?? []) retain(id);
          if (inspected !== traversal) {
            inspected = traversal;
            for (const { id } of state.items) if (traversal.has(id)) retain(id);
          }
          if (i === missing.length) break;
          const batch = missing.slice(i, i + 30);
          i += batch.length;
          const page = await account.readReceivedReactions(
            teamId,
            null,
            30,
            batch,
          );
          if (current !== revision) return;
          if (page.membership !== items[0].membership)
            return restartForMembership();
          for (const { post, at } of page.items)
            items.push({
              ...post,
              receivedAt: at,
              membership: page.membership,
            });
        }
      }
      if (more) {
        beforeAppend?.(state.items.length);
        pages++;
      }
      const updated = new Map(
        items
          .filter((post) => !denied.has(post.channelId))
          .map((item) => [item.id, item]),
      );
      // Keep the relative positions of rows already on screen for this visit.
      const ordered = [...updated.values()];
      if (received && !more) {
        const previous = state.items.flatMap(({ id }) => updated.get(id) ?? []);
        const ids = new Set(previous.map((item) => item.id));
        let nextIndex = 0;
        for (const [index, item] of ordered.entries()) {
          if (ids.has(item.id)) ordered[index] = previous[nextIndex++];
        }
      }
      received = true;
      let status = state.status;
      if (status === "storage") status = "ready";
      else if (status === "loading" || status === "refreshing")
        status = !refreshing
          ? "ready"
          : ordered.length
            ? "refreshing"
            : "loading";
      publish({
        items: ordered,
        next,
        hasResponse: true,
        // A cursorless publication may be superseded before a queued load runs.
        edge: more || (!next && state.edge !== "loading") ? "idle" : state.edge,
        status,
      });
    } catch (error) {
      if (current !== revision) return;
      failed(error, "storage", more);
    }
  }
  function suspend() {
    visit?.abort();
    visit = undefined;
    stop?.();
    stop = undefined;
    revision++;
    rebuilding = undefined;
    refreshing = undefined;
    readingMore = false;
    changed = false;
  }
  function revalidate(online: boolean) {
    suspend();
    connected = online;
    const task = refresh(online);
    refreshing = task;
    return task.finally(() => {
      if (refreshing !== task) return;
      refreshing = undefined;
      if (
        state.hasResponse &&
        (state.status === "loading" || state.status === "refreshing")
      )
        publish({ status: "ready" });
    });
  }
  async function refresh(online: boolean) {
    const request = new AbortController();
    visit = request;
    stop = account.subscribeToReactionActivity(() => void rebuild());
    publish({
      status: state.hasResponse ? "refreshing" : "loading",
      edge: "idle",
    });
    await rebuild();
    if (request.signal.aborted || !online) return;
    if (state.status !== "storage")
      publish({ status: state.items.length ? "refreshing" : "loading" });
    try {
      await account.refreshReceivedReactions(teamId, request.signal);
      if (request.signal.aborted) return;
      // A publication started before the server commit may still read the old cursor.
      if (rebuilding) await rebuilding;
      if (request.signal.aborted) return;
      await (rebuilding ?? rebuild());
    } catch (error) {
      if (!request.signal.aborted) failed(error, "network");
    }
  }
  return {
    getSnapshot: () => state,
    get pageCount() {
      return pages;
    },
    trackReading(ids?: () => readonly string[]) {
      reading = ids;
    },
    retainTraversal(ids: readonly string[]) {
      traversal = new Set(ids);
    },
    beginVisit(online: boolean, retained: string[]) {
      traversal.clear();
      // Recheck local access before showing any previews from the last visit.
      state = initial;
      received = false;
      if (!retained.length) pages = 1;
      reading = () => retained;
      void revalidate(online);
      // Switch panes after the local read, without waiting for the server.
      return rebuilding;
    },
    setOnline(online: boolean) {
      if (online !== connected) void revalidate(online);
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    revalidate,
    async load(beforeAppend?: (count: number) => void) {
      const current = visit;
      if (!current || !state.next || state.edge === "loading") return;
      publish({ edge: "loading" });
      if (state.status === "storage" && !refreshing && !rebuilding)
        await rebuild();
      // Revalidation may replace both the head and its cursor.
      while (current === visit && (refreshing || rebuilding))
        await (refreshing ?? rebuilding);
      if (current !== visit) return;
      if (!state.next) {
        publish({ edge: "idle" });
        if (changed) await rebuild();
        return;
      }
      if (state.status === "storage") {
        publish({ edge: "storage" });
        return;
      }
      readingMore = true;
      await read(true, beforeAppend);
      if (current !== visit) return;
      readingMore = false;
      if (changed) await rebuild();
    },
    setChannelDenied(id: string, deniedNow: boolean) {
      if (deniedNow) {
        denied.add(id);
        publish({ items: state.items.filter((post) => post.channelId !== id) });
      } else if (denied.delete(id) && visit) void rebuild();
    },
    suspend,
    close() {
      suspend();
      listeners.clear();
    },
  };
}
