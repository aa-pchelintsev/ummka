import { expect, test, vi } from "vitest";
import {
  createChannelHistoryChanges,
  historyChangesForNotice,
} from "./channel-history-changes.ts";

test("page notices keep committed mentions and leave independent fields to their publishers", () => {
  const post = {
    kind: "save" as const,
    id: "post",
    channelId: "channel",
    userId: "author",
    rootId: null,
    createAt: 1,
    updateAt: 1,
    editAt: 0,
    type: "",
    message: "Ask in ~general",
    messageSource: null,
    hashtags: "",
    isPinned: false,
  };
  const mentions = {
    general: { displayName: "General", teamName: "workspace" },
  };
  const page = Object.freeze({
    ...post,
    channelMentions: mentions,
    reactions: [],
    acknowledgements: { kind: "notRequested" as const },
    reminderTarget: { kind: "unavailable" as const },
  });
  const removed = {
    kind: "remove" as const,
    id: "old",
    channelId: post.channelId,
  };
  const confirmed = {
    channelMentions: mentions,
    channelMentionsObservation: "21",
  };
  const cleared = {
    ...post,
    channelMentions: {},
    channelMentionsObservation: "22",
  };
  const changes = historyChangesForNotice([
    page,
    removed,
    { ...page, ...confirmed },
    cleared,
  ]);
  expect(changes).toStrictEqual([
    post,
    removed,
    { ...post, ...confirmed },
    cleared,
  ]);
  expect(changes[1]).toBe(removed);
  expect(changes[3]).toBe(cleared);
});

test("an outstanding commit reaches remaining account views but never a new login", async () => {
  const author = createChannelHistoryChanges("account");
  const peer = createChannelHistoryChanges("account");
  const receive = vi.fn();
  const prior = vi.fn();
  author.subscribe("channel", prior);
  peer.subscribe("channel", receive);
  const emit = () =>
    author.notifyAccess("channel", undefined, { kind: "body", postId: "post" });
  author.close();
  emit();
  expect(receive).toHaveBeenCalledOnce();
  expect(prior).not.toHaveBeenCalled();
  peer.close();
  const next = createChannelHistoryChanges("account");
  const afterLogin = vi.fn();
  next.subscribe("channel", afterLogin);
  emit();
  expect(afterLogin).not.toHaveBeenCalled();
  next.close();
});

test("a failed local write releases the account queue", async () => {
  const first = createChannelHistoryChanges("account");
  const second = createChannelHistoryChanges("account");
  const failed = new Error("storage");
  const trace: string[] = [];
  const write = first.publishAfterCommit(async () => {
    trace.push("first");
    throw failed;
  });
  const queued = second.publishAfterCommit(async () => {
    trace.push("second");
    return "saved";
  });
  await expect(write).rejects.toBe(failed);
  await expect(queued).resolves.toBe("saved");
  expect(trace).toEqual(["first", "second"]);
  first.close();
  second.close();
});

test("opening quotes follow the source channel across windows of the same account", () => {
  const opening = createChannelHistoryChanges("account");
  const source = createChannelHistoryChanges("account");
  function guard(channel: string) {
    const read = opening.observeQuoteSource(channel);
    const current = read.guard({ id: "post", rootId: "root" });
    read.finish();
    return current;
  }
  const allowed = guard("releases");
  source.notifyAccess("elsewhere", undefined, { kind: "body", postId: "post" });
  expect(allowed()).toBe(true);
  source.sourceChanged("releases", { kind: "left" });
  expect(allowed()).toBe(false);
  const rechecked = guard("releases");
  source.reconcileSources({ kind: "roster", teams: new Set() });
  expect(rechecked()).toBe(false);
  const offline = guard("direct");
  opening.close();
  expect(offline()).toBe(false);
  source.close();
});

test("a reply's root is checked against changes committed before SQLite returned it", () => {
  const history = createChannelHistoryChanges();
  const read = history.observeQuoteSource("room");
  history.sourceChanged("room", { kind: "deleted", postId: "old-root" });
  const kept = read.guard({ id: "reply", rootId: "other-root" });
  const denied = read.guard({ id: "another-reply", rootId: "old-root" });
  read.finish();
  expect(kept()).toBe(true);
  expect(denied()).toBe(false);
  history.sourceChanged("room", { kind: "edited", postId: "reply" });
  expect(kept()).toBe(false);
  history.close();
});

