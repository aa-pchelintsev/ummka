import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Configuration, ResponseError } from "../../vendor/mattermost/index.js";
import { accountProfilesFor } from "../mattermost/account-profile-observations.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import type { SavedProfiles } from "../mattermost/native-rest.ts";
import {
  ForbiddenProfileBatch,
  loadVisibleProfiles,
  type VisibleProfileQuery,
} from "../mattermost/visible-profiles.ts";
import { publishedMentionTarget } from "./published-mentions.ts";
import { useWorkspaceProfiles } from "./use-workspace-profiles.ts";
import { mockedProfileRefresh } from "./workspace-dom.test-utils.ts";

afterEach(cleanup);
const peer = channelProfile({ id: "p".repeat(26), username: "peer" });
const member = channelProfile({ id: "m".repeat(26), username: "member" });
const oldAuthor = channelProfile({ id: "a".repeat(26), username: "author" });
const initial = { ids: [peer.id, oldAuthor.id], usernames: [member.username] };
const next = { ids: [peer.id, "b".repeat(26)], usernames: [member.username] };
const rows: SavedProfiles = {
  profiles: { [peer.id]: peer, [oldAuthor.id]: oldAuthor, [member.id]: member },
  usernames: { [member.username]: member.id },
};
const empty: SavedProfiles = { profiles: {}, usernames: {} };
function account() {
  const profileRefresh = mockedProfileRefresh();
  return {
    lifetime: new AbortController().signal,
    readSavedProfiles:
      vi.fn<(q: VisibleProfileQuery) => Promise<SavedProfiles>>(),
    refreshSavedProfiles: profileRefresh.read,
    profileReads: profileRefresh.mock,
  };
}
const sessionIssue = vi.fn();

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("a forbidden username batch keeps confirmed aliases and authors and hides the refused name offline", async () => {
  const connection = account();
  connection.readSavedProfiles.mockResolvedValue({
    ...rows,
    usernames: { member: member.id, author: oldAuthor.id },
  });
  connection.profileReads
    .mockResolvedValueOnce([peer, member])
    .mockRejectedValueOnce(
      new ForbiddenProfileBatch(
        new ResponseError(new Response(null, { status: 403 })),
        [],
        ["author"],
      ),
    );
  const view = renderHook(
    ({ online, mentions }: { online: boolean; mentions: string[] }) =>
      useWorkspaceProfiles(
        connection,
        { ids: [peer.id], usernames: [], mentions },
        online,
        sessionIssue,
      ),
    { initialProps: { online: true, mentions: ["member"] } },
  );
  await waitFor(() =>
    expect(view.result.current.usernames).toEqual({ member: member.id }),
  );
  view.rerender({ online: true, mentions: ["member", "author"] });
  await waitFor(() => expect(connection.profileReads).toHaveBeenCalledTimes(2));
  expect(view.result.current.usernames).toEqual({ member: member.id });
  expect(view.result.current.profiles).toEqual({
    [peer.id]: peer,
    [member.id]: member,
  });
  view.rerender({ online: false, mentions: ["member", "author"] });
  await waitFor(() =>
    expect(connection.readSavedProfiles).toHaveBeenCalledTimes(4),
  );
  expect(view.result.current.usernames).toEqual({ member: member.id });
  expect(connection.profileReads).toHaveBeenCalledTimes(2);
});

test("a forbidden name lookup withdraws the warm mention from another mounted pane", async () => {
  const connection = account();
  connection.readSavedProfiles.mockResolvedValue(rows);
  connection.profileReads
    .mockResolvedValueOnce([member])
    .mockRejectedValueOnce(
      new ForbiddenProfileBatch(
        new ResponseError(new Response(null, { status: 403 })),
        [],
        ["member"],
      ),
    );
  const query = { ids: [], usernames: [], mentions: ["member"] };
  const channel = renderHook(() =>
    useWorkspaceProfiles(connection, query, true, sessionIssue),
  );
  await waitFor(() =>
    expect(channel.result.current.mentionUsernames?.member).toBe(member.id),
  );
  const thread = renderHook(() =>
    useWorkspaceProfiles(connection, query, true, sessionIssue),
  );
  await waitFor(() => expect(connection.profileReads).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(thread.result.current.mentionUsernames).toEqual({}),
  );
  expect(channel.result.current.mentionUsernames).toEqual({});
});

test("a signed sidebar username restores a refused mention before the channel recheck", async () => {
  const connection = account();
  const profile = { ...member, updateAt: 1, nameObservation: "5" };
  const lookup = {
    usernames: { member: profile.id },
    profiles: { [profile.id]: profile },
    ownershipRevision: "6",
  };
  connection.readSavedProfiles.mockResolvedValue(lookup);
  const omitted = deferred<(typeof member)[]>();
  const held = deferred<(typeof member)[]>();
  connection.profileReads
    .mockRejectedValueOnce(
      new ForbiddenProfileBatch(
        new ResponseError(new Response(null, { status: 403 })),
        [],
        ["member"],
      ),
    )
    .mockReturnValueOnce(omitted.promise)
    .mockResolvedValueOnce([profile])
    .mockReturnValueOnce(held.promise);
  const open = (mentions: string[]) =>
    renderHook(() =>
      useWorkspaceProfiles(
        connection,
        { ids: [], usernames: ["member"], mentions },
        true,
        sessionIssue,
      ),
    );
  const channel = open(["member"]);
  await waitFor(() =>
    expect(channel.result.current.unmatchedMentions).toBeDefined(),
  );
  expect(channel.result.current.mentionUsernames?.member).toBeUndefined();
  channel.unmount();
  const newTeam = open([]);
  await waitFor(() => expect(connection.profileReads).toHaveBeenCalledTimes(2));
  expect(newTeam.result.current.usernames.member).toBeUndefined();
  await act(async () => omitted.resolve([]));
  expect(newTeam.result.current.usernames.member).toBeUndefined();
  newTeam.unmount();
  const sidebar = open([]);
  await waitFor(() => expect(connection.profileReads).toHaveBeenCalledTimes(3));
  await waitFor(() =>
    expect(sidebar.result.current.usernames.member).toBe(profile.id),
  );
  sidebar.unmount();
  const returned = open(["member"]);
  await waitFor(() => expect(connection.profileReads).toHaveBeenCalledTimes(4));
  expect(returned.result.current.mentionUsernames?.member).toBe(profile.id);
  await act(async () => held.resolve([profile]));
});

