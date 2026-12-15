import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { IncomingVisitPost } from "../mattermost/account-channel-events.ts";
import { unreadVisitTime } from "../mattermost/sidebar-rows.ts";
import type {
  ChannelMemberObservation,
  ChannelVisitReceipt,
  TeamSidebar,
} from "../mattermost/team-sidebar.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type View = Pick<WorkspaceConnection, "recordChannelVisit">;
type AwaitedPost = { id: string; rootId: string | null; dispatched: boolean };
type Receipt = (receipt: ChannelVisitReceipt | null, error?: unknown) => void;

// Mattermost Web's IGNORE_POST_TYPES; an add directed at this account is visible activity.
const ignoredVisitTypes = new Set([
  "system_add_remove",
  "system_add_to_channel",
  "system_channel_deleted",
  "system_channel_restored",
  "system_join_leave",
  "system_join_channel",
  "system_leave_channel",
  "system_remove_from_channel",
  "system_join_team",
  "system_leave_team",
  "system_add_to_team",
  "system_remove_from_team",
]);

type VisitPost = {
  userId: string;
  type: string;
  fromWebhook?: boolean;
  channelEvent?: { kind: string; memberId?: string };
};
function renewsChannelVisit(post: IncomingVisitPost) {
  if (ignoredVisitTypes.has(post.type))
    return post.type === "system_add_to_channel" && post.addedSelf;
  return !post.own || post.type.startsWith("system_") || post.fromWebhook;
}

