import { expect, test } from "vitest";
import {
  accountProfilesFor,
  beginOwnProfileEdit,
} from "../mattermost/account-profile-observations.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { createWarmAuthorProfiles } from "./warm-author-profiles.ts";

const profile = (number: number) =>
  channelProfile({
    id: String(number).padStart(26, "0"),
    username: `author${number}`,
  });
const a = profile(1);
const b = profile(2);

test("keeps only 384 dormant IDs alongside the currently requested authors", () => {
  const store = createWarmAuthorProfiles();
  const owner = {};
  store.pin(owner, [a.id]);
  const receipt = {};
  const verified = store.begin([a.id]);
  verified.publish([a.id], () => a, "server", receipt);
  verified.stop();
  const observed = Array.from({ length: 430 }, (_, i) => profile(i + 1));
  for (const row of observed) {
    const read = store.begin([row.id]);
    read.publish([row.id], () => row, "saved");
    read.stop();
  }
  const select = store.select(observed.map(({ id }) => id));
  expect(select().size).toBe(385);
  expect(select().has(a.id)).toBe(true);
  expect(select().has(b.id)).toBe(false);
  expect(store.verified(a.id, receipt)).toBe(true);
  store.pin(owner, []);
  expect(select().size).toBe(384);
  expect(select().has(a.id)).toBe(false);
  expect(store.verified(a.id, receipt)).toBe(false);
});

test("only a newer confirmed username match restores a refused mention", () => {
  const store = createWarmAuthorProfiles();
  const select = store.selectMentionOwners(new Set([a.username]));
  const older = store.begin(null);
  const refusal = store.begin(null);
  store.rememberMention(a.username, older.order, a, true);
  store.rememberMention(a.username, refusal.order);
  store.rememberMention(a.username, older.order, a, true);
  const newer = store.begin(null);
  store.rememberMention(a.username, newer.order, a);
  expect(select().get(a.username)?.profile).toBeNull();
  store.rememberMention(a.username, newer.order, a, true);
  expect(select().get(a.username)?.profile).toBe(a);
  for (const read of [older, refusal, newer]) read.stop();
});

test("bounds dormant mention owners while retaining names in mounted panes", () => {
  const store = createWarmAuthorProfiles();
  const owner = {};
  store.pinMentionNames(owner, new Set([a.username]));
  const names = new Set<string>();
  for (let i = 1; i <= 386; i++) {
    const row = profile(i);
    names.add(row.username);
    store.rememberMention(row.username, i, row, true);
  }
  expect(store.selectMentionOwners(names)().size).toBe(385);
  expect(store.selectMentionOwners(names)().has(a.username)).toBe(true);
  store.pinMentionNames(owner, new Set());
  expect(store.selectMentionOwners(names)().size).toBe(384);
  expect(store.selectMentionOwners(names)().has(a.username)).toBe(false);
});

test("keeps live card fields through bulk projections until an exact change or refusal", () => {
  const store = createWarmAuthorProfiles();
  const select = store.select([a.id]);
  const details = {
    email: "author@example.org",
    systemAdmin: true,
    showLastActive: true,
  };
  const full = {
    ...a,
    updateAt: 1,
    nameObservation: "1",
  };
  const first = store.begin([a.id]);
  first.publish([a.id], () => full, "exact");
  first.publishCard(a.id, details, 1n);
  first.stop();
  const batch = store.begin([a.id]);
  batch.publish(
    [a.id],
    () => ({ ...a, updateAt: 2, nameObservation: "5" }),
    "server",
  );
  batch.stop();
  expect(select().get(a.id)?.cardDetails).toEqual(details);
  const restricted = { systemAdmin: false, showLastActive: false };
  const exact = store.begin([a.id]);
  exact.publishCard(a.id, restricted, 3n);
  const stale = store.begin([a.id]);
  stale.publishCard(a.id, details, 2n);
  stale.stop();
  exact.stop();
  expect(select().get(a.id)?.cardDetails).toEqual(restricted);
  const denied = store.begin([a.id]);
  denied.publish([a.id], () => undefined, "exact");
  denied.stop();
  expect(select().get(a.id)).toBeNull();
});