test.each(["refused", "renamed"])(
  "a %s replacement cannot restore the former sidebar name while its body stays readable",
  async (change) => {
    const connection = account();
    const first = { ...member, updateAt: 1, nameObservation: "1" };
    const replacement = { ...first, id: "v".repeat(26), nameObservation: "3" };
    connection.readSavedProfiles.mockResolvedValue({
      profiles: { [first.id]: first },
      usernames: { member: first.id },
      ownershipRevision: "2",
    });
    connection.profileReads.mockResolvedValue([first]);
    const query = {
      ids: [first.id],
      usernames: ["member"],
      mentions: ["member"],
    };
    const view = renderHook(() =>
      useWorkspaceProfiles(connection, query, true, sessionIssue),
    );
    await waitFor(() =>
      expect(view.result.current.mentionUsernames?.member).toBe(first.id),
    );
    const authors = accountProfilesFor(connection.lifetime);
    const grant = authors.begin([replacement.id]);
    if (change === "refused") {
      act(() => {
        const refusal = authors.begin([replacement.id]);
        refusal.observeVisibility({
          [replacement.id]: { deniedThrough: "5", grantedThrough: "3" },
        });
        refusal.observeMentionClaims({ member: null }, 6n, [], replacement.id);
        refusal.publish([replacement.id], () => undefined, "exact");
        refusal.stop();
      });
      expect(view.result.current.usernames.member).toBeUndefined();
    }
    act(() => {
      // The former user's profile can still be stored by ID without owning the name.
      const empty = authors.begin([first.id]);
      empty.observeMentionClaims({ member: null }, 7n);
      empty.publish([first.id], () => first, "exact");
      empty.stop();
    });
    expect(view.result.current.usernames.member).toBeUndefined();
    act(() => {
      grant.observeMentionClaims({ member: replacement.id }, 4n);
      grant.publish([replacement.id], () => replacement, "exact");
      grant.stop();
    });
    expect(view.result.current.profiles[first.id]?.id).toBe(first.id);
    expect(view.result.current.usernames.member).toBeUndefined();
    expect(view.result.current.mentionUsernames?.member).toBeUndefined();
    const current = { ...replacement, nameObservation: "8" };
    connection.readSavedProfiles.mockResolvedValue({
      profiles: { [current.id]: current },
      usernames: { member: current.id },
      ownershipRevision: "9",
    });
    act(() => {
      const restored = authors.begin([current.id]);
      restored.observeVisibility({
        [current.id]: { deniedThrough: "5", grantedThrough: "8" },
      });
      restored.observeMentionClaims({ member: current.id }, 9n);
      restored.publish([current.id], () => current, "exact");
      restored.stop();
    });
    await waitFor(() =>
      expect(view.result.current.usernames.member).toBe(current.id),
    );
  },
);

test("another pane's newer username refusal withdraws an earlier group candidate", async () => {
  const name = "ops";
  const connection = account();
  connection.readSavedProfiles.mockResolvedValue(empty);
  connection.profileReads
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(
      new ForbiddenProfileBatch(
        new ResponseError(new Response(null, { status: 403 })),
        [],
        [name],
      ),
    )
    .mockResolvedValueOnce([]);
  const query = { ids: [], usernames: [], mentions: [name] };
  const open = () =>
    renderHook(() =>
      useWorkspaceProfiles(connection, query, true, sessionIssue),
    );
  const first = open();
  const group = { id: "g".repeat(26), handle: name };
  const resolveGroup = () =>
    publishedMentionTarget(
      { kind: "mention", handle: name, text: "@ops" },
      () => undefined,
      () => group,
      (handle) => first.result.current.unmatchedMentions?.has(handle) ?? false,
    );
  await waitFor(() => expect(resolveGroup()?.kind).toBe("group"));
  open();
  await waitFor(() => expect(resolveGroup()).toBeUndefined());
  const newer = open();
  await waitFor(() =>
    expect(newer.result.current.unmatchedMentions?.has(name)).toBe(true),
  );
  expect(first.result.current.unmatchedMentions?.has(name)).toBe(false);
});

test.each(["grant first", "refusal first", "empty first"])(
  "an exact refusal keeps a mention literal across bridge delivery (%s)",
  async (delivery) => {
    const name = "ops";
    const connection = account();
    connection.readSavedProfiles.mockResolvedValue(empty);
    const open = () =>
      renderHook(() =>
        useWorkspaceProfiles(
          connection,
          { ids: [], usernames: [], mentions: [name] },
          true,
          sessionIssue,
        ),
      );
    const view = open();
    const resolve = (pane = view) =>
      publishedMentionTarget(
        { kind: "mention", handle: name, text: "@ops" },
        (key) =>
          pane.result.current.profiles[
            pane.result.current.mentionUsernames?.[key] ?? ""
          ],
        () => ({ id: "g".repeat(26), handle: name }),
        (key) => pane.result.current.unmatchedMentions?.has(key) ?? false,
      );
    await waitFor(() => expect(resolve()?.kind).toBe("group"));
    const stale = deferred<SavedProfiles>();
    connection.readSavedProfiles.mockReturnValue(stale.promise);
    const user = {
      ...member,
      username: name,
      updateAt: 1,
      nameObservation: "2",
    };
    const authors = accountProfilesFor(connection.lifetime);
    const grant = authors.begin([user.id]);
    const rival = { ...user, id: peer.id, nameObservation: "4" };
    const pendingRival = authors.begin([rival.id]);
    const refusal = authors.begin([user.id]);
    // The rival's older request stores its body by ID after the withdrawal.
    // SQLite still has no owner for the username at revision 7.
    const deliverEmpty = () =>
      act(() => {
        pendingRival.observeMentionClaims({ ops: null }, 7n);
        pendingRival.publish([rival.id], () => rival, "server");
        pendingRival.stop();
      });
    const deliverGrant = () =>
      act(() => {
        grant.observeMentionClaims({ ops: user.id }, 3n);
        grant.publish([user.id], () => user, "exact");
        grant.stop();
      });
    if (delivery === "grant first") {
      deliverGrant();
      expect(resolve()?.kind).toBe("person");
    }
    if (delivery === "empty first") {
      deliverEmpty();
      expect(resolve()).toBeUndefined();
    }
    act(() => {
      refusal.observeVisibility({
        [user.id]: { deniedThrough: "5", grantedThrough: "2" },
      });
      refusal.observeMentionClaims({ ops: null }, 6n, [], user.id);
      refusal.publish([user.id], () => undefined, "exact");
      refusal.stop();
    });
    expect(resolve()).toBeUndefined();
    if (delivery !== "empty first") {
      deliverEmpty();
      expect(resolve()).toBeUndefined();
    }
    if (delivery !== "grant first") {
      deliverGrant();
      expect(resolve()).toBeUndefined();
    }
    await act(async () =>
      stale.resolve({
        profiles: { [user.id]: user },
        usernames: { ops: user.id },
        ownershipRevision: "3",
      }),
    );
    expect(resolve()).toBeUndefined();
    // A new signed omission after the empty snapshot is eligible in its own pane.
    connection.readSavedProfiles.mockResolvedValue(empty);
    const fresh = open();
    await waitFor(() => expect(resolve(fresh)?.kind).toBe("group"));
    expect(resolve()).toBeUndefined();
    act(() => {
      const restored = authors.begin([user.id]);
      restored.observeVisibility({
        [user.id]: { deniedThrough: "5", grantedThrough: "8" },
      });
      restored.observeMentionClaims({ ops: user.id }, 9n);
      restored.publish(
        [user.id],
        () => ({ ...user, nameObservation: "8" }),
        "exact",
      );
      restored.stop();
    });
    expect(resolve()?.kind).toBe("person");
  },
);

