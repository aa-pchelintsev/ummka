import { withAbortSignals } from "../device/abort-signal.ts";
import { directoryProblem } from "./account-directory-error.ts";
import {
  accountProfilesFor,
  directoryNotice,
} from "./account-profile-observations.ts";
import {
  channelPostEventBatchSize,
  postActivity,
} from "./channel-post-event.ts";
import {
  getCurrentAccountId,
  openAccountRestConnection,
} from "./native-rest.ts";

type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
type Observe = Connection["observeChannelEvents"];
type Listener = Parameters<Observe>;
type Notice = Parameters<Listener[0]>[0];

export type AccountEventSource = {
  serverUrl: string;
  userId: string;
  connection: Connection;
};

export type AccountEventListener = {
  opened: (account: AccountEventSource) => void;
  audience?: (
    account: AccountEventSource,
    change: Parameters<NonNullable<Listener[3]>>[0],
  ) => void;
  notice: (
    account: AccountEventSource,
    notice: Notice,
    delivery: AbortSignal,
  ) => void;
  closed: (serverUrl: string, userId: string, removed: boolean) => void;
};

// A failed SQLite eviction belongs to the login, even while Channels is detached.
function pendingHistoryEvictions(
  discard: Connection["discardChannelHistory"],
  lifetime: AbortSignal,
) {
  const channels = new Set<string>();
  let running: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = 1000;
  lifetime.addEventListener("abort", () => clearTimeout(timer), { once: true });
  function flush() {
    if (running || !channels.size || lifetime.aborted) return running;
    clearTimeout(timer);
    timer = undefined;
    async function write() {
      for (const channel of channels) {
        lifetime.throwIfAborted();
        channels.delete(channel);
        try {
          await discard(channel);
        } catch (error) {
          channels.add(channel);
          if (!lifetime.aborted) {
            timer = setTimeout(() => {
              void flush()?.catch(() => {});
            }, delay);
            delay = Math.min(delay * 2, 60_000);
          }
          throw error;
        }
      }
      delay = 1000;
    }
    running = write().finally(() => {
      running = undefined;
    });
    return running;
  }
  return {
    add(channel: string) {
      channels.add(channel);
    },
    start() {
      if (timer === undefined) void flush()?.catch(() => {});
    },
    flush,
  };
}

