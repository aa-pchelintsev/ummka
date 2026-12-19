import type { ChannelPostChange } from "./channel-post-records.ts";
import type { ReactionPublication } from "./live-post-reactions.ts";
import type { LiveHistoryAccess, LocalPost } from "./local-history.ts";

type Listener = (
  source?: AbortSignal,
  posts?: readonly ChannelPostChange[],
  forwardOrder?: readonly string[],
  signedReadStartedAt?: number,
  reaction?: ReactionPublication,
  access?: readonly LiveHistoryAccess[],
) => void;
type Preview = Pick<LocalPost, "id" | "channelId" | "createAt" | "updateAt">;
export type CheckedThreadPreviews = {
  channelId: string;
  threadId: string | null;
  bodies: Record<string, LocalPost | null>;
};
type PreviewObserver = {
  current(): Iterable<Preview>;
  apply(result: CheckedThreadPreviews): void;
};
type SourceChange =
  | { kind: "roster"; teams: ReadonlySet<string> }
  | {
      kind: "created" | "deleted" | "edited";
      postId: string;
      rootId?: string | null;
    }
  | { kind: "joined" | "left" | "reconcile" };
type Subscription = {
  previews?: PreviewObserver;
  sourceChanged?: (change: SourceChange) => void;
};
type AccountKey = string | symbol;
type QuoteSource = {
  posts: Map<string, symbol>;
  reading: Set<Set<string>>;
};
export type QuoteSourceRead = {
  guard(post: Pick<LocalPost, "id" | "rootId">): () => boolean;
  finish(): void;
};
type ActivityListener = (channelId?: string) => void;
type SidebarChannels = { all: Set<string>; active: Set<string> };
type Departure = (channelId?: string, rootId?: string) => void;
type Audience = {
  left: Set<string>;
  missing: Map<string, symbol>;
  sidebars: Map<string, SidebarChannels>;
  departures: Map<Departure, (channelId: string) => boolean>;
  teams?: Set<string>;
  activity: Set<ActivityListener>;
  channels: Map<string, Map<Listener, Subscription>>;
  handles: number;
  quoteSources: Map<string, QuoteSource>;
};
const audiences = new Map<string, Audience>();
const publications = new Map<AccountKey, Promise<void>>();

export function historyChangesForNotice(changes: readonly ChannelPostChange[]) {
  // Readers get the committed SQLite observations even if REST responses crossed.
  return changes.map((change) => {
    if (
      change.kind === "remove" ||
      (change.reactions === undefined &&
        change.acknowledgements === undefined &&
        (change.channelMentions === undefined ||
          change.channelMentionsObservation !== undefined) &&
        change.reminderTarget === undefined)
    )
      return change;
    const {
      reactions: _reactions,
      acknowledgements: _acknowledgements,
      channelMentions: _channelMentions,
      channelMentionsObservation: _channelMentionsObservation,
      reminderTarget: _reminderTarget,
      ...post
    } = change;
    return {
      ...post,
      ...(change.channelMentionsObservation !== undefined && {
        channelMentions: change.channelMentions,
        channelMentionsObservation: change.channelMentionsObservation,
      }),
    };
  });
}