test("a fresh omission can identify a group after the former person renames", async () => {
  const connection = account();
  const person = {
    ...member,
    username: "ops",
    updateAt: 1,
    nameObservation: "2",
  };
  connection.readSavedProfiles.mockResolvedValue({
    profiles: { [person.id]: person },
    usernames: { ops: person.id },
    ownershipRevision: "3",
  });
  const held = deferred<(typeof member)[]>();
  connection.profileReads
    .mockResolvedValueOnce([person])
    .mockReturnValueOnce(held.promise);
  const pane = renderHook(
    (mentions: string[]) =>
      useWorkspaceProfiles(
        connection,
        { ids: [], usernames: [], mentions },
        true,
        sessionIssue,
      ),
    { initialProps: ["ops"] },
  );
  await waitFor(() =>
    expect(pane.result.current.mentionUsernames?.ops).toBe(person.id),
  );
  const authors = accountProfilesFor(connection.lifetime);
  connection.readSavedProfiles.mockResolvedValue({
    ...empty,
    ownershipRevision: "5",
  });
  act(() => {
    const read = authors.begin([person.id]);
    read.observeMentionClaims({ ops: null, renamed: person.id }, 5n);
    read.publish(
      [person.id],
      () => ({ ...person, username: "renamed", nameObservation: "4" }),
      "exact",
    );
    read.stop();
  });
  pane.rerender([]);
  pane.rerender(["ops"]);
  await waitFor(() => expect(connection.profileReads).toHaveBeenCalledTimes(2));
  expect(pane.result.current.unmatchedMentions?.has("ops")).not.toBe(true);
  await act(async () => held.resolve([]));
  expect(pane.result.current.mentionUsernames?.ops).toBeUndefined();
  expect(pane.result.current.unmatchedMentions?.has("ops")).toBe(true);
});

test.each(["commit", "saved"])(
  "a %s ambiguity withdraws a group mention across mounted panes until ownership is unique",
  async (source) => {
    const name = "ops";
    const connection = account();
    connection.readSavedProfiles.mockResolvedValue(empty);
    const authors = accountProfilesFor(connection.lifetime);
    const open = () =>
      renderHook(() =>
        useWorkspaceProfiles(
          connection,
          { ids: [], usernames: [], mentions: [name] },
          true,
          sessionIssue,
        ),
      );
    const first = open();
    const target = () =>
      publishedMentionTarget(
        { kind: "mention", handle: name, text: "@ops" },
        (handle) =>
          first.result.current.profiles[
            first.result.current.mentionUsernames?.[handle] ?? ""
          ],
        () => ({ id: "g".repeat(26), handle: name }),
        (handle) =>
          first.result.current.unmatchedMentions?.has(handle) ?? false,
      );
    await waitFor(() => expect(target()?.kind).toBe("group"));
    const user = { ...member, username: name, nameObservation: "2" };
    act(() => {
      if (source === "saved")
        authors.observeSavedNames(["ops"], {}, ["ops"], 2n);
      else {
        const other = { ...user, id: peer.id };
        const read = authors.begin([user.id, other.id]);
        read.observeMentionClaims({ ops: null }, 2n, ["ops"]);
        read.publish(
          [user.id, other.id],
          (id) => (id === user.id ? user : other),
          "server",
        );
        read.stop();
      }
    });
    expect(target()).toBeUndefined();
    const again = open();
    await waitFor(() =>
      expect(again.result.current.unmatchedMentions).toBeDefined(),
    );
    expect(again.result.current.unmatchedMentions?.has(name)).toBe(false);
    act(() => {
      const read = authors.begin([user.id]);
      read.observeMentionClaims({ ops: user.id }, 3n);
      if (source === "saved") {
        expect(
          authors
            .selectMentionOwners(new Set([name]))()
            .get(name)?.blocksGroup,
        ).toBe(true);
        // A cold survivor arrives from the same SQLite transaction as the rename.
        read.publish([user.id], () => user, "saved");
      }
      read.stop();
    });
    expect(target()?.kind).toBe("person");
    expect(again.result.current.mentionUsernames?.[name]).toBe(user.id);
  },
);

test.each([true, false])(
  "a crossed 403 withdraws the warm person when the omission finishes first: %s",
  async (omissionFirst) => {
    const connection = account();
    connection.readSavedProfiles.mockResolvedValue(rows);
    const deny = deferred<void>();
    const omit = deferred<(typeof member)[]>();
    connection.profileReads
      .mockResolvedValueOnce([member])
      .mockImplementationOnce(async () => {
        await deny.promise;
        throw new ForbiddenProfileBatch(
          new ResponseError(new Response(null, { status: 403 })),
          [],
          ["member"],
        );
      })
      .mockReturnValueOnce(omit.promise)
      .mockResolvedValueOnce([member]);
    const query = { ids: [], usernames: [], mentions: ["member"] };
    const open = () =>
      renderHook(() =>
        useWorkspaceProfiles(connection, query, true, sessionIssue),
      );
    const warm = open();
    await waitFor(() =>
      expect(warm.result.current.mentionUsernames?.member).toBe(member.id),
    );
    const denying = open();
    await waitFor(() =>
      expect(connection.profileReads).toHaveBeenCalledTimes(2),
    );
    const omitting = open();
    await waitFor(() =>
      expect(connection.profileReads).toHaveBeenCalledTimes(3),
    );
    if (omissionFirst) {
      await act(async () => omit.resolve([]));
      expect(omitting.result.current.mentionUsernames?.member).toBe(member.id);
    }
    await act(async () => deny.resolve());
    if (!omissionFirst) await act(async () => omit.resolve([]));
    for (const pane of [warm, denying, omitting])
      expect(pane.result.current.mentionUsernames?.member).toBeUndefined();
    const recovery = open();
    await waitFor(() =>
      expect(recovery.result.current.mentionUsernames?.member).toBe(member.id),
    );
    for (const pane of [warm, denying, omitting])
      expect(pane.result.current.mentionUsernames?.member).toBe(member.id);
  },
);

test("a newer signed chunk protects the warm owner while the rest of the lookup is pending", async () => {
  const connection = account();
  const authors = accountProfilesFor(connection.lifetime);
  authors.rememberMention("member", authors.nextMentionOrder(), member, true);
  const older = authors.nextMentionOrder();
  connection.readSavedProfiles.mockResolvedValue(rows);
  const started = deferred<void>();
  const rest = deferred<ReturnType<typeof channelProfile>[]>();
  connection.refreshSavedProfiles = async (_query, _signal, observe) => {
    observe?.().matched(new Map([["member", member.id]]));
    started.resolve();
    return rest.promise;
  };
  const names = Array.from({ length: 100 }, (_, n) => "other" + n);
  const view = renderHook(() =>
    useWorkspaceProfiles(
      connection,
      { ids: [], usernames: [], mentions: ["member", ...names] },
      true,
      sessionIssue,
    ),
  );
  await act(async () => started.promise);
  act(() => authors.rememberMention("member", older));
  expect(view.result.current.mentionUsernames?.member).toBe(member.id);
  await act(async () => rest.resolve([member]));
  expect(view.result.current.mentionUsernames?.member).toBe(member.id);
});

test("a unique match restores a refused mention in another pane before the next chunk returns", async () => {
  const connection = account();
  const authors = accountProfilesFor(connection.lifetime);
  connection.readSavedProfiles.mockResolvedValue(rows);
  connection.profileReads.mockResolvedValue([member]);
  const open = (names: string[]) =>
    renderHook(() =>
      useWorkspaceProfiles(
        connection,
        { ids: [], usernames: [], mentions: names },
        true,
        sessionIssue,
      ),
    );
  const warm = open(["member"]);
  await waitFor(() =>
    expect(warm.result.current.mentionUsernames?.member).toBe(member.id),
  );
  act(() => authors.rememberMention("member", authors.nextMentionOrder()));
  expect(warm.result.current.mentionUsernames?.member).toBeUndefined();
  const rest = deferred<Response>();
  const fetchApi = vi.fn(
    async (_url: RequestInfo | URL, init?: RequestInit) => {
      const names: string[] = JSON.parse(String(init?.body));
      return names.includes("member")
        ? Response.json([{ id: member.id, username: "member" }])
        : rest.promise;
    },
  );
  const config = new Configuration({
    basePath: "https://example.test",
    fetchApi,
  });
  connection.refreshSavedProfiles = (query, signal, observe) =>
    loadVisibleProfiles(config, query, signal, undefined, observe);
  open(["member", ...Array.from({ length: 100 }, (_, n) => "other" + n)]);
  await waitFor(() => expect(fetchApi).toHaveBeenCalledTimes(2));
  expect(warm.result.current.mentionUsernames?.member).toBe(member.id);
  await act(async () => rest.resolve(Response.json([])));
});

