import { expect, test } from "vitest";
import type { ChannelPostChange } from "../mattermost/account-channel-events.ts";
import { createLiveUnread, createUnreadDelivery } from "./live-unread.ts";

const post = (id: string, createAt = 20, userId = "peer") => ({
  id,
  createAt,
  userId,
  rootId: null,
});
const event = (
  postId: string,
  kind: ChannelPostChange["kind"] = "created",
): ChannelPostChange => ({
  ...(kind === "created"
    ? {
        kind,
        audience: { mentioned: false, following: false },
        notification: { image: false, otherFile: false },
      }
    : { kind }),
  postId,
  channelId: "room",
  rootId: null,
});

test("overlapping signed pages order ties without moving unrelated posts", () => {
  const delivery = createUnreadDelivery();
  const save = (id: string, time = 20) => ({
    ...post(id, time),
    kind: "save" as const,
  });
  delivery.add(
    [save("b"), save("middle"), save("a"), save("outside")],
    ["b", "middle", "a", "missing"],
  );
  delivery.add([save("a"), save("b"), save("early", 10)], ["a", "b", "early"]);
  expect(delivery.posts(false).map((row) => row.id)).toEqual([
    "early",
    "b",
    "middle",
    "a",
  ]);
});

test("hidden replies still confirm a delivery until removed, even without an order", () => {
  const delivery = createUnreadDelivery();
  const reply = { ...post("reply"), rootId: "root", kind: "save" as const };
  delivery.add([reply]);
  expect(delivery.hasPosts()).toBe(false);
  delivery.add([reply], ["reply"]);
  expect(delivery.posts(true)).toEqual([]);
  expect(delivery.hasPosts()).toBe(true);
  expect(delivery.posts(false)).toEqual([reply]);
  delivery.add([{ kind: "remove", id: "reply" }]);
  expect(delivery.hasPosts()).toBe(false);
});

test("only new, committed foreign posts join the boundary of the visible visit", () => {
  const unread = createLiveUnread();
  const old = post("old", 10);
  const own = post("mine", 20, "me");
  const a = post("a", 20);
  const b = post("b", 21);
  unread.record(
    [
      event("old"),
      event("mine"),
      event("older"),
      event("a"),
      event("missing"),
      event("edited", "edited"),
    ],
    [a, old, own, post("edited"), post("older", 3), b],
    [old],
    "me",
    "away",
    true,
  );
  expect(unread.getSnapshot()).toEqual({
    boundary: new Map([["a", { createAt: 20, rootId: null }]]),
    fresh: new Map([["a", { createAt: 20, rootId: null }]]),
  });
  unread.record(
    [event("b"), event("a", "deleted"), event("a")],
    [a, b],
    [],
    "me",
    "away",
    true,
  );
  expect(unread.getSnapshot()).toEqual({
    boundary: new Map([["b", { createAt: 21, rootId: null }]]),
    fresh: new Map([["b", { createAt: 21, rootId: null }]]),
  });
  unread.dismissJump();
  unread.record([event("b")], [b], [], "me", "away", true);
  expect(unread.getSnapshot()).toEqual({
    boundary: new Map([["b", { createAt: 21, rootId: null }]]),
    fresh: new Map(),
  });
});

test("overflow recovery restores a committed peer arrival between own posts without individual addresses", () => {
  const unread = createLiveUnread();
  const old = post("old", 10);
  const batch = [
    old,
    post("mine", 20, "me"),
    post("peer", 21),
    post("another-own", 22, "me"),
  ];
  unread.record({ kind: "signed-page" }, batch, [old], "me", "away", true);
  expect(unread.getSnapshot().fresh.size).toBe(0);
  unread.record({ kind: "recovered-page" }, batch, [old], "me", "away", true);
  expect([...unread.getSnapshot().fresh.keys()]).toEqual(["peer"]);
});