// A slow Channels read must never hold the account's native receipt cursor.
function channelViewDelivery(
  apply: Listener[0],
  stop: AbortSignal,
  fail: (error: unknown) => void,
  viewChannel: Listener[5],
  evictions: ReturnType<typeof pendingHistoryEvictions>,
) {
  const backlog: Notice[] = [];
  const recoveryLimit = 128;
  const activityChannels = new Set<string>();
  let deletedReply = false;
  const threadActivity = new Map<
    string,
    Extract<Notice, { kind: "followedThreadsChanged" }>
  >();
  let recoverUnreadChannel: string | undefined;
  type Post = Extract<Notice, { kind: "posts" }>["changes"][number];
  const posted = new Map<string, Extract<Post, { kind: "created" }>>();
  const changed = new Map<string, Post>();
  function takeBatch(posts: Map<string, Post>): Notice {
    const changes: Post[] = [];
    for (const [id, change] of posts) {
      changes.push(change);
      posts.delete(id);
      if (changes.length === channelPostEventBatchSize) break;
    }
    return { kind: "posts", changes };
  }
  function preservePosts(notice: Notice | undefined) {
    if (notice?.kind !== "posts") return;
    for (const change of notice.changes) {
      if (viewChannel && change.channelId !== viewChannel()) continue;
      if (changed.get(change.postId)?.kind === "deleted") continue;
      if (change.kind === "created") posted.set(change.postId, change);
      else {
        if (change.kind === "deleted") posted.delete(change.postId);
        changed.set(change.postId, change);
      }
      if (changed.size + posted.size > recoveryLimit) {
        recoverUnreadChannel = change.channelId;
        for (const row of changed.values()) evictions.add(row.channelId);
        evictions.start();
        // Keep both ends of the live interval. The unread and latest pages
        // supply confirmed timestamps and authors for the jump after recovery.
        const first = posted.values().next().value;
        const last = change.kind === "created" ? change : undefined;
        changed.clear();
        posted.clear();
        if (first) posted.set(first.postId, first);
        if (last) posted.set(last.postId, last);
      }
    }
  }
  function compact(inFlight?: Notice) {
    preservePosts(inFlight);
    for (const notice of backlog) preservePosts(notice);
    backlog.length = 0;
    snapshot = true;
  }
  let snapshot = true;
  let active = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = 1000;
  stop.addEventListener(
    "abort",
    () => {
      clearTimeout(timer);
      backlog.length = 0;
      activityChannels.clear();
      threadActivity.clear();
      posted.clear();
      changed.clear();
    },
    { once: true },
  );

  function recover(error: unknown, notice?: Notice) {
    if (stop.aborted) return;
    if (typeof directoryProblem(error) === "string") {
      fail(error);
      return;
    }
    compact(notice);
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      void drain();
    }, delay);
    delay = Math.min(delay * 2, 60_000);
  }

  let activityPending = false;
  async function deliverActivity() {
    if (activityPending) return;
    activityPending = true;
    try {
      while (!stop.aborted) {
        if (activityChannels.size || deletedReply) {
          const notice = {
            kind: "postActivity" as const,
            channelIds: [...activityChannels],
            deletedReply,
          };
          activityChannels.clear();
          deletedReply = false;
          await apply(notice, stop);
        }
        const thread = threadActivity.entries().next().value;
        if (thread) {
          threadActivity.delete(thread[0]);
          await apply(thread[1], stop);
        } else if (!activityChannels.size && !deletedReply) return;
      }
    } catch (error) {
      recover(error);
    } finally {
      activityPending = false;
    }
  }

  async function drain() {
    if (active || stop.aborted || timer !== undefined) return;
    active = true;
    let notice: Notice | undefined;
    try {
      while (!stop.aborted) {
        const eviction = evictions.flush();
        if (eviction) {
          await eviction;
          continue;
        }
        if (changed.size) {
          notice = takeBatch(changed);
        } else if (snapshot) {
          notice = recoverUnreadChannel
            ? { kind: "reconcile", recoverUnreadChannel }
            : { kind: "reconcile" };
          snapshot = false;
        } else if (posted.size) {
          notice = takeBatch(posted);
        } else notice = backlog.shift();
        if (!notice) {
          delay = 1000;
          return;
        }
        // Every post delivered by this filtered pool has already contributed
        // its activity, including posts retained during snapshot recovery.
        await apply(
          notice.kind === "posts" && viewChannel
            ? { ...notice, activityDelivered: true }
            : notice,
          stop,
        );
        if (
          notice.kind === "reconcile" &&
          !snapshot &&
          notice.recoverUnreadChannel === recoverUnreadChannel
        )
          recoverUnreadChannel = undefined;
      }
    } catch (error) {
      recover(error, notice);
    } finally {
      active = false;
    }
  }
  return {
    start: drain,
    receive(notice: Notice, delivery: AbortSignal) {
      if (stop.aborted) return;
      // A history snapshot cannot recover an ephemeral creation or deletion.
      // Let the account reader order these deliveries and await the view.
      if (notice.kind === "personalPost") {
        if (notice.change !== "deleted") notice.commands?.attach(stop);
        return withAbortSignals([delivery, stop], async (active) => {
          try {
            await apply(notice, active);
          } catch (error) {
            // A detached view must not close the account's background reader.
            if (
              !stop.aborted ||
              delivery.aborted ||
              (error !== active.reason &&
                !(
                  active.reason === undefined &&
                  error instanceof DOMException &&
                  error.name === "AbortError"
                ))
            )
              throw error;
          }
        });
      }
      // History recovery cannot replay directory changes for hidden mentions.
      if (
        directoryNotice(notice) ||
        notice.kind === "channelReadIntent" ||
        notice.kind === "postActivity"
      ) {
        void apply(notice, stop).catch((error) => recover(error));
        return;
      }
      if (notice.kind === "followedThreadsChanged" && viewChannel) {
        threadActivity.set(
          notice.change === "following" ? notice.threadId : "",
          notice,
        );
        void deliverActivity();
        return;
      }
      if (notice.kind === "posts" && viewChannel) {
        const channel = viewChannel();
        const activity = postActivity(notice.changes);
        for (const id of activity.channelIds) activityChannels.add(id);
        deletedReply ||= activity.deletedReply;
        if (activity.channelIds.length || activity.deletedReply)
          void deliverActivity();
        const changes = notice.changes.filter(
          (change) => change.channelId === channel,
        );
        if (!changes.length) return;
        notice = { kind: "posts", changes };
      }
      if (backlog.length >= 64) compact();
      if (snapshot) preservePosts(notice);
      else backlog.push(notice);
      void drain();
    },
  };
}

