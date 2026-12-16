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

export function reactionAuthors(post: ReceivedPost) {
  const latest = new Map<string, number>();
  for (const { userId, updateAt } of post.reactions ?? [])
    latest.set(userId, Math.max(latest.get(userId) ?? 0, updateAt));
  return [...latest.keys()].sort(
    (a, b) => (latest.get(b) ?? 0) - (latest.get(a) ?? 0) || (a < b ? -1 : 1),
  );
}

export function openReactionList(account: Account, teamId: string) {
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
  let revision = 0;
  let pages = 1;
  let stop: (() => void) | undefined;
  let received = false;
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
    } else publish(more ? { edge: "storage" } : { status, edge: "idle" });
  }
  function publish(patch: Partial<State>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }
  async function read(more = false) {
    const current = ++revision;
    const items: ReceivedPost[] = more ? [...state.items] : [];
    let next = more ? state.next : null;
    const count = more ? 1 : pages;
    try {
      for (let i = 0; i < count; i++) {
        const page = await account.readReceivedReactions(teamId, next);
        if (current !== revision) return;
        items.push(
          ...page.items.map(({ at, post }) => ({ ...post, receivedAt: at })),
        );
        next = page.next;
        if (!next) break;
      }
      if (more) pages++;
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
      publish({
        items: ordered,
        next,
        hasResponse: true,
        edge: "idle",
        status: state.status === "storage" ? "ready" : state.status,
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
  }
  async function revalidate(online: boolean) {
    suspend();
    const request = new AbortController();
    visit = request;
    stop = account.subscribeToReactionActivity(() => void read());
    publish({
      status: state.hasResponse ? "refreshing" : "loading",
      edge: "idle",
    });
    await read();
    if (request.signal.aborted) return;
    if (!online) {
      if (state.hasResponse && state.status !== "storage")
        publish({ status: "ready" });
      return;
    }
    if (state.status !== "storage")
      publish({ status: state.items.length ? "refreshing" : "loading" });
    try {
      await account.refreshReceivedReactions(teamId, request.signal);
      if (request.signal.aborted) return;
      await read();
      if (!request.signal.aborted && state.status !== "storage")
        publish({ status: "ready" });
    } catch (error) {
      if (!request.signal.aborted) failed(error, "network");
    }
  }
  return {
    getSnapshot: () => state,
    beginVisit() {
      // Re-read access before showing a preview retained from a closed panel.
      state = initial;
      received = false;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    revalidate,
    load() {
      if (!visit || !state.next || state.edge === "loading") return;
      publish({ edge: "loading" });
      return read(true);
    },
    setChannelDenied(id: string, deniedNow: boolean) {
      if (deniedNow) {
        denied.add(id);
        publish({ items: state.items.filter((post) => post.channelId !== id) });
      } else if (denied.delete(id) && visit) void read();
    },
    suspend,
    close() {
      suspend();
      listeners.clear();
    },
  };
}