test("jump keeps the divider until the reader reaches the end and a new episode begins", () => {
  const unread = createLiveUnread();
  const add = (id: string, readingAway = true) => {
    unread.record(
      [event(id)],
      [post(id)],
      [],
      "me",
      readingAway ? "away" : "following",
      true,
    );
  };
  add("a");
  unread.dismissJump();
  add("b");
  expect(unread.getSnapshot()).toEqual({
    boundary: new Map([
      ["a", { createAt: 20, rootId: null }],
      ["b", { createAt: 20, rootId: null }],
    ]),
    fresh: new Map([["b", { createAt: 20, rootId: null }]]),
  });
  unread.observeView([post("a"), post("b")], true, true);
  add("c", false);
  unread.observeView([post("a"), post("b"), post("c")], true, true);
  add("c");
  expect(unread.getSnapshot()).toEqual({
    boundary: new Map([
      ["a", { createAt: 20, rootId: null }],
      ["b", { createAt: 20, rootId: null }],
    ]),
    fresh: new Map(),
  });
  add("d");
  expect(unread.getSnapshot()).toEqual({
    boundary: new Map([["d", { createAt: 20, rootId: null }]]),
    fresh: new Map([["d", { createAt: 20, rootId: null }]]),
  });
  expect(createLiveUnread().getSnapshot()).toEqual({
    boundary: new Map(),
    fresh: new Map(),
  });
});

test("scope limits remove unseen destinations", () => {
  const unread = createLiveUnread();
  const a = { ...post("a"), rootId: "thread" };
  const b = post("b", 22);
  unread.record([event("a"), event("b")], [a, b], [], "me", "away", true);
  unread.restrict({ kind: "unavailable", postId: "thread" });
  expect([...unread.getSnapshot().fresh.keys()]).toEqual(["b"]);
  unread.restrict({ kind: "cutoff", time: 22 });
  expect(unread.getSnapshot().fresh.size).toBe(0);
});

test("an unmounted destination keeps the signed page order for equal timestamps", () => {
  const unread = createLiveUnread();
  unread.record(
    [event("a"), event("b")],
    [post("b"), post("a")],
    [],
    "me",
    "away",
    true,
  );
  expect([...unread.getSnapshot().fresh.keys()]).toEqual(["b", "a"]);
});

test.each([true, false])(
  "a deleted root retires its unread replies with another destination remaining: %s",
  (survivor) => {
    const unread = createLiveUnread();
    const reply = { ...post("reply"), rootId: "root" };
    const other = post("neighbor", 21);
    unread.record(
      [event("reply"), ...(survivor ? [event("neighbor")] : [])],
      [reply, other],
      [],
      "me",
      "away",
      true,
    );
    unread.record([event("root", "deleted")], [], [], "me", "away", true);
    const expected = survivor ? ["neighbor"] : [];
    const { boundary, fresh } = unread.getSnapshot();
    expect([...boundary.keys()]).toEqual(expected);
    expect([...fresh.keys()]).toEqual(expected);
  },
);

test("a reply and its root are ineligible when their packet deletes the root", () => {
  const unread = createLiveUnread();
  const reply = { ...post("reply"), rootId: "root" };
  unread.record(
    [
      event("root"),
      event("reply"),
      event("neighbor"),
      event("root", "deleted"),
    ],
    [post("root", 19), reply, post("neighbor", 21)],
    [],
    "me",
    "away",
    true,
  );
  expect([...unread.getSnapshot().fresh.keys()]).toEqual(["neighbor"]);
});

test("distinct signed deliveries remain unread when the first committed latest page already contains the whole burst", () => {
  const unread = createLiveUnread();
  const previous = [post("old", 10)];
  const first = post("first", 20);
  const second = post("second", 21);
  const third = post("third", 22);
  const burst = [first, second, third];
  unread.record([event("first")], burst, previous, "me", "away", true);
  unread.record(
    [event("second"), event("third")],
    burst,
    burst,
    "me",
    "away",
    true,
  );
  unread.record(
    [event("first", "deleted")],
    [],
    [second, third],
    "me",
    "away",
    true,
  );
  expect([...unread.getSnapshot().fresh.keys()]).toEqual(["second", "third"]);
});