test("a refusal between the card and the winning bulk body withdraws only the older fields", () => {
  const store = createWarmAuthorProfiles();
  const read = store.begin([a.id]);
  const body = { ...a, updateAt: 1, nameObservation: "3" };
  read.publish([a.id], () => body, "server");
  const details = {
    email: "a@example.org",
    systemAdmin: true,
    showLastActive: true,
  };
  read.publishCard(a.id, details, 1n);
  const old = store.begin([a.id]);
  const receipt = store.begin([a.id]);
  receipt.observeVisibility({
    [a.id]: { grantedThrough: "3", deniedThrough: "2" },
  });
  receipt.publish([a.id], () => body, "exact");
  old.publishCard(a.id, details, 1n);
  expect(store.confirmed(a.id)?.cardDetails).toBeUndefined();
  expect(store.confirmed(a.id)?.username).toBe(a.username);
  expect(store.deniedThrough(a.id)).toBe(2n);
  for (const observation of [read, old, receipt]) observation.stop();
});

test.each([true, false])(
  "a displaced username rejects a late saved snapshot (previously bound: %s)",
  (previouslyBound) => {
    const store = createWarmAuthorProfiles();
    const first = { ...a, updateAt: 1, nameObservation: "1" };
    const winner = {
      ...b,
      username: a.username,
      updateAt: 2,
      nameObservation: "3",
    };
    const names = store.selectMentionOwners(new Set([a.username]));
    const older = store.begin(null);
    older.publish([a.id], () => first, "server");
    store.pinMentionNames({}, new Set([a.username]));
    if (previouslyBound)
      store.rememberMention(a.username, older.order, first, true);
    const newer = store.begin([b.id]);
    newer.publish([b.id], () => winner, "exact");
    store.rememberMention(a.username, older.order, first);
    expect(names().get(a.username)?.profile).toBeNull();
    store.rememberMention(a.username, newer.order, winner, true);
    expect(names().get(a.username)?.profile?.id).toBe(b.id);
    older.stop();
    newer.stop();
  },
);

test("a crossed former owner's grant cannot displace the retained ID after a refusal", () => {
  const store = createWarmAuthorProfiles();
  const names = store.selectMentionOwners(new Set([a.username]));
  const grant = (profile: typeof a, order: number) => {
    const row = {
      ...profile,
      username: a.username,
      updateAt: order,
      nameObservation: String(order),
    };
    const read = store.begin([row.id]);
    read.publish([row.id], () => row, "exact");
    read.stop();
    return row;
  };
  store.rememberMention(a.username, 1, grant(a, 1), true);
  grant(a, 3);
  const denial = store.begin([a.id]);
  denial.observeVisibility({
    [a.id]: { deniedThrough: "4", grantedThrough: "3" },
  });
  denial.publish([a.id], () => undefined, "exact");
  denial.stop();
  expect(names().get(a.username)?.profile).toBeNull();
  grant(b, 2);
  grant(a, 5);
  expect(names().get(a.username)?.profile?.id).toBe(a.id);
});
test("a committed replacement claim withdraws the alias even after its owner was refused", () => {
  const store = createWarmAuthorProfiles();
  const names = store.selectMentionOwners(new Set([a.username]));
  const first = { ...a, updateAt: 1, nameObservation: "1" };
  const newer = {
    ...b,
    username: a.username,
    updateAt: 2,
    nameObservation: "2",
  };
  const read = store.begin([a.id]);
  read.publish([a.id], () => first, "exact");
  store.rememberMention(a.username, read.order, first, true);
  const held = store.begin([b.id]);
  const denied = store.begin([b.id]);
  denied.observeVisibility({
    [b.id]: { deniedThrough: "3", grantedThrough: "2" },
  });
  denied.publish([b.id], () => undefined, "exact");
  denied.stop();
  held.observeMentionClaims({ [a.username]: b.id }, 2n);
  held.publish([b.id], () => newer, "exact");
  expect(names().get(a.username)?.profile).toBeNull();
  expect(store.confirmed(a.id)?.id).toBe(a.id);
  expect(store.confirmed(b.id)).toBeNull();
  held.stop();
  read.stop();
});
test("a delayed committed reclaim restores the ID retained through an exact refusal", () => {
  const store = createWarmAuthorProfiles();
  const names = store.selectMentionOwners(new Set([a.username]));
  const publish = (user: typeof a, ord: number) => {
    const row = {
      ...user,
      username: a.username,
      updateAt: ord,
      nameObservation: String(ord),
    };
    const request = store.begin([row.id]);
    request.observeMentionClaims({ [a.username]: row.id }, BigInt(ord));
    request.publish([row.id], () => row, "exact");
    request.stop();
    return row;
  };
  store.rememberMention(a.username, 1, publish(a, 1), true);
  const denied = store.begin([a.id]);
  denied.observeVisibility({
    [a.id]: { deniedThrough: "4", grantedThrough: "3" },
  });
  denied.publish([a.id], () => undefined, "exact");
  denied.stop();
  publish(b, 2);
  publish(a, 3);
  expect(names().get(a.username)?.profile).toBeNull();
  publish(a, 5);
  expect(names().get(a.username)?.profile?.id).toBe(a.id);
});
test("a committed body without the username claim restores only ID visibility", () => {
  const store = createWarmAuthorProfiles();
  const names = store.selectMentionOwners(new Set([a.username]));
  const first = { ...a, updateAt: 1, nameObservation: "1" };
  const displaced = { ...a, updateAt: 3, nameObservation: "3" };
  const winner = {
    ...b,
    username: a.username,
    updateAt: 4,
    nameObservation: "4",
  };
  const initial = store.begin([a.id]);
  initial.observeMentionClaims({ [a.username]: a.id }, 1n);
  initial.publish([a.id], () => first, "exact");
  store.rememberMention(a.username, initial.order, first, true);
  initial.stop();
  const denied = store.begin([a.id]);
  denied.observeVisibility({
    [a.id]: { deniedThrough: "2", grantedThrough: "1" },
  });
  denied.publish([a.id], () => undefined, "exact");
  denied.stop();
  const held = store.begin([b.id]);
  const byId = store.begin([a.id]);
  byId.observeMentionClaims({}, 3n);
  byId.observeVisibility({
    [a.id]: { deniedThrough: "2", grantedThrough: "3" },
  });
  byId.publish([a.id], () => displaced, "exact");
  byId.stop();
  expect(store.observed(a.id)?.id).toBe(a.id);
  expect(names().get(a.username)?.profile).toBeNull();
  const saved = store.begin([a.id]);
  saved.publish([a.id], () => displaced, "saved");
  saved.stop();
  expect(names().get(a.username)?.profile).toBeNull();
  held.observeMentionClaims({ [a.username]: b.id }, 4n);
  held.publish([b.id], () => winner, "exact");
  held.stop();
  expect(names().get(a.username)?.profile?.id).toBe(b.id);
});