// Mattermost records the current channel on the session. A delayed write for
// the previous route must settle before the next write is dispatched.
export function channelVisitQueue(account: View) {
  const session = Symbol("active channel");
  type Key = string | typeof session;
  const writes = new Map<Promise<void>, ReadonlySet<Key>>();
  let intended: string | null = null;
  let active: string | null = null;
  let pendingSelection: string | null = null;
  let generation = 0;
  function afterPending<T>(operation: () => Promise<T>, keys?: readonly Key[]) {
    const earlier = [...writes]
      .filter(([, held]) => !keys || keys.some((key) => held.has(key)))
      .map(([done]) => done);
    return Promise.all(earlier).then(operation);
  }
  let withdrawVisit: (() => void) | undefined;
  function schedule<T>(
    keys: readonly Key[],
    operation: (dispatched: () => void) => Promise<T>,
    {
      visit = false,
      after = keys,
      beforeSend,
    }: {
      visit?: boolean;
      after?: readonly Key[];
      beforeSend?: AbortSignal;
    } = {},
  ) {
    const next = afterPending(() => {
      if (withdrawVisit === release) withdrawVisit = undefined;
      beforeSend?.throwIfAborted();
      return operation(dispatched);
    }, after);
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    function dispatched() {
      beforeSend?.removeEventListener("abort", release);
    }
    function release() {
      dispatched();
      writes.delete(done);
      finish();
    }
    writes.set(done, new Set(keys));
    if (beforeSend?.aborted) release();
    else beforeSend?.addEventListener("abort", release, { once: true });
    if (visit) withdrawVisit = release;
    void next.then(release, release);
    return next;
  }
  function enqueue<T>(operation: () => Promise<T>, channel?: string | null) {
    // A post mark waits for departure but does not change the active channel.
    return channel
      ? schedule([channel], operation, { after: [session, channel] })
      : schedule([session], operation);
  }
  // Mattermost retains at most 128 sent events for replay across a disconnect.
  const renewedPosts = new Set<string>();
  let marks = new Map<string, ChannelVisitReceipt>();
  const listeners = new Set<() => void>();
  function publishMany(receipts: readonly ChannelVisitReceipt[]) {
    let next = marks;
    for (const mark of receipts) {
      const previous = next.get(mark.channelId);
      const member =
        previous && BigInt(previous.order) >= BigInt(mark.order)
          ? previous
          : mark;
      const totals =
        mark.totals &&
        (!previous?.totals ||
          BigInt(mark.totals.order) > BigInt(previous.totals.order))
          ? mark.totals
          : previous?.totals;
      if (member === previous && totals === previous?.totals) continue;
      if (next === marks) next = new Map(marks);
      next.set(
        mark.channelId,
        member.totals === totals ? member : { ...member, totals },
      );
    }
    if (next === marks) return;
    marks = next;
    for (const listener of listeners) listener();
  }
  function publish(mark: ChannelVisitReceipt) {
    publishMany([mark]);
  }
  return {
    enqueue,
    hasRenewedPost: (id: string) => renewedPosts.has(id),
    rememberRenewedPost(id: string) {
      renewedPosts.add(id);
      if (renewedPosts.size > 128) {
        const oldest = renewedPosts.values().next().value;
        if (oldest !== undefined) renewedPosts.delete(oldest);
      }
    },
    // Passive retries wait for writes already in flight. SQLite reserves the
    // observation order before each GET so later writes can still proceed.
    afterPending,
    markChannels<T>(
      ids: readonly string[],
      operation: (dispatched: () => void) => Promise<T>,
      beforeSend?: AbortSignal,
    ) {
      return schedule(ids, operation, { beforeSend });
    },
    publish,
    publishMany,
    snapshot: () => marks,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    select(
      teamId: string,
      channel: string | null,
      online: boolean,
      receipt: Receipt,
      consumeConfirmedPost?: () => boolean,
    ) {
      const target = channel === null ? null : teamId + "/" + channel;
      if (!online) {
        withdrawVisit?.();
        withdrawVisit = undefined;
        generation++;
        intended = null;
        pendingSelection = null;
        return;
      }
      if (consumeConfirmedPost) {
        // A delivery can complete after navigation or a manual unread.
        if (!channel || (intended !== null && intended !== target)) return;
        if (pendingSelection === target) {
          // The user's pending selection already covers posts received before it starts.
          consumeConfirmedPost();
          return;
        }
      } else if (intended === target && (channel !== null || active === null)) {
        return;
      }
      intended = target;
      pendingSelection = consumeConfirmedPost ? null : target;
      const request = ++generation;
      withdrawVisit?.();
      void schedule(
        channel ? [session, channel] : [session],
        async () => {
          if (generation !== request || (channel === null && active === null))
            return;
          pendingSelection = null;
          if (consumeConfirmedPost && !consumeConfirmedPost()) return;
          // A lost response can still have changed the server's active channel.
          if (channel !== null) active = channel;
          try {
            const mark = await account.recordChannelVisit(teamId, channel);
            active = channel;
            if (mark) publish(mark);
            if (generation === request && channel !== null) receipt(mark);
          } catch (error) {
            if (generation === request) receipt(null, error);
          }
        },
        { visit: true },
      );
    },
    get intended() {
      return intended;
    },
  };
}

const queues = new WeakMap<View, ReturnType<typeof channelVisitQueue>>();
export function channelVisitsFor(account: View) {
  let queue = queues.get(account);
  if (!queue) {
    queue = channelVisitQueue(account);
    queues.set(account, queue);
  }
  return queue;
}
// SQLite orders member reads and channel totals independently. The open team
// still owns its categories, channel metadata, selection and access confirmation.
export function useVisitedSidebar(account: View, sidebar: TeamSidebar | null) {
  const queue = channelVisitsFor(account);
  const marks = useSyncExternalStore(queue.subscribe, queue.snapshot);
  return useMemo(() => {
    if (!sidebar || !marks.size) return sidebar;
    const memberOrders = { ...sidebar.memberOrders };
    const totalOrders = { ...sidebar.totalOrders };
    let changed = false;
    const channels = sidebar.data.channels.map((channel) => {
      const mark = marks.get(channel.id);
      if (!mark) return channel;
      const member =
        BigInt(mark.order) > BigInt(sidebar.memberOrders?.[channel.id] ?? 0)
          ? mark.counts
          : undefined;
      const totals =
        mark.totals &&
        BigInt(mark.totals.order) >
          BigInt(sidebar.totalOrders?.[channel.id] ?? 0)
          ? mark.totals.counts
          : undefined;
      if (!member && !totals) return channel;
      if (member) memberOrders[channel.id] = mark.order;
      if (totals && mark.totals) totalOrders[channel.id] = mark.totals.order;
      changed = true;
      return { ...channel, ...member, ...totals };
    });
    return changed
      ? {
          ...sidebar,
          memberOrders,
          totalOrders,
          data: { ...sidebar.data, channels },
        }
      : sidebar;
  }, [sidebar, marks]);
}
function subscribeForeground(listener: () => void) {
  window.addEventListener("focus", listener);
  window.addEventListener("blur", listener);
  document.addEventListener("visibilitychange", listener);
  return () => {
    window.removeEventListener("focus", listener);
    window.removeEventListener("blur", listener);
    document.removeEventListener("visibilitychange", listener);
  };
}
const foreground = () =>
  document.visibilityState === "visible" && document.hasFocus();