test("a failed intermediate alias read leaves the next signed username batch independent", async () => {
  const connection = account();
  connection.readSavedProfiles
    .mockResolvedValueOnce(empty)
    .mockRejectedValueOnce("history_storage_unavailable")
    .mockResolvedValue(rows);
  const fetchApi = vi.fn(
    async (_url: RequestInfo | URL, init?: RequestInit) => {
      const names: string[] = JSON.parse(String(init?.body));
      return Response.json(
        names.includes("member") ? [{ id: member.id, username: "member" }] : [],
      );
    },
  );
  const config = new Configuration({
    basePath: "https://example.test",
    fetchApi,
  });
  connection.refreshSavedProfiles = (query, signal, observe) =>
    loadVisibleProfiles(config, query, signal, undefined, observe);
  const mentions = [
    ...Array.from({ length: 100 }, (_, n) => "other" + n),
    "member",
  ];
  const view = renderHook(() =>
    useWorkspaceProfiles(
      connection,
      { ids: [], usernames: [], mentions },
      true,
      sessionIssue,
    ),
  );
  await waitFor(() =>
    expect(view.result.current.mentionUsernames?.member).toBe(member.id),
  );
  expect(fetchApi).toHaveBeenCalledTimes(2);
});

test("a dormant username refusal survives eviction until a newer signed match", async () => {
  const connection = account();
  const authors = accountProfilesFor(connection.lifetime);
  connection.readSavedProfiles.mockResolvedValue(rows);
  connection.profileReads
    .mockResolvedValueOnce([member])
    .mockRejectedValueOnce(
      new ForbiddenProfileBatch(
        new ResponseError(new Response(null, { status: 403 })),
        [],
        ["member"],
      ),
    )
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([member]);
  const query = { ids: [], usernames: [], mentions: ["member"] };
  const open = () =>
    renderHook(() =>
      useWorkspaceProfiles(connection, query, true, sessionIssue),
    );
  const warm = open();
  await waitFor(() =>
    expect(warm.result.current.mentionUsernames?.member).toBe(member.id),
  );
  const denied = open();
  await waitFor(() =>
    expect(warm.result.current.mentionUsernames?.member).toBeUndefined(),
  );
  warm.unmount();
  denied.unmount();
  for (let n = 0; n < 384; n++) {
    const other = channelProfile({
      id: n.toString(36).padStart(26, "0"),
      username: "other" + n,
    });
    authors.rememberMention(
      other.username,
      authors.nextMentionOrder(),
      other,
      true,
    );
  }
  const omitted = open();
  await waitFor(() => expect(connection.profileReads).toHaveBeenCalledTimes(3));
  expect(omitted.result.current.mentionUsernames?.member).toBeUndefined();
  const matched = open();
  await waitFor(() =>
    expect(matched.result.current.mentionUsernames?.member).toBe(member.id),
  );
  expect(omitted.result.current.mentionUsernames?.member).toBe(member.id);
});
test("a refusal issued after a held storage read withdraws another pane's intervening match", async () => {
  const connection = account();
  const storage = deferred<SavedProfiles>();
  connection.readSavedProfiles
    .mockReturnValueOnce(storage.promise)
    .mockResolvedValue(rows);
  connection.profileReads
    .mockResolvedValueOnce([member])
    .mockRejectedValueOnce(
      new ForbiddenProfileBatch(
        new ResponseError(new Response(null, { status: 403 })),
        [],
        ["member"],
      ),
    );
  const query = { ids: [], usernames: [], mentions: ["member"] };
  const first = renderHook(() =>
    useWorkspaceProfiles(connection, query, true, sessionIssue),
  );
  await waitFor(() =>
    expect(connection.readSavedProfiles).toHaveBeenCalledTimes(1),
  );
  const second = renderHook(() =>
    useWorkspaceProfiles(connection, query, true, sessionIssue),
  );
  await waitFor(() =>
    expect(second.result.current.mentionUsernames?.member).toBe(member.id),
  );
  await act(async () => storage.resolve(rows));
  await waitFor(() => expect(connection.profileReads).toHaveBeenCalledTimes(2));
  expect(first.result.current.mentionUsernames).toEqual({});
  expect(second.result.current.mentionUsernames).toEqual({});
});

test("an open mention follows an independent signed change of owner without a new REST lookup", async () => {
  const connection = account();
  const next = {
    ...member,
    id: "n".repeat(26),
    updateAt: 20,
    nameObservation: "5",
  };
  connection.readSavedProfiles.mockResolvedValue(rows);
  connection.profileReads.mockResolvedValue([member]);
  const view = renderHook(() =>
    useWorkspaceProfiles(
      connection,
      { ids: [], usernames: [], mentions: ["member"] },
      true,
      sessionIssue,
    ),
  );
  await waitFor(() =>
    expect(view.result.current.mentionUsernames).toEqual({ member: member.id }),
  );
  const held = deferred<SavedProfiles>();
  connection.readSavedProfiles.mockReturnValue(held.promise);
  act(() => {
    const read = accountProfilesFor(connection.lifetime).begin([next.id]);
    read.publish([next.id], () => next, "exact");
    read.stop();
  });
  expect(view.result.current.mentionUsernames).toEqual({});
  await act(async () =>
    held.resolve({
      profiles: { [next.id]: next },
      usernames: { member: next.id },
    }),
  );
  expect(view.result.current.mentionUsernames).toEqual({ member: next.id });
  expect(connection.profileReads).toHaveBeenCalledOnce();
});

test("going offline cannot restore a displaced sidebar alias during a saved read", async () => {
  const connection = account();
  const next = { ...member, id: "n".repeat(26), nameObservation: "4" };
  const query = { ids: [member.id], usernames: ["member"] };
  connection.readSavedProfiles.mockResolvedValue({
    ...rows,
    ownershipRevision: "2",
  });
  connection.profileReads.mockRejectedValue(
    new ResponseError(new Response(null, { status: 503 })),
  );
  const view = renderHook(
    (online: boolean) =>
      useWorkspaceProfiles(connection, query, online, sessionIssue),
    { initialProps: true },
  );
  await waitFor(() =>
    expect(view.result.current.usernames.member).toBe(member.id),
  );
  const held = deferred<SavedProfiles>();
  connection.readSavedProfiles.mockReturnValue(held.promise);
  act(() => {
    const read = accountProfilesFor(connection.lifetime).begin([next.id]);
    read.observeMentionClaims({ member: next.id }, 4n);
    read.publish([next.id], () => next, "exact");
    read.stop();
  });
  expect(view.result.current.usernames.member).toBe(next.id);
  view.rerender(false);
  expect(view.result.current.usernames.member).toBeUndefined();
  await act(async () =>
    held.resolve({
      profiles: { [next.id]: next },
      usernames: { member: next.id },
      ownershipRevision: "4",
    }),
  );
  expect(view.result.current.usernames.member).toBe(next.id);
});