test("a held saved body cannot fill a refused username after SQLite confirms it has no owner", () => {
  const store = createWarmAuthorProfiles();
  const names = new Set([a.username]);
  store.pinMentionNames({}, names);
  const target = store.selectMentionOwners(names);
  const first = { ...a, updateAt: 1, nameObservation: "1" };
  const initial = store.begin([a.id]);
  initial.observeMentionClaims({ [a.username]: a.id }, 2n);
  initial.publish([a.id], () => first, "exact");
  initial.stop();
  const denial = store.begin([a.id]);
  denial.observeVisibility({
    [a.id]: { grantedThrough: "1", deniedThrough: "3" },
  });
  denial.observeMentionClaims({ [a.username]: null }, 4n, [], a.id);
  denial.publish([a.id], () => undefined, "exact");
  denial.stop();
  const delayed = store.begin(null);
  store.observeSavedNames([a.username], {}, [], 8n);
  store.observeSavedNames([a.username], { [a.username]: a.id }, [], 6n);
  delayed.observeVisibility({
    [a.id]: { grantedThrough: "5", deniedThrough: "3" },
  });
  delayed.publish(
    [a.id],
    () => ({ ...a, updateAt: 5, nameObservation: "5" }),
    "saved",
  );
  delayed.stop();
  expect(target().get(a.username)?.profile).toBeNull();
  store.observeSavedNames([a.username], { [a.username]: a.id }, [], 10n);
  expect(target().get(a.username)?.profile?.id).toBe(a.id);
});

test("a body-only receipt withdraws the warm alias even after the same body was echoed", () => {
  const store = createWarmAuthorProfiles();
  const names = store.selectMentionOwners(new Set([a.username]));
  const first = { ...a, updateAt: 1, nameObservation: "1" };
  const displaced = { ...a, updateAt: 3, nameObservation: "3" };
  const winner = {
    ...b,
    username: a.username,
    updateAt: 4,
    nameObservation: "4",
  };
  const initial = store.begin([a.id]);
  initial.observeMentionClaims({ [a.username]: a.id }, 1n);
  initial.publish([a.id], () => first, "exact");
  store.rememberMention(a.username, initial.order, first, true, "5");
  initial.stop();
  const echo = store.begin([a.id]);
  const bodyOnly = store.begin([a.id]);
  const winning = store.begin([b.id]);
  for (const [read, revision] of [
    [echo, 8n],
    [bodyOnly, 7n],
  ] as const) {
    read.observeMentionClaims({ [a.username]: b.id }, revision);
    read.publish([b.id], () => winner, "saved");
    read.observeVisibility({
      [a.id]: { deniedThrough: "0", grantedThrough: "3" },
    });
    read.publish([a.id], () => displaced, "exact");
    read.stop();
  }
  expect(store.observed(a.id)?.nameObservation).toBe("3");
  expect(names().get(a.username)?.profile?.id).toBe(b.id);
  winning.observeMentionClaims({ [a.username]: b.id }, 6n);
  winning.publish([b.id], () => winner, "exact");
  winning.stop();
  expect(names().get(a.username)?.profile?.id).toBe(b.id);
});

