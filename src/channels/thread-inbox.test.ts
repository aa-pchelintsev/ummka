import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import {
  installAbortSignalMethods,
  withAbortSignals,
} from "../device/abort-signal.ts";
import {
  type FollowedPageRead,
  publishFollowedThreads,
} from "../mattermost/account-followed-threads.ts";
import { createChannelHistoryChanges } from "../mattermost/channel-history-changes.ts";
import { channelPostChanges } from "../mattermost/channel-post-records.ts";
import { openThreadInbox, type ThreadVisitPlace } from "./thread-inbox.ts";

type Reader = Parameters<typeof openThreadInbox>[0];
type Page = Awaited<ReturnType<FollowedPageRead>>;
const teamId = "t".repeat(26);
const row = (id: string, time = 50): Page["items"][number] => ({
  id: id.repeat(26),
  lastReplyAt: time,
  lastViewedAt: 1,
  unreadReplies: 2,
  unreadMentions: 1,
  post: null,
  participantIds: [],
  replyCount: 3,
  isUrgent: false,
});
const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => row(id));
const totals = {
  total: 100,
  totalUnreadThreads: 4,
  totalUnreadMentions: 6,
  totalUnreadUrgentMentions: 2,
};
const page = (items: Page["items"], more = false): Page => ({
  items,
  nextBefore: more ? (items.at(-1)?.id ?? null) : null,
});
function setup() {
  const account = {
    publishFollowedThreads,
    readFollowedThreads: vi.fn<FollowedPageRead>(),
    readFollowedThreadTotals: vi
      .fn<Reader["readFollowedThreadTotals"]>()
      .mockResolvedValue(totals),
  };
  return { account, view: openThreadInbox(account, teamId) };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("the first visit joins a background list read without showing or selecting a thread", async () => {
  const { account, view } = setup();
  const response = deferred<Page>();
  account.readFollowedThreads.mockReturnValueOnce(response.promise);
  const refresh = view.refreshReadState();
  await vi.waitFor(() =>
    expect(account.readFollowedThreads).toHaveBeenCalledOnce(),
  );
  const opening = view.show("followed");
  response.resolve(page([a]));
  await Promise.all([refresh, opening]);
  expect(view.getSnapshot().page.rows).toEqual([a]);
  expect(view.hasCurrentMembership(a)).toBe(true);
  expect(account.readFollowedThreads).toHaveBeenCalledOnce();
});

test.each(["before", "after", "stay"])(
  "a visit during startup totals shares one page with current membership (leave: %s)",
  async (leave) => {
    const { account, view } = setup();
    const first = deferred<typeof totals>();
    const list = deferred<Page>();
    account.readFollowedThreadTotals.mockReturnValueOnce(first.promise);
    account.readFollowedThreads.mockReturnValueOnce(list.promise);
    const refresh = view.refreshReadState(new AbortController().signal);
    const open = view.show("followed");
    await Promise.resolve();
    expect(account.readFollowedThreads).not.toHaveBeenCalled();
    if (leave === "before") view.hide();
    first.resolve(totals);
    await refresh;
    if (leave === "after") view.hide();
    list.resolve(page([a]));
    await open;
    await vi.waitFor(() => expect(view.hasCurrentMembership(a)).toBe(true));
    expect(view.getSnapshot().page.rows).toEqual([a]);
    await view.show("followed", true);
    expect(account.readFollowedThreads).toHaveBeenCalledOnce();
    expect(view.hasCurrentMembership(a)).toBe(true);
  },
);

test("switching tabs during startup waits for totals and keeps the selected tab current", async () => {
  const { account, view } = setup();
  const first = deferred<typeof totals>();
  const list = deferred<Page>();
  account.readFollowedThreadTotals.mockReturnValueOnce(first.promise);
  account.readFollowedThreads.mockReturnValueOnce(list.promise);
  const refresh = view.refreshReadState(new AbortController().signal);
  const opening = view.show("followed");
  const switching = view.show("unread");
  await Promise.resolve();
  expect(account.readFollowedThreads).not.toHaveBeenCalled();
  first.resolve(totals);
  await refresh;
  view.hide();
  list.resolve(page([a]));
  await Promise.all([opening, switching]);
  await view.show("unread", true);
  expect(
    account.readFollowedThreads.mock.calls.map(([query]) => query.unread),
  ).toEqual([true]);
  expect(view.hasCurrentMembership(a)).toBe(true);
});

test("recovery of a hidden count checks the loaded memberships after the new baseline", async () => {
  const { account, view } = setup();
  account.readFollowedThreads.mockImplementation(async ({ before }) =>
    before ? page([b]) : page([a], true),
  );
  await view.refreshReadState();
  await view.show("followed");
  await view.loadMore();
  view.hide();
  account.readFollowedThreadTotals.mockRejectedValueOnce(
    new TypeError("offline"),
  );
  await view.refreshReadState();
  expect(view.getSnapshot().totals.status).toBe("network");
  await view.show("followed", true);
  expect(view.getSnapshot().totals.status).toBe("ready");
  expect(view.hasCurrentMembership(a)).toBe(true);
  expect(view.hasCurrentMembership(b)).toBe(true);
});

test("a quiet return to an empty Unread tab reuses its signed zero", async () => {
  const { account, view } = setup();
  account.readFollowedThreadTotals.mockResolvedValue({
    ...totals,
    totalUnreadThreads: 0,
  });
  await view.refreshTotals();
  await view.show("unread");
  view.hide();
  await view.refreshReadState();
  expect(view.getSnapshot().page).toEqual({
    status: "ready",
    rows: [],
    nextBefore: null,
  });
  await view.show("unread", true);
  expect(account.readFollowedThreads).not.toHaveBeenCalled();
  expect(account.readFollowedThreadTotals).toHaveBeenCalledTimes(2);
});

test("leaving before the read count settles replaces the retained unread cursor", async () => {
  const { account, view } = setup();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a], true))
    .mockResolvedValueOnce(page([b], true))
    .mockResolvedValueOnce(page([c]));
  await view.show("unread");
  view.select(a.id);
  const count = deferred<typeof totals>();
  account.readFollowedThreadTotals.mockReturnValueOnce(count.promise);
  const confirmation = view.confirmRead({
    ...a,
    lastViewedAt: a.lastReplyAt,
    unreadReplies: 0,
    unreadMentions: 0,
  });
  await Promise.resolve();
  view.hide();
  count.resolve(totals);
  await confirmation;
  await view.show("unread", true);
  expect(view.getSnapshot().page.rows).toEqual([b]);
  await view.loadMore();
  expect(account.readFollowedThreads.mock.calls.map(([q]) => q.before)).toEqual(
    [undefined, undefined, b.id],
  );
  expect(view.getSnapshot().page.rows).toEqual([b, c]);
});

test("a hidden zero clears obsolete unread pages after following", async () => {
  const { account, view } = setup();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a], true))
    .mockResolvedValueOnce(page([b], true))
    .mockResolvedValueOnce(page([]));
  await view.show("unread");
  await view.loadMore();
  view.hide();
  account.readFollowedThreadTotals.mockResolvedValue({
    ...totals,
    totalUnreadThreads: 0,
    totalUnreadMentions: 0,
    totalUnreadUrgentMentions: 0,
  });
  await view.confirmFollow();
  expect(view.getSnapshot().page).toMatchObject({
    status: "ready",
    rows: [],
    nextBefore: null,
  });
  await view.show("unread", true);
  expect(view.getSnapshot().page.rows).toEqual([]);
});

test("a short visit does not cancel the team background read", async () => {
  const { account, view } = setup();
  const response = deferred<Page>();
  account.readFollowedThreads.mockReturnValueOnce(response.promise);
  const refresh = view.refreshReadState();
  await vi.waitFor(() =>
    expect(account.readFollowedThreads).toHaveBeenCalledOnce(),
  );
  const opening = view.show("followed");
  view.hide();
  response.resolve(page([a]));
  await Promise.all([refresh, opening]);
  expect(view.getSnapshot().page.rows).toEqual([a]);
  await view.show("followed", true);
  expect(account.readFollowedThreads).toHaveBeenCalledOnce();
});

test("marking an absent thread unread replaces the warm page before loading more", async () => {
  const { account, view } = setup();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a], true))
    .mockResolvedValueOnce(page([a], true))
    .mockResolvedValueOnce(page([b], true))
    .mockResolvedValueOnce(page([a]));
  await view.show("unread");
  view.hide();
  await view.refreshReadState();
  account.readFollowedThreadTotals.mockResolvedValue({
    ...totals,
    totalUnreadThreads: 5,
  });
  await view.confirmRead(b);
  expect(view.getSnapshot().page.rows).toEqual([b]);
  await view.show("unread", true);
  await view.loadMore();
  expect(account.readFollowedThreads.mock.calls.map(([q]) => q.before)).toEqual(
    [undefined, undefined, undefined, b.id],
  );
  expect(view.getSnapshot().page.rows).toEqual([b, a]);
});

test.each(["followed", "unread"] as const)(
  "a hidden %s refresh updates order and read state before reopening",
  async (tab) => {
    const { account, view } = setup();
    account.readFollowedThreads
      .mockResolvedValueOnce(page([a], true))
      .mockResolvedValueOnce(page([b]));
    await view.show(tab);
    await view.loadMore();
    view.hide();
    const latest = { ...b, lastReplyAt: 100, unreadReplies: 3 };
    const rest =
      tab === "unread" ? [] : [{ ...a, unreadReplies: 0, unreadMentions: 0 }];
    account.readFollowedThreads
      .mockResolvedValueOnce(page([latest], true))
      .mockResolvedValueOnce(page(rest));
    await view.refreshReadState();
    expect(view.getSnapshot().page.rows).toEqual([latest, ...rest]);
    await view.show(tab);
    expect(account.readFollowedThreads).toHaveBeenCalledTimes(4);
    expect(account.readFollowedThreads.mock.calls.at(-1)?.[0]).toMatchObject({
      before: b.id,
      unread: tab === "unread",
    });
  },
);

test("ordered delivery finishes while a hidden continuation is still pending", async () => {
  const { account, view } = setup();
  const held = deferred<Page>();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a], true))
    .mockResolvedValueOnce(page([b]))
    .mockResolvedValueOnce(page([b], true))
    .mockReturnValueOnce(held.promise);
  await view.show("followed");
  await view.loadMore();
  view.hide();
  const finished = vi.fn();
  const delivery = new AbortController();
  const refresh = view.refreshReadState(delivery.signal).then(finished);
  await vi.waitFor(() =>
    expect(account.readFollowedThreads).toHaveBeenCalledTimes(4),
  );
  expect(finished).toHaveBeenCalledOnce();
  const opening = view.show("followed");
  held.resolve(page([a]));
  await Promise.all([refresh, opening]);
  expect(view.getSnapshot().page.rows).toEqual([b, a]);
  expect(account.readFollowedThreads).toHaveBeenCalledTimes(4);
});

test("retired totals cannot adopt a pending replacement after Follow", async () => {
  const { account, view } = setup();
  const first = deferred<typeof totals>();
  const list = deferred<Page>();
  account.readFollowedThreadTotals.mockReturnValueOnce(first.promise);
  account.readFollowedThreads.mockReturnValueOnce(list.promise);
  const old = new AbortController();
  const retired = view.refreshReadState(old.signal);
  await Promise.resolve();
  const fresh = view.confirmFollow();
  await vi.waitFor(() =>
    expect(account.readFollowedThreads).toHaveBeenCalledOnce(),
  );
  first.resolve(totals);
  await retired;
  old.abort();
  expect(account.readFollowedThreads.mock.calls[0][1]?.aborted).toBe(false);
  list.resolve(page([b]));
  await fresh;
  expect(view.getSnapshot().page.rows).toEqual([b]);
});

test("marking unread from Channels fills the signed empty tab before returning", async () => {
  const { account, view } = setup();
  account.readFollowedThreadTotals.mockResolvedValueOnce({
    ...totals,
    totalUnreadThreads: 0,
  });
  await view.refreshTotals();
  await view.show("unread");
  expect(view.getSnapshot().page.rows).toEqual([]);
  view.hide();
  account.readFollowedThreads.mockResolvedValueOnce(page([a]));
  await view.confirmRead(a);
  expect(view.getSnapshot().page.rows).toEqual([a]);
  expect(view.hasCurrentMembership(a)).toBe(true);
  await view.show("unread", true);
  expect(account.readFollowedThreads).toHaveBeenCalledOnce();
});