test("team departures compare IDs across cached, signed and destination reads", () => {
  const history = createChannelHistoryChanges();
  const lost = vi.fn();
  history.subscribeToDepartures(lost);
  history.roster([{ id: "a" }, { id: "b" }], true);
  history.roster([{ id: "b" }]);
  expect(lost).toHaveBeenCalledOnce();
  history.roster([{ id: "a" }, { id: "b" }], true);
  history.roster([{ id: "b" }, { id: "c" }]);
  history.teamLeft("c");
  history.reconcileSources({ kind: "roster", teams: new Set(["renamed"]) });
  history.roster([{ id: "b" }]);
  expect(lost).toHaveBeenCalledTimes(2);
  history.close();
});

test("a signed move preserves replies until the last confirmed membership disappears", async () => {
  const changes = createChannelHistoryChanges(),
    removed = vi.fn();
  const channel = { id: "moved" };
  changes.subscribeToDepartures(removed);
  await changes.sidebar("source", [channel]);
  await changes.sidebar("destination", []);
  await changes.sidebar("destination", [channel]);
  await changes.sidebar("source", [], false, async () => true);
  expect(removed).not.toHaveBeenCalled();
  await changes.sidebar("old-cache", [channel], true);
  await changes.sidebar("destination", []);
  expect(removed).toHaveBeenCalledExactlyOnceWith(channel.id);
  changes.close();
});

test("a signed move supersedes an old denial before awaiting other pending checks", async () => {
  const changes = createChannelHistoryChanges(),
    lost = vi.fn();
  changes.subscribeToDepartures(lost);
  const first = { id: "first" },
    second = { id: "second" };
  await changes.sidebar("source", [first, second]);
  let deny!: () => void, finish!: () => void;
  const earlier = changes.sidebar("source", [], false, async (id) =>
    id === first.id
      ? undefined
      : new Promise<boolean>((resolve) => {
          deny = () => resolve(false);
        }),
  );
  await vi.waitFor(() => expect(deny).toBeDefined());
  const later = changes.sidebar(
    "dest",
    [second],
    false,
    async () =>
      new Promise<boolean>((resolve) => {
        finish = () => resolve(true);
      }),
  );
  deny();
  await earlier;
  finish();
  await later;
  expect(lost).not.toHaveBeenCalled();
  changes.close();
});

test("a signed sidebar change notifies another window even when the last eligible channel disappears", async () => {
  const first = createChannelHistoryChanges("archive");
  const second = createChannelHistoryChanges("archive");
  const notify = vi.fn();
  try {
    await first.sidebar("team", [{ id: "only" }]);
    second.subscribeActivity(notify);
    first.invalidateChannelEligibility("only");
    expect(notify).not.toHaveBeenCalled();
    await first.sidebar("team", [{ id: "only", deleteAt: 2 }]);
    expect(notify).toHaveBeenCalledOnce();
    await first.sidebar("team", [{ id: "only", deleteAt: 2 }]);
    expect(notify).toHaveBeenCalledOnce();
    await first.sidebar("team", [{ id: "only", deleteAt: 0 }]);
    expect(notify).toHaveBeenCalledTimes(2);
  } finally {
    first.close();
    second.close();
  }
});

test("a committed root deletion retires a private thread beyond the retained history windows", () => {
  const author = createChannelHistoryChanges("private");
  const peer = createChannelHistoryChanges("private");
  const discard = vi.fn();
  const stop = peer.subscribeToDepartures(discard);
  const deletion = { kind: "deleted" as const, postId: "root", rootId: null };
  author.sourceChanged("away", {
    ...deletion,
    postId: "reply",
    rootId: "root",
  });
  expect(discard).not.toHaveBeenCalled();
  author.sourceChanged("away", deletion);
  expect(discard.mock.calls).toEqual([["away", "root"]]);
  expect(peer.hasLeft("away")).toBe(false);
  stop();
  author.sourceChanged("away", deletion);
  expect(discard).toHaveBeenCalledOnce();
  author.close();
  peer.close();
});

test("a signed sidebar restores a departed source once, without waiting for another destination", async () => {
  const history = createChannelHistoryChanges();
  const notice = vi.fn(),
    other = vi.fn();
  history.subscribe("room", vi.fn(), undefined, notice);
  history.subscribe("other", vi.fn(), undefined, other);
  const channels = [{ id: "room" }, { id: "other" }];
  history.sourceChanged("room", { kind: "left" });
  await history.sidebar("team", channels, true);
  expect(history.hasLeft("room")).toBe(true);
  expect(notice).toHaveBeenCalledOnce();
  await history.sidebar("team", channels);
  await history.sidebar("team", channels);
  expect(history.hasLeft("room")).toBe(false);
  expect(notice.mock.calls).toEqual([[{ kind: "left" }], [{ kind: "joined" }]]);
  expect(other).not.toHaveBeenCalled();
  history.close();
});