test("the winning username receipt joins the identical body already returned by an older write", () => {
  const store = createWarmAuthorProfiles();
  const names = store.selectMentionOwners(new Set([a.username]));
  const first = { ...a, updateAt: 1, nameObservation: "1" };
  const winner = { ...a, updateAt: 4, nameObservation: "4" };
  const initial = store.begin([a.id]);
  initial.observeMentionClaims({ [a.username]: a.id }, 1n);
  initial.publish([a.id], () => first, "exact");
  store.rememberMention(a.username, initial.order, first, true);
  initial.stop();
  const echo = store.begin([a.id]);
  const refusal = store.begin([a.id]);
  refusal.observeVisibility({
    [a.id]: { deniedThrough: "3", grantedThrough: "1" },
  });
  refusal.publish([a.id], () => undefined, "exact");
  refusal.stop();
  const claim = store.begin([a.id]);
  const visible = { [a.id]: { deniedThrough: "3", grantedThrough: "4" } };
  echo.observeMentionClaims({}, 2n);
  echo.observeVisibility(visible);
  echo.publish([a.id], () => winner, "exact");
  echo.stop();
  expect(store.observed(a.id)?.nameObservation).toBe("4");
  expect(names().get(a.username)?.profile).toBeNull();
  claim.observeMentionClaims({ [a.username]: a.id }, 4n);
  claim.observeVisibility(visible);
  claim.publish([a.id], () => winner, "exact");
  claim.stop();
  expect(names().get(a.username)?.profile).toBe(store.observed(a.id));
});
test("blocks late overlapping observations even after the refusal entry is evicted", () => {
  const store = createWarmAuthorProfiles();
  const older = store.begin([a.id, b.id]);
  const denied = store.begin([a.id]);
  denied.publish([a.id], () => undefined, "server");
  denied.stop();
  const fromStorage = store.begin([a.id]);
  fromStorage.publish([a.id], () => a, "saved");
  fromStorage.stop();
  expect(store.select([a.id])().get(a.id)).toBeNull();
  const other = Array.from({ length: 384 }, (_, i) => profile(i + 3));
  const indexed = new Map(other.map((row) => [row.id, row]));
  const unrelated = store.begin([...indexed.keys()]);
  unrelated.publish(indexed.keys(), (id) => indexed.get(id), "saved");
  unrelated.stop();
  expect(store.select([a.id])().has(a.id)).toBe(false);
  older.publish([a.id, b.id], (id) => (id === a.id ? a : b), "saved");
  older.stop();
  expect([...store.select([a.id, b.id])().keys()]).toEqual([b.id]);
});

test("updates only the common ID and ignores an abandoned or retired observation", () => {
  const store = createWarmAuthorProfiles();
  const older = store.begin([a.id, b.id]);
  const newer = store.begin([a.id]);
  const renamed = { ...a, firstName: "New", isBot: true, isGuest: true };
  newer.publish([a.id], () => renamed, "saved");
  newer.stop();
  older.publish([a.id, b.id], (id) => (id === a.id ? a : b), "saved");
  expect(store.select([a.id, b.id])().get(a.id)).toBe(renamed);
  older.stop();
  older.publish([b.id], () => undefined, "server");
  expect(store.select([b.id])().get(b.id)).toBe(b);
  const retired = store.begin([a.id]);
  store.close();
  retired.publish([a.id], () => a, "server");
  expect([...store.select([a.id, b.id])().values()]).toEqual([null, null]);
});