test("a cold tab interrupted by departure is reconciled after the foreground count", async () => {
  const { account, view } = setup();
  account.readFollowedThreads.mockResolvedValue(page([a]));
  await view.refreshReadState();
  await view.show("followed");
  const count = deferred<typeof totals>();
  const cold = deferred<Page>();
  account.readFollowedThreadTotals.mockReturnValueOnce(count.promise);
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a]))
    .mockReturnValueOnce(cold.promise)
    .mockResolvedValueOnce(page([b]));
  const reconcile = view.refreshReadState();
  await Promise.resolve();
  const switching = view.show("unread");
  await Promise.resolve();
  view.hide();
  cold.resolve(page([c]));
  count.resolve(totals);
  await Promise.all([switching, reconcile]);
  expect(view.getSnapshot().page.rows).toEqual([b]);
  expect(view.hasCurrentMembership(b)).toBe(true);
});

test.each([
  [false, false],
  [true, false],
  [true, true],
  [false, true],
])(
  "a read count in Channels rechecks membership without restoring previews (hidden: %s, rejoin: %s)",
  async (hidden, rejoin) => {
    const { account, view } = setup();
    const read = {
      ...c,
      lastViewedAt: c.lastReplyAt,
      unreadReplies: 0,
      unreadMentions: 0,
    };
    account.readFollowedThreads
      .mockResolvedValueOnce(page([visibleA, b, c]))
      .mockResolvedValueOnce(page([visibleA, b, read]));
    await view.refreshReadState();
    await view.show("followed");
    expect(view.hasCurrentMembership(b)).toBe(true);
    const count = deferred<typeof totals>();
    account.readFollowedThreadTotals.mockReturnValueOnce(count.promise);
    view.revokeRoot(a.id);
    if (hidden) view.hide();
    const confirmation = view.confirmRead(read);
    await Promise.resolve();
    if (!hidden) view.hide();
    const visit = rejoin ? view.show("followed", true) : undefined;
    count.resolve(totals);
    await Promise.all([confirmation, visit]);
    expect(view.hasCurrentMembership(b)).toBe(true);
    expect(view.isRootDenied(a.id)).toBe(true);
    await view.show("followed", true);
    expect(account.readFollowedThreads).toHaveBeenCalledTimes(2);
  },
);

test("refilling a retained read slot preserves a different root's preview denial", async () => {
  const { account, view } = setup();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([b, visibleA], true))
    .mockResolvedValueOnce(page([visibleA, c]));
  await view.show("unread");
  view.select(b.id);
  view.revokeRoot(a.id);
  await view.confirmRead({
    ...b,
    lastViewedAt: b.lastReplyAt,
    unreadReplies: 0,
    unreadMentions: 0,
  });
  expect(account.readFollowedThreads).toHaveBeenCalledTimes(2);
  expect(view.isRootUnavailable(a.id)).toBe(true);
});

test.each([false, true])(
  "a foreground reconciliation continues after leaving Threads (rejoin: %s)",
  async (rejoin) => {
    const { account, view } = setup();
    const list = deferred<Page>();
    account.readFollowedThreads
      .mockResolvedValueOnce(page([a]))
      .mockReturnValueOnce(list.promise)
      .mockResolvedValueOnce(page([b]));
    await view.show("followed");
    const pending = view.refreshReadState(new AbortController().signal);
    await Promise.resolve();
    view.hide();
    await vi.waitFor(() =>
      expect(view.getSnapshot().totals.status).toBe("ready"),
    );
    const visit = rejoin ? view.show("followed", true) : undefined;
    list.resolve(page([b]));
    await Promise.all([pending, visit]);
    expect(view.getSnapshot().page.rows).toEqual([b]);
    await view.show("followed", true);
    expect(view.hasCurrentMembership(b)).toBe(true);
    expect(account.readFollowedThreads).toHaveBeenCalledTimes(3);
  },
);

test("reading the paused selection refills Unread before dropping the retained row", async () => {
  const { account, view } = setup();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a], true))
    .mockResolvedValueOnce(page([b], true))
    .mockResolvedValueOnce(page([c]));
  await view.show("unread");
  view.select(a.id);
  view.pause();
  await view.confirmRead({
    ...a,
    lastViewedAt: a.lastReplyAt,
    unreadReplies: 0,
    unreadMentions: 0,
  });
  view.select(null);
  await view.show("unread", true);
  expect(view.getSnapshot().page.rows).toEqual([b]);
  await view.loadMore();
  expect(account.readFollowedThreads.mock.calls.map(([q]) => q.before)).toEqual(
    [undefined, undefined, b.id],
  );
  expect(view.getSnapshot().page.rows).toEqual([b, c]);
});

test("a local receipt replacing the hidden totals still warms the first page", async () => {
  const { account, view } = setup();
  const first = deferred<typeof totals>(),
    next = deferred<typeof totals>();
  account.readFollowedThreadTotals
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(next.promise);
  account.readFollowedThreads.mockResolvedValueOnce(page([b]));
  const refresh = view.refreshReadState();
  await Promise.resolve();
  const replacement = view.confirmRead({
    ...a,
    lastViewedAt: 60,
    unreadReplies: 0,
    unreadMentions: 0,
  });
  first.resolve(totals);
  await refresh;
  expect(account.readFollowedThreads).not.toHaveBeenCalled();
  next.resolve(totals);
  await replacement;
  await vi.waitFor(() => expect(view.getSnapshot().page.rows).toEqual([b]));
  await view.show("followed");
  expect(account.readFollowedThreads).toHaveBeenCalledOnce();
});

test.each([
  ["followed", "visible"],
  ["unread", "visible"],
  ["followed", "hidden"],
  ["unread", "hidden"],
] as const)(
  "%s removal while %s refreshes its first page and continuation",
  async (tab, mode) => {
    const { account, view } = setup();
    account.readFollowedThreads
      .mockResolvedValueOnce(page([a], true))
      .mockResolvedValueOnce(page([a], true))
      .mockResolvedValueOnce(page([b], true))
      .mockResolvedValueOnce(page([c]));
    await view.show(tab);
    view.hide();
    await view.refreshReadState();
    if (mode === "visible") await view.show(tab);
    if (tab === "followed") await view.confirmUnfollow(a.id);
    else
      await view.confirmRead({
        ...a,
        lastViewedAt: 60,
        unreadReplies: 0,
        unreadMentions: 0,
      });
    if (mode === "visible") view.hide();
    expect(view.getSnapshot().page.rows).toEqual([b]);
    await view.show(tab);
    await view.loadMore();
    expect(
      account.readFollowedThreads.mock.calls.map(([q]) => q.before),
    ).toEqual([undefined, undefined, undefined, b.id]);
    expect(view.getSnapshot().page.rows).toEqual([b, c]);
  },
);

test("following from Channels refreshes the loaded depth with new cursors", async () => {
  const { account, view } = setup();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a], true))
    .mockResolvedValueOnce(page([b]))
    .mockResolvedValueOnce(page([c], true))
    .mockResolvedValueOnce(page([a], true));
  await view.show("followed");
  await view.loadMore();
  view.hide();
  await view.confirmFollow();
  await view.show("followed");
  expect(account.readFollowedThreads.mock.calls.map(([q]) => q.before)).toEqual(
    [undefined, a.id, undefined, c.id],
  );
  expect(view.getSnapshot().page.rows).toEqual([c, a]);
  expect(view.getSnapshot().page.nextBefore).toBe(a.id);
});

test.each(["attempt", "workspace"] as const)(
  "hidden reads still follow the %s after ordered delivery in older WebViews",
  async (end) => {
    const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any");
    Reflect.deleteProperty(AbortSignal, "any");
    const { account, view } = setup();
    const held = deferred<Page>();
    account.readFollowedThreads.mockReturnValueOnce(held.promise);
    const attempt = new AbortController();
    const workspace = new AbortController();
    const owner = new AbortController();
    try {
      installAbortSignalMethods();
      await withAbortSignals([owner.signal, attempt.signal], (delivery) =>
        withAbortSignals([owner.signal, delivery, workspace.signal], (signal) =>
          view.refreshReadState(signal),
        ),
      );
      expect(account.readFollowedThreads).toHaveBeenCalledOnce();
      (end === "workspace" ? workspace : attempt).abort();
      expect(account.readFollowedThreads.mock.calls[0][1]?.aborted).toBe(true);
      held.resolve(page([a]));
      await held.promise;
      expect(view.getSnapshot().page.rows).toBeNull();
    } finally {
      view.close();
      if (descriptor) Object.defineProperty(AbortSignal, "any", descriptor);
      else Reflect.deleteProperty(AbortSignal, "any");
    }
  },
);

test("a background request cancelled on disconnect cannot overwrite the next visit", async () => {
  const { account, view } = setup();
  const old = deferred<Page>();
  account.readFollowedThreads
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(page([b]));
  const delivery = new AbortController();
  const refresh = view.refreshReadState(delivery.signal);
  await vi.waitFor(() =>
    expect(account.readFollowedThreads).toHaveBeenCalledOnce(),
  );
  delivery.abort();
  await refresh;
  expect(account.readFollowedThreads.mock.calls[0][1]?.aborted).toBe(true);
  await view.show("followed");
  old.resolve(page([a]));
  await old.promise;
  expect(view.getSnapshot().page.rows).toEqual([b]);
});

test("a hidden refresh retries at entry after a transient list failure", async () => {
  const { account, view } = setup();
  account.readFollowedThreads
    .mockRejectedValueOnce(new TypeError("Network"))
    .mockResolvedValueOnce(page([a]));
  await view.refreshReadState();
  await view.show("followed");
  expect(view.getSnapshot().page.rows).toEqual([a]);
});

test("bulk verification follows the signed refresh that replaces its held page", async () => {
  const { account, view } = setup();
  const page = { items: [row("a")], nextBefore: null };
  account.readFollowedThreads.mockResolvedValue(page);
  await view.show("followed");
  const retired = deferred<Page>(),
    fresh = deferred<Page>();
  account.readFollowedThreads
    .mockReturnValueOnce(retired.promise)
    .mockReturnValueOnce(fresh.promise);
  const verified = view.checkReadState(new AbortController().signal);
  await vi.waitFor(() =>
    expect(account.readFollowedThreads).toHaveBeenCalledTimes(2),
  );
  const other = view.refreshReadState();
  await vi.waitFor(() =>
    expect(account.readFollowedThreads).toHaveBeenCalledTimes(3),
  );
  fresh.resolve(page);
  await other;
  expect(await verified).toBe(true);
  retired.resolve(page);
});

test("an expired bulk verification cancels its pending page and totals and keeps the cached list", async () => {
  const { account, view } = setup();
  const cached = page([a], true);
  account.readFollowedThreads.mockResolvedValue(cached);
  await view.show("followed");
  const heldPage = deferred<Page>();
  const heldTotals = deferred<typeof totals>();
  account.readFollowedThreads.mockReturnValueOnce(heldPage.promise);
  account.readFollowedThreadTotals.mockReturnValueOnce(heldTotals.promise);
  const delivery = new AbortController();
  const check = view.checkReadState(delivery.signal);
  await vi.waitFor(() => {
    expect(account.readFollowedThreads).toHaveBeenCalledTimes(2);
    expect(account.readFollowedThreadTotals).toHaveBeenCalledTimes(2);
  });
  const pageSignal = account.readFollowedThreads.mock.calls.at(-1)?.[1];
  const totalsSignal = account.readFollowedThreadTotals.mock.calls.at(-1)?.[1];
  try {
    delivery.abort();
    expect(await check).toBe(false);
    expect(pageSignal?.aborted).toBe(true);
    expect(totalsSignal?.aborted).toBe(true);
    expect(view.getSnapshot().page.status).not.toBe("loading");
    expect(view.getSnapshot().totals.status).not.toBe("loading");
    expect(view.getSnapshot().page.rows?.map((row) => row.id)).toEqual([a.id]);
  } finally {
    heldPage.resolve(cached);
    heldTotals.resolve(totals);
  }
});