export function useChannelVisit(
  account: View &
    Pick<
      WorkspaceConnection,
      "recordChannelUnread" | "readTeamSidebar" | "checkChannelMember"
    >,
  teamId: string,
  channel: string | null,
  ready: boolean,
  online: boolean,
  sessionIssue: (issue: "session" | "unauthorized") => void,
  collapsedThreads: boolean,
  visible = true,
) {
  // Covering the channel suspends automatic views but keeps its unread intent.
  const focused =
    useSyncExternalStore(subscribeForeground, foreground) && visible;
  const queue = useMemo(() => channelVisitsFor(account), [account]);
  const connected = useRef(online);
  const scope = useMemo(
    () => ({
      channel,
      teamId,
      account,
      held: false,
      pending: false,
      awaitingPost: null as AwaitedPost | null,
      remoteUnread: null as { at: number } | null,
      signal: undefined as AbortSignal | undefined,
    }),
    [channel, teamId, account],
  );
  useLayoutEffect(() => {
    if (!visible || (collapsedThreads && scope.awaitingPost?.rootId))
      scope.awaitingPost = null;
  }, [scope, collapsedThreads, visible]);
  const current = useRef<typeof scope | null>(null);
  useLayoutEffect(() => {
    const owner = new AbortController();
    scope.signal = owner.signal;
    current.current = scope;
    return () => {
      owner.abort();
      current.current = null;
    };
  }, [scope]);
  const [manual, setManual] = useState<{
    scope: typeof scope;
    status: "writing" | "confirmed" | "unknown" | "checking";
    postId?: string;
    checkedAt?: number | null;
    attempted?: { id: string; createAt: number };
  }>();
  const ownManual = manual?.scope === scope ? manual : undefined;
  const [failed, setFailed] = useState<{
    teamId: string;
    channel: string;
    post?: AwaitedPost;
  } | null>(null);
  const receive = useEffectEvent(
    (
      _mark: ChannelVisitReceipt | null,
      error?: unknown,
      post?: AwaitedPost,
    ) => {
      if (error !== undefined) {
        const problem = workspaceFailure(error, "network");
        if (problem === "session" || problem === "unauthorized")
          sessionIssue(problem);
        else if (channel && (!post || scope.awaitingPost === post))
          setFailed({
            teamId,
            channel,
            post:
              post ??
              (scope.awaitingPost?.dispatched ? scope.awaitingPost : undefined),
          });
        return;
      }
      setFailed(null);
    },
  );
  const selected =
    !scope.held &&
    focused &&
    channel &&
    (ready || queue.intended === teamId + "/" + channel)
      ? channel
      : null;
  useEffect(() => {
    connected.current = online;
    queue.select(
      teamId,
      scope.remoteUnread === null ? selected : null,
      online,
      receive,
    );
    if (!selected) setFailed(null);
  }, [queue, teamId, selected, online, scope]);
  useEffect(
    () => () => queue.select(teamId, null, connected.current, () => {}),
    [queue, teamId],
  );
  async function markUnread(
    { id: postId, createAt }: { id: string; createAt: number },
    collapsedThreads: boolean,
  ) {
    if (
      !channel ||
      current.current !== scope ||
      scope.pending ||
      !online ||
      ownManual?.status === "unknown"
    )
      return;
    scope.pending = true;
    scope.held = true;
    scope.awaitingPost = null;
    const pending = {
      ...ownManual,
      scope,
      attempted: { id: postId, createAt },
    };
    setManual({ ...pending, status: "writing" });
    const uncertain = { ...pending, status: "unknown" as const };
    queue.select(teamId, null, true, receive);
    try {
      return await queue.enqueue(async () => {
        try {
          const mark = await account.recordChannelUnread(
            teamId,
            channel,
            postId,
            collapsedThreads,
          );
          if (mark) queue.publish(mark);
          if (current.current !== scope) return;
          if (!mark) {
            setManual(uncertain);
            return;
          }
          setManual({ scope, status: "confirmed", postId });
          return true;
        } catch (error) {
          if (current.current !== scope) return;
          const cause = workspaceFailure(error, "network");
          if (cause === "unauthorized" || cause === "session")
            sessionIssue(cause);
          else if (cause === "forbidden") {
            scope.held = Boolean(ownManual);
            setManual(ownManual);
          } else setManual(uncertain);
          throw error;
        }
      }, channel);
    } finally {
      scope.pending = false;
    }
  }
  async function checkUnread(collapsed: boolean) {
    if (
      !channel ||
      !online ||
      current.current !== scope ||
      scope.pending ||
      ownManual?.status !== "unknown"
    )
      return;
    scope.pending = true;
    setManual({ ...ownManual, status: "checking" });
    try {
      const mark = await account.checkChannelMember(teamId, channel);
      if (!mark) throw Error("Channel observation superseded");
      queue.publish(mark);
      const sidebar = await account.readTeamSidebar(teamId);
      if (current.current !== scope || !sidebar) return;
      const row = sidebar.data.channels.find((row) => row.id === channel);
      const effective =
        row &&
        BigInt(mark.order) >= BigInt(sidebar.memberOrders?.[channel] ?? 0)
          ? { ...row, ...mark.counts }
          : row;
      const checkedAt = unreadVisitTime(effective, collapsed);
      const target = ownManual.attempted;
      setManual(
        target && checkedAt === target.createAt - 1
          ? { scope, status: "confirmed", postId: target.id }
          : { scope, status: "confirmed", checkedAt },
      );
    } finally {
      scope.pending = false;
      setManual((value) =>
        value?.scope === scope && value.status === "checking"
          ? ownManual
          : value,
      );
    }
  }
  const retry =
    failed?.teamId === teamId &&
    failed.channel === channel &&
    channel &&
    online &&
    focused &&
    !scope.remoteUnread &&
    !scope.held &&
    (failed.post ?? null) === scope.awaitingPost
      ? () => {
          if (
            !canViewPost(channel) ||
            (failed.post ?? null) !== scope.awaitingPost
          )
            return;
          if (failed.post) {
            failed.post.dispatched = false;
            renewPost(channel, failed.post);
          } else {
            queue.select(teamId, null, online, receive);
            queue.select(teamId, channel, online, receive);
          }
          setFailed(null);
        }
      : null;
  function canViewPost(channelId: string) {
    return (
      selected === channelId &&
      current.current === scope &&
      !scope.held &&
      online &&
      foreground() &&
      scope.remoteUnread === null &&
      (queue.intended === null || queue.intended === teamId + "/" + channelId)
    );
  }
  function renewPost(channelId: string, expected: AwaitedPost) {
    if (expected.dispatched) return;
    queue.select(
      teamId,
      channelId,
      true,
      (mark, error) => {
        if (error === undefined && scope.awaitingPost === expected)
          scope.awaitingPost = null;
        receive(mark, error, expected);
      },
      () => {
        if (
          scope.awaitingPost !== expected ||
          expected.dispatched ||
          !canViewPost(channelId)
        )
          return false;
        expected.dispatched = true;
        queue.rememberRenewedPost(expected.id);
        return true;
      },
    );
  }
  function observeViewedAt(viewed: number | null | undefined) {
    if (scope.remoteUnread && viewed != null && viewed > scope.remoteUnread.at)
      scope.remoteUnread = null;
  }
  return {
    retry,
    async recheckRemoteUnread() {
      const signal = scope.signal;
      const hold = scope.remoteUnread;
      if (
        !channel ||
        !hold ||
        current.current !== scope ||
        !signal ||
        signal.aborted
      )
        return;
      try {
        const mark = await account.checkChannelMember(
          teamId,
          channel,
          signal,
          (viewedAt) => {
            if (
              !signal.aborted &&
              current.current === scope &&
              scope.remoteUnread === hold
            )
              observeViewedAt(viewedAt);
          },
        );
        if (mark && !signal.aborted) queue.publish(mark);
      } catch (error) {
        if (!signal.aborted) throw error;
      }
    },
    beginMemberRead(): ChannelMemberObservation | undefined {
      const hold = scope.remoteUnread;
      if (!channel || !hold) return;
      return {
        channelId: channel,
        confirm(mark) {
          if (
            mark.channelId !== channel ||
            current.current !== scope ||
            scope.remoteUnread !== hold
          )
            return;
          const latest = queue.snapshot().get(channel);
          if (!latest || BigInt(mark.order) >= BigInt(latest.order))
            observeViewedAt(mark.counts.lastViewedAt);
        },
      };
    },
    remoteUnread(channelId: string, lastViewedAt: number) {
      if (current.current !== scope || channel !== channelId) return;
      scope.awaitingPost = null;
      scope.remoteUnread = { at: lastViewedAt };
      setFailed(null);
      if (queue.intended === teamId + "/" + channelId)
        queue.select(teamId, null, connected.current, receive);
    },
    remoteViews(times: Readonly<Record<string, number>>) {
      if (!channel || current.current !== scope) return;
      observeViewedAt(times[channel]);
    },
    // viewChannel acknowledges the whole channel. One awaited eligible ID is enough
    // to connect its newest delivery to a readable row, even on a later page.
    awaitPost(
      channelId: string,
      postId: string,
      rootId: string | null = null,
      visit?: IncomingVisitPost,
    ) {
      if (
        (!rootId || !collapsedThreads) &&
        canViewPost(channelId) &&
        (!visit || renewsChannelVisit(visit)) &&
        !queue.hasRenewedPost(postId)
      ) {
        scope.awaitingPost = { id: postId, rootId, dispatched: false };
        setFailed(null);
      }
    },
    cancelPost(channelId: string, postId: string) {
      if (
        current.current === scope &&
        channel === channelId &&
        (scope.awaitingPost?.id === postId ||
          scope.awaitingPost?.rootId === postId)
      )
        scope.awaitingPost = null;
    },
    confirmPosts(
      rows: readonly (
        | { id: string; kind: "remove" }
        | ({ id: string; kind: "save"; cachedProjection?: true } & VisitPost)
      )[],
      userId: string,
    ) {
      const expected = scope.awaitingPost;
      if (!expected) return;
      if (
        rows.some(
          (row) =>
            row.kind === "remove" &&
            (row.id === expected.id || row.id === expected.rootId),
        )
      ) {
        scope.awaitingPost = null;
        return;
      }
      const row = rows.find(
        (row) =>
          row.id === expected.id &&
          row.kind === "save" &&
          !row.cachedProjection,
      );
      if (row?.kind === "save") {
        if (
          !channel ||
          !canViewPost(channel) ||
          !renewsChannelVisit({
            own: row.userId === userId,
            type: row.type,
            fromWebhook: row.fromWebhook === true,
            addedSelf:
              row.channelEvent?.kind === "member" &&
              row.channelEvent.memberId === userId,
          })
        ) {
          scope.awaitingPost = null;
          return;
        }
        renewPost(channel, expected);
      }
    },
    markUnread,
    checkUnread,
    manual: ownManual,
  };
}