test.each([false, true])(
  "orders an older server refusal after a newer local read (server confirmed: %s)",
  (confirmed) => {
    const store = createWarmAuthorProfiles();
    const older = store.begin([a.id, b.id]);
    const newer = store.begin([b.id]);
    newer.publish([b.id], () => b, "saved");
    const full = { ...b, updateAt: 10 };
    if (confirmed) newer.publish([b.id], () => full, "server");
    newer.stop();
    older.publish([a.id, b.id], () => undefined, "server");
    const shown = store.select([a.id, b.id])();
    expect(shown.get(a.id)).toBeNull();
    expect(shown.get(b.id)).toBe(confirmed ? full : null);
  },
);

test("a delayed SQLite read needs a newer complete observation to replace a signed response", () => {
  const store = createWarmAuthorProfiles();
  const saved = store.begin([a.id]);
  const server = store.begin([a.id]);
  const old = { ...a, updateAt: 7, firstName: "Visible", nameObservation: "2" };
  const hidden = { ...old, firstName: "", nameObservation: "3" };
  server.publish([a.id], () => hidden, "server");
  server.stop();
  saved.publish([a.id], () => old, "saved");
  expect(store.select([a.id])().get(a.id)).toBe(hidden);
  const revised = { ...old, updateAt: 2, nameObservation: "4" };
  saved.publish([a.id], () => revised, "saved");
  expect(store.select([a.id])().get(a.id)).toBe(revised);
});

test("uses the device's profile observation order across crossed reads at the same server revision", () => {
  const store = createWarmAuthorProfiles();
  const earlierView = store.begin([a.id]);
  const laterView = store.begin([a.id]);
  const named = {
    ...a,
    updateAt: 100,
    firstName: "Visible",
    position: "Server",
    nameObservation: "8",
    timeZone: "Asia/Tokyo",
    isBot: true,
    botDescription: "Сборка\n**Запуск**",
  };
  const hidden = {
    ...named,
    firstName: "",
    position: "Earlier view",
    nameObservation: "9",
    timeZone: undefined,
    botDescription: undefined,
  };
  laterView.publish([a.id], () => named, "server");
  earlierView.publish([a.id], () => hidden, "server");
  const shown = store.select([a.id]);
  expect(shown().get(a.id)).toBe(hidden);

  const laterRead = store.begin([a.id]);
  laterRead.publish([a.id], () => named, "server");
  expect(shown().get(a.id)).toBe(hidden);
  laterRead.publish(
    [a.id],
    () => ({
      ...named,
      firstName: "Allowed again",
      position: "SQLite",
      nameObservation: "10",
      timeZone: "UTC",
    }),
    "saved",
  );
  expect(shown().get(a.id)).toEqual({
    ...named,
    firstName: "Allowed again",
    position: "SQLite",
    nameObservation: "10",
    timeZone: "UTC",
  });
});

test("a later signed read supersedes an in-flight own-profile patch", () => {
  const { signal } = new AbortController();
  const store = accountProfilesFor(signal);
  const patch = beginOwnProfileEdit(signal, a.id);
  const read = store.begin([a.id]);
  const newer = {
    ...a,
    firstName: "Later read",
    updateAt: 12,
    nameObservation: "2",
  };
  read.publish([a.id], () => newer, "exact");
  read.stop();
  expect(
    patch.confirm({
      updateAt: 13,
      values: {
        firstName: "Earlier edit",
        lastName: null,
        nickname: null,
        position: null,
      },
    }),
  ).toBe(false);
  expect(store.confirmed(a.id)).toBe(newer);
});

test("crossed profile PATCH receipts preserve the last edit to each field", () => {
  const { signal } = new AbortController();
  const store = accountProfilesFor(signal);
  const read = store.begin([a.id]);
  read.publish(
    [a.id],
    () => ({ ...a, updateAt: 10, nameObservation: "1" }),
    "exact",
  );
  read.stop();
  const earlier = beginOwnProfileEdit(signal, a.id);
  const later = beginOwnProfileEdit(signal, a.id);
  later.confirm({
    updateAt: 12,
    values: {
      firstName: "Later",
      lastName: null,
      position: null,
      nickname: null,
    },
  });
  earlier.confirm({
    updateAt: 11,
    values: {
      firstName: "Earlier",
      lastName: "Smith",
      position: null,
      nickname: null,
    },
  });
  expect(store.confirmed(a.id)).toMatchObject({
    firstName: "Later",
    lastName: "Smith",
    updateAt: 12,
  });
});