test.each(["following", "inactive"] as const)(
  "only a followed signed tail counts as read when the reader is %s",
  (position) => {
    const unread = createLiveUnread();
    const old = post("old", 10);
    const peer = post("peer", 20);
    unread.record(
      { kind: "signed-page" },
      [old, peer],
      [old],
      "me",
      position,
      true,
    );
    if (position === "following") unread.observeView([old, peer], true, true);
    unread.record([event(peer.id)], [peer], [old], "me", "away", false);
    expect([...unread.getSnapshot().fresh.keys()]).toEqual(
      position === "following" ? [] : [peer.id],
    );
  },
);

test("reaching the end retires rows still waiting for their signed address", () => {
  const unread = createLiveUnread();
  const first = post("first", 20);
  const later = post("later", 21);
  const tail = [first, later];
  unread.record([event("first")], tail, [], "me", "away", true);
  unread.observeView(tail, true, true);
  unread.record([event("later")], tail, tail, "me", "away", true);
  expect([...unread.getSnapshot().boundary.keys()]).toEqual(["first"]);
  expect(unread.getSnapshot().fresh.size).toBe(0);
});

test("an address cannot restore a read candidate after an older page drops its row", () => {
  const unread = createLiveUnread();
  const old = post("old", 10);
  const own = post("own", 20, "me");
  const candidate = post("peer", 20);
  const tail = [old, own, candidate];
  unread.record([event(own.id)], tail, [old], "me", "away", true);
  expect(unread.getSnapshot().fresh.size).toBe(0);
  unread.observeView(tail, true, true);
  unread.record(
    [event(candidate.id)],
    tail,
    [old, post("earlier", 5)],
    "me",
    "away",
    false,
  );
  expect(unread.getSnapshot().fresh.size).toBe(0);
  expect(unread.getSnapshot().boundary.size).toBe(0);
});

test("a latest page cannot make older cached rows eligible without a new address in that part of the page", () => {
  const unread = createLiveUnread();
  const cached = post("cached", 20);
  const first = post("first", 30);
  const later = post("later", 40);
  const latest = [cached, first, later];
  unread.record([event("first")], latest, [], "me", "away", false);
  unread.record(
    [event("cached"), event("later")],
    latest,
    latest,
    "me",
    "away",
    true,
  );
  expect([...unread.getSnapshot().fresh.keys()]).toEqual(["first", "later"]);
});

test("a signed address still counts after the confirmed post leaves the latest page", () => {
  const unread = createLiveUnread();
  const first = post("first", 100);
  const pending = post("pending", 101);
  const previous = [first, pending];
  const latest = Array.from({ length: 60 }, (_, i) => post(`new${i}`, 200 + i));
  unread.record([event(first.id)], previous, [], "me", "away", true);
  unread.record(
    [event(pending.id), ...latest.map(({ id }) => event(id))],
    latest,
    previous,
    "me",
    "away",
    true,
  );
  unread.record([event(first.id, "deleted")], [], latest, "me", "away", true);
  expect([...unread.getSnapshot().fresh.keys()]).toEqual([
    pending.id,
    ...latest.map(({ id }) => id),
  ]);
});

test("equal timestamps keep the confirmed order after one address is delayed across several pages", () => {
  const unread = createLiveUnread();
  const first = post("first", 100);
  const older = post("older", 101);
  const later = post("later", 101);
  const another = post("another", 102);
  const firstPage = [first, older, later];
  unread.record([event(first.id)], firstPage, [], "me", "away", true);
  unread.record([event(later.id)], [later], firstPage, "me", "away", true);
  unread.record(
    [event(another.id), event(older.id)],
    [another],
    [later],
    "me",
    "away",
    true,
  );
  unread.record(
    [event(first.id, "deleted")],
    [],
    [another],
    "me",
    "away",
    true,
  );
  expect([...unread.getSnapshot().fresh.keys()]).toEqual([
    older.id,
    later.id,
    another.id,
  ]);
});