/** One local commit and its publication per account. Network reads are scheduled by the caller. */
export function createChannelHistoryChanges(account?: string) {
  const key: AccountKey = account ?? Symbol();
  const audience: Audience = (account && audiences.get(account)) || {
    channels: new Map<string, Map<Listener, Subscription>>(),
    activity: new Set<ActivityListener>(),
    handles: 0,
    left: new Set<string>(),
    missing: new Map<string, symbol>(),
    sidebars: new Map(),
    departures: new Map<Departure, (channelId: string) => boolean>(),
    quoteSources: new Map<string, QuoteSource>(),
  };
  audience.handles++;
  if (account) audiences.set(account, audience);
  const { channels } = audience;
  const subscriptions = new Set<() => void>();
  let closed = false;
  function departed(channelId?: string) {
    if (closed) return;
    if (channelId) audience.left.add(channelId);
    for (const listener of audience.departures.keys()) listener(channelId);
  }
  function activityChanged(channelId?: string) {
    for (const listener of audience.activity) listener(channelId);
  }
  // Private replies outlive retained history windows. A removed or denied
  // post can only retire the thread rooted at that ID, never its channel.
  function retireThread(channelId: string, postId: string) {
    for (const listener of audience.departures.keys())
      listener(channelId, postId);
  }
  function emit(channelId: string, args: Parameters<Listener>) {
    const [, posts, , , , restrictions] = args;
    for (const post of posts ?? [])
      if (post.kind === "remove") retireThread(channelId, post.id);
    for (const access of restrictions ?? []) {
      // Only a thread-scoped cutoff identifies a root outside the history limit.
      const id = access.kind === "cutoff" ? access.rootId : access.postId;
      if (id) retireThread(channelId, id);
    }
    activityChanged(channelId);
    for (const listener of channels.get(channelId)?.keys() ?? [])
      listener(...args);
  }
  function changedQuote(channelId: string, postId: string) {
    const source = audience.quoteSources.get(channelId);
    if (!source) return;
    source.posts.delete(postId);
    for (const changes of source.reading) changes.add(postId);
  }
  function sourceChanged(
    channelId: string,
    change: SourceChange,
    replayedMembership = false,
  ) {
    if (
      !replayedMembership &&
      (change.kind === "left" || change.kind === "joined")
    )
      audience.missing.delete(channelId);
    if (change.kind === "left" && !replayedMembership) departed(channelId);
    if (change.kind === "joined" && !replayedMembership)
      audience.left.delete(channelId);
    activityChanged(channelId);
    if (change.kind === "deleted" && change.rootId === null)
      retireThread(channelId, change.postId);
    if ("postId" in change) changedQuote(channelId, change.postId);
    else audience.quoteSources.delete(channelId);
    for (const listener of channels.get(channelId)?.values() ?? [])
      listener.sourceChanged?.(change);
  }
  function confirmMembership(channelId: string) {
    if (closed) return;
    audience.missing.delete(channelId);
    if (audience.left.has(channelId))
      sourceChanged(channelId, { kind: "joined" });
  }
  return {
    observeQuoteSource(channelId: string): QuoteSourceRead {
      const source = audience.quoteSources.get(channelId) ?? {
        posts: new Map<string, symbol>(),
        reading: new Set<Set<string>>(),
      };
      audience.quoteSources.set(channelId, source);
      // SQLite returns the root ID. Until then an edit or deletion may concern either body.
      const changes = new Set<string>();
      source.reading.add(changes);
      function token(id: string) {
        const value = source.posts.get(id) ?? Symbol();
        source.posts.set(id, value);
        return value;
      }
      return {
        guard({ id, rootId }) {
          if (changes.has(id) || (rootId && changes.has(rootId)))
            return () => false;
          const body = token(id);
          const root = rootId && token(rootId);
          return () =>
            !closed &&
            audience.quoteSources.get(channelId) === source &&
            source.posts.get(id) === body &&
            (!rootId || source.posts.get(rootId) === root);
        },
        finish() {
          source.reading.delete(changes);
          changes.clear();
        },
      };
    },
    async publishAfterCommit<T>(operation: () => Promise<T>) {
      const committed = (publications.get(key) ?? Promise.resolve()).then(
        operation,
      );
      const finished = committed.then(
        () => {},
        () => {},
      );
      publications.set(key, finished);
      try {
        return await committed;
      } finally {
        if (publications.get(key) === finished) publications.delete(key);
      }
    },
    activityChanged,
    subscribeActivity(listener: ActivityListener) {
      if (closed) return () => {};
      const receive: ActivityListener = (id) => listener(id);
      audience.activity.add(receive);
      function unsubscribe() {
        audience.activity.delete(receive);
        subscriptions.delete(unsubscribe);
      }
      subscriptions.add(unsubscribe);
      return unsubscribe;
    },
    subscribe(
      channelId: string,
      listener: Listener,
      previews?: PreviewObserver,
      sourceChanged?: Subscription["sourceChanged"],
    ) {
      if (closed) return () => {};
      const listeners =
        channels.get(channelId) ?? new Map<Listener, Subscription>();
      channels.set(channelId, listeners);
      const receive: Listener = (...args) => listener(...args);
      listeners.set(receive, { previews, sourceChanged });
      function unsubscribe() {
        listeners.delete(receive);
        if (!listeners.size && channels.get(channelId) === listeners)
          channels.delete(channelId);
        subscriptions.delete(unsubscribe);
      }
      subscriptions.add(unsubscribe);
      return unsubscribe;
    },
    departed,
    hasLeft: (channelId: string) => audience.left.has(channelId),
    subscribeToDepartures(
      receive: Departure,
      hasReply: (channelId: string) => boolean = () => true,
    ) {
      if (closed) return () => {};
      const listener: Departure = (...scope) => receive(...scope);
      audience.departures.set(listener, hasReply);
      function unsubscribe() {
        audience.departures.delete(listener);
        subscriptions.delete(unsubscribe);
      }
      subscriptions.add(unsubscribe);
      return unsubscribe;
    },
    sourceChanged,
    confirmMembership,
    // Link previews use team names. Membership comparisons need stable IDs.
    roster(teams: readonly { id: string }[], seed = false) {
      if (closed || (seed && audience.teams)) return;
      const previous = audience.teams;
      const ids = new Set(teams.map((team) => team.id));
      audience.teams = ids;
      for (const teamId of audience.sidebars.keys())
        if (!ids.has(teamId)) audience.sidebars.delete(teamId);
      if (previous && [...previous].some((team) => !ids.has(team))) departed();
    },
    // An archive and restore can both occur before the next signed sidebar.
    // Retire discovery without changing the last confirmed membership.
    invalidateChannelEligibility(channelId: string) {
      for (const sidebar of audience.sidebars.values())
        if (sidebar.all.has(channelId))
          sidebar.active = new Set(sidebar.active);
    },
    sidebarChannels(teamId: string): ReadonlySet<string> | undefined {
      return audience.sidebars.get(teamId)?.active;
    },
    needsSidebarSeed(teamId: string) {
      return (
        !closed &&
        audience.departures.size > 0 &&
        !audience.sidebars.has(teamId)
      );
    },
    async sidebar(
      teamId: string,
      channels: readonly { id: string; deleteAt?: number }[],
      seed = false,
      stillMember?: (channelId: string) => Promise<boolean | undefined>,
    ) {
      const previous = audience.sidebars.get(teamId);
      if (closed || (seed && previous)) return;
      const ids = new Set(channels.map((row) => row.id));
      // Retain archived channels for notices about membership, but exclude
      // them from the signed author search just as the SQLite writer does.
      const active = channels.some((row) => row.deleteAt)
        ? new Set(channels.filter((row) => !row.deleteAt).map((row) => row.id))
        : ids;
      // Preserve identity only across *consecutive* equal snapshots. An
      // archive and restore between two searches must invalidate the first.
      const unchanged =
        previous?.active.size === active.size &&
        [...active].every((id) => previous.active.has(id));
      audience.sidebars.set(teamId, {
        all: ids,
        active: unchanged ? previous.active : active,
      });
      if (seed) return;
      if (!unchanged) activityChanged();
      // Older rosters may still include a moved channel. Retry inconclusive reads
      // at the next signed refresh and ignore results superseded in between.
      const { missing } = audience;
      // Publish every confirmation before awaiting even the first lookup.
      for (const id of ids) confirmMembership(id);
      if (previous)
        for (const id of previous.all)
          if (!ids.has(id)) missing.set(id, Symbol());
      for (const id of [...missing.keys()]) {
        if (!missing.has(id)) continue;
        if (![...audience.departures.values()].some((has) => has(id))) {
          missing.delete(id);
          continue;
        }
        const ticket = Symbol();
        missing.set(id, ticket);
        const member = stillMember ? await stillMember(id) : false;
        if (closed || member === undefined || missing.get(id) !== ticket)
          continue;
        missing.delete(id);
        if (!member) departed(id);
        else confirmMembership(id);
      }
    },
    teamLeft(teamId?: string) {
      if (closed) return;
      audience.missing.clear();
      if (teamId) {
        audience.teams?.delete(teamId);
        audience.sidebars.delete(teamId);
      }
      departed();
    },
    reconcileSources(change: SourceChange = { kind: "reconcile" }) {
      activityChanged();
      audience.quoteSources.clear();
      for (const listeners of channels.values())
        for (const listener of listeners.values())
          listener.sourceChanged?.(change);
    },
    mountedPreviews(channelId: string) {
      const byId = new Map<string, Preview>();
      for (const { previews: observer } of channels.get(channelId)?.values() ??
        []) {
        if (!observer) continue;
        for (const {
          id,
          channelId,
          createAt,
          updateAt,
        } of observer.current()) {
          const prior = byId.get(id);
          if (!prior || prior.updateAt < updateAt)
            byId.set(id, { id, channelId, createAt, updateAt });
        }
      }
      return [...byId.values()];
    },
    publishPreviews(result: CheckedThreadPreviews) {
      for (const { previews: observer } of channels
        .get(result.channelId)
        ?.values() ?? [])
        observer?.apply(result);
    },
    notify(
      channelId: string,
      source?: AbortSignal,
      posts?: readonly ChannelPostChange[],
      forwardOrder?: readonly string[],
      signedReadStartedAt?: number,
      access?: readonly LiveHistoryAccess[],
    ) {
      if (!posts || access?.length) audience.quoteSources.delete(channelId);
      else for (const post of posts) changedQuote(channelId, post.id);
      const observed: Parameters<Listener> = [source, posts, forwardOrder];
      if (signedReadStartedAt !== undefined) observed.push(signedReadStartedAt);
      if (access?.length) observed[5] = access;
      emit(channelId, observed);
    },
    notifyAccess(
      channelId: string,
      source: AbortSignal | undefined,
      access: LiveHistoryAccess,
    ) {
      audience.quoteSources.delete(channelId);
      emit(channelId, [
        source,
        undefined,
        undefined,
        undefined,
        undefined,
        [access],
      ]);
    },
    notifyReaction(
      source: AbortSignal,
      reaction: ReactionPublication,
      signedReadStartedAt?: number,
    ) {
      emit(reaction.channelId, [
        source,
        undefined,
        undefined,
        signedReadStartedAt,
        reaction,
      ]);
    },
    close() {
      if (closed) return;
      closed = true;
      audience.handles--;
      if (account && !audience.handles) audiences.delete(account);
      for (const unsubscribe of subscriptions) unsubscribe();
    },
  };
}