test("a confirmed own edit preserves unrelated fields and orders crossed profile reads", () => {
  const { signal } = new AbortController();
  const store = accountProfilesFor(signal);
  const known = {
    ...a,
    updateAt: 100,
    nameObservation: "1",
    firstName: "Morgan",
    lastName: "Reed",
    nickname: "Previous nickname",
    position: "Engineer",
    lastPictureUpdate: 17,
    timeZone: "Asia/Tokyo",
  };
  const initial = store.begin([a.id]);
  initial.publish([a.id], () => known, "exact");
  initial.stop();
  const pending = store.begin([a.id]);
  const saved = store.begin([a.id]);
  const values = {
    firstName: "Taylor",
    lastName: null,
    nickname: "",
    position: null,
  };
  beginOwnProfileEdit(signal, a.id).confirm({ updateAt: 200, values });
  const current = store.select([a.id]);
  expect(current().get(a.id)).toEqual({
    ...known,
    updateAt: 200,
    firstName: "Taylor",
    nickname: "",
  });
  const received = {
    ...known,
    updateAt: 120,
    nameObservation: "2",
    lastName: "Brown",
    lastPictureUpdate: 18,
  };
  pending.publish([a.id], () => received, "exact");
  pending.stop();
  expect(current().get(a.id)).toMatchObject({
    firstName: "Taylor",
    nickname: "",
    lastName: "Brown",
    lastPictureUpdate: 18,
    updateAt: 200,
  });
  const partial = store.begin([a.id]);
  partial.publish(
    [a.id],
    () => ({ ...known, updateAt: null, firstName: "Stale partial" }),
    "server",
  );
  partial.stop();
  expect(current().get(a.id)?.firstName).toBe("Taylor");

  const newer = {
    ...received,
    updateAt: 150,
    nameObservation: "3",
    firstName: "Casey",
  };
  const fresh = store.begin([a.id]);
  const receipt = {};
  fresh.publish([a.id], () => newer, "exact", receipt);
  fresh.stop();
  expect(current().get(a.id)).toBe(newer);
  saved.publish([a.id], () => received, "saved");
  saved.stop();
  const sameObservation = store.begin([a.id]);
  sameObservation.publish(
    [a.id],
    () => ({ ...newer, updateAt: 200, firstName: "Taylor" }),
    "saved",
    receipt,
  );
  sameObservation.stop();
  expect(store.verified(a.id, receipt)).toBe(true);
  expect(current().get(a.id)).toBe(newer);

  // A later successful PATCH may be served by a host with an earlier revision.
  beginOwnProfileEdit(signal, a.id).confirm({ updateAt: 125, values });
  beginOwnProfileEdit(signal, a.id).confirm({
    values: { ...values, firstName: "No confirmed revision" },
  });
  expect(current().get(a.id)).toMatchObject({
    ...newer,
    updateAt: 125,
    firstName: "Taylor",
    nickname: "",
  });
});

test("a complete signed read clears only edits that preceded that read", () => {
  const { signal } = new AbortController();
  const store = accountProfilesFor(signal);
  const initial = store.begin([a.id]);
  initial.publish([a.id], () => ({ ...a, updateAt: 100 }), "exact");
  initial.stop();
  beginOwnProfileEdit(signal, a.id).confirm({
    updateAt: 200,
    values: {
      firstName: "Earlier edit",
      lastName: null,
      nickname: null,
      position: null,
    },
  });
  const between = store.begin([a.id]);
  beginOwnProfileEdit(signal, a.id).confirm({
    updateAt: 180,
    values: {
      firstName: null,
      lastName: null,
      nickname: "Later edit",
      position: null,
    },
  });
  between.publish(
    [a.id],
    () => ({ ...a, updateAt: 300, firstName: "Server replacement" }),
    "exact",
  );
  between.stop();
  expect(store.confirmed(a.id)).toMatchObject({
    updateAt: 180,
    firstName: "Server replacement",
    nickname: "Later edit",
  });
});

test("a confirmed own edit cannot restore a denied or retired profile", () => {
  const first = new AbortController();
  const second = new AbortController();
  const retired = accountProfilesFor(first.signal);
  const denied = retired.begin([a.id]);
  denied.publish([a.id], () => undefined, "exact");
  denied.stop();
  const edit = {
    updateAt: 200,
    values: {
      firstName: "Taylor",
      lastName: null,
      nickname: null,
      position: null,
    },
  };
  beginOwnProfileEdit(first.signal, a.id).confirm(edit);
  expect(retired.select([a.id])().get(a.id)).toBeNull();
  first.abort();
  const active = accountProfilesFor(second.signal);
  const newVisit = active.begin([a.id]);
  newVisit.publish([a.id], () => a, "exact");
  newVisit.stop();
  beginOwnProfileEdit(first.signal, a.id).confirm(edit);
  expect(retired.select([a.id])().get(a.id)).toBeNull();
  expect(active.select([a.id])().get(a.id)).toBe(a);
});