test("reconnect drops the previously confirmed mention identity until the current signed lookup validates it", async () => {
  const connection = account();
  connection.readSavedProfiles.mockResolvedValue(rows);
  const pending = deferred<(typeof member)[]>();
  const replacement = { ...member, id: "r".repeat(26) };
  connection.profileReads
    .mockResolvedValueOnce([member])
    .mockReturnValueOnce(pending.promise);
  const query = { ids: [], usernames: [], mentions: ["member"] };
  const view = renderHook(
    (online: boolean) =>
      useWorkspaceProfiles(connection, query, online, sessionIssue),
    { initialProps: true },
  );
  await waitFor(() =>
    expect(view.result.current.usernames).toEqual({ member: member.id }),
  );
  view.rerender(false);
  await waitFor(() =>
    expect(connection.readSavedProfiles).toHaveBeenCalledTimes(3),
  );
  expect(view.result.current.usernames).toEqual({ member: member.id });
  view.rerender(true);
  expect(view.result.current.usernames).toEqual({});
  await waitFor(() => expect(connection.profileReads).toHaveBeenCalledTimes(2));
  expect(view.result.current.usernames).toEqual({});
  connection.readSavedProfiles.mockResolvedValue({
    profiles: { [replacement.id]: replacement },
    usernames: { member: replacement.id },
  });
  await act(async () => pending.resolve([replacement]));
  await waitFor(() =>
    expect(view.result.current.usernames).toEqual({ member: replacement.id }),
  );
});

test("a first omitted lookup cannot expose an older SQLite owner after a new exact claim", async () => {
  const connection = account();
  const old = { ...member, updateAt: 1, nameObservation: "1" };
  const winner = {
    ...member,
    id: "n".repeat(26),
    updateAt: 3,
    nameObservation: "3",
  };
  const held = deferred<SavedProfiles>();
  connection.profileReads.mockResolvedValue([]);
  connection.readSavedProfiles
    .mockResolvedValueOnce(empty)
    .mockReturnValueOnce(held.promise)
    .mockResolvedValue({
      profiles: { [winner.id]: winner },
      usernames: { member: winner.id },
    });
  const targets: (string | undefined)[] = [];
  const view = renderHook(() => {
    const result = useWorkspaceProfiles(
      connection,
      { ids: [], usernames: [], mentions: ["member"] },
      true,
      sessionIssue,
    );
    targets.push(result.mentionUsernames?.member);
    return result;
  });
  await waitFor(() =>
    expect(connection.readSavedProfiles).toHaveBeenCalledTimes(2),
  );
  act(() => {
    const read = accountProfilesFor(connection.lifetime).begin([winner.id]);
    read.publish([winner.id], () => winner, "exact");
    read.stop();
  });
  await act(async () =>
    held.resolve({
      profiles: { [old.id]: old },
      usernames: { member: old.id },
    }),
  );
  await waitFor(() =>
    expect(view.result.current.mentionUsernames?.member).toBe(winner.id),
  );
  expect(targets).not.toContain(old.id);
});

test("an omitted alias stays interactive until a confirmed rename or a replacement", async () => {
  const connection = account();
  const pending = deferred<(typeof member)[]>();
  connection.profileReads.mockReturnValue(pending.promise);
  connection.readSavedProfiles.mockResolvedValue({
    profiles: { [member.id]: member },
    usernames: { member: member.id },
  });
  const query = { ids: [member.id], usernames: [], mentions: ["member"] };
  const view = renderHook(
    (online: boolean) =>
      useWorkspaceProfiles(connection, query, online, sessionIssue),
    { initialProps: false },
  );
  await waitFor(() =>
    expect(view.result.current.usernames).toEqual({ member: member.id }),
  );
  view.rerender(true);
  expect(view.result.current.usernames).toEqual({});
  await waitFor(() => expect(connection.profileReads).toHaveBeenCalledOnce());
  await act(async () => pending.resolve([]));
  expect(view.result.current.usernames).toEqual({ member: member.id });
  view.rerender(false);
  await waitFor(() =>
    expect(connection.readSavedProfiles).toHaveBeenCalledTimes(4),
  );
  expect(view.result.current.usernames).toEqual({ member: member.id });

  const renamed = { ...member, username: "renamed", updateAt: 5 };
  connection.readSavedProfiles.mockResolvedValue({
    profiles: { [renamed.id]: renamed },
    usernames: {},
  });
  connection.profileReads.mockResolvedValue([renamed]);
  view.rerender(true);
  await waitFor(() =>
    expect(connection.readSavedProfiles).toHaveBeenCalledTimes(6),
  );
  expect(view.result.current.usernames).toEqual({});
  view.rerender(false);

  const replacement = channelProfile({
    id: "r".repeat(26),
    username: "member",
  });
  connection.profileReads.mockResolvedValue([replacement]);
  connection.readSavedProfiles.mockResolvedValue({
    profiles: { [replacement.id]: replacement },
    usernames: { member: replacement.id },
  });
  view.rerender(true);
  await waitFor(() =>
    expect(view.result.current.usernames).toEqual({ member: replacement.id }),
  );
});

test.each(["renamed", "refused"])(
  "an omission does not reuse an older duplicate after the signed owner was %s",
  async (change) => {
    const connection = account();
    const old = { ...member, id: "h".repeat(26) };
    const latest =
      change === "renamed" ? { ...member, username: "renamed" } : undefined;
    let confirmed = false;
    let replaced = false;
    const omit = deferred<(typeof member)[]>();
    const saved = deferred<void>();
    connection.readSavedProfiles.mockImplementation(
      async ({ ids }): Promise<SavedProfiles> => {
        if (replaced) {
          await saved.promise;
          return {
            profiles: {
              [old.id]: old,
              ...(latest && ids.includes(member.id) && { [member.id]: latest }),
            },
            usernames: {},
          };
        }
        return {
          profiles:
            confirmed || ids.includes(member.id) ? { [member.id]: member } : {},
          usernames: confirmed ? { member: member.id } : {},
        };
      },
    );
    connection.profileReads
      .mockImplementationOnce(async () => {
        confirmed = true;
        return [member];
      })
      .mockReturnValueOnce(omit.promise);
    const view = renderHook(
      ({ online, visible }) =>
        useWorkspaceProfiles(
          connection,
          {
            ids: [],
            usernames: [],
            mentions: visible ? [member.username] : [],
          },
          online,
          sessionIssue,
        ),
      { initialProps: { online: true, visible: true } },
    );
    await waitFor(() =>
      expect(view.result.current.mentionUsernames).toEqual({
        member: member.id,
      }),
    );
    view.rerender({ online: false, visible: false });
    view.rerender({ online: true, visible: true });
    await waitFor(() =>
      expect(connection.profileReads).toHaveBeenCalledTimes(2),
    );
    replaced = true;
    await act(async () => omit.resolve([]));
    expect(view.result.current.mentionUsernames).toEqual({});
    await act(async () => saved.resolve());
    expect(view.result.current.mentionUsernames).toEqual({});
    expect(connection.profileReads).toHaveBeenCalledTimes(2);
  },
);