test("an individual signed receipt replaces the bulk check without an uncertain result", async () => {
  const { account, view } = setup();
  const post = row("a");
  const page = { items: [post], nextBefore: null };
  account.readFollowedThreads.mockResolvedValue(page);
  await view.show("followed");
  const old = deferred<Page>();
  account.readFollowedThreads.mockReturnValueOnce(old.promise);
  const check = view.checkReadState(new AbortController().signal);
  await vi.waitFor(() =>
    expect(account.readFollowedThreads).toHaveBeenCalledTimes(2),
  );
  await view.confirmRead({
    ...post,
    unreadReplies: 0,
    lastViewedAt: post.lastReplyAt,
  });
  expect(await check).toBe(true);
  old.resolve(page);
});

test("two deleted roots keep their own positions in Followed and Unread after both lists reopen", async () => {
  const { account, view } = setup();
  account.readFollowedThreads.mockImplementation(async ({ unread }) =>
    page(unread ? [b, c, d] : [a, b, c, d]),
  );
  await view.show("followed");
  await view.show("unread");
  for (const post of [d, b]) {
    view.removeRoot({
      id: post.id,
      channelId: "h".repeat(26),
      createAt: 1,
      rootId: null,
      deleted: true,
    });
  }
  view.hide();
  account.readFollowedThreads.mockImplementation(async ({ unread }) =>
    page(unread ? [c] : [a, c]),
  );
  for (const filter of ["followed", "unread"] as const) {
    await view.show(filter);
    const rows = view.getSnapshot().page.rows;
    const expected = filter === "followed" ? [a, b, c, d] : [b, c, d];
    expect(rows?.map(({ id }) => id)).toEqual(expected.map(({ id }) => id));
    expect(rows?.flatMap(({ removedRoot }) => removedRoot?.id ?? [])).toEqual([
      b.id,
      d.id,
    ]);
  }
});

test("filters own their pending first pages, independent cursors and accepted order", async () => {
  const { account, view } = setup();
  const first = deferred<Page>();
  account.readFollowedThreads
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(page([c], true))
    .mockResolvedValueOnce(page([a, d]));
  const all = view.show("followed");
  await view.show("unread");
  expect(view.getSnapshot().page.rows).toEqual([c]);
  first.resolve(page([a, b], true));
  await all;
  expect(view.getSnapshot().page.rows).toEqual([c]);
  await view.show("followed");
  const older = view.loadMore();
  expect(view.loadMore()).toBe(older);
  await older;
  expect(view.getSnapshot().page).toEqual({
    rows: [a, b, d],
    nextBefore: null,
    status: "ready",
  });
  expect(
    account.readFollowedThreads.mock.calls.map(([q]) => [q.unread, q.before]),
  ).toEqual([
    [false, undefined],
    [true, undefined],
    [false, b.id],
  ]);
  await view.loadMore();
  await view.show("unread");
  expect(view.getSnapshot().page.nextBefore).toBe(c.id);
  expect(account.readFollowedThreads).toHaveBeenCalledTimes(3);
  expect(account.readFollowedThreadTotals).toHaveBeenCalledTimes(1);
});

test("reopening a loaded tab shows the same pages and position until the background read finishes", async () => {
  const { account, view } = setup();
  const newer = deferred<Page>();
  const older = deferred<Page>();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a, b], true))
    .mockResolvedValueOnce(page([c, d]))
    .mockReturnValueOnce(newer.promise)
    .mockReturnValueOnce(older.promise);
  await view.show("unread");
  await view.loadMore();
  const position = { top: 132, id: c.id, offset: -8 };
  view.rememberListPosition("unread", position);
  view.hide();
  const reopening = view.show(view.getSnapshot().tab);
  expect(view.getSnapshot()).toMatchObject({
    tab: "unread",
    page: { status: "loading", refreshing: true, rows: [a, b, c, d] },
  });
  expect(view.listPosition("unread")).toBe(position);
  newer.resolve(page([b, c], true));
  await vi.waitFor(() =>
    expect(account.readFollowedThreads).toHaveBeenLastCalledWith(
      { teamId, unread: true, before: c.id },
      expect.any(AbortSignal),
    ),
  );
  expect(view.getSnapshot().page.rows).toEqual([a, b, c, d]);
  older.resolve(page([d]));
  await reopening;
  expect(view.getSnapshot().page).toEqual({
    status: "ready",
    rows: [b, c, d],
    nextBefore: null,
  });
  expect(view.listPosition("unread")).toBe(position);
});

test.each(["network", "empty", "forbidden"])(
  "a returning list applies %s only after resolving the active read",
  async (outcome) => {
    const { account, view } = setup();
    const stale = deferred<Page>();
    account.readFollowedThreads
      .mockResolvedValueOnce(page([a]))
      .mockReturnValueOnce(stale.promise);
    await view.show("followed");
    view.rememberListPosition("followed", { top: 20, offset: -4, id: a.id });
    view.hide();
    const canceled = view.show("followed");
    await Promise.resolve();
    view.hide();
    expect(account.readFollowedThreads.mock.lastCall?.[1]?.aborted).toBe(true);
    if (outcome === "empty")
      account.readFollowedThreads.mockResolvedValueOnce(page([]));
    else
      account.readFollowedThreads.mockRejectedValueOnce(
        outcome === "forbidden"
          ? new ResponseError(new Response(null, { status: 403 }))
          : new TypeError("Offline"),
      );
    const active = view.show("followed");
    expect(view.getSnapshot().page.rows).toEqual([a]);
    stale.resolve(page([b]));
    await Promise.all([active, canceled]);
    expect(view.getSnapshot().page.rows).toEqual(
      outcome === "network" ? [a] : outcome === "empty" ? [] : null,
    );
    if (outcome === "forbidden")
      expect(view.listPosition("followed")).toBeUndefined();
    if (outcome === "network") {
      account.readFollowedThreads.mockResolvedValueOnce(page([c]));
      await view.retryPage();
      expect(view.getSnapshot().page.rows).toEqual([c]);
    }
  },
);

test("a channel refusal hides cached roots and beats a list response already in flight", async () => {
  const { account, view } = setup();
  const channelId = "s".repeat(26);
  const post = {
    id: a.id,
    channelId,
    rootId: null,
    userId: "u".repeat(26),
    message: "Previously readable",
    messageSource: null,
    type: "",
    createAt: 1,
    updateAt: 1,
    editAt: 0,
    hashtags: "",
    isPinned: false,
  };
  const readable = { ...a, post };
  const pending = deferred<Page>();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([readable]))
    .mockReturnValueOnce(pending.promise);
  await view.show("followed");
  view.hide();
  const refresh = view.show("followed");
  await Promise.resolve();
  view.revokeChannel(channelId);
  expect(view.getSnapshot().page.rows).toEqual([a]);
  pending.resolve(page([readable]));
  await refresh;
  expect(view.getSnapshot().page.rows).toEqual([a]);
  expect(view.isRootUnavailable(a.id)).toBe(true);
});
test("an initial network failure and a failed edge require explicit retry", async () => {
  const { account, view } = setup();
  account.readFollowedThreads
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce(page([a], true))
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce(page([]));
  await view.show("followed");
  expect(view.getSnapshot().page).toEqual({
    status: "network",
    rows: null,
    nextBefore: null,
  });
  await view.show("followed");
  await view.loadMore();
  expect(account.readFollowedThreads).toHaveBeenCalledTimes(1);
  await view.retryPage();
  await view.loadMore();
  expect(view.getSnapshot().page).toEqual({
    status: "network",
    rows: [a],
    nextBefore: a.id,
  });
  await view.loadMore();
  expect(account.readFollowedThreads).toHaveBeenCalledTimes(3);
  await view.retryPage();
  expect(view.getSnapshot().page).toEqual({
    status: "ready",
    rows: [a],
    nextBefore: null,
  });
});
test("a confirmed zero supplies an empty unread tab, a newer positive total loads it", async () => {
  const { account, view } = setup();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a]))
    .mockResolvedValueOnce(page([b]));
  account.readFollowedThreadTotals.mockResolvedValueOnce({
    ...totals,
    totalUnreadThreads: 0,
  });
  await view.show("followed");
  await view.show("unread");
  expect(view.getSnapshot().page).toEqual({
    rows: [],
    status: "ready",
    nextBefore: null,
  });
  expect(account.readFollowedThreads).toHaveBeenCalledTimes(1);
  await view.refreshTotals();
  await view.loadMore();
  expect(view.getSnapshot().page.rows).toEqual([b]);
});
test("a mark uses the server time predicate and a late page cannot restore a withdrawn cursor", async () => {
  const { account, view } = setup();
  const late = deferred<Page>();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a, b], true))
    .mockResolvedValueOnce(page([a, b], true))
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce(page([b], true))
    .mockResolvedValueOnce(page([c], true))
    .mockResolvedValueOnce(page([d]))
    .mockResolvedValueOnce(
      page([
        {
          ...a,
          lastViewedAt: a.lastReplyAt,
          unreadReplies: 0,
          unreadMentions: 1,
        },
      ]),
    );
  await view.show("followed");
  await view.show("unread");
  const loading = view.loadMore();
  await Promise.resolve();
  const signal = account.readFollowedThreads.mock.calls.at(-1)?.[1];
  await view.confirmRead({
    id: a.id,
    lastViewedAt: a.lastReplyAt,
    unreadReplies: 0,
    unreadMentions: 1,
  });
  expect(signal?.aborted).toBe(true);
  await view.confirmUnfollow(b.id);
  late.resolve(page([a, b, d]));
  await loading;
  expect(view.getSnapshot().page).toEqual({
    status: "ready",
    rows: [c],
    nextBefore: c.id,
  });
  await view.loadMore();
  expect(account.readFollowedThreads.mock.calls.at(-1)?.[0].before).toBe(c.id);
  expect(view.getSnapshot().page.rows).toEqual([c, d]);
  await view.show("followed");
  expect(view.getSnapshot().page.rows).toEqual([
    { ...a, lastViewedAt: a.lastReplyAt, unreadReplies: 0, unreadMentions: 1 },
  ]);
});
test("a repeated cursor cannot loop or advance after rejecting a page", async () => {
  const { account, view } = setup();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a], true))
    .mockResolvedValueOnce(page([b], true))
    .mockResolvedValueOnce(page([a], true));
  await view.show("followed");
  await view.loadMore();
  await view.loadMore();
  expect(view.getSnapshot().page).toEqual({
    status: "network",
    rows: [a, b],
    nextBefore: b.id,
  });
  await view.loadMore();
  expect(account.readFollowedThreads).toHaveBeenCalledTimes(3);
});
test("bulk confirmation starts new reads, discards the previous request and sees the new reply", async () => {
  const { account, view } = setup();
  const stale = deferred<Page>();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a]))
    .mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce(page([b]))
    .mockResolvedValueOnce(page([b, c]));
  await view.show("followed");
  const waiting = view.show("unread");
  await Promise.resolve();
  account.readFollowedThreadTotals.mockResolvedValueOnce({
    ...totals,
    totalUnreadThreads: 1,
  });
  await view.reload();
  stale.resolve(page([]));
  await waiting;
  expect(view.getSnapshot().page.rows).toEqual([b]);
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(1);
  await view.show("followed");
  expect(view.getSnapshot().page.rows).toEqual([b, c]);
});
test.each([401, 403, 404])(
  "loss of access (%s) clears both filters and totals",
  async (status) => {
    const { account, view } = setup();
    const late = deferred<Page>();
    account.readFollowedThreads
      .mockResolvedValueOnce(page([a], true))
      .mockResolvedValueOnce(page([b], true))
      .mockReturnValueOnce(late.promise);
    await view.show("followed");
    await view.show("unread");
    const edge = view.loadMore();
    await Promise.resolve();
    account.readFollowedThreadTotals.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status })),
    );
    await view.refreshTotals();
    late.resolve(page([c]));
    await edge;
    const failure = status === 401 ? "unauthorized" : "forbidden";
    expect(view.getSnapshot().totals).toEqual({ status: failure, value: null });
    expect(view.getSnapshot().page.rows).toBe(null);
    await view.show("followed");
    expect(view.getSnapshot().page).toEqual({
      rows: null,
      status: failure,
      nextBefore: null,
    });
  },
);
test("a totals failure does not hide real rows, and close retires pending work and listeners", async () => {
  const { account, view } = setup();
  const listener = vi.fn();
  view.subscribe(listener);
  account.readFollowedThreadTotals.mockRejectedValueOnce(Error());
  account.readFollowedThreads.mockResolvedValueOnce(page([a], true));
  await view.show("followed");
  expect(view.getSnapshot().totals).toEqual({ status: "network", value: null });
  expect(view.getSnapshot().page.rows).toEqual([a]);
  const late = deferred<Page>();
  account.readFollowedThreads.mockReturnValueOnce(late.promise);
  const load = view.loadMore();
  await Promise.resolve();
  view.close();
  const closed = view.getSnapshot();
  const calls = listener.mock.calls.length;
  late.resolve(page([b]));
  await load;
  await view.show("unread");
  await view.refreshTotals();
  await view.confirmUnfollow(a.id);
  expect(view.getSnapshot()).toBe(closed);
  expect(closed.closed).toBe(true);
  expect(closed.page.rows).toBe(null);
  expect(closed.totals.value).toBe(null);
  expect(listener).toHaveBeenCalledTimes(calls);
});