test.each(["partial", "refused", "superseded", "stopped", "closed"])(
  "a cold own edit only bridges an active complete signed read (%s)",
  (outcome) => {
    const scope = new AbortController();
    const store = accountProfilesFor(scope.signal);
    const pending = store.begin([a.id]);
    const values = {
      firstName: "Edited",
      lastName: null,
      nickname: null,
      position: null,
    };
    const full = {
      ...a,
      firstName: "Server",
      updateAt: 10,
      nameObservation: "3",
    };
    if (outcome === "partial")
      pending.publish([a.id], () => ({ ...a, firstName: "Partial" }), "server");

    beginOwnProfileEdit(scope.signal, a.id).confirm({ updateAt: 20, values });
    expect(store.confirmed(a.id)).toBeNull();

    if (outcome === "refused") {
      pending.observeVisibility({
        [a.id]: { deniedThrough: "2", grantedThrough: "3" },
      });
    } else if (outcome === "superseded") {
      const later = store.begin([a.id]);
      later.publish([a.id], () => ({ ...full, nameObservation: "2" }), "exact");
      later.stop();
    } else if (outcome === "stopped") {
      pending.stop();
      const later = store.begin([a.id]);
      later.publish([a.id], () => full, "exact");
      later.stop();
    } else if (outcome === "closed") {
      scope.abort();
    }
    pending.publish([a.id], () => full, "exact");
    pending.stop();
    expect(store.confirmed(a.id)?.firstName ?? null).toBe(
      outcome === "partial" ? "Edited" : outcome === "closed" ? null : "Server",
    );
  },
);

test.each([true, false])(
  "an ambiguous registered name rejects an older alias snapshot (warm=%s)",
  (warm) => {
    const store = createWarmAuthorProfiles();
    const visible = new Set([a.username]);
    store.pinMentionNames({}, visible);
    const names = store.selectMentionOwners(visible);
    const order = store.nextMentionOrder();
    if (warm) store.rememberMention(a.username, order, a, true);
    const first = { ...a, nameObservation: "2" };
    const second = { ...b, username: a.username, nameObservation: "2" };
    const update = store.begin([a.id, b.id]);
    update.observeMentionClaims({ [a.username]: null }, 2n);
    update.publish(
      [a.id, b.id],
      (id) => (id === a.id ? first : second),
      "server",
    );
    update.stop();
    store.rememberMention(a.username, order, a);
    expect(names().get(a.username)?.profile).toBeNull();
    expect(store.observed(a.id)?.id).toBe(a.id);
    expect(store.observed(b.id)?.id).toBe(b.id);
  },
);

test.each([true, false])(
  "crossed renames keep SQLite's last committed owner (delayed ambiguity: %s)",
  (delayed) => {
    const store = createWarmAuthorProfiles();
    const names = new Set([a.username]);
    store.pinMentionNames({}, names);
    const target = store.selectMentionOwners(names);
    const person = { ...a, nameObservation: "2" };
    store.observeSavedNames([a.username], {}, [a.username], 2n);
    const earlier = store.begin(null);
    const later = store.begin(null);
    const ambiguous = () =>
      later.observeMentionClaims({ [a.username]: null }, 5n, [a.username]);
    if (!delayed) ambiguous();
    earlier.observeMentionClaims({ [a.username]: a.id }, 6n);
    earlier.publish([a.id], () => person, "saved");
    if (delayed) ambiguous();
    store.observeSavedNames([a.username], {}, [a.username], 5n);
    store.rememberMention(
      a.username,
      store.nextMentionOrder(),
      { ...b, username: a.username },
      true,
      "5",
    );
    expect(target().get(a.username)?.profile?.id).toBe(a.id);
    later.stop();
    earlier.stop();
  },
);