test.each(["denied", "renamed", "deleted"])(
  "an older omission cannot resolve the shorter name after the signed exact profile was %s",
  async (change) => {
    const connection = account();
    const exact = {
      ...channelProfile({
        id: "v".repeat(26),
        username: "member-",
        updateAt: 1,
      }),
      nameObservation: "1",
    };
    connection.readSavedProfiles.mockResolvedValue({
      profiles: { [member.id]: member, [exact.id]: exact },
      usernames: { [member.username]: member.id, [exact.username]: exact.id },
    });
    connection.profileReads
      .mockResolvedValueOnce([member, exact])
      .mockResolvedValueOnce([member]);
    const query = { ids: [], usernames: [], mentions: ["member-", "member"] };
    const view = renderHook(
      (online) => useWorkspaceProfiles(connection, query, online, sessionIssue),
      { initialProps: true },
    );
    const target = () => {
      const { profiles, mentionUsernames, unmatchedMentions } =
        view.result.current;
      return publishedMentionTarget(
        { kind: "mention", text: "@member-", handle: "member-" },
        (name) => profiles[mentionUsernames?.[name] ?? ""],
        () => undefined,
        (name) => Boolean(unmatchedMentions?.has(name)),
      );
    };
    await waitFor(() => expect(target()?.handle).toBe(exact.username));
    view.rerender(false);
    await act(async () => {});
    view.rerender(true);
    await waitFor(() => {
      expect(connection.profileReads).toHaveBeenCalledTimes(2);
      expect(target()?.handle).toBe(exact.username);
    });

    act(() => {
      // These are the account publications made by an exact signed profile read.
      const receipt = accountProfilesFor(connection.lifetime).begin([exact.id]);
      receipt.observeVisibility({
        [exact.id]: {
          deniedThrough: change === "denied" ? "2" : "0",
          grantedThrough: change === "denied" ? "1" : "2",
        },
      });
      receipt.publish(
        [exact.id],
        () =>
          change === "denied"
            ? undefined
            : {
                ...exact,
                nameObservation: "2",
                ...(change === "renamed"
                  ? { username: "different" }
                  : { deleteAt: 2 }),
              },
        "exact",
      );
      receipt.stop();
    });
    expect(view.result.current.mentionUsernames?.[member.username]).toBe(
      member.id,
    );
    expect(target()).toBeUndefined();
    connection.profileReads
      .mockRejectedValueOnce(
        new ForbiddenProfileBatch(
          new ResponseError(new Response(null, { status: 403 })),
          [],
          [exact.username],
        ),
      )
      .mockResolvedValueOnce([member]);
    for (const calls of [3, 4]) {
      view.rerender(false);
      await act(async () => {});
      view.rerender(true);
      await waitFor(() =>
        expect(connection.profileReads).toHaveBeenCalledTimes(calls),
      );
      await act(async () => {});
      expect(target()).toBeUndefined();
    }
  },
);

test("a late signed username result cannot appear under another account", async () => {
  const first = account();
  const second = account();
  const firstRead = deferred<(typeof member)[]>();
  const secondRead = deferred<(typeof member)[]>();
  const replacement = { ...member, id: "r".repeat(26) };
  const query = { ids: [], usernames: [], mentions: ["member"] };
  first.readSavedProfiles.mockResolvedValue(rows);
  second.readSavedProfiles.mockResolvedValue({
    profiles: { [replacement.id]: replacement },
    usernames: { member: replacement.id },
  });
  first.profileReads.mockReturnValue(firstRead.promise);
  second.profileReads.mockReturnValue(secondRead.promise);
  const view = renderHook(
    (connection) => useWorkspaceProfiles(connection, query, true, sessionIssue),
    { initialProps: first },
  );
  await waitFor(() => expect(first.profileReads).toHaveBeenCalledOnce());
  view.rerender(second);
  const firstSignal = first.profileReads.mock.calls[0][1];
  expect(firstSignal?.aborted).toBe(true);
  await act(async () => firstRead.resolve([member]));
  expect(view.result.current.usernames).toEqual({});
  await act(async () => secondRead.resolve([replacement]));
  await waitFor(() =>
    expect(view.result.current.usernames).toEqual({ member: replacement.id }),
  );
});

test("group discovery waits for the signed username batch after reconnecting", async () => {
  const connection = account();
  connection.readSavedProfiles.mockResolvedValue(empty);
  const query = { ids: [], usernames: [], mentions: ["ops"] };
  const view = renderHook(
    (online: boolean) =>
      useWorkspaceProfiles(connection, query, online, sessionIssue),
    { initialProps: true },
  );
  await waitFor(() =>
    expect(view.result.current.unmatchedMentions?.has("ops")).toBe(true),
  );
  view.rerender(false);
  await waitFor(() =>
    expect(connection.readSavedProfiles).toHaveBeenCalledTimes(3),
  );
  expect(view.result.current.unmatchedMentions).toBeUndefined();

  const pending = deferred<(typeof member)[]>();
  connection.profileReads.mockReturnValue(pending.promise);
  view.rerender(true);
  await waitFor(() => expect(connection.profileReads).toHaveBeenCalledTimes(2));
  expect(view.result.current.unmatchedMentions?.has("ops")).not.toBe(true);
  await act(async () => pending.resolve([]));
  await waitFor(() =>
    expect(view.result.current.unmatchedMentions?.has("ops")).toBe(true),
  );
});

test("keeps only shared sidebar identities while the next timeline loads and adopts a subsequent removal", async () => {
  const connection = account();
  let publish!: (next: SavedProfiles) => void;
  connection.readSavedProfiles
    .mockResolvedValueOnce(rows)
    .mockImplementationOnce(
      () =>
        new Promise<SavedProfiles>((resolve) => {
          publish = resolve;
        }),
    );
  const view = renderHook(
    (query: VisibleProfileQuery) =>
      useWorkspaceProfiles(connection, query, false, sessionIssue),
    { initialProps: initial },
  );
  await waitFor(() => expect(view.result.current).toEqual(rows));
  view.rerender(next);
  expect(view.result.current).toEqual({
    profiles: { [peer.id]: peer, [member.id]: member },
    usernames: { [member.username]: member.id },
  });
  await act(async () => publish(empty));
  expect(view.result.current).toEqual(empty);
  expect(connection.readSavedProfiles).toHaveBeenCalledTimes(2);
});

test("drops a signed owner's profiles immediately and ignores its late result", async () => {
  const first = account(),
    second = account();
  let late!: (value: SavedProfiles) => void;
  first.readSavedProfiles.mockResolvedValueOnce(rows).mockImplementationOnce(
    () =>
      new Promise<SavedProfiles>((resolve) => {
        late = resolve;
      }),
  );
  second.readSavedProfiles.mockRejectedValue(
    new ResponseError(new Response(null, { status: 403 })),
  );
  const view = renderHook(
    ({ connection, query }) =>
      useWorkspaceProfiles(connection, query, false, sessionIssue),
    { initialProps: { connection: first, query: initial } },
  );
  await waitFor(() => expect(view.result.current).toEqual(rows));
  view.rerender({ connection: first, query: next });
  expect(view.result.current.profiles[peer.id]).toBe(peer);
  view.rerender({ connection: second, query: next });
  expect(view.result.current).toEqual(empty);
  await act(async () => late(rows));
  expect(view.result.current).toEqual(empty);
  expect(second.readSavedProfiles).toHaveBeenCalledOnce();
});

test("clears retained profiles when access is refused on the same connection", async () => {
  const connection = account();
  connection.readSavedProfiles
    .mockResolvedValueOnce(rows)
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
  const view = renderHook(
    (query: VisibleProfileQuery) =>
      useWorkspaceProfiles(connection, query, false, sessionIssue),
    { initialProps: initial },
  );
  await waitFor(() => expect(view.result.current).toEqual(rows));
  view.rerender(next);
  await waitFor(() => expect(view.result.current).toEqual(empty));
});