test("only the already loaded selected read row survives until the next selection", async () => {
  const { account, view } = setup();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a, b], true))
    .mockResolvedValueOnce(page([b], true))
    .mockResolvedValueOnce(page([c]));
  await view.show("unread");
  view.select(a.id);
  const mark = {
    id: a.id,
    lastViewedAt: a.lastReplyAt,
    unreadReplies: 0,
    unreadMentions: 1,
  };
  await view.confirmRead(mark);
  expect(view.getSnapshot().page.rows).toEqual([{ ...a, ...mark }, b]);
  view.select(d.id);
  expect(view.getSnapshot().page).toEqual({
    rows: [b],
    status: "ready",
    nextBefore: b.id,
  });
  await view.loadMore();
  expect(account.readFollowedThreads.mock.calls.at(-1)?.[0].before).toBe(b.id);
  expect(view.getSnapshot().page.rows).toEqual([b, c]);
  await view.confirmRead({ ...mark, id: d.id });
  expect(view.getSnapshot().page.rows).toEqual([b, c]);
  expect(view.getSnapshot().page.nextBefore).toBeNull();
  view.select(b.id);
  await view.confirmRead({ ...mark, id: b.id });
  await view.confirmUnfollow(b.id);
  expect(view.getSnapshot().page.rows).toEqual([c]);
});

test("a server-confirmed unread reply newer than the cached row keeps its unread membership", async () => {
  const { account, view } = setup();
  account.readFollowedThreads.mockResolvedValueOnce(page([a]));
  await view.show("unread");
  const mark = {
    id: a.id,
    lastViewedAt: a.lastReplyAt + 1,
    unreadReplies: 1,
    unreadMentions: 0,
  };
  await view.confirmRead(mark);
  expect(view.getSnapshot().page.rows).toEqual([{ ...a, ...mark }]);
});

test("a read confirmation must reach the newest reply known in either tab", async () => {
  const { account, view } = setup();
  const newer = { ...a, lastReplyAt: a.lastReplyAt + 10 };
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a]))
    .mockResolvedValueOnce(page([newer]));
  await view.show("unread");
  await view.show("followed");
  await view.show("unread");
  const partial = {
    id: a.id,
    lastViewedAt: a.lastReplyAt,
    unreadReplies: 0,
    unreadMentions: 1,
  };
  await view.confirmRead(partial);
  expect(view.getSnapshot().page.rows).toEqual([{ ...newer, ...partial }]);
  await view.confirmRead({ ...partial, lastViewedAt: newer.lastReplyAt });
  expect(view.getSnapshot().page.rows).toEqual([]);
});

test("new unread totals settle and can refresh while their first page is pending", async () => {
  const { account, view } = setup();
  const started = deferred<void>();
  const held = deferred<Page>();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a]))
    .mockImplementationOnce(() => {
      started.resolve();
      return held.promise;
    });
  account.readFollowedThreadTotals.mockResolvedValueOnce({
    ...totals,
    totalUnreadThreads: 0,
  });
  await view.show("followed");
  await view.show("unread");
  const positive = view.refreshTotals();
  await started.promise;
  const nextCounts = { ...totals, totalUnreadThreads: 2 };
  account.readFollowedThreadTotals.mockResolvedValueOnce(nextCounts);
  const refresh = view.refreshTotals();
  expect(refresh).not.toBe(positive);
  await refresh;
  expect(view.getSnapshot().totals).toEqual({
    status: "ready",
    value: nextCounts,
  });
  expect(view.getSnapshot().page.status).toBe("loading");
  expect(account.readFollowedThreads).toHaveBeenCalledTimes(2);
  const firstPage = view.loadMore();
  held.resolve(page([b]));
  await firstPage;
  expect(view.getSnapshot().page.rows).toEqual([b]);
});

test.each(["unread", "followed"] as const)(
  "new totals invalidate a loaded empty unread page while %s is active",
  async (active) => {
    const { account, view } = setup();
    account.readFollowedThreadTotals.mockResolvedValueOnce({
      ...totals,
      totalUnreadThreads: 0,
    });
    let latestUnread = page([]);
    account.readFollowedThreads.mockImplementation(async ({ unread }) =>
      unread ? latestUnread : page([a]),
    );
    await view.show("unread");
    expect(view.getSnapshot().page).toEqual({
      status: "ready",
      rows: [],
      nextBefore: null,
    });
    await view.show(active);
    const unreadRequests = () =>
      account.readFollowedThreads.mock.calls.filter(
        ([request]) => request.unread,
      ).length;
    expect(unreadRequests()).toBe(1);
    latestUnread = page([b]);
    await view.refreshTotals();
    if (active === "followed") {
      expect(view.getSnapshot().page.rows).toEqual([a]);
      expect(unreadRequests()).toBe(1);
    } else {
      await view.loadMore();
      expect(view.getSnapshot().page.rows).toEqual([b]);
      expect(unreadRequests()).toBe(2);
    }
    await view.show("unread");
    expect(view.getSnapshot().page.rows).toEqual([b]);
    expect(unreadRequests()).toBe(2);
  },
);

test("a persistently empty unread page and positive total do not cause rereads", async () => {
  const { account, view } = setup();
  account.readFollowedThreads.mockResolvedValue(page([]));
  account.readFollowedThreadTotals.mockResolvedValueOnce({
    ...totals,
    totalUnreadThreads: 0,
  });
  await view.show("unread");
  await view.refreshTotals();
  await view.loadMore();
  expect(account.readFollowedThreads).toHaveBeenCalledTimes(2);
  expect(view.getSnapshot().page.rows).toEqual([]);
  await view.refreshTotals();
  await view.show("unread");
  await view.loadMore();
  expect(account.readFollowedThreads).toHaveBeenCalledTimes(2);
  expect(view.getSnapshot().totals.value).toEqual(totals);
});

test("a new positive total does not restart an unread page with a refreshed cursor", async () => {
  const { account, view } = setup();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a], true))
    .mockResolvedValueOnce(page([b], true))
    .mockResolvedValueOnce(page([c]));
  await view.show("unread");
  account.readFollowedThreadTotals.mockResolvedValueOnce({
    ...totals,
    totalUnreadThreads: 0,
  });
  await view.confirmUnfollow(a.id);
  await view.refreshTotals();
  await view.show("unread");
  expect(view.getSnapshot().page).toEqual({
    status: "ready",
    rows: [b],
    nextBefore: b.id,
  });
  expect(account.readFollowedThreads).toHaveBeenCalledTimes(2);
  await view.loadMore();
  expect(account.readFollowedThreads.mock.calls[2]?.[0].before).toBe(b.id);
  expect(view.getSnapshot().page.rows).toEqual([b, c]);
});

const observedRoot = {
  id: a.id,
  channelId: "c".repeat(26),
  userId: "u".repeat(26),
  rootId: null,
  message: "A visible root",
  messageSource: null,
  createAt: 1,
  updateAt: 1,
  editAt: 0,
  deleteAt: 0,
  type: "",
  hashtags: "",
  isPinned: false,
};
const visibleA = { ...a, post: observedRoot };

test.each([true, false])(
  "an archived first-page preview stays hidden while the second page is pending (already watching channel: %s)",
  async (sameChannel) => {
    const { account } = setup();
    const history = createChannelHistoryChanges();
    const view = openThreadInbox(account, teamId, history.subscribe);
    const old = {
      ...b,
      post: {
        ...observedRoot,
        id: b.id,
        channelId: sameChannel ? observedRoot.channelId : teamId,
      },
    };
    const older = deferred<Page>();
    account.readFollowedThreads
      .mockResolvedValueOnce(page([old], true))
      .mockResolvedValueOnce(page([d]))
      .mockResolvedValueOnce(page([visibleA], true))
      .mockReturnValueOnce(older.promise);
    await view.show("followed");
    await view.loadMore();
    view.hide();
    const refresh = view.show("followed");
    await vi.waitFor(() =>
      expect(account.readFollowedThreads).toHaveBeenLastCalledWith(
        { teamId, unread: false, before: a.id },
        expect.any(AbortSignal),
      ),
    );
    history.notifyAccess(observedRoot.channelId, undefined, {
      kind: "body",
      postId: a.id,
    });
    expect(view.getSnapshot().page.rows).toEqual([old, d]);
    older.resolve(page([d]));
    await refresh;
    expect(view.getSnapshot().page.rows?.[0]).toMatchObject({
      id: a.id,
      post: null,
    });
    expect(view.isRootLimited(a.id)).toBe(true);
    view.close();
  },
);

test.each(["visible", "denied"] as const)(
  "settled replacements release all unreferenced %s roots",
  async (kind) => {
    const { account, view } = setup();
    const ids: string[] = [];
    for (const key of "abcdefghijklmnopqrst") {
      const item = row(key);
      ids.push(item.id);
      account.readFollowedThreads.mockResolvedValueOnce(
        page([{ ...item, post: { ...observedRoot, id: item.id } }]),
      );
      await view.refreshReadState();
      await view.show("followed");
      if (kind === "denied") {
        view.revokeRoot(item.id);
        expect(view.isRootUnavailable(item.id)).toBe(true);
      }
      view.hide();
    }
    account.readFollowedThreads.mockResolvedValueOnce(page([]));
    await view.refreshReadState();
    await view.show("followed");
    expect(view.getSnapshot().page.rows).toEqual([]);
    if (kind === "visible") view.revokeChannel(observedRoot.channelId);
    expect(ids.filter(view.isRootUnavailable)).toEqual([]);
  },
);

test("a confirmed unfollow releases the root as soon as it leaves both tabs", async () => {
  const { account, view } = setup();
  account.readFollowedThreads.mockResolvedValue(page([visibleA]));
  await view.show("followed");
  await view.show("unread");
  await view.confirmUnfollow(a.id);
  expect(view.getSnapshot().page.rows).toEqual([]);
  await view.show("followed");
  expect(view.getSnapshot().page.rows).toEqual([]);
  view.revokeChannel(observedRoot.channelId);
  expect(view.isRootUnavailable(a.id)).toBe(false);
});

test("a root missing from both lists still protects a selected or parked window", async () => {
  const { account, view } = setup();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([visibleA]))
    .mockResolvedValueOnce(page([]));
  await view.show("followed");
  const saved: ThreadVisitPlace = {
    channelId: observedRoot.channelId,
    rootId: observedRoot.id,
    rootCreatedAt: observedRoot.createAt,
    place: { top: 0, atEnd: true },
  };
  view.select(a.id);
  const oldPointRead = view.beginRootRead();
  view.hide(a.id);
  await view.show("followed");
  view.revokeChannel(observedRoot.channelId);
  oldPointRead(observedRoot);
  expect(view.isRootUnavailable(a.id)).toBe(true);
  view.rememberPlace(saved);
  expect(view.readingPlace(observedRoot.channelId, a.id)).toBeUndefined();
  view.select(null);
  expect(view.isRootUnavailable(a.id)).toBe(false);

  account.readFollowedThreads
    .mockResolvedValueOnce(page([visibleA]))
    .mockResolvedValueOnce(page([]));
  view.hide();
  await view.show("followed");
  view.rememberPlace(saved);
  view.hide();
  await view.show("followed");
  expect(view.readingPlace(observedRoot.channelId, a.id)).toBe(saved);
  view.rememberPlace(saved);
  view.revokeChannel(observedRoot.channelId);
  expect(view.isRootUnavailable(a.id)).toBe(true);
  expect(view.readingPlace(observedRoot.channelId, a.id)).toBeUndefined();
});