test.each(["deleted", "cutoff", "unavailable", "read", "wrongRoot"] as const)(
  "an evicted pending reply stays excluded after %s",
  (reason) => {
    const unread = createLiveUnread();
    const first = post("first", 100);
    const pending = { ...post("pending", 101), rootId: "root" };
    const next = post("next", 102);
    const previous = [first, pending];
    unread.record([event(first.id)], previous, [], "me", "away", true);
    if (reason === "cutoff") unread.restrict({ kind: "cutoff", time: 101 });
    if (reason === "unavailable")
      unread.restrict({ kind: "unavailable", postId: pending.rootId });
    if (reason === "read") unread.observeView(previous, true, true);
    unread.record(
      [
        {
          ...event(pending.id),
          rootId: reason === "wrongRoot" ? "otherRoot" : pending.rootId,
        },
        ...(reason === "deleted" ? [event(pending.rootId, "deleted")] : []),
        event(next.id),
      ],
      [next],
      previous,
      "me",
      "away",
      true,
    );
    expect(unread.getSnapshot().fresh.has(pending.id)).toBe(false);
    expect(unread.getSnapshot().fresh.has(next.id)).toBe(true);
  },
);

test.each([null, "thread"])(
  "a signed address starts the first unread episode after an earlier latest response painted its row (root %s)",
  (rootId) => {
    const unread = createLiveUnread();
    const old = post("old", 12);
    const own = { ...post("own", 12, "me"), rootId };
    const first = { ...post("first", 12), rootId };
    const later = { ...post("later", 12), rootId };
    const cached = { ...post("cached", 5), rootId };
    const latest = [cached, old, own, first, later];
    const address = (id: string) => ({ ...event(id), rootId });
    unread.record([address(own.id)], latest, [old, own], "me", "away", true);
    expect(unread.getSnapshot().fresh.size).toBe(0);
    unread.record(
      [address(cached.id), address(own.id), address(old.id)],
      latest,
      latest,
      "me",
      "away",
      true,
    );
    expect(unread.getSnapshot().fresh.size).toBe(0);
    unread.record([address(first.id)], latest, latest, "me", "away", true);
    expect([...unread.getSnapshot().fresh.keys()]).toEqual([first.id]);
    unread.record(
      [address(later.id), address(first.id)],
      latest,
      latest,
      "me",
      "away",
      true,
    );
    expect([...unread.getSnapshot().fresh.keys()]).toEqual([
      first.id,
      later.id,
    ]);
    unread.observeView(latest, true, true);
    unread.record(
      [address(first.id), address(later.id)],
      latest,
      latest,
      "me",
      "away",
      true,
    );
    expect(unread.getSnapshot().fresh.size).toBe(0);

    const openedToEnd = createLiveUnread();
    openedToEnd.record(
      [address(own.id)],
      latest,
      [old, own],
      "me",
      "away",
      true,
    );
    openedToEnd.observeView(latest, true, true);
    openedToEnd.record(
      [address(first.id), address(later.id)],
      latest,
      latest,
      "me",
      "away",
      true,
    );
    expect(openedToEnd.getSnapshot().fresh.size).toBe(0);
  },
);