test("returns to a known author before the next SQLite read completes", async () => {
  const connection = account();
  let resume!: (value: SavedProfiles) => void;
  connection.readSavedProfiles
    .mockResolvedValueOnce(rows)
    .mockResolvedValueOnce(empty)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resume = resolve;
        }),
    );
  const view = renderHook(
    (query: VisibleProfileQuery) =>
      useWorkspaceProfiles(connection, query, false, sessionIssue),
    { initialProps: initial },
  );
  await waitFor(() =>
    expect(view.result.current.profiles[oldAuthor.id]).toBe(oldAuthor),
  );
  view.rerender({ ids: ["b".repeat(26)], usernames: [] });
  await waitFor(() => expect(view.result.current).toEqual(empty));
  view.rerender(initial);
  expect(view.result.current.profiles[oldAuthor.id]).toBe(oldAuthor);
  const changed = { ...oldAuthor, firstName: "Renamed", isGuest: true };
  await act(async () =>
    resume({ profiles: { [oldAuthor.id]: changed }, usernames: {} }),
  );
  expect(view.result.current.profiles[oldAuthor.id]).toBe(changed);
});

test("an ID batch can update one author while retaining the omitted cached author", async () => {
  const connection = account();
  const { ids } = initial;
  const renamed = { ...peer, firstName: "New", isBot: true };
  const saved = {
    profiles: { [peer.id]: renamed, [oldAuthor.id]: oldAuthor },
    usernames: {},
  };
  const reread = deferred<SavedProfiles>();
  connection.readSavedProfiles
    .mockResolvedValueOnce(saved)
    .mockReturnValueOnce(reread.promise)
    .mockResolvedValue(saved);
  connection.profileReads.mockResolvedValue([renamed]);
  const view = renderHook(
    ({ query, online }: { query: VisibleProfileQuery; online: boolean }) =>
      useWorkspaceProfiles(connection, query, online, sessionIssue),
    { initialProps: { query: { ids, usernames: [] }, online: true } },
  );
  await waitFor(() =>
    expect(view.result.current.profiles).toEqual(saved.profiles),
  );
  await waitFor(() => {
    expect(connection.profileReads).toHaveBeenCalledTimes(1);
    expect(connection.readSavedProfiles).toHaveBeenCalledTimes(2);
  });
  await act(async () => reread.resolve(saved));
  view.rerender({ query: { ids: [], usernames: [] }, online: false });
  await act(async () => {});
  view.rerender({ query: { ids, usernames: [] }, online: false });
  expect(view.result.current.profiles).toEqual(saved.profiles);
  await act(async () => {});
  expect(view.result.current.profiles).toEqual(saved.profiles);
  expect(connection.profileReads).toHaveBeenCalledTimes(1);
});

test("a 403 in another view clears the common author, while a network failure keeps previously read profiles", async () => {
  const connection = account();
  connection.readSavedProfiles.mockResolvedValue(rows);
  const view = renderHook(() =>
    useWorkspaceProfiles(connection, initial, false, sessionIssue),
  );
  await waitFor(() =>
    expect(view.result.current.profiles[oldAuthor.id]).toBe(oldAuthor),
  );
  connection.readSavedProfiles
    .mockRejectedValueOnce(new TypeError("Network interrupted"))
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
  const query = { ids: [oldAuthor.id], usernames: [] };
  const second = renderHook(() =>
    useWorkspaceProfiles(connection, query, false, sessionIssue),
  );
  await act(async () => {});
  expect(second.result.current.profiles[oldAuthor.id]).toBe(oldAuthor);
  second.unmount();
  const third = renderHook(() =>
    useWorkspaceProfiles(connection, query, false, sessionIssue),
  );
  await waitFor(() => expect(third.result.current.profiles).toEqual({}));
  expect(view.result.current.profiles).toEqual({
    [peer.id]: peer,
    [member.id]: member,
  });
});

test("retains an ID without making its previous username lookup available", async () => {
  const connection = account();
  const pending = deferred<SavedProfiles>();
  connection.readSavedProfiles
    .mockResolvedValueOnce(rows)
    .mockReturnValueOnce(pending.promise);
  const earlier = renderHook(() =>
    useWorkspaceProfiles(connection, initial, false, sessionIssue),
  );
  await waitFor(() =>
    expect(earlier.result.current.profiles[oldAuthor.id]).toBe(oldAuthor),
  );
  earlier.unmount();
  const next = renderHook(() =>
    useWorkspaceProfiles(
      connection,
      { ids: [], usernames: [oldAuthor.username, member.username] },
      false,
      sessionIssue,
    ),
  );
  expect(next.result.current).toEqual(empty);
  await act(async () => pending.resolve(empty));
  expect(next.result.current).toEqual(empty);
});

test("publishes a rename to an overlapping view before releasing the older read", async () => {
  const connection = account();
  const newer = { ...oldAuthor, firstName: "Current", isBot: true };
  const delayed = deferred<SavedProfiles>();
  connection.readSavedProfiles
    .mockResolvedValueOnce({
      profiles: { [oldAuthor.id]: oldAuthor },
      usernames: {},
    })
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValueOnce({
      profiles: { [oldAuthor.id]: newer },
      usernames: {},
    });
  const shared = { ids: [oldAuthor.id], usernames: [] };
  const first = renderHook(
    (query: VisibleProfileQuery) =>
      useWorkspaceProfiles(connection, query, false, sessionIssue),
    { initialProps: shared },
  );
  await waitFor(() =>
    expect(first.result.current.profiles[oldAuthor.id]).toBe(oldAuthor),
  );
  first.rerender({ ids: [oldAuthor.id, peer.id], usernames: [] });
  const second = renderHook(() =>
    useWorkspaceProfiles(connection, shared, false, sessionIssue),
  );
  await waitFor(() =>
    expect(second.result.current.profiles[oldAuthor.id]).toBe(newer),
  );
  expect(first.result.current.profiles[oldAuthor.id]).toBe(newer);
  await act(async () => delayed.resolve(rows));
  expect(first.result.current.profiles).toEqual({
    [oldAuthor.id]: newer,
    [peer.id]: peer,
  });
  expect(second.result.current.profiles).toEqual({ [oldAuthor.id]: newer });
});

test("reads the newest complete snapshot across online and offline cycles", async () => {
  const connection = account();
  const row = { ...oldAuthor, firstName: "Stored", updateAt: 100 };
  const hidden = { ...row, firstName: "", nameObservation: "1" };
  const allowed = { ...row, firstName: "Allowed again", nameObservation: "2" };
  const savedRows = (row: typeof oldAuthor) => ({
    profiles: { [row.id]: row },
    usernames: {},
  });
  const query = { ids: [row.id], usernames: [] };
  connection.readSavedProfiles.mockResolvedValue(savedRows(row));
  connection.profileReads
    .mockResolvedValueOnce([hidden])
    .mockResolvedValueOnce([allowed]);
  const view = renderHook(
    (online: boolean) =>
      useWorkspaceProfiles(connection, query, online, sessionIssue),
    { initialProps: true },
  );
  await waitFor(() =>
    expect(view.result.current.profiles[row.id]).toBe(hidden),
  );
  view.rerender(false);
  await act(async () => {});
  expect(view.result.current.profiles[row.id]).toBe(hidden);
  view.rerender(true);
  await waitFor(() =>
    expect(view.result.current.profiles[row.id]).toBe(allowed),
  );
  expect(connection.profileReads).toHaveBeenCalledTimes(2);
  const later = {
    ...row,
    firstName: "New SQLite snapshot",
    updateAt: 99,
    nameObservation: "3",
  };
  connection.readSavedProfiles.mockResolvedValue(savedRows(later));
  view.rerender(false);
  await waitFor(() => expect(view.result.current.profiles[row.id]).toBe(later));
  expect(connection.profileReads).toHaveBeenCalledTimes(2);
});