test("a settled replacement preserves a refusal needed by the other tab’s unfinished page", async () => {
  const { account, view } = setup();
  const replacement = deferred<Page>();
  const unread = deferred<Page>();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([visibleA]))
    .mockReturnValueOnce(replacement.promise)
    .mockReturnValueOnce(unread.promise);
  await view.show("followed");
  view.hide();
  const refresh = view.show("followed");
  const pending = view.show("unread");
  await Promise.resolve();
  view.revokeRoot(a.id);
  replacement.resolve(page([]));
  await refresh;
  expect(view.isRootUnavailable(a.id)).toBe(true);
  unread.resolve(page([visibleA]));
  await pending;
  expect(view.getSnapshot().page.rows).toEqual([a]);
  expect(view.isRootUnavailable(a.id)).toBe(true);
});

test("keeps all six places within one inbox and removes them on access loss or close", async () => {
  const { account, view } = setup();
  const { channelId, createAt: rootCreatedAt } = observedRoot;
  const window = (rootId: string): ThreadVisitPlace => ({
    channelId,
    rootId,
    rootCreatedAt,
    place: { top: 0, atEnd: true },
  });
  const windows = [a, b, c, d, row("e"), row("f")].map(({ id }) => window(id));
  for (const saved of windows) view.rememberPlace(saved);
  for (const saved of windows)
    expect(view.readingPlace(channelId, saved.rootId)).toBe(saved);
  expect(view.readingPlace("q".repeat(26), b.id)).toBeUndefined();
  view.revokeRoot(d.id);
  view.rememberPlace(window(d.id));
  expect(view.readingPlace(channelId, d.id)).toBeUndefined();
  account.readFollowedThreadTotals.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 401 }), "Unauthorized"),
  );
  await view.refreshTotals();
  expect(view.readingPlace(channelId, b.id)).toBeUndefined();
  view.rememberPlace(window(b.id));
  expect(view.readingPlace(channelId, b.id)).toBeUndefined();
  view.close();
  view.rememberPlace(window(c.id));
  expect(view.readingPlace(channelId, c.id)).toBeUndefined();
  const replacement = openThreadInbox(account, teamId);
  expect(replacement.readingPlace(channelId, b.id)).toBeUndefined();
});

test("a signed history restriction clears affected parked threads and preserves neighboring roots", () => {
  const { account } = setup();
  const changes = createChannelHistoryChanges();
  const view = openThreadInbox(account, teamId, changes.subscribe);
  const channel = observedRoot.channelId;
  const a = observedRoot;
  const b = { ...a, id: "b".repeat(26) };
  function park(root: typeof a) {
    view.rememberPlace({
      channelId: channel,
      rootId: root.id,
      rootCreatedAt: root.createAt,
      place: { top: 0, atEnd: true },
    });
  }
  for (const restriction of [
    { kind: "cutoff", time: a.createAt, rootId: a.id },
    { kind: "unavailable", postId: a.id },
  ] as const) {
    park(a);
    park(b);
    view.restrictWindows(channel, restriction);
    expect(view.readingPlace(channel, a.id)).toBeUndefined();
    expect(view.readingPlace(channel, b.id)?.rootId).toBe(b.id);
  }
  view.close();
});

test.each(["compact", "equal"])(
  "a parked thread preserves complete reaction information across %s observations",
  async (scenario) => {
    const { account } = setup();
    const history = createChannelHistoryChanges();
    const view = openThreadInbox(account, teamId, history.subscribe);
    const { id, channelId } = observedRoot;
    const reaction = {
      postId: id,
      channelId,
      userId: observedRoot.userId,
      emojiName: "wave",
      createAt: 2,
      updateAt: 2,
      deleteAt: 0,
      remoteId: "",
    };
    const latest = { ...observedRoot, updateAt: 3 };
    const compact = { ...visibleA, post: latest };
    account.readFollowedThreads.mockResolvedValue(page([compact]));
    await view.show("followed");
    function deliver(includeReaction: boolean, startedAt: number) {
      const root = { ...latest, rootId: "", messageSource: undefined };
      const post = includeReaction
        ? { ...root, hasReactions: true, metadata: { reactions: [reaction] } }
        : root;
      history.notify(
        channelId,
        undefined,
        channelPostChanges(channelId, { order: [id], posts: { [id]: post } }),
        [id],
        startedAt,
      );
    }

    if (scenario === "compact") {
      deliver(true, 10);
      expect(view.getSnapshot().page.rows?.[0].post?.reactions).toEqual([
        reaction,
      ]);
      view.hide();
      await view.show("followed");
      expect(view.getSnapshot().page.rows?.[0].post?.reactions).toEqual([
        reaction,
      ]);
    } else {
      deliver(false, 20);
      deliver(true, 10);
      expect(view.getSnapshot().page.rows?.[0].post?.reactions).toEqual([]);
    }
    view.close();
  },
);

test("a confirmed root deletion drops its parked window only in the observing account", async () => {
  const { account } = setup();
  const history = createChannelHistoryChanges();
  const stopped = vi.fn();
  const view = openThreadInbox(account, teamId, (...args) => {
    const unsubscribe = history.subscribe(...args);
    return () => {
      unsubscribe();
      stopped();
    };
  });
  const other = openThreadInbox(
    account,
    teamId,
    createChannelHistoryChanges().subscribe,
  );
  account.readFollowedThreads.mockResolvedValue(page([visibleA]));
  await view.show("followed");
  const saved: ThreadVisitPlace = {
    channelId: observedRoot.channelId,
    rootId: observedRoot.id,
    rootCreatedAt: observedRoot.createAt,
    place: { top: 0, atEnd: true },
  };
  view.rememberPlace(saved);
  other.rememberPlace(saved);
  const { channelId, id } = observedRoot;
  const removal = { kind: "remove", channelId, id } as const;
  history.notify("q".repeat(26), undefined, [removal]);
  expect(view.isRootUnavailable(id)).toBe(false);
  history.notify(channelId, undefined, [removal]);
  expect(view.isRootUnavailable(id)).toBe(true);
  expect(view.getSnapshot().page.rows?.[0].post).toBeNull();
  expect(view.readingPlace(channelId, id)).toBeUndefined();
  expect(other.readingPlace(channelId, id)).toBe(saved);
  expect(stopped).toHaveBeenCalledOnce();
  other.rememberPlace(saved);
  other.revokeChannel("q".repeat(26));
  expect(other.readingPlace(channelId, id)).toBe(saved);
  other.rememberPlace(saved);
  other.revokeChannel(channelId);
  expect(other.readingPlace(channelId, id)).toBeUndefined();
});

test.each([true, false])(
  "the most recently requested missing root wins when it returns first: %s",
  async (missingFirst) => {
    const { account, view } = setup();
    const older = deferred<Page>();
    const newer = deferred<Page>();
    account.readFollowedThreads
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    const followed = view.show("followed");
    await Promise.resolve();
    const unread = view.show("unread");
    const missing = { ...a, unreadReplies: 1 };
    if (missingFirst) {
      newer.resolve(page([missing]));
      await unread;
      older.resolve(page([visibleA]));
      await followed;
    } else {
      older.resolve(page([visibleA]));
      await followed;
      newer.resolve(page([missing]));
      await unread;
    }
    expect(view.getSnapshot().page.rows).toEqual([missing]);
    await view.show("followed");
    expect(view.getSnapshot().page.rows).toEqual([missing]);
    expect(account.readFollowedThreads).toHaveBeenCalledTimes(2);
  },
);

test("a duplicate on a later page updates the root and read state in the original slot", async () => {
  const { account, view } = setup();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([visibleA, b], true))
    .mockResolvedValueOnce(page([{ ...a, unreadReplies: 0 }, c], true))
    .mockResolvedValueOnce(page([visibleA, d]));
  await view.show("followed");
  await view.loadMore();
  expect(view.getSnapshot().page).toEqual({
    status: "ready",
    rows: [{ ...a, unreadReplies: 0 }, b, c],
    nextBefore: c.id,
  });
  await view.loadMore();
  expect(view.getSnapshot().page.rows).toEqual([visibleA, b, c, d]);
  expect(
    account.readFollowedThreads.mock.calls.map(([query]) => query.before),
  ).toEqual([undefined, b.id, c.id]);
});

test("dropping the retained row does not erase a newer observation of a missing root", async () => {
  const { account, view } = setup();
  const older = deferred<Page>();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([visibleA, b], true))
    .mockResolvedValueOnce(page([b], true))
    .mockReturnValueOnce(older.promise)
    .mockResolvedValueOnce(page([a]));
  await view.show("unread");
  view.select(a.id);
  await view.confirmRead({
    id: a.id,
    lastViewedAt: a.lastReplyAt,
    unreadReplies: 0,
    unreadMentions: 0,
  });
  expect(view.getSnapshot().page.rows?.[0]?.post).toEqual(observedRoot);
  const followed = view.show("followed");
  await view.show("unread");
  await view.loadMore();
  expect(view.getSnapshot().page.rows?.[0]?.post).toBeNull();
  view.select(null);
  expect(view.getSnapshot().page.rows).toEqual([b]);
  older.resolve(page([visibleA]));
  await followed;
  await view.show("followed");
  expect(view.getSnapshot().page.rows).toEqual([a]);
});

test.each([true, false])(
  "a fresh unread page keeps the selected read row until deselection before reply: %s",
  async (deselectFirst) => {
    const { account, view } = setup();
    const arrival = deferred<Page>();
    account.readFollowedThreads
      .mockResolvedValueOnce(page([a]))
      .mockReturnValueOnce(arrival.promise);
    await view.show("unread");
    view.select(a.id);
    account.readFollowedThreadTotals.mockResolvedValueOnce({
      ...totals,
      totalUnreadThreads: 0,
    });
    const mark = {
      id: a.id,
      lastViewedAt: a.lastReplyAt,
      unreadReplies: 0,
      unreadMentions: 0,
    };
    await view.confirmRead(mark);
    await view.refreshTotals();
    const retained = { ...a, ...mark };
    expect(view.getSnapshot().page).toEqual({
      status: "loading",
      rows: [retained],
      nextBefore: null,
    });
    const loading = view.loadMore();
    if (deselectFirst) {
      view.select(null);
      expect(view.getSnapshot().page.rows).toEqual([]);
    }
    arrival.resolve(page([b], true));
    await loading;
    expect(view.getSnapshot().page).toEqual({
      status: "ready",
      rows: deselectFirst ? [b] : [retained, b],
      nextBefore: b.id,
    });
    view.select(null);
    expect(view.getSnapshot().page.rows).toEqual([b]);
    expect(view.getSnapshot().totals.value).toEqual(totals);
    expect(account.readFollowedThreads).toHaveBeenCalledTimes(2);
  },
);

test("a retained row that becomes unread remains in the list after deselection", async () => {
  const { account, view } = setup();
  const latest = { ...a, lastReplyAt: a.lastReplyAt + 10, replyCount: 4 };
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a]))
    .mockResolvedValueOnce(page([latest]));
  await view.show("unread");
  view.select(a.id);
  account.readFollowedThreadTotals.mockResolvedValueOnce({
    ...totals,
    totalUnreadThreads: 0,
  });
  await view.confirmRead({
    id: a.id,
    lastViewedAt: a.lastReplyAt,
    unreadReplies: 0,
    unreadMentions: 0,
  });
  await view.refreshTotals();
  await view.loadMore();
  view.select(null);
  expect(view.getSnapshot().page.rows).toEqual([latest]);
  expect(account.readFollowedThreads).toHaveBeenCalledTimes(2);
});

test("cancelling a first unread reread preserves the need to fetch past the retained row", async () => {
  const { account, view } = setup();
  const stale = deferred<Page>();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a]))
    .mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce(page([c]));
  await view.show("unread");
  view.select(a.id);
  account.readFollowedThreadTotals.mockResolvedValueOnce({
    ...totals,
    totalUnreadThreads: 0,
  });
  const mark = {
    id: a.id,
    lastViewedAt: a.lastReplyAt,
    unreadReplies: 0,
    unreadMentions: 0,
  };
  await view.confirmRead(mark);
  await view.refreshTotals();
  const canceled = view.loadMore();
  await view.confirmRead(mark);
  const expected = [{ ...a, ...mark }, c];
  expect(view.getSnapshot().page.rows).toEqual(expected);
  stale.resolve(page([b]));
  await canceled;
  expect(view.getSnapshot().page.rows).toEqual(expected);
});
test("leaving the inbox discards a late page and accepts sidebar totals without reading a hidden list", async () => {
  const { account, view } = setup();
  const list = deferred<Page>(),
    counts = deferred<typeof totals>();
  account.readFollowedThreads.mockReturnValueOnce(list.promise);
  account.readFollowedThreadTotals.mockReturnValueOnce(counts.promise);
  const open = view.show("unread");
  await Promise.resolve();
  view.hide();
  expect(account.readFollowedThreads.mock.calls[0][1]?.aborted).toBe(true);
  counts.resolve(totals);
  list.resolve(page([a]));
  await open;
  expect(view.getSnapshot().totals).toEqual({ status: "ready", value: totals });
  expect(view.getSnapshot().page.rows).toBeNull();
  expect(account.readFollowedThreads).toHaveBeenCalledTimes(1);
  expect(account.readFollowedThreadTotals).toHaveBeenCalledTimes(1);
});