test("the first late address still works after 201 candidates across multiple latest pages", () => {
  const unread = createLiveUnread();
  const old = post("old", 1);
  const confirmed = post("confirmed", 2);
  const own = post("own", 2, "me");
  unread.record([event(confirmed.id)], [confirmed], [old], "me", "away", true);
  const candidates = Array.from({ length: 201 }, (_, index) =>
    post(`later${index}`, index + 10),
  );
  let before = [confirmed, own];
  for (let offset = 0; offset < candidates.length; offset += 60) {
    const received = candidates.slice(offset, offset + 60);
    unread.record([event(own.id)], received, before, "me", "away", true);
    before = received;
  }
  unread.record(
    [event("later0"), event("later200")],
    before,
    before,
    "me",
    "away",
    true,
  );
  expect([...unread.getSnapshot().fresh.keys()]).toEqual([
    confirmed.id,
    "later0",
    "later200",
  ]);
});

test("losing history access clears both the episode and still-unconfirmed candidates", () => {
  const unread = createLiveUnread();
  const previous = post("old", 2);
  const first = post("first", 5);
  const pending = post("pending", 6);
  unread.record(
    [event(first.id)],
    [first, pending],
    [previous],
    "me",
    "away",
    true,
  );
  unread.denyAccess();
  unread.record(
    [event(pending.id)],
    [first, pending],
    [first, pending],
    "me",
    "away",
    true,
  );
  expect(unread.getSnapshot().boundary.size).toBe(0);
  expect(unread.getSnapshot().fresh.size).toBe(0);
});

test.each([
  {
    name: "old end before commit, then reading above",
    readBefore: true,
    position: "away",
    pending: ["peer", "survivor"],
  },
  {
    name: "old end and following the committed tail",
    readBefore: true,
    readAfter: true,
    position: "following",
    pending: [],
  },
  {
    name: "new end after commit, then earlier page",
    readAfter: true,
    position: "away",
    pending: [],
  },
  {
    name: "signed next tail is followed after reserving the first",
    followNext: true,
    position: "away",
    pending: [],
  },
  {
    name: "invisible pane at commit, then reading an older page",
    position: "inactive",
    pending: ["peer"],
  },
  {
    name: "omission in covered range, unrelated candidate remains",
    position: "away",
    drop: "peer",
    pending: ["survivor"],
  },
  {
    name: "reconciliation omits a root, its candidate reply is retired",
    position: "away",
    drop: "root",
    pending: ["survivor"],
  },
  {
    name: "deletion in posted packet wins over the same signed address",
    position: "away",
    deleteInPacket: true,
    pending: ["survivor"],
  },
] as const)(
  "keeps precisely the expected unread candidates for $name",
  (scenario) => {
    const unread = createLiveUnread();
    const previous = [post("old", 10)];
    const peer = { ...post("peer", 20), rootId: "root" };
    const survivor = post("survivor", 20);
    const initial = [...previous, peer, survivor];
    if ("readBefore" in scenario) unread.observeView(previous, true, true);
    unread.record(
      { kind: "signed-page" },
      initial,
      previous,
      "me",
      scenario.position,
      true,
    );
    expect(unread.getSnapshot().fresh.size).toBe(0);
    if ("readAfter" in scenario) unread.observeView(initial, true, true);
    if ("followNext" in scenario) unread.observeView(initial, true, true);
    if (scenario.drop)
      unread.record(
        { kind: "signed-page", removed: [scenario.drop] },
        [survivor],
        initial,
        "me",
        "away",
        false,
      );
    const match = [
      { ...event(peer.id), rootId: peer.rootId },
      event(survivor.id),
      ...("deleteInPacket" in scenario ? [event(peer.id, "deleted")] : []),
    ];
    const delivered =
      scenario.drop || "deleteInPacket" in scenario ? [survivor] : [peer];
    unread.record(match, delivered, previous, "me", "away", false);
    expect([...unread.getSnapshot().fresh.keys()]).toEqual(scenario.pending);
  },
);