test("saved lookup revisions fence crossed empty and positive replies without granting a username", () => {
  const store = createWarmAuthorProfiles();
  const names = new Set([a.username]);
  store.pinMentionNames({}, names);
  const target = store.selectMentionOwners(names);
  const snapshot = (id: string | null, revision: bigint) =>
    store.observeSavedNames(
      [a.username],
      id ? { [a.username]: id } : {},
      [],
      revision,
    );
  const person = { ...a, nameObservation: "2" };
  const lookup = store.nextMentionOrder();
  snapshot(null, 5n);
  snapshot(a.id, 3n);
  store.rememberMention(a.username, lookup, person, false, "3");
  expect(target().get(a.username)?.profile?.id).toBeUndefined();

  snapshot(a.id, 7n);
  store.rememberMention(
    a.username,
    store.nextMentionOrder(),
    person,
    true,
    "7",
  );
  snapshot(a.id, 10n);
  snapshot(null, 8n);
  expect(target().get(a.username)?.profile?.id).toBe(a.id);
  snapshot(null, 11n);
  expect(target().get(a.username)?.profile?.id).toBeUndefined();
});

test("an account profile confirmed before its first mention can supply the owner", () => {
  const store = createWarmAuthorProfiles();
  const accepted = { ...a, nameObservation: "2", updateAt: 2 };
  const write = store.begin([a.id]);
  write.observeVisibility({
    [a.id]: { deniedThrough: "0", grantedThrough: "2" },
  });
  write.observeMentionClaims({ [a.username]: a.id }, 2n, [], undefined, [
    accepted,
  ]);
  write.publish([a.id], () => accepted, "server");
  write.stop();
  const names = new Set([a.username]);
  store.pinMentionNames({}, names);
  expect(store.selectMentionOwners(names)().get(a.username)?.profile?.id).toBe(
    a.id,
  );
});

test.each(["rename", "reconnect"])(
  "a first profile receipt crossing a %s cannot verify a stale name",
  (event) => {
    const store = createWarmAuthorProfiles();
    const names = new Set([a.username]);
    const pane = {};
    store.pinMentionNames(pane, names);
    store.observeSavedNames([a.username], {}, [], 1n);
    store.pinMentionNames(pane, new Set());
    const old = store.begin([a.id]);
    if (event === "rename") store.invalidateMentions(a.id, "renamed");
    else store.invalidateMentions();
    const publish = (
      read: ReturnType<typeof store.begin>,
      revision: string,
    ) => {
      read.observeVisibility({
        [a.id]: { deniedThrough: "0", grantedThrough: revision },
      });
      read.observeMentionClaims(
        { [a.username]: a.id },
        BigInt(revision),
        [],
        undefined,
        [a],
      );
      read.publish(
        [a.id],
        () => ({ ...a, nameObservation: revision, updateAt: 2 }),
        "server",
      );
      read.stop();
    };
    publish(old, "2");
    store.pinMentionNames(pane, names);
    const target = store.selectMentionOwners(names);
    store.observeSavedNames([a.username], { [a.username]: a.id }, [], 2n);
    expect(target().get(a.username)?.verified).not.toBe(true);
    expect(target().get(a.username)?.profile).toBeFalsy();
    publish(store.begin([a.id]), "3");
    expect(target().get(a.username)?.verified).toBe(true);
  },
);

test.each(["rename", "directory", "uncached"])(
  "a surviving SQLite row cannot end a %s recheck",
  (event) => {
    const store = createWarmAuthorProfiles();
    const names = new Set([a.username]);
    const target = store.selectMentionOwners(names);
    const person = { ...a, nameObservation: "1", updateAt: 1 };
    if (event !== "uncached") {
      store.pinMentionNames({}, names);
      const old = store.begin([a.id]);
      old.observeMentionClaims({ [a.username]: a.id }, 1n, [], undefined, [
        person,
      ]);
      old.publish([a.id], () => person, "server");
      old.stop();
      expect(target().get(a.username)?.verified).toBe(true);
    }
    if (event === "rename") store.invalidateMentions(a.id, "renamed");
    else store.invalidateMentions();
    const denial = store.begin(null);
    denial.observeMentionClaims({ [a.username]: a.id }, 3n, [], b.id, []);
    denial.publish([a.id], () => person, "saved");
    denial.stop();
    store.pinMentionNames({}, names);
    store.observeSavedNames([a.username], { [a.username]: a.id }, [], 4n);
    expect(target().get(a.username)?.profile).toBeFalsy();
    expect(target().get(a.username)?.verified).toBe(false);
    const renewal = store.begin([a.id]);
    renewal.observeMentionClaims({ [a.username]: a.id }, 5n, [], undefined, [
      a,
    ]);
    renewal.publish(
      [a.id],
      () => ({ ...a, nameObservation: "5", updateAt: 5 }),
      "server",
    );
    renewal.stop();
    expect(target().get(a.username)?.verified).toBe(true);
  },
);