test("re-follow refreshes both pages and counts without restoring revoked content from a late read", async () => {
  const { account, view } = setup();
  const revoked = {
    ...b,
    post: {
      id: b.id,
      channelId: "c".repeat(26),
      rootId: null,
      userId: "u".repeat(26),
      message: "No longer available",
      messageSource: null,
      type: "",
      createAt: 1,
      updateAt: 1,
      editAt: 0,
      hashtags: "",
      isPinned: false,
    },
  };
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a, revoked], true))
    .mockResolvedValueOnce(page([a, revoked]))
    .mockResolvedValueOnce(page([b], true));
  await view.show("followed");
  await view.show("unread");
  view.select(a.id);
  view.revokeRoot(revoked.id);
  account.readFollowedThreadTotals.mockResolvedValueOnce({
    ...totals,
    totalUnreadThreads: 0,
  });
  await view.confirmUnfollow(a.id);
  expect(view.getSnapshot().page.rows).toEqual([b]);
  await view.show("followed");
  expect(view.getSnapshot().page.rows).toEqual([b]);

  const old = deferred<Page>();
  const fresh = deferred<Page>();
  account.readFollowedThreads
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(fresh.promise)
    .mockResolvedValueOnce(page([a]));
  const older = view.loadMore();
  await Promise.resolve();
  const signal = account.readFollowedThreads.mock.calls.at(-1)?.[1];
  const refreshed = view.confirmFollow();
  expect(signal?.aborted).toBe(true);
  expect(view.getSnapshot().page.rows).toEqual([b]);
  old.resolve(page([a, revoked, c]));
  await older;
  expect(view.getSnapshot().page.rows).toEqual([b]);
  fresh.resolve(page([a, revoked]));
  await refreshed;
  expect(view.getSnapshot().page.rows).toEqual([a, b]);
  expect(view.isRootUnavailable(revoked.id)).toBe(true);
  await view.show("unread");
  expect(view.getSnapshot().page.rows).toEqual([a]);
  expect(view.getSnapshot().totals.value).toEqual(totals);
});

test("an edited root updates its retained row, keeping only names of files still attached", async () => {
  const { account, view } = setup();
  const fileId = "m".repeat(26),
    newId = "n".repeat(26);
  const old = {
    ...visibleA,
    post: {
      ...observedRoot,
      message: "",
      excerptCards: [{ title: "Old report" }],
      attachments: { fileIds: [fileId] },
    },
  };
  account.readFollowedThreads
    .mockResolvedValueOnce(page([old]))
    .mockResolvedValueOnce(
      page([
        {
          ...old,
          lastViewedAt: 52,
          unreadReplies: 0,
          unreadMentions: 0,
          post: {
            ...old.post,
            updateAt: 2,
            excerptCards: [],
            attachments: { fileIds: [fileId, newId] },
          },
        },
      ]),
    );
  await view.show("unread");
  view.select(a.id);
  const confirmRoot = view.beginRootRead();
  confirmRoot({
    ...old.post,
    attachments: {
      fileIds: [fileId],
      files: [{ id: fileId, name: "checked.log" }],
    },
  });
  await view.confirmRead({
    id: a.id,
    lastViewedAt: 52,
    unreadReplies: 0,
    unreadMentions: 0,
  });
  await view.show("followed");
  await view.show("unread");
  const retained = view.getSnapshot().page.rows?.[0];
  expect(retained).toMatchObject({
    id: a.id,
    unreadReplies: 0,
    post: {
      updateAt: 2,
      excerptCards: [],
      attachments: {
        fileIds: [fileId, newId],
        files: [{ id: fileId, name: "checked.log" }],
      },
    },
  });
  confirmRoot({ ...old.post, updateAt: 1 });
  expect(view.getSnapshot().page.rows?.[0]).toBe(retained);
  view.beginRootRead()({
    ...observedRoot,
    updateAt: 3,
    attachments: { fileIds: [newId] },
  });
  expect(view.getSnapshot().page.rows?.[0]?.post?.attachments).toEqual({
    fileIds: [newId],
  });
  expect(account.readFollowedThreads).toHaveBeenCalledTimes(2);
});

test("a partial list read never replaces a later server edit, even when it arrives last", async () => {
  const { account, view } = setup();
  const earlierRequest = deferred<Page>(),
    laterRequest = deferred<Page>();
  account.readFollowedThreads
    .mockReturnValueOnce(earlierRequest.promise)
    .mockReturnValueOnce(laterRequest.promise);
  const followed = view.show("followed");
  await Promise.resolve();
  const unread = view.show("unread");
  laterRequest.resolve(page([visibleA]));
  await unread;
  const edited = { ...observedRoot, updateAt: 2, message: "Edited on server" };
  earlierRequest.resolve(page([{ ...visibleA, post: edited }]));
  await followed;
  expect(view.getSnapshot().page.rows?.[0].post).toBe(edited);
  await view.show("followed");
  expect(view.getSnapshot().page.rows?.[0].post).toBe(edited);
});

test("retiring an old delivery leaves the local inbox read that replaced it running", async () => {
  const { account, view } = setup();
  const stale = deferred<Page>(),
    local = deferred<Page>();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a]))
    .mockReturnValueOnce(stale.promise)
    .mockReturnValueOnce(local.promise);
  await view.show("followed");
  const delivery = new AbortController();
  const retired = view.refreshReadState(delivery.signal);
  await vi.waitFor(() =>
    expect(account.readFollowedThreads).toHaveBeenCalledTimes(2),
  );
  const pending = view.refreshReadState();
  await vi.waitFor(() =>
    expect(account.readFollowedThreads).toHaveBeenCalledTimes(3),
  );
  delivery.abort();
  await retired;
  expect(account.readFollowedThreads.mock.calls.at(-1)?.[1]?.aborted).toBe(
    false,
  );
  local.resolve(page([b]));
  await pending;
  stale.resolve(page([a]));
  expect(view.getSnapshot().page.rows?.map((row) => row.id)).toEqual([b.id]);
});

test("retiring a thread delivery releases its reads before the transport settles", async () => {
  const { account, view } = setup();
  const held = deferred<Page>();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a]))
    .mockReturnValueOnce(held.promise)
    .mockResolvedValueOnce(page([b]));
  await view.show("followed");
  const delivery = new AbortController();
  const finished = vi.fn();
  const retired = view.refreshReadState(delivery.signal).then(finished);
  await vi.waitFor(() =>
    expect(account.readFollowedThreads).toHaveBeenCalledTimes(2),
  );
  const signal = account.readFollowedThreads.mock.calls.at(-1)?.[1];
  try {
    delivery.abort();
    await vi.waitFor(() => expect(finished).toHaveBeenCalledOnce());
    expect(signal?.aborted).toBe(true);
    await view.refreshReadState();
    expect(view.getSnapshot().page.rows?.map((row) => row.id)).toEqual([b.id]);
  } finally {
    held.resolve(page([a]));
    await retired;
  }
  expect(view.getSnapshot().page.rows?.map((row) => row.id)).toEqual([b.id]);
});

test("remote read changes replace stale reads and refresh the loaded depth in place", async () => {
  const { account, view } = setup();
  const stale = deferred<Page>();
  const fresh = deferred<Page>();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a], true))
    .mockResolvedValueOnce(page([b]))
    .mockReturnValueOnce(stale.promise)
    .mockReturnValueOnce(fresh.promise)
    .mockResolvedValueOnce(page([d]));
  await view.show("unread");
  await view.loadMore();
  view.select(b.id);
  const position = { top: 73, id: b.id, offset: -3 };
  view.rememberListPosition("unread", position);
  const old = view.refreshReadState();
  await Promise.resolve();
  const signal = account.readFollowedThreads.mock.calls.at(-1)?.[1];
  const newer = view.refreshReadState();
  expect(signal?.aborted).toBe(true);
  stale.resolve(page([a]));
  await old;
  expect(view.getSnapshot().page.rows).toEqual([a, b]);
  fresh.resolve(page([c], true));
  await newer;
  expect(view.getSnapshot().page.rows).toEqual([c, d]);
  expect(view.listPosition("unread")).toBe(position);
  expect(account.readFollowedThreads.mock.lastCall?.[0].before).toBe(c.id);
  view.close();
});

test("a local confirmation reissues the remote refresh for an adjacent thread", async () => {
  const { account, view } = setup();
  const slow = deferred<Page>();
  const read = { lastViewedAt: 60, unreadReplies: 0, unreadMentions: 0 };
  const rows = [
    { ...a, ...read },
    { ...b, ...read },
  ];
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a, b]))
    .mockReturnValueOnce(slow.promise)
    .mockResolvedValueOnce(page(rows));
  await view.show("followed");
  const remote = view.refreshReadState();
  await Promise.resolve();
  const signal = account.readFollowedThreads.mock.lastCall?.[1];
  await view.confirmRead({ id: a.id, ...read });
  expect(signal?.aborted).toBe(true);
  slow.resolve(page([a, b]));
  await remote;
  expect(view.getSnapshot().page.rows).toEqual(rows);
  expect(account.readFollowedThreads).toHaveBeenCalledTimes(3);
  view.close();
});

test("project one local read per covered unread thread and roll it back independently", async () => {
  const { account, view } = setup();
  account.readFollowedThreads.mockResolvedValue(page([a, b]));
  await view.refreshTotals();
  await view.show("followed");
  const count = () => view.getSnapshot().totals.value?.totalUnreadThreads;
  const first = view.previewReadRow(a.id, a.lastReplyAt);
  expect(count()).toBe(3);
  const duplicate = view.previewReadRow(a.id, a.lastReplyAt);
  const partial = view.previewReadRow(b.id, b.lastReplyAt - 1);
  expect(count()).toBe(3);
  const second = view.previewReadRow(b.id, b.lastReplyAt);
  expect(count()).toBe(2);
  first?.();
  expect(count()).toBe(2);
  duplicate?.();
  expect(count()).toBe(3);
  second?.();
  partial?.();
  expect(count()).toBe(4);
  view.close();
});

test("settling a partial read preserves the queued read for the same thread", async () => {
  const { account, view } = setup();
  account.readFollowedThreads.mockResolvedValue(page([a]));
  await view.refreshTotals();
  await view.show("followed");
  const held = deferred<typeof totals>();
  account.readFollowedThreadTotals.mockReturnValue(held.promise);
  const first = view.previewReadRow(a.id, a.lastReplyAt);
  const newer = view.previewReadRow(a.id, a.lastReplyAt + 1);
  first?.({ ...a, lastViewedAt: a.lastReplyAt, unreadReplies: 1 });
  expect(view.getSnapshot().previewReads).toEqual([
    { id: a.id, through: a.lastReplyAt + 1 },
  ]);
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(3);
  newer?.();
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(4);
  held.resolve(totals);
  view.close();
});

test.each(["total", "page"])(
  "overlapping refreshes require a fresh read mark when %s arrives first",
  async (first) => {
    const { account, view } = setup();
    const totalRead = deferred<typeof totals>();
    const rowRead = deferred<Page>();
    account.readFollowedThreadTotals.mockReturnValueOnce(totalRead.promise);
    account.readFollowedThreads.mockReturnValueOnce(rowRead.promise);
    const showing = view.show("followed");
    await vi.waitFor(() =>
      expect(account.readFollowedThreads).toHaveBeenCalledOnce(),
    );
    if (first === "page") {
      rowRead.resolve(page([a, b]));
      await vi.waitFor(() =>
        expect(view.getSnapshot().page.status).toBe("ready"),
      );
      totalRead.resolve({ ...totals, totalUnreadThreads: 1 });
    } else {
      totalRead.resolve({ ...totals, totalUnreadThreads: 1 });
      await vi.waitFor(() =>
        expect(view.getSnapshot().totals.status).toBe("ready"),
      );
      rowRead.resolve(page([a, b]));
    }
    await showing;
    expect(view.previewReadRow(a.id, a.lastReplyAt)).toBeUndefined();
    expect(view.getSnapshot().previewReads).toEqual([]);
    expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(1);
    view.close();
  },
);