test("an older signed address cannot reappear after newer tails while a same-time candidate stays unread", () => {
  const unread = createLiveUnread();
  const old = post("old", 10);
  const seen = post("already shown", 100);
  const pending = post("still awaiting its first notice", 100);
  const own = post("own", 101, "me");
  const latest = post("latest", 200);
  unread.observeView([seen, old], true, false);
  unread.record(
    { kind: "signed-page" },
    [old, seen, pending, own],
    [old],
    "me",
    "away",
    true,
  );
  unread.record({ kind: "signed-page" }, [latest], [old], "me", "away", true);
  unread.record(
    [event(old.id), event(seen.id), event(pending.id)],
    [],
    [old],
    "me",
    "away",
    false,
  );
  expect([...unread.getSnapshot().fresh.keys()]).toEqual([pending.id]);
  unread.observeView([latest], true, true);
  // Even an exact matching row returned later cannot make the read post new.
  unread.record(
    [event(seen.id), event(pending.id)],
    [seen, pending],
    [],
    "me",
    "away",
    true,
  );
  expect(unread.getSnapshot().fresh.size).toBe(0);
  const nextVisit = createLiveUnread();
  nextVisit.observeView([latest], true, false);
  nextVisit.record([event(pending.id)], [pending], [], "me", "away", true);
  expect(nextVisit.getSnapshot().fresh.size).toBe(0);
});

test("the old mounted end settles only rows it covers during successive signed deliveries", () => {
  const unread = createLiveUnread();
  const shown = post("shown", 20);
  const equalTime = post("same time", 20);
  const later = post("later", 21);
  unread.observeView([shown], true, true);
  unread.record(
    { kind: "signed-page" },
    [shown, equalTime],
    [shown],
    "me",
    "following",
    true,
  );
  unread.record(
    [event(equalTime.id)],
    [shown, equalTime],
    [shown],
    "me",
    "following",
    true,
  );
  unread.record(
    { kind: "signed-page" },
    [shown, equalTime, later],
    [shown, equalTime],
    "me",
    "following",
    true,
  );
  unread.record(
    [event(later.id)],
    [shown, equalTime, later],
    [shown, equalTime],
    "me",
    "following",
    true,
  );
  unread.observeView([shown], true, true);
  expect(unread.getSnapshot().fresh.size).toBe(0);
  unread.observeView([shown], true, false);
  expect([...unread.getSnapshot().fresh.keys()]).toEqual([
    equalTime.id,
    later.id,
  ]);
  unread.observeView([shown, equalTime, later], true, true);
  expect(unread.getSnapshot().fresh.size).toBe(0);
});

test("a visit chooses the latest accessible mounted delivery and retires only confirmed arrivals", () => {
  const unread = createLiveUnread("thread");
  const [a, b, c] = ["a", "b", "c"].map((id) => ({
    ...post(id),
    rootId: "thread",
  }));
  const verified = () => true;
  const address = (id: string) => ({ ...event(id), rootId: "thread" });
  unread.record([address(a.id), address(b.id)], [a, b], [], "me", "away", true);
  expect(unread.getLatestReply([a, b], "me", verified)?.id).toBe(b.id);
  unread.restrict({ kind: "body", postId: b.id });
  expect(unread.getLatestReply([a, b], "me", verified)?.id).toBe(a.id);
  unread.record([address(c.id)], [], [], "me", "away", false);
  unread.record({ kind: "signed-page" }, [c], [], "me", "away", true);
  expect(unread.getLatestReply([a], "me", verified)?.id).toBe(a.id);
  const covered = new Set([a.id]);
  const isCovered = (id: string) => covered.has(id);
  unread.retireCovered(isCovered);
  expect(unread.getLatestReply([a, b, c], "me", verified)?.id).toBe(c.id);
  covered.add(c.id);
  unread.retireCovered(isCovered);
  unread.record(
    [address(a.id), address(b.id), address(c.id)],
    [a, b, c],
    [],
    "me",
    "away",
    true,
  );
  expect(
    unread.getLatestReply([a, b, c], "me", verified, isCovered),
  ).toBeUndefined();
});