test("a warm sidebar alias stays visible while the same mention waits for signed authority", async () => {
  const connection = account();
  const held = deferred<(typeof member)[]>();
  connection.readSavedProfiles.mockResolvedValue(rows);
  connection.profileReads.mockReturnValue(held.promise);
  const view = renderHook(() =>
    useWorkspaceProfiles(
      connection,
      { ids: [], usernames: [member.username], mentions: [member.username] },
      true,
      sessionIssue,
    ),
  );
  try {
    await waitFor(() => expect(connection.profileReads).toHaveBeenCalledOnce());
    expect(view.result.current.usernames).toEqual({ member: member.id });
    expect(view.result.current).toHaveProperty("mentionUsernames", {});
    await act(async () => held.resolve([member]));
    expect(view.result.current.usernames).toEqual({ member: member.id });
    expect(view.result.current).toHaveProperty("mentionUsernames", {
      member: member.id,
    });
  } finally {
    await act(async () => held.resolve([]));
  }
});

test("reopening a mention shows the confirmed owner while a background lookup checks for a replacement", async () => {
  const connection = account();
  const held = deferred<(typeof member)[]>();
  const replacement = { ...member, id: "r".repeat(26) };
  connection.readSavedProfiles.mockResolvedValue(rows);
  connection.profileReads
    .mockResolvedValueOnce([member])
    .mockReturnValueOnce(held.promise);
  const view = renderHook(
    (visible: boolean) =>
      useWorkspaceProfiles(
        connection,
        {
          ids: [],
          usernames: [member.username],
          mentions: visible ? [member.username] : [],
        },
        true,
        sessionIssue,
      ),
    { initialProps: true },
  );
  try {
    await waitFor(() => expect(connection.profileReads).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(view.result.current.usernames).toEqual({ member: member.id }),
    );
    view.rerender(false);
    expect(view.result.current.usernames).toEqual({ member: member.id });
    expect(connection.profileReads).toHaveBeenCalledOnce();
    view.rerender(true);
    await waitFor(() =>
      expect(connection.profileReads).toHaveBeenCalledTimes(2),
    );
    expect(view.result.current.usernames).toEqual({ member: member.id });
    expect(view.result.current).toHaveProperty("mentionUsernames", {
      member: member.id,
    });
    connection.readSavedProfiles.mockResolvedValue({
      profiles: { [replacement.id]: replacement },
      usernames: { member: replacement.id },
    });
    await act(async () => held.resolve([replacement]));
    expect(view.result.current).toHaveProperty("mentionUsernames", {
      member: replacement.id,
    });
  } finally {
    await act(async () => held.resolve([]));
  }
});

test("a hidden mention changes owner only after revalidation, including a delayed old grant", async () => {
  const connection = account();
  const authors = accountProfilesFor(connection.lifetime);
  authors.setMentionReader(true);
  const replacement = { ...member, id: "n".repeat(26) };
  const held = deferred<(typeof member)[]>();
  connection.readSavedProfiles.mockResolvedValue(rows);
  connection.profileReads
    .mockResolvedValueOnce([member])
    .mockReturnValueOnce(held.promise);
  const view = renderHook(
    (visible: boolean) =>
      useWorkspaceProfiles(
        connection,
        { ids: [], usernames: [], mentions: visible ? ["member"] : [] },
        true,
        sessionIssue,
      ),
    { initialProps: true },
  );
  await waitFor(() =>
    expect(view.result.current.mentionUsernames?.member).toBe(member.id),
  );
  view.rerender(false);
  const late = authors.begin([member.id]);
  act(() => {
    authors.invalidateMentions(replacement.id, "member");
    late.observeMentionClaims({ member: member.id }, 2n);
    late.publish(
      [member.id],
      () => ({ ...member, nameObservation: "2" }),
      "server",
    );
    late.stop();
  });
  expect(connection.profileReads).toHaveBeenCalledOnce();
  view.rerender(true);
  await waitFor(() => expect(connection.profileReads).toHaveBeenCalledTimes(2));
  expect(view.result.current.mentionUsernames?.member).toBeUndefined();
  connection.readSavedProfiles.mockResolvedValue({
    profiles: { [replacement.id]: replacement },
    usernames: { member: replacement.id },
    ownershipRevision: "3",
  });
  await act(async () => held.resolve([replacement]));
  await waitFor(() =>
    expect(view.result.current.mentionUsernames?.member).toBe(replacement.id),
  );
});

test("a rename crossing the first username batch invalidates the match and its saved echo", async () => {
  const connection = account();
  const authors = accountProfilesFor(connection.lifetime);
  authors.setMentionReader(true);
  connection.readSavedProfiles.mockResolvedValue(rows);
  const old = deferred<(typeof member)[]>();
  const fresh = deferred<(typeof member)[]>();
  connection.profileReads
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(fresh.promise);
  const view = renderHook(() =>
    useWorkspaceProfiles(
      connection,
      { ids: [], usernames: [], mentions: ["member"] },
      true,
      sessionIssue,
    ),
  );
  await waitFor(() => expect(connection.profileReads).toHaveBeenCalledOnce());
  act(() => authors.invalidateMentions(member.id, "renamed"));
  await act(async () => old.resolve([member]));
  await waitFor(() => expect(connection.profileReads).toHaveBeenCalledTimes(2));
  expect(view.result.current.mentionUsernames?.member).toBeUndefined();
  await act(async () => fresh.resolve([]));
  expect(view.result.current.mentionUsernames?.member).toBeUndefined();
});

test("checked punctuation survives a team remount until a directory change", async () => {
  const connection = account();
  const authors = accountProfilesFor(connection.lifetime);
  authors.setMentionReader(true);
  connection.readSavedProfiles.mockResolvedValue(rows);
  const held = deferred<(typeof member)[]>();
  connection.profileReads
    .mockResolvedValueOnce([member])
    .mockReturnValueOnce(held.promise);
  const mount = () =>
    renderHook(() =>
      useWorkspaceProfiles(
        connection,
        { ids: [], usernames: [], mentions: ["member", "member."] },
        true,
        sessionIssue,
      ),
    );
  const first = mount();
  await waitFor(() =>
    expect(first.result.current.mentionUsernames?.member).toBe(member.id),
  );
  expect(first.result.current.unmatchedMentions?.has("member.")).toBe(true);
  first.unmount();
  authors.setMentionReader(false);
  authors.setMentionReader(true);
  const second = mount();
  expect(second.result.current.unmatchedMentions?.has("member.")).toBe(true);
  await act(async () => {});
  expect(connection.profileReads).toHaveBeenCalledOnce();
  act(() => authors.invalidateMissingMentions());
  await waitFor(() => expect(connection.profileReads).toHaveBeenCalledTimes(2));
  expect(second.result.current.unmatchedMentions?.has("member.")).toBe(false);
  await act(async () => held.resolve([]));
  expect(second.result.current.unmatchedMentions?.has("member.")).toBe(true);
});