test("a signed total excludes stale rows until their membership is checked", async () => {
  const { account, view } = setup();
  account.readFollowedThreads.mockResolvedValue(page([a, b]));
  account.readFollowedThreadTotals.mockResolvedValueOnce({
    ...totals,
    totalUnreadThreads: 2,
  });
  await view.refreshTotals();
  await view.show("followed");
  account.readFollowedThreadTotals.mockResolvedValue({
    ...totals,
    totalUnreadThreads: 1,
  });
  await view.refreshTotals();
  expect(view.hasCurrentMembership(a)).toBe(false);
  const stale = view.previewReadRow(a.id, a.lastReplyAt);
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(1);
  stale?.();
  view.beginMembershipRead()({ ...a, unreadReplies: 0 });
  const read = view.previewReadRow(a.id, a.lastReplyAt);
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(1);
  read?.();
  view.beginMembershipRead()(b);
  const unread = view.previewReadRow(b.id, b.lastReplyAt);
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(0);
  unread?.();
  view.close();
});

test("a confirmed preview keeps the projected total until a newer team count includes another thread", async () => {
  const { account, view } = setup();
  account.readFollowedThreads.mockResolvedValue(page([a]));
  await view.refreshTotals();
  await view.show("followed");
  const signed = deferred<typeof totals>();
  account.readFollowedThreadTotals.mockReturnValueOnce(signed.promise);
  const finish = view.previewReadRow(a.id, a.lastReplyAt);
  const mark = {
    id: a.id,
    lastViewedAt: a.lastReplyAt,
    unreadReplies: 0,
    unreadMentions: 0,
  };
  account.readFollowedThreads.mockResolvedValue(page([{ ...a, ...mark }, b]));
  const confirmation = view.confirmRead(mark, a.lastReplyAt);
  finish?.();
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(3);
  signed.resolve(totals);
  await confirmation;
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(4);
  expect(view.getSnapshot().page.rows?.[0]?.unreadReplies).toBe(0);
  view.close();
});

test("first team total arriving during a covering read waits for a new signed baseline", async () => {
  const { account, view } = setup();
  const first = deferred<typeof totals>();
  account.readFollowedThreadTotals.mockReturnValueOnce(first.promise);
  account.readFollowedThreads.mockResolvedValue(page([a]));
  const show = view.show("followed");
  await vi.waitFor(() => expect(view.getSnapshot().page.rows).toHaveLength(1));
  const finish = view.previewReadRow(a.id, a.lastReplyAt);
  first.resolve(totals);
  await show;
  expect(view.getSnapshot().totals.value).toBeNull();
  finish?.();
  await vi.waitFor(() =>
    expect(view.getSnapshot().totals.value).toEqual(totals),
  );
  expect(account.readFollowedThreadTotals).toHaveBeenCalledTimes(2);
  view.close();
});
test("manual unread supersedes a confirmed decrement before new team totals arrive", async () => {
  const { account, view } = setup();
  account.readFollowedThreads.mockResolvedValue(page([a]));
  await view.refreshTotals();
  await view.show("followed");
  const held = deferred<typeof totals>();
  account.readFollowedThreadTotals.mockReturnValue(held.promise);
  const finish = view.previewReadRow(a.id, a.lastReplyAt);
  const mark = {
    ...a,
    lastViewedAt: a.lastReplyAt,
    unreadReplies: 0,
    unreadMentions: 0,
  };
  const read = view.confirmRead(mark);
  finish?.();
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(3);
  const unread = view.confirmRead(a);
  expect(view.getSnapshot().page.rows?.[0]?.unreadReplies).toBe(
    a.unreadReplies,
  );
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(4);
  held.resolve(totals);
  await Promise.all([read, unread]);
  view.close();
});
test("a newer preview can cover the same root after a confirmed read", async () => {
  const { account, view } = setup();
  account.readFollowedThreads.mockResolvedValue(page([a]));
  await view.refreshTotals();
  await view.show("followed");
  const held = deferred<typeof totals>();
  account.readFollowedThreadTotals.mockReturnValue(held.promise);
  const finish = view.previewReadRow(a.id, a.lastReplyAt);
  const read = view.confirmRead({
    ...a,
    lastViewedAt: a.lastReplyAt,
    unreadReplies: 0,
    unreadMentions: 0,
  });
  finish?.();
  const later = { ...a, lastReplyAt: a.lastReplyAt + 1 };
  account.readFollowedThreads.mockResolvedValue(page([later]));
  const refresh = view.refreshReadState();
  await vi.waitFor(() =>
    expect(view.getSnapshot().page.rows?.[0]?.lastReplyAt).toBe(
      later.lastReplyAt,
    ),
  );
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(4);
  const second = view.previewReadRow(a.id, later.lastReplyAt);
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(3);
  second?.();
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(4);
  held.resolve(totals);
  await Promise.all([read, refresh]);
  view.close();
});
test("a bulk verification with an overlapping read requires an accepted team total", async () => {
  const { account, view } = setup();
  account.readFollowedThreads.mockResolvedValue(page([a]));
  await view.refreshTotals();
  await view.show("followed");
  const finish = view.previewReadRow(a.id, a.lastReplyAt);
  account.readFollowedThreads.mockResolvedValue(page([]));
  const checked = vi.fn();
  const controller = new AbortController();
  const check = view.checkReadState(controller.signal).then(checked);
  await vi.waitFor(() => expect(view.getSnapshot().page.rows).toEqual([]));
  expect(checked).not.toHaveBeenCalled();
  controller.abort();
  await check;
  expect(checked).toHaveBeenCalledWith(false);
  finish?.();
  view.close();
});

test.each([true, false])(
  "a newly unread row remains counted while the team total includes the pending read: %s",
  async (includesPending) => {
    const { account, view } = setup();
    account.readFollowedThreadTotals.mockResolvedValue({
      ...totals,
      totalUnreadThreads: 1,
    });
    await view.refreshTotals();
    account.readFollowedThreads.mockResolvedValue(page([a]));
    await view.show("unread");
    const release = view.previewReadRow(a.id, a.lastReplyAt);
    expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(0);
    account.readFollowedThreads.mockResolvedValue(
      page(includesPending ? [a, b] : [b]),
    );
    const signed = deferred<typeof totals>();
    account.readFollowedThreadTotals.mockReturnValueOnce(signed.promise);
    const refresh = view.refreshReadState();
    await vi.waitFor(() =>
      expect(view.getSnapshot().page.rows?.some((row) => row.id === b.id)).toBe(
        true,
      ),
    );
    expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(1);
    signed.resolve({ ...totals, totalUnreadThreads: includesPending ? 2 : 1 });
    await refresh;
    expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(1);
    release?.();
    view.close();
  },
);

test("a signed read-to-unread transition adds to the team total including off-page threads", async () => {
  const { account, view } = setup();
  await view.refreshTotals();
  account.readFollowedThreads.mockResolvedValue(
    page([a, { ...b, unreadReplies: 0 }]),
  );
  await view.show("followed");
  const release = view.previewReadRow(a.id, a.lastReplyAt);
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(3);
  const signed = deferred<typeof totals>();
  account.readFollowedThreadTotals.mockReturnValueOnce(signed.promise);
  account.readFollowedThreads.mockResolvedValue(page([a, b]));
  const refresh = view.refreshReadState();
  await vi.waitFor(() =>
    expect(view.getSnapshot().page.rows?.[1].unreadReplies).toBe(
      b.unreadReplies,
    ),
  );
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(4);
  signed.resolve(totals);
  await refresh;
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(4);
  const finalTotal = deferred<typeof totals>();
  account.readFollowedThreadTotals.mockReturnValueOnce(finalTotal.promise);
  release?.();
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(5);
  finalTotal.resolve({ ...totals, totalUnreadThreads: 5 });
  view.close();
});

test.each([3, 4])(
  "an intervening team total can already include the new unread thread; reconcile to %i",
  async (settledCount) => {
    const { account, view } = setup();
    account.readFollowedThreads.mockResolvedValue(
      page([a, { ...b, unreadReplies: 0 }]),
    );
    await view.refreshTotals();
    await view.show("followed");
    await view.refreshTotals();
    view.beginMembershipRead()(a);
    const finish = view.previewReadRow(a.id, a.lastReplyAt);
    account.readFollowedThreads.mockResolvedValue(page([a, b]));
    await view.refreshReadState();
    expect(view.getSnapshot().page.rows?.[1].unreadReplies).toBe(
      b.unreadReplies,
    );
    expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(3);
    const read = {
      ...a,
      lastViewedAt: a.lastReplyAt,
      unreadReplies: 0,
      unreadMentions: 0,
    };
    account.readFollowedThreads.mockResolvedValue(page([read, b]));
    account.readFollowedThreadTotals.mockResolvedValue({
      ...totals,
      totalUnreadThreads: settledCount,
    });
    finish?.(read, a.lastReplyAt);
    await vi.waitFor(() => {
      expect(view.getSnapshot().totals.status).toBe("ready");
      expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(
        settledCount,
      );
      expect(view.getSnapshot().page.rows?.[0].unreadReplies).toBe(0);
    });
    view.close();
  },
);

test("an unchanged signed row during an opening write keeps the successful read after its receipt", async () => {
  const { account, view } = setup();
  account.readFollowedThreads.mockResolvedValue(page([a]));
  await view.refreshTotals();
  await view.show("followed");
  const finish = view.previewReadRow(a.id, a.lastReplyAt);
  await view.refreshReadState();
  const replacement = deferred<Page>();
  const total = deferred<typeof totals>();
  account.readFollowedThreads.mockReturnValueOnce(replacement.promise);
  account.readFollowedThreadTotals.mockReturnValueOnce(total.promise);
  const mark = {
    ...a,
    lastViewedAt: a.lastReplyAt,
    unreadReplies: 0,
    unreadMentions: 0,
  };
  finish?.(mark, a.lastReplyAt);
  expect(view.getSnapshot().page.rows?.[0].unreadReplies).toBe(0);
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(3);
  view.close();
  replacement.resolve(page([mark]));
  total.resolve({ ...totals, totalUnreadThreads: 3 });
});

test("refusing the only pending read restores the row on the first Unread visit", async () => {
  const { account, view } = setup();
  account.readFollowedThreadTotals.mockResolvedValue({
    ...totals,
    totalUnreadThreads: 1,
  });
  account.readFollowedThreads.mockResolvedValue(page([a]));
  await view.refreshTotals();
  await view.show("followed");
  const rollback = view.previewReadRow(a.id, a.lastReplyAt);
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(0);
  await view.show("unread");
  rollback?.();
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(1);
  expect(view.getSnapshot().page.rows?.map((row) => row.id)).toEqual([a.id]);
  view.close();
});

test("a newer point membership publishes to the already loaded Followed row", async () => {
  const { account, view } = setup();
  const read = { ...a, lastViewedAt: 50, unreadReplies: 0 };
  account.readFollowedThreads.mockResolvedValue(page([read, b], true));
  await view.show("followed");
  const old = view.beginMembershipRead();
  const next = { ...read, lastReplyAt: 60, unreadReplies: 1 };
  view.beginMembershipRead()(next);
  old(read);
  expect(view.getSnapshot().page.rows).toEqual([next, b]);
  expect(view.getSnapshot().page.nextBefore).toBe(b.id);
  view.close();
});

test("a queued read keeps its receipt after an earlier list mark and a partial opening receipt", async () => {
  const { account, view } = setup();
  account.readFollowedThreads.mockResolvedValue(page([a]));
  await view.refreshTotals();
  await view.show("followed");
  const first = view.previewReadRow(a.id, 50);
  const queued = view.previewReadRow(a.id, 60);
  await view.refreshReadState();
  account.readFollowedThreads.mockReturnValue(deferred<Page>().promise);
  account.readFollowedThreadTotals.mockReturnValue(
    deferred<typeof totals>().promise,
  );
  const partial = { ...a, lastViewedAt: 50, lastReplyAt: 60, unreadReplies: 1 };
  first?.(partial, 50);
  const sent = view.previewReadRow(a.id, 60);
  queued?.();
  sent?.(
    { ...partial, lastViewedAt: 60, unreadReplies: 0, unreadMentions: 0 },
    60,
  );
  expect(view.getSnapshot().page.rows?.[0].unreadReplies).toBe(0);
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(3);
  view.close();
});