// A server keeps one native event reader while its Channels view comes and goes.
function shareAccountEvents(
  connection: Connection,
  identity: { serverUrl: string; userId: string },
  listener: AccountEventListener,
  lifetime: AbortSignal,
  retired: () => void,
  backgroundPolicyChanged: () => void,
) {
  const account = {
    ...identity,
    connection: { ...connection, observeChannelEvents: watch },
  };
  const signal = AbortSignal.any([lifetime, connection.lifetime]);
  const evictions = pendingHistoryEvictions(
    connection.discardChannelHistory,
    signal,
  );
  let view: Listener | undefined;
  let deliveryToView: ReturnType<typeof channelViewDelivery> | undefined;
  let policy:
    | Extract<
        Parameters<NonNullable<Listener[3]>>[0],
        { kind: "policyChanged" }
      >
    | undefined;
  let reader = false;
  let socket: string | null = null;
  let running: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = 1000;
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  let failure: { error: unknown } | undefined;
  let failView: ((error: unknown) => void) | undefined;
  // A desktop account keeps its reader and profile cache across view switches.
  function detachedProfiles() {
    if (!signal.aborted && (!view || view[1].aborted))
      return accountProfilesFor(connection.lifetime);
  }

  function start() {
    if (signal.aborted || running) return;
    clearTimeout(timer);
    failure = undefined;
    const started = performance.now();
    running = connection
      .observeChannelEvents(
        async (notice, delivery) => {
          if (signal.aborted || delivery.aborted) return;
          if (
            !deliveryToView &&
            notice.kind === "personalPost" &&
            notice.change !== "deleted"
          )
            notice.commands?.retire();
          if (directoryNotice(notice))
            detachedProfiles()?.invalidateDirectory(notice);
          listener.notice(account, notice, delivery);
          if (notice.kind !== "persistentNotification")
            await deliveryToView?.receive(notice, delivery);
        },
        signal,
        (value) => {
          if (!signal.aborted && (socket !== null || value !== null))
            accountProfilesFor(connection.lifetime).mentionConnectionChanged(
              value !== null,
            );
          socket = value;
          view?.[2]?.(value);
        },
        (change) => {
          if (change.kind === "policyChanged") {
            const previous = policy?.policyGeneration ?? 0;
            policy = change;
            if (change.policyGeneration > previous) backgroundPolicyChanged();
          }
          if (change.kind === "membership" || change.kind === "teamDeparture")
            detachedProfiles()?.invalidateDirectory(change);
          else if (change.kind === "policyChanged" && change.freshQueue)
            detachedProfiles()?.invalidateMentions();
          if (!signal.aborted) listener.audience?.(account, change);
          view?.[3]?.(change);
        },
        (value) => {
          if (!signal.aborted && reader !== value)
            accountProfilesFor(connection.lifetime).mentionConnectionChanged(
              value,
            );
          reader = value;
          view?.[4]?.(value);
        },
        () => view?.[5]?.() ?? null,
        "desktop",
      )
      .catch((error: unknown) => {
        if (!signal.aborted) {
          failure = { error };
          if (typeof directoryProblem(error) === "string") {
            failView?.(error);
            retired();
          } else {
            // One cursor batch can replay several successful notices before failing.
            if (performance.now() - started >= 60_000) delay = 1000;
            timer = setTimeout(start, delay);
            delay = Math.min(delay * 2, 60_000);
          }
        }
      })
      .finally(() => {
        running = undefined;
      });
  }

  async function watch(...args: Listener): Promise<void> {
    const scope = new AbortController();
    const stop = AbortSignal.any([args[1], signal, scope.signal]);
    if (stop.aborted) {
      if (!args[1].aborted && failure) throw failure.error;
      return;
    }
    if (view && !view[1].aborted)
      throw new Error("Account view already attached");
    view = args;
    let detach!: () => void;
    let rejectView!: (error: unknown) => void;
    const finished = new Promise<void>((resolve, reject) => {
      detach = resolve;
      rejectView = reject;
      failView = reject;
      stop.addEventListener("abort", detach, { once: true });
    });
    try {
      if (failure) start();
      args[2]?.(socket);
      args[4]?.(reader);
      if (policy) args[3]?.(policy);
      deliveryToView = channelViewDelivery(
        args[0],
        stop,
        rejectView,
        args[5],
        evictions,
      );
      void deliveryToView.start();
      await finished;
    } finally {
      scope.abort();
      stop.removeEventListener("abort", detach);
      if (view === args) {
        view = undefined;
        deliveryToView = undefined;
        failView = undefined;
      }
    }
  }
  window.addEventListener("online", start);
  signal.addEventListener(
    "abort",
    () => window.removeEventListener("online", start),
    { once: true },
  );
  listener.opened(account);
  start();
  return account.connection;
}

export function accountEventConnections(listener: AccountEventListener) {
  type Entry = {
    userId: string;
    owner: AbortController;
    ready: Promise<Connection>;
    leases: number;
    raw?: Connection;
  };
  const entries = new Map<string, Entry>();
  let discovery = new AbortController();
  const background = new Map<
    string,
    { retry: () => void; lookup: AbortController }
  >();

  function remove(serverUrl: string, entry: Entry, removed = true) {
    if (entries.get(serverUrl) !== entry) return;
    entries.delete(serverUrl);
    entry.owner.abort();
    listener.closed(serverUrl, entry.userId, removed);
    if (entry.leases === 0 && entry.raw)
      void entry.raw
        .close()
        .catch(() =>
          console.error("Could not close the account event connection"),
        );
  }
  function ensure(serverUrl: string, userId: string) {
    const existing = entries.get(serverUrl);
    if (existing?.userId === userId) return existing;
    if (existing) remove(serverUrl, existing);
    const owner = new AbortController();
    const ready = openAccountRestConnection(serverUrl, userId)
      .then(async (connection) => {
        if (owner.signal.aborted) {
          await connection.close();
          owner.signal.throwIfAborted();
        }
        entry.raw = connection;
        connection.lifetime.addEventListener(
          "abort",
          () => remove(serverUrl, entry),
          { once: true },
        );
        return shareAccountEvents(
          connection,
          { serverUrl, userId },
          listener,
          owner.signal,
          () => {
            remove(serverUrl, entry);
            background.get(serverUrl)?.retry();
          },
          () => background.get(serverUrl)?.retry(),
        );
      })
      .catch((error: unknown) => {
        remove(serverUrl, entry, typeof directoryProblem(error) === "string");
        throw error;
      });
    const entry: Entry = { userId, owner, ready, leases: 0 };
    entries.set(serverUrl, entry);
    return entry;
  }

  return {
    retire(serverUrl: string, rid: number) {
      const current = entries.get(serverUrl);
      if (current?.raw?.rid === rid) remove(serverUrl, current);
    },
    acquire(serverUrl: string, userId: string) {
      // A foreground login supersedes an earlier background credential read.
      background.get(serverUrl)?.lookup.abort();
      background.delete(serverUrl);
      const entry = ensure(serverUrl, userId);
      const { ready } = entry;
      entry.leases++;
      let released = false;
      function release() {
        if (released) return;
        released = true;
        if (--entry.leases === 0 && entry.owner.signal.aborted && entry.raw)
          void entry.raw
            .close()
            .catch(() =>
              console.error("Could not close the account event connection"),
            );
      }
      return ready.then(
        (connection) => ({ ...connection, close: async () => release() }),
        (error) => {
          release();
          throw error;
        },
      );
    },
    signedOut(serverUrl: string) {
      const entry = entries.get(serverUrl);
      if (entry) remove(serverUrl, entry);
    },
    reconcile(servers: readonly string[], selected: string | null) {
      discovery.abort();
      discovery = new AbortController();
      background.clear();
      for (const [server, entry] of entries)
        if (!servers.includes(server)) remove(server, entry);
      for (const server of servers) {
        if (server === selected) continue;
        const lookup = new AbortController();
        const signal = AbortSignal.any([discovery.signal, lookup.signal]);
        let timer: ReturnType<typeof setTimeout> | undefined;
        let pending = false;
        let again = false;
        let delay = 1000;
        function retry() {
          if (signal.aborted) return;
          if (pending) {
            again = true;
            return;
          }
          clearTimeout(timer);
          pending = true;
          void getCurrentAccountId(server)
            .then(async (userId) => {
              if (signal.aborted) return;
              const previous = entries.get(server);
              if (userId) {
                const entry = ensure(server, userId);
                const connection = await entry.ready;
                // Channels confirms its selected route. This discovery owns the other servers.
                const confirmed = await withAbortSignals(
                  [signal, entry.owner.signal, connection.lifetime],
                  (current) => connection.refreshWorkspaceServerPolicy(current),
                );
                if (!confirmed)
                  throw Error("Workspace event policy superseded");
              } else if (previous) remove(server, previous);
              delay = 1000;
            })
            .catch(() => {
              if (signal.aborted) return;
              timer = setTimeout(retry, delay);
              delay = Math.min(delay * 2, 60_000);
            })
            .finally(() => {
              pending = false;
              if (again) {
                again = false;
                retry();
              }
            });
        }
        background.set(server, { retry, lookup });
        window.addEventListener("online", retry);
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            window.removeEventListener("online", retry);
          },
          {
            once: true,
          },
        );
        retry();
      }
    },
    close() {
      discovery.abort();
      background.clear();
      for (const [server, entry] of entries) remove(server, entry, false);
    },
  };
}