test("another device can mark the last read reply unread while totals are held", async () => {
  const { account, view } = setup();
  account.readFollowedThreads.mockResolvedValue(page([a]));
  await view.refreshTotals();
  await view.show("followed");
  const finish = view.previewReadRow(a.id, 50);
  const unread = { ...a, lastViewedAt: 49, unreadReplies: 1 };
  account.readFollowedThreads.mockResolvedValue(page([unread]));
  account.readFollowedThreadTotals.mockReturnValue(
    deferred<typeof totals>().promise,
  );
  finish?.({ ...a, lastViewedAt: 50, unreadReplies: 0, unreadMentions: 0 }, 50);
  void view.refreshReadState();
  await vi.waitFor(() =>
    expect(view.getSnapshot().page.rows?.[0]?.lastViewedAt).toBe(49),
  );
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(4);
  const second = view.previewReadRow(a.id, 50);
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(3);
  second?.();
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(4);
  view.close();
});

test.each([45, 55])(
  "both devices confirm reading the thread, with the other view through %i",
  async (otherTime) => {
    const { account, view } = setup();
    const original = { ...a, lastReplyAt: 42 };
    account.readFollowedThreads.mockResolvedValue(page([original]));
    await view.refreshTotals();
    await view.show("followed");
    const finish = view.previewReadRow(a.id, 50);
    const read = {
      ...original,
      lastViewedAt: otherTime,
      unreadReplies: 0,
      unreadMentions: 0,
    };
    account.readFollowedThreads.mockResolvedValue(page([read]));
    await view.refreshReadState();
    account.readFollowedThreads.mockReturnValue(deferred<Page>().promise);
    account.readFollowedThreadTotals.mockReturnValue(
      deferred<typeof totals>().promise,
    );
    finish?.({ ...read, lastViewedAt: 50 }, 50);
    expect(view.getSnapshot().page.rows?.[0]?.lastViewedAt).toBe(
      Math.max(50, otherTime),
    );
    expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(3);
    view.close();
  },
);

test("a retained unread slot uses a newer signed membership from Followed", async () => {
  const { account, view } = setup();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a, b]))
    .mockResolvedValueOnce(page([b]));
  await view.show("unread");
  view.select(a.id);
  await view.confirmRead({
    ...a,
    lastViewedAt: a.lastReplyAt,
    unreadReplies: 0,
  });
  await view.refreshReadState();
  expect(view.getSnapshot().page.rows?.[0].unreadReplies).toBe(0);
  const newer = { ...a, lastReplyAt: a.lastReplyAt + 20, unreadReplies: 1 };
  account.readFollowedThreads.mockResolvedValueOnce(page([newer, b]));
  await view.show("followed");
  expect(view.latestMembership(a.id)?.lastReplyAt).toBe(newer.lastReplyAt);
  await view.show("unread");
  expect(view.getSnapshot().page.rows?.[0]).toMatchObject({
    id: a.id,
    lastReplyAt: newer.lastReplyAt,
    unreadReplies: 1,
  });
  view.close();
});

test("a delayed list publishes the winning point membership with its original pagination cursor", async () => {
  const { account, view } = setup();
  const response = deferred<Page>();
  account.readFollowedThreads.mockReturnValueOnce(response.promise);
  const showing = view.show("followed");
  await vi.waitFor(() =>
    expect(account.readFollowedThreads).toHaveBeenCalledOnce(),
  );
  const newer = { ...a, lastReplyAt: 300, unreadReplies: 2 };
  view.beginMembershipRead()(newer);
  const old = { ...a, lastReplyAt: 202, unreadReplies: 0, lastViewedAt: 202 };
  response.resolve(page([old], true));
  await showing;
  expect(view.getSnapshot().page.rows?.[0]).toMatchObject({
    lastReplyAt: 300,
    unreadReplies: 2,
  });
  expect(view.getSnapshot().page.nextBefore).toBe(a.id);
  account.readFollowedThreads.mockResolvedValueOnce(page([b]));
  await view.loadMore(true);
  expect(account.readFollowedThreads.mock.lastCall?.[0].before).toBe(a.id);
  view.close();
});

test("a partial opening receipt preserves the signed reply beyond the next queued preview", async () => {
  const { account, view } = setup();
  const original = { ...a, lastReplyAt: 50 };
  await view.refreshTotals();
  account.readFollowedThreads.mockResolvedValue(page([original]));
  await view.show("followed");
  const older = view.previewReadRow(a.id, 50);
  const newer = view.previewReadRow(a.id, 55);
  const signed = deferred<typeof totals>();
  account.readFollowedThreadTotals.mockReturnValue(signed.promise);
  const advanced = { ...original, lastReplyAt: 60, lastViewedAt: 50 };
  account.readFollowedThreads.mockResolvedValue(page([advanced]));
  void view.refreshReadState();
  await vi.waitFor(() =>
    expect(view.getSnapshot().page.rows?.[0].lastReplyAt).toBe(60),
  );
  const held = deferred<Page>();
  account.readFollowedThreads.mockReturnValueOnce(held.promise);
  older?.({ ...advanced, lastReplyAt: 55 }, 50);
  expect(view.currentMembership(a.id)?.lastReplyAt).toBe(60);
  expect(view.getSnapshot().page.rows?.[0].lastReplyAt).toBe(60);
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(4);
  newer?.();
  held.resolve(page([advanced]));
  signed.resolve(totals);
  view.close();
});

test("a team refresh crossing a pending read waits for reconciliation without subtracting twice", async () => {
  const { account, view } = setup();
  account.readFollowedThreads.mockResolvedValue(page([a, b]));
  await view.refreshTotals();
  await view.show("followed");
  const finish = view.previewReadRow(a.id, a.lastReplyAt);
  const remaining = {
    ...totals,
    totalUnreadThreads: 1,
    totalUnreadMentions: 1,
  };
  account.readFollowedThreadTotals.mockResolvedValue(remaining);
  const delayed = deferred<Page>();
  account.readFollowedThreads.mockReturnValueOnce(delayed.promise);
  const refresh = view.refreshReadState();
  try {
    await vi.waitFor(() =>
      expect(view.getSnapshot().totals.status).toBe("ready"),
    );
    expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(3);
    expect(view.getSnapshot().previewReads).toEqual([
      { id: a.id, through: a.lastReplyAt },
    ]);
  } finally {
    delayed.resolve(page([a, b]));
    await refresh;
    finish?.();
  }
  await vi.waitFor(() =>
    expect(view.getSnapshot().totals.value).toEqual(remaining),
  );
});

test("a live receipt preserves a newer unread row outside the verified window until refresh", async () => {
  const { account, view } = setup();
  account.readFollowedThreads.mockResolvedValue(page([a]));
  await view.show("followed");
  const pending = deferred<Page>();
  account.readFollowedThreads.mockReturnValueOnce(pending.promise);
  const mark = {
    id: a.id,
    lastViewedAt: a.lastReplyAt + 1,
    unreadMentions: 0,
    unreadReplies: 0,
  };
  account.readFollowedThreadTotals.mockResolvedValue({
    ...totals,
    totalUnreadThreads: 0,
    totalUnreadMentions: 0,
    totalUnreadUrgentMentions: 0,
  });
  const refresh = view.confirmRead(mark, a.lastReplyAt - 1);
  try {
    expect(view.getSnapshot().page.rows?.[0]?.unreadReplies).toBe(
      a.unreadReplies,
    );
  } finally {
    pending.resolve(page([{ ...a, ...mark }]));
    await refresh;
  }
  expect(view.getSnapshot().page.rows?.[0]).toMatchObject(mark);
  expect(view.getSnapshot().totals.value?.totalUnreadThreads).toBe(0);
});

test.each(["confirmed", "cancelled", "deselected"] as const)(
  "a selected unread row survives an omitted live preview until %s",
  async (outcome) => {
    const { account, view } = setup();
    account.readFollowedThreads
      .mockResolvedValueOnce(page([c, a, b]))
      .mockResolvedValue(page([c, b]));
    await view.refreshTotals();
    await view.show("unread");
    view.select(a.id);
    const finish = view.previewReadRow(a.id, a.lastReplyAt);
    await view.refreshReadState();
    expect(view.getSnapshot().page.rows?.map((r) => r.id)).toEqual([
      c.id,
      a.id,
      b.id,
    ]);
    if (outcome === "confirmed")
      await view.confirmRead(
        {
          id: a.id,
          lastViewedAt: a.lastReplyAt + 1,
          unreadReplies: 0,
          unreadMentions: 0,
        },
        a.lastReplyAt,
      );
    if (outcome === "deselected") view.select(b.id);
    finish?.();
    expect(view.getSnapshot().page.rows?.map((r) => r.id)).toEqual(
      outcome === "confirmed" ? [c.id, a.id, b.id] : [c.id, b.id],
    );
    view.select(null);
    expect(view.getSnapshot().page.rows?.map((r) => r.id)).toEqual([
      c.id,
      b.id,
    ]);
  },
);

test.each(["followed", "unread"] as const)(
  "in %s a manual unread from another client survives an earlier live receipt at the same last reply",
  async (tab) => {
    const { account, view } = setup();
    const remote = {
      ...a,
      lastViewedAt: 39,
      unreadReplies: 3,
      unreadMentions: 1,
    };
    const signed = {
      id: a.id,
      lastViewedAt: 55,
      unreadReplies: 0,
      unreadMentions: 0,
    };
    account.readFollowedThreads
      .mockResolvedValueOnce(page([a]))
      .mockResolvedValue(page([remote]));
    await view.refreshTotals();
    await view.show(tab);
    view.select(a.id);
    const finish = view.previewReadRow(a.id, a.lastReplyAt);
    await view.refreshReadState();
    const pending = deferred<Page>();
    account.readFollowedThreads.mockReturnValueOnce(pending.promise);
    const confirmation = view.confirmRead(signed, a.lastReplyAt);
    finish?.();
    try {
      expect(view.getSnapshot().page.rows).toEqual([remote]);
      view.select(null);
      expect(view.getSnapshot().page.rows).toEqual([remote]);
      expect(view.getSnapshot().page.status).toBe("loading");
    } finally {
      pending.resolve(page([remote]));
      await confirmation;
    }
    expect(view.getSnapshot().page.rows).toEqual([remote]);
    expect(account.readFollowedThreads).toHaveBeenCalledTimes(3);
  },
);

test("a late partial receipt preserves newer signed reply and mention counts", async () => {
  const { account, view } = setup();
  const newer = {
    ...a,
    lastViewedAt: 51,
    lastReplyAt: 100,
    unreadReplies: 2,
    unreadMentions: 1,
  };
  account.readFollowedThreads.mockResolvedValue(page([newer]));
  await view.show("followed");
  const pending = deferred<Page>();
  account.readFollowedThreads.mockReturnValueOnce(pending.promise);
  const refresh = view.confirmRead(
    { id: a.id, lastViewedAt: 51, unreadReplies: 1, unreadMentions: 0 },
    50,
  );
  try {
    expect(view.getSnapshot().page.rows?.[0]).toEqual(newer);
  } finally {
    pending.resolve(page([newer]));
    await refresh;
  }
});

test("the selected unread row stays read in its slot when verification omits newer activity covered by the receipt", async () => {
  const { account, view } = setup();
  account.readFollowedThreads
    .mockResolvedValueOnce(page([a, b, c]))
    .mockResolvedValue(page([a, c]));
  await view.show("unread");
  view.select(b.id);
  const finish = view.previewReadRow(b.id, b.lastReplyAt - 1);
  const mark = {
    id: b.id,
    lastViewedAt: b.lastReplyAt + 1,
    unreadReplies: 0,
    unreadMentions: 0,
  };
  const verified = view.confirmRead(mark, b.lastReplyAt - 1);
  finish?.();
  await verified;
  expect(view.getSnapshot().page.rows?.map((r) => r.id)).toEqual([
    a.id,
    b.id,
    c.id,
  ]);
  expect(view.getSnapshot().page.rows?.[1]).toMatchObject(mark);
});
