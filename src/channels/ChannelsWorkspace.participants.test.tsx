import {
  type Connection,
  deferred,
  mount,
  rowActions,
} from "./workspace-thread-mount.test-utils.tsx";

// Install the native mocks before importing Tauri.

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { FetchError, ResponseError } from "../../vendor/mattermost/index.js";
import { isMobile } from "../build-platform.ts";
import { accountProfilesFor } from "../mattermost/account-profile-observations.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import type { projectTeamSidebar } from "../mattermost/team-sidebar.ts";
import { fixtureClipboard } from "./workspace-dom.test-utils.ts";
import {
  design,
  foreign,
  general,
  reply,
  root,
  secondRoot,
  team,
  userId,
} from "./workspace-thread.test-utils.ts";
import {
  fixtureReaction,
  liveWorkspace,
  mockPointerHit,
  openReactionHint,
} from "./workspace-thread-actions.test-utils.tsx";

test("hover and the participant list share one lookup for an uncached reactor", async () => {
  const person = channelProfile({
    id: foreign,
    username: "reactor",
    firstName: "Hidden reactor",
  });
  const pending = deferred<(typeof person)[]>();
  const account = mount(true, true, {
    directProfile: channelProfile({ id: "n".repeat(26), username: "neighbor" }),
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [
      fixtureReaction(root.id, "heart"),
      fixtureReaction(root.id, "heart", foreign),
    ],
  });
  account.refreshSavedProfiles.mockImplementation(({ ids }) =>
    ids.includes(foreign) ? pending.promise : Promise.resolve([]),
  );
  const counter = await screen.findByRole("button", {
    name: "Reaction heart, 2: You",
  });
  const requests = () =>
    account.refreshSavedProfiles.mock.calls.filter(([{ ids }]) =>
      ids.includes(foreign),
    );
  expect(requests()).toHaveLength(0);
  openReactionHint(counter);
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0][0]).toEqual({ ids: [foreign], usernames: [] });
  fireEvent.contextMenu(counter);
  const roster = within(
    await screen.findByRole("dialog", { name: "Reaction participants" }),
  );
  expect(roster.getByText("You")).toBeTruthy();
  expect(roster.queryByText("1 more")).toBeNull();
  expect(counter.dataset.tooltip).toBe("You");
  const tab = roster.getByRole("tab");
  expect(document.activeElement).toBe(tab);
  await act(async () => pending.resolve([person]));
  expect(
    roster.getByRole("button", { name: "Hidden reactor @reactor" }),
  ).toBeTruthy();
  expect(counter.dataset.tooltip).toBe("You and Hidden reactor");
  expect(requests()).toHaveLength(1);
  expect(document.activeElement).toBe(tab);
});

test.each(["before", "after"] as const)(
  "a new channel can request a participant %s network dispatch",
  async (join) => {
    const person = channelProfile({ id: foreign, username: "shared-reactor" });
    const other = channelProfile({
      id: "n".repeat(26),
      username: "wave-reactor",
    });
    const designPostId = "v".repeat(26);
    const pending =
      deferred<Awaited<ReturnType<Connection["readSavedProfiles"]>>>();
    const heart = deferred<(typeof person)[]>();
    const wave = deferred<(typeof person)[]>();
    const account = mount(true, true, {
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [
        fixtureReaction(root.id, "heart", person.id),
        fixtureReaction(root.id, "heart", other.id),
      ],
    });
    const read = account.readChannelWindow.getMockImplementation();
    if (!read) throw Error("Missing channel timeline fixture");
    account.readChannelWindow.mockImplementation(async (query) =>
      query.channelId === design
        ? {
            posts: [
              {
                ...root,
                id: designPostId,
                channelId: design,
                rootId: null,
                messageSource: null,
                message: "Design reaction",
                reactions: [
                  {
                    ...fixtureReaction(designPostId, "heart", person.id),
                    channelId: design,
                  },
                  {
                    ...fixtureReaction(designPostId, "wave", other.id),
                    channelId: design,
                  },
                ],
              },
            ],
            older: { kind: "end" },
            newer: { kind: "end" },
            firstInaccessiblePostTime: 0,
          }
        : read(query),
    );
    account.readSavedProfiles.mockImplementation(({ ids }) =>
      ids.includes(person.id)
        ? pending.promise
        : Promise.resolve({ profiles: {}, usernames: {} }),
    );
    account.refreshSavedProfiles.mockImplementation(({ ids }) => {
      if (ids.includes(person.id)) return heart.promise;
      if (ids.includes(other.id)) return wave.promise;
      return Promise.resolve([]);
    });
    const requests = () =>
      account.refreshSavedProfiles.mock.calls
        .map(([query]) => query.ids)
        .filter((ids) => ids.includes(person.id) || ids.includes(other.id));
    const generalBadge = await screen.findByRole("button", {
      name: "Reaction heart, 2",
    });
    openReactionHint(generalBadge);
    const localReads = () =>
      account.readSavedProfiles.mock.calls.filter(([{ ids }]) =>
        ids.includes(person.id),
      );
    await waitFor(() => expect(localReads()).toHaveLength(1));
    expect(localReads()[0][0].ids).toEqual(
      expect.arrayContaining([person.id, other.id]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    const panel = within(await screen.findByRole("main", { name: "Design" }));
    fireEvent.contextMenu(
      await panel.findByRole("button", { name: "Reaction heart, 1" }),
    );
    const roster = () =>
      within(screen.getByRole("dialog", { name: "Reaction participants" }));
    expect(
      roster().getByRole("tab", { name: ":heart: (1)" }).ariaSelected,
    ).toBe("true");
    expect(localReads()).toHaveLength(1);
    await act(async () => pending.resolve({ profiles: {}, usernames: {} }));
    await waitFor(() => expect(requests()).toEqual([[person.id]]));
    if (join === "before") {
      await act(async () => heart.resolve([person]));
      expect(
        await roster().findByRole("button", {
          name: "shared-reactor @shared-reactor",
        }),
      ).toBeTruthy();
      expect(requests()).toEqual([[person.id]]);
    } else {
      fireEvent.click(roster().getByRole("tab", { name: ":wave: (1)" }));
      await waitFor(() =>
        expect(requests()).toEqual([[person.id], [other.id]]),
      );
      await act(async () => heart.resolve([person]));
      fireEvent.click(roster().getByRole("button", { name: "Close" }));
      fireEvent.contextMenu(
        panel.getByRole("button", { name: "Reaction wave, 1" }),
      );
      await act(async () => wave.resolve([other]));
      expect(
        await roster().findByRole("button", {
          name: "wave-reactor @wave-reactor",
        }),
      ).toBeTruthy();
      expect(requests()).toEqual([[person.id], [other.id]]);
    }
    expect(localReads()).toHaveLength(1);
  },
);

test("an unrelated live reaction preserves a failed profile lookup in the open hint", async () => {
  const heart = fixtureReaction(root.id, "heart", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [heart],
  });
  const counter = await screen.findByRole("button", {
    name: "Reaction heart, 1",
  });
  openReactionHint(counter);
  await waitFor(() => expect(counter.dataset.tooltip).toBe("Participants: 1"));
  const requests = () =>
    account.refreshSavedProfiles.mock.calls.filter(([{ ids }]) =>
      ids.includes(foreign),
    );
  expect(requests()).toHaveLength(1);
  await act(async () =>
    account.publishReaction(root.id, [heart, fixtureReaction(root.id, "wave")]),
  );
  expect(
    screen.getByRole("button", { name: /^Reaction wave, 1\b/ }),
  ).toBeTruthy();
  expect(counter.dataset.tooltip).toBe("Participants: 1");
  expect(requests()).toHaveLength(1);
});

test.each(["mouse", "keyboard"] as const)(
  "the open %s hint loads a new reactor until dismissed",
  async (input) => {
    const heart = fixtureReaction(root.id, "heart", foreign);
    const person = channelProfile({
      id: "n".repeat(26),
      username: "new-reactor",
    });
    const pending = deferred<(typeof person)[]>();
    const later = fixtureReaction(root.id, "heart", "l".repeat(26));
    const account = mount(true, true, {
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [heart],
    });
    account.refreshSavedProfiles.mockImplementation(({ ids }) =>
      ids.includes(person.id) ? pending.promise : Promise.resolve([]),
    );
    const counter = await screen.findByRole("button", {
      name: "Reaction heart, 1",
    });
    openReactionHint(counter, input);
    const tooltip = document.querySelector<HTMLElement>(".text-tooltip");
    await waitFor(() => {
      expect(tooltip?.hidden).toBe(false);
      expect(tooltip?.textContent).toBe("Participants: 1");
    });
    const added = fixtureReaction(root.id, "heart", person.id);
    await act(async () => account.publishReaction(root.id, [heart, added]));
    expect(tooltip?.hidden).toBe(false);
    expect(tooltip?.textContent).toBe("Participants: 1");
    await act(async () => pending.resolve([person]));
    await waitFor(() => {
      expect(tooltip?.hidden).toBe(false);
      expect(tooltip?.textContent).toBe("new-reactor and 1 more");
    });
    fireEvent.keyDown(counter, { key: "Escape" });
    expect(tooltip?.hidden).toBe(true);
    await act(async () =>
      account.publishReaction(root.id, [heart, added, later]),
    );
    expect(
      account.refreshSavedProfiles.mock.calls.some(([{ ids }]) =>
        ids.includes(later.userId),
      ),
    ).toBe(false);
  },
);

test("the roster keeps the anonymous row while checking a new reactor", async () => {
  const person = channelProfile({
    id: "n".repeat(26),
    username: "new-reactor",
  });
  const pending = deferred<(typeof person)[]>();
  const heart = fixtureReaction(root.id, "heart", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [heart],
  });
  account.refreshSavedProfiles.mockImplementation(({ ids }) =>
    ids.includes(person.id) ? pending.promise : Promise.resolve([]),
  );
  const counter = await screen.findByRole("button", {
    name: "Reaction heart, 1",
  });
  fireEvent.contextMenu(counter);
  const roster = within(
    await screen.findByRole("dialog", { name: "Reaction participants" }),
  );
  expect(await roster.findByText("1 more")).toBeTruthy();
  await act(async () =>
    account.publishReaction(root.id, [
      heart,
      fixtureReaction(root.id, "heart", person.id),
    ]),
  );
  expect(roster.getByText("1 more")).toBeTruthy();
  expect(roster.queryByText("2 more")).toBeNull();
  await act(async () => pending.resolve([person]));
  expect(
    roster.getByRole("button", { name: "new-reactor @new-reactor" }),
  ).toBeTruthy();
  expect(roster.getByText("1 more")).toBeTruthy();
});

test.each(["before", "after"] as const)(
  "returning to an emoji tab counts failures received %s leaving it",
  async (finish) => {
    const first = channelProfile({ id: foreign, username: "heart-reactor" });
    const second = channelProfile({
      id: "n".repeat(26),
      username: "wave-reactor",
    });
    const initial = deferred<(typeof first)[]>();
    const retry = deferred<(typeof first)[]>();
    const account = mount(true, true, {
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [
        fixtureReaction(root.id, "heart", first.id),
        fixtureReaction(root.id, "wave", second.id),
      ],
    });
    let heartReads = 0;
    account.refreshSavedProfiles.mockImplementation(({ ids }) => {
      if (ids.includes(second.id)) return Promise.resolve([second]);
      if (ids.includes(first.id))
        return ++heartReads === 1 ? initial.promise : retry.promise;
      return Promise.resolve([]);
    });
    const counter = await screen.findByRole("button", {
      name: "Reaction heart, 1",
    });
    fireEvent.contextMenu(counter);
    const roster = within(
      await screen.findByRole("dialog", { name: "Reaction participants" }),
    );
    await waitFor(() => expect(heartReads).toBe(1));
    if (finish === "before") {
      await act(async () => initial.resolve([]));
      expect(roster.getByText("1 more")).toBeTruthy();
    }
    fireEvent.click(roster.getByRole("tab", { name: ":wave: (1)" }));
    expect(
      await roster.findByRole("button", { name: "wave-reactor @wave-reactor" }),
    ).toBeTruthy();
    if (finish === "after") await act(async () => initial.resolve([]));
    fireEvent.click(roster.getByRole("tab", { name: ":heart: (1)" }));
    await waitFor(() => expect(heartReads).toBe(2));
    expect(roster.getByText("1 more")).toBeTruthy();
    await act(async () => retry.resolve([first]));
    expect(roster.queryByText("1 more")).toBeNull();
    expect(
      roster.getByRole("button", { name: "heart-reactor @heart-reactor" }),
    ).toBeTruthy();
  },
);

test("the roster counts completed lookups while a different request is still pending", async () => {
  const person = channelProfile({
    id: "n".repeat(26),
    username: "new-reactor",
  });
  const pending = deferred<(typeof person)[]>();
  const heart = fixtureReaction(root.id, "heart", foreign);
  const added = fixtureReaction(root.id, "heart", person.id);
  const later = fixtureReaction(root.id, "heart", "l".repeat(26));
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [heart],
  });
  account.refreshSavedProfiles.mockImplementation(({ ids }) =>
    ids.includes(person.id) ? pending.promise : Promise.resolve([]),
  );
  const counter = await screen.findByRole("button", {
    name: "Reaction heart, 1",
  });
  fireEvent.contextMenu(counter);
  const roster = within(
    await screen.findByRole("dialog", { name: "Reaction participants" }),
  );
  expect(await roster.findByText("1 more")).toBeTruthy();
  await act(async () => account.publishReaction(root.id, [heart, added]));
  await act(async () =>
    account.publishReaction(root.id, [heart, added, later]),
  );
  const laterReads = account.refreshSavedProfiles.mock.calls.filter(
    ([{ ids }]) => ids.includes(later.userId),
  );
  expect(laterReads).toHaveLength(1);
  expect(laterReads[0][0].ids).toEqual([later.userId]);
  expect(
    account.refreshSavedProfiles.mock.calls.filter(([{ ids }]) =>
      ids.includes(foreign),
    ),
  ).toHaveLength(1);
  expect(await roster.findByText("2 more")).toBeTruthy();
  await act(async () => pending.resolve([person]));
  expect(
    roster.getByRole("button", { name: "new-reactor @new-reactor" }),
  ).toBeTruthy();
  expect(roster.getByText("2 more")).toBeTruthy();
});

test.each(["omission", "error"] as const)(
  "later profile batches still complete after a first-batch %s",
  async (result) => {
    const ids = Array.from({ length: 101 }, (_, index) =>
      `batchreactor${String(index).padStart(3, "0")}`.padEnd(26, "a"),
    );
    const last = channelProfile({ id: ids[100], username: "last-reactor" });
    const pending = deferred<(typeof last)[]>();
    const account = mount(true, true, {
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: ids.map((id) => fixtureReaction(root.id, "heart", id)),
    });
    account.refreshSavedProfiles.mockImplementation(async ({ ids }) => {
      if (ids.length === 1 && ids[0] === last.id) return pending.promise;
      if (ids.length > 1 && result === "error")
        throw new ResponseError(new Response(null, { status: 500 }));
      return [];
    });
    const counter = await screen.findByRole("button", {
      name: "Reaction heart, 101",
    });
    fireEvent.contextMenu(counter);
    const roster = within(
      await screen.findByRole("dialog", { name: "Reaction participants" }),
    );
    expect(await roster.findByText("100 more")).toBeTruthy();
    const reads = account.refreshSavedProfiles.mock.calls
      .map(([query]) => query.ids)
      .filter((requested) => requested.some((id) => ids.includes(id)));
    expect(reads).toHaveLength(2);
    expect(reads).toContainEqual(ids.slice(0, 100));
    expect(reads).toContainEqual([last.id]);
    await act(async () => pending.resolve([last]));
    expect(
      roster.getByRole("button", { name: "last-reactor @last-reactor" }),
    ).toBeTruthy();
    expect(roster.getByText("100 more")).toBeTruthy();
  },
);

test("the open reaction hint retains its first names above the profile cache limit", async () => {
  const people = Array.from({ length: 420 }, (_, index) =>
    channelProfile({
      id: `reactor${index}`.padEnd(26, "a"),
      username: `reactor-${index}`,
    }),
  );
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: people.map(({ id }) => fixtureReaction(root.id, "heart", id)),
  });
  account.refreshSavedProfiles.mockImplementation(async ({ ids }) =>
    people.filter(({ id }) => ids.includes(id)),
  );
  const counter = await screen.findByRole("button", {
    name: "Reaction heart, 420",
  });
  openReactionHint(counter);
  const tooltip = document.querySelector<HTMLElement>(".text-tooltip");
  await waitFor(() => {
    expect(tooltip?.hidden).toBe(false);
    expect(tooltip?.textContent).toMatch(/^reactor-0, reactor-1, /);
    expect(tooltip?.textContent).toMatch(/reactor-31 and 388 more$/);
  });
  const names = people.map(({ username }) => username).join(", ");
  expect(counter.getAttribute("aria-label")).toBe(
    `Reaction heart, 420: ${names}`,
  );
  const cached = accountProfilesFor(account.lifetime).select(
    people.map(({ id }) => id),
  );
  expect(cached().size).toBe(420);
  fireEvent.keyDown(counter, { key: "Escape" });
  expect(cached().size).toBeLessThan(420);
});

test("an offline reaction keeps its anonymous count while the saved profile is read", async () => {
  const person = channelProfile({ id: foreign, username: "saved-reactor" });
  const pending =
    deferred<Awaited<ReturnType<Connection["readSavedProfiles"]>>>();
  const account = mount(true, false, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [fixtureReaction(root.id, "heart", foreign)],
  });
  account.readSavedProfiles.mockImplementation(({ ids }) =>
    ids.includes(foreign)
      ? pending.promise
      : Promise.resolve({ profiles: {}, usernames: {} }),
  );
  const counter = await screen.findByLabelText("Reaction heart, 1: 1 more");
  openReactionHint(counter);
  const tooltip = document.querySelector<HTMLElement>(".text-tooltip");
  await waitFor(() => {
    expect(tooltip?.hidden).toBe(false);
    expect(tooltip?.textContent).toBe("Participants: 1");
  });
  fireEvent.contextMenu(counter);
  const roster = within(
    await screen.findByRole("dialog", { name: "Reaction participants" }),
  );
  expect(roster.getByText("1 more")).toBeTruthy();
  await act(async () =>
    pending.resolve({
      profiles: { [foreign]: person },
      usernames: { [person.username]: foreign },
    }),
  );
  expect(
    roster.getByRole("button", { name: "saved-reactor @saved-reactor" }),
  ).toBeTruthy();
  expect(account.refreshSavedProfiles).not.toHaveBeenCalled();
});

test.each([
  { finish: "before", found: true, reopen: false },
  { finish: "after", found: true, reopen: false },
  { finish: "after", found: false, reopen: false },
  { finish: "after", found: true, reopen: true },
] as const)(
  "a roster retries once when the old profile lookup finishes $finish reconnect (profile found: $found, reopened: $reopen)",
  async ({ finish, found, reopen }) => {
    const person = channelProfile({
      id: foreign,
      username: "returning-reactor",
    });
    const pending = deferred<(typeof person)[]>();
    const account = mount(true, true, {
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [fixtureReaction(root.id, "heart", foreign)],
    });
    let requests = 0;
    account.refreshSavedProfiles.mockImplementation(({ ids }) => {
      if (!ids.includes(foreign)) return Promise.resolve([]);
      return ++requests === 1
        ? pending.promise
        : Promise.resolve(found ? [person] : []);
    });
    const counter = await screen.findByRole("button", {
      name: "Reaction heart, 1",
    });
    fireEvent.contextMenu(counter);
    const roster = () =>
      within(screen.getByRole("dialog", { name: "Reaction participants" }));
    await waitFor(() => expect(requests).toBe(1));
    if (reopen)
      fireEvent.click(roster().getByRole("button", { name: "Close" }));
    await act(async () => account.setOnline(false));
    const fail = () =>
      act(async () => pending.reject(new TypeError("Network unavailable")));
    if (finish === "before") await fail();
    await act(async () => account.setOnline(true));
    if (reopen)
      fireEvent.contextMenu(
        await screen.findByRole("button", { name: "Reaction heart, 1" }),
      );
    if (finish === "after") {
      expect(requests).toBe(1);
      await fail();
    }

    await waitFor(() => expect(requests).toBe(2));
    if (found) {
      expect(
        await roster().findByRole("button", {
          name: "returning-reactor @returning-reactor",
        }),
      ).toBeTruthy();
    } else {
      expect(await roster().findByText("1 more")).toBeTruthy();
      expect(requests).toBe(2);
    }
  },
);

test("switching reaction tabs retries a failed lookup for the same participant", async () => {
  const person = channelProfile({ id: foreign, username: "reactor" });
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [
      fixtureReaction(root.id, "heart", foreign),
      fixtureReaction(root.id, "wave", foreign),
    ],
  });
  let requests = 0;
  account.refreshSavedProfiles.mockImplementation(async ({ ids }) => {
    if (!ids.includes(foreign)) return [];
    if (++requests === 1) throw new TypeError("Network unavailable");
    return [person];
  });
  const counter = await screen.findByRole("button", {
    name: "Reaction heart, 1",
  });
  fireEvent.contextMenu(counter);
  const roster = within(
    await screen.findByRole("dialog", { name: "Reaction participants" }),
  );
  expect(await roster.findByText("1 more")).toBeTruthy();
  fireEvent.click(roster.getByRole("tab", { name: ":wave: (1)" }));
  expect(
    await roster.findByRole("button", { name: "reactor @reactor" }),
  ).toBeTruthy();
  expect(requests).toBe(2);
});

test("a failed thread participant lookup counts the missing profile and retries on reopen", async () => {
  const person = channelProfile({
    id: foreign,
    username: "thread-reactor",
    firstName: "Thread reactor",
  });
  const pending = deferred<(typeof person)[]>();
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [fixtureReaction(reply.id, "heart", foreign)],
  });
  let requests = 0;
  account.refreshSavedProfiles.mockImplementation(({ ids }) => {
    if (!ids.includes(foreign)) return Promise.resolve([]);
    return ++requests === 1 ? pending.promise : Promise.resolve([person]);
  });
  fireEvent.click(await screen.findByRole("button", { name: /1 reply/ }));
  const counter = await screen.findByRole("button", {
    name: "Reaction heart, 1",
  });
  fireEvent.keyDown(counter, { key: "F10", shiftKey: true });
  const roster = () =>
    within(screen.getByRole("dialog", { name: "Reaction participants" }));
  await waitFor(() => expect(requests).toBe(1));
  expect(roster().queryByText("1 more")).toBeNull();
  await act(async () => pending.reject(new TypeError("Network unavailable")));
  expect(roster().getByText("1 more")).toBeTruthy();
  fireEvent.click(roster().getByRole("button", { name: "Close" }));
  fireEvent.keyDown(counter, { key: "F10", shiftKey: true });
  expect(
    await roster().findByRole("button", {
      name: "thread-reactor @thread-reactor",
    }),
  ).toBeTruthy();
  expect(roster().queryByText("1 more")).toBeNull();
  expect(requests).toBe(2);
});

test("a visible archived counter opens the list without making a write", async () => {
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    archived: true,
    reactions: [
      fixtureReaction(root.id, "heart"),
      fixtureReaction(root.id, "heart", foreign),
      fixtureReaction(root.id, "wave", foreign),
    ],
  });
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing archived message");
  expect(
    within(row).getByRole("img", { name: "Reaction heart, 2: You" }),
  ).toBeTruthy();
  expect(row.querySelector(".post-reaction-palette")).toBeNull();
  fireEvent.click(
    within(row).getByRole("button", { name: /^Message actions/ }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Reaction participants" }),
  );
  const people = within(
    await screen.findByRole("dialog", { name: "Reaction participants" }),
  );
  expect(people.getByText("You")).toBeTruthy();
  fireEvent.click(people.getByRole("tab", { name: ":wave: (1)" }));
  expect(await people.findByText("1 more")).toBeTruthy();
  expect(people.queryByText("You")).toBeNull();
  expect(account.readPostReactions).not.toHaveBeenCalled();
  expect(account.addOwnReaction).not.toHaveBeenCalled();
});

test("holding a channel message opens its actions while scroll pagination is enabled", async () => {
  mount(true, true);
  const body = await screen.findByText(root.message);
  mockPointerHit(() => body);
  const touch = { pointerType: "touch", pointerId: 7, isPrimary: true };
  fireEvent.pointerDown(body, touch);
  expect(
    await screen.findByRole("dialog", { name: "Message actions" }),
  ).toBeTruthy();
  fireEvent.pointerUp(body, touch);
});

test("releasing the long press cannot select the person underneath it", async () => {
  const first = channelProfile({
    id: foreign,
    username: "first",
    firstName: "First name",
  });
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    directProfile: first,
    rootAuthor: foreign,
    reactions: [fixtureReaction(root.id, "heart", foreign)],
  });
  const badge = await screen.findByRole("button", { name: /^Reaction heart,/ });
  const touch = { pointerType: "touch", pointerId: 7, isPrimary: true };
  mockPointerHit(() => badge);
  fireEvent.pointerDown(badge, touch);
  const dialog = await screen.findByRole("dialog", {
    name: "Reaction participants",
  });
  fireEvent.pointerUp(badge, touch);
  const participant = within(dialog).getByRole("button", {
    name: /First name/,
  });
  fireEvent.click(participant, { detail: 1 });
  expect(dialog.getAttribute("aria-label")).toBe("Reaction participants");
  expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
  expect(account.addOwnReaction).not.toHaveBeenCalled();
  expect(account.removeOwnReaction).not.toHaveBeenCalled();

  fireEvent.pointerDown(participant, { ...touch, pointerId: 8 });
  fireEvent.pointerUp(participant, { ...touch, pointerId: 8 });
  fireEvent.click(participant, { detail: 1 });
  expect(await screen.findByRole("dialog", { name: "Profile" })).toBeTruthy();
});

test("the participant card selects an exact ID, returns to a neighbor, and opens that person's conversation", async () => {
  const neighbor = "n".repeat(26);
  const person = (id: string, username: string) =>
    channelProfile({ id, username, firstName: "Same name" });
  const first = person(foreign, "first");
  const other = person(neighbor, "second");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    directDesign: true,
    directProfile: first,
    additionalProfiles: [other],
    rootAuthor: foreign,
    second: true,
    secondAuthor: neighbor,
    reactions: [
      fixtureReaction(root.id, "heart", foreign),
      fixtureReaction(root.id, "heart", neighbor),
    ],
  });
  const held = deferred<typeof first>();
  account.refreshVisiblePerson
    .mockImplementationOnce(() => held.promise)
    .mockResolvedValueOnce(other)
    .mockResolvedValueOnce(first);
  const body = await screen.findByText(root.message);
  const row = body.closest("article");
  if (!row) throw Error("Missing reaction source");
  const viewport = row.closest(".timeline-scroll");
  if (!viewport) throw Error("Missing reaction viewport");
  Object.defineProperty(viewport, "clientHeight", { value: 480 });
  const draft = await screen.findByRole("textbox", { name: /Message/ });
  fireEvent.change(draft, { target: { value: "Keep typing here" } });
  const counter = () => screen.getByRole("button", { name: /^Reaction heart/ });
  const list = () =>
    within(screen.getByRole("dialog", { name: "Reaction participants" }));
  fireEvent.keyDown(counter(), { key: "F10", shiftKey: true });
  const opened = await screen.findByRole("button", {
    name: "Same name @first",
  });
  fireEvent.click(opened);
  expect(
    screen
      .getByRole("dialog", { name: "Profile" })
      .hasAttribute("data-profile-anchor"),
  ).toBe(!isMobile);
  const profile = () => within(screen.getByRole("dialog", { name: "Profile" }));
  expect(profile().getByText("@first")).toBeTruthy();
  expect(
    profile()
      .getByRole("button", { name: "Send message" })
      .getAttribute("aria-disabled"),
  ).toBeNull();
  expect(account.refreshVisiblePerson).toHaveBeenCalledWith(
    foreign,
    expect.any(AbortSignal),
  );

  await act(async () =>
    account.publishReaction(root.id, [
      fixtureReaction(root.id, "heart", neighbor),
    ]),
  );
  expect(profile().getByText("@first")).toBeTruthy();
  await waitFor(() =>
    expect(counter().getAttribute("aria-label")).toMatch(/^Reaction heart, 1/),
  );
  fireEvent.keyDown(window, { key: "Escape" });
  const next = list().getByRole("button", { name: "Same name @second" });
  expect(document.activeElement).toBe(next);
  expect(account.refreshVisiblePerson.mock.calls[0][1]?.aborted).toBe(true);
  fireEvent.click(next);
  expect(profile().getByText("@second")).toBeTruthy();
  await act(async () => held.resolve(first));
  expect(profile().queryByText("@first")).toBeNull();
  expect(account.refreshVisiblePerson).toHaveBeenLastCalledWith(
    neighbor,
    expect.any(AbortSignal),
  );
  fireEvent.click(profile().getByRole("button", { name: "Back" }));
  expect(document.activeElement).toBe(
    list().getByRole("button", { name: "Same name @second" }),
  );
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(counter());
  expect(draft).toHaveProperty("value", "Keep typing here");

  await act(async () =>
    account.publishReaction(root.id, [
      fixtureReaction(root.id, "heart", foreign),
      fixtureReaction(root.id, "heart", neighbor),
    ]),
  );
  fireEvent.keyDown(counter(), { key: "F10", shiftKey: true });
  fireEvent.click(list().getByRole("button", { name: "Same name @first" }));
  fireEvent.click(profile().getByRole("button", { name: "Send message" }));
  await waitFor(() =>
    expect(account.selectSidebarChannel).toHaveBeenCalledWith(team.id, design),
  );
  expect(account.openRecipientConversation).not.toHaveBeenCalled();
});

test("an emptied emoji tab returns to the first available tab after the profile closes", async () => {
  const person = channelProfile({
    id: foreign,
    username: "known",
    firstName: "Known person",
  });
  const remaining = fixtureReaction(root.id, "wave");
  const account = mount(true, true, {
    rootAuthor: foreign,
    directProfile: person,
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [fixtureReaction(root.id, "heart", foreign), remaining],
  });
  account.refreshVisiblePerson.mockResolvedValue(person);
  const heart = await screen.findByRole("button", { name: /^Reaction heart/ });
  const viewport = heart.closest(".timeline-scroll");
  if (!viewport) throw Error("Missing reaction viewport");
  Object.defineProperty(viewport, "clientHeight", { value: 480 });
  fireEvent.keyDown(heart, { key: "F10", shiftKey: true });
  fireEvent.click(
    await screen.findByRole("button", { name: "Known person @known" }),
  );
  await act(async () => account.publishReaction(root.id, [remaining]));
  await waitFor(() => expect(heart.isConnected).toBe(false));
  expect(screen.getByRole("heading", { name: "Known person" })).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  const dialog = within(
    screen.getByRole("dialog", { name: "Reaction participants" }),
  );
  const wave = dialog.getByRole("tab", { name: ":wave: (1)" });
  expect(wave.getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(wave);
});

test.each([403, 404])(
  "the participant card clears an exact %s without enabling a conversation",
  async (status) => {
    const person = channelProfile({
      id: foreign,
      username: "known",
      firstName: "Cached name",
    });
    const account = mount(true, true, {
      rootAuthor: foreign,
      directProfile: person,
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [fixtureReaction(root.id, "heart", foreign)],
    });
    const pending = deferred<typeof person>();
    account.refreshVisiblePerson.mockImplementationOnce(() => pending.promise);
    const counter = await screen.findByRole("button", {
      name: /^Reaction heart, 1/,
    });
    fireEvent.keyDown(counter, { key: "F10", shiftKey: true });
    const roster = () =>
      within(screen.getByRole("dialog", { name: "Reaction participants" }));
    roster().getByRole("tabpanel").scrollTop = 117;
    fireEvent.click(
      await screen.findByRole("button", { name: "Cached name @known" }),
    );
    const profile = within(screen.getByRole("dialog", { name: "Profile" }));
    expect(profile.getByText("@known")).toBeTruthy();
    profile.getByRole("button", { name: "Send message" }).focus();
    await act(async () =>
      pending.reject(new ResponseError(new Response(null, { status }))),
    );
    expect(document.activeElement).toBe(
      profile.getByRole("heading", { name: "Profile unavailable" }),
    );
    expect(profile.queryByText("@known")).toBeNull();
    expect(profile.queryByRole("button", { name: "Send message" })).toBeNull();
    expect(account.openRecipientConversation).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    const retained = roster().getByText("Profile unavailable").closest("li");
    if (!retained) throw Error("Missing retained participant row");
    expect(document.activeElement).toBe(retained);
    expect(retained.tabIndex).toBe(-1);
    expect(retained.querySelector("button, img")).toBeNull();
    expect(roster().queryByText("@known")).toBeNull();
    expect(roster().queryByText("Cached name")).toBeNull();
    expect(roster().getByRole("tabpanel").scrollTop).toBe(117);
    expect(
      roster().getByRole("tab", { name: ":heart: (1)" }).ariaSelected,
    ).toBe("true");
    fireEvent.keyDown(retained, { key: "Enter" });
    fireEvent.click(retained);
    expect(account.refreshVisiblePerson).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.activeElement).toBe(counter);
  },
);

test.each([403, 404])(
  "profile retry remains focused until a confirmed %s transfers focus to the status",
  async (status) => {
    const person = channelProfile({
      id: foreign,
      username: "known",
      firstName: "Known person",
    });
    const account = mount(true, true, {
      rootAuthor: foreign,
      directProfile: person,
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [fixtureReaction(root.id, "heart", foreign)],
    });
    const pending = deferred<typeof person>();
    account.refreshVisiblePerson
      .mockRejectedValueOnce(
        new FetchError(new TypeError("fixture connection interrupted")),
      )
      .mockReturnValueOnce(pending.promise);
    fireEvent.keyDown(
      await screen.findByRole("button", { name: /^Reaction heart/ }),
      { key: "F10", shiftKey: true },
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Known person @known" }),
    );
    const profile = within(screen.getByRole("dialog", { name: "Profile" }));
    const retry = await profile.findByRole("button", {
      name: "Retry",
    });
    retry.focus();
    fireEvent.click(retry);
    expect(profile.getByRole("button", { name: "Retry" })).toBe(retry);
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(retry);
    expect(account.refreshVisiblePerson).toHaveBeenCalledTimes(2);
    await act(async () =>
      pending.reject(new ResponseError(new Response(null, { status }))),
    );
    expect(profile.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(document.activeElement).toBe(
      profile.getByRole("heading", { name: "Profile unavailable" }),
    );
    expect(profile.queryByText("@known")).toBeNull();
  },
);

test.each(["author", "mention", "reaction"] as const)(
  "a confirmed cross-source refusal prevents the held %s trigger from reopening the profile",
  async (source) => {
    const person = channelProfile({
      id: foreign,
      username: "known",
      firstName: "Known person",
      updateAt: 100,
    });
    const account = mount(true, true, {
      rootAuthor: foreign,
      directProfile: person,
      contents: { message: "Ask @known." },
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [fixtureReaction(root.id, "heart", foreign)],
    });
    if (source === "reaction") {
      fireEvent.keyDown(
        await screen.findByRole("button", { name: /^Reaction heart/ }),
        { key: "F10", shiftKey: true },
      );
    }
    const name =
      source === "author"
        ? "Known person"
        : source === "mention"
          ? "@Known person"
          : "Known person @known";
    const trigger = await screen.findByRole("button", { name });
    const denial = accountProfilesFor(account.lifetime).begin([person.id]);
    act(() => {
      denial.publish([person.id], () => undefined, "exact");
      fireEvent.click(trigger);
    });
    denial.stop();
    expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
    expect(screen.queryByRole("button", { name })).toBeNull();
    expect(account.refreshVisiblePerson).not.toHaveBeenCalled();
  },
);

test("the cold own row keeps the profile empty offline and retiring the account closes the stack", async () => {
  const account = mount(true, false, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [fixtureReaction(root.id, "heart")],
  });
  const counter = await screen.findByRole("button", {
    name: /^Reaction heart, 1/,
  });
  fireEvent.keyDown(counter, { key: "F10", shiftKey: true });
  fireEvent.click(await screen.findByRole("button", { name: "You" }));
  const profile = within(screen.getByRole("dialog", { name: "Profile" }));
  await profile.findByText("The profile will load when you reconnect");
  const edit = profile.getByRole("button", { name: "Edit profile" });
  expect(edit.getAttribute("aria-disabled")).toBe("true");
  expect(profile.queryByRole("button", { name: "Send message" })).toBeNull();
  fireEvent.click(edit);
  expect(screen.queryByRole("dialog", { name: "Edit profile" })).toBeNull();
  expect(account.openRecipientConversation).not.toHaveBeenCalled();
  expect(account.refreshVisiblePerson).not.toHaveBeenCalled();
  const pending =
    deferred<Awaited<ReturnType<Connection["refreshVisiblePerson"]>>>();
  account.refreshVisiblePerson.mockImplementationOnce(() => pending.promise);
  account.setOnline(true);
  await waitFor(() =>
    expect(account.refreshVisiblePerson).toHaveBeenCalledWith(
      userId,
      expect.any(AbortSignal),
    ),
  );
  await act(async () => account.retire());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(account.refreshVisiblePerson.mock.calls[0][1]?.aborted).toBe(true);
  await act(async () =>
    pending.resolve(channelProfile({ id: userId, username: "own" })),
  );
  expect(screen.queryByText("@own")).toBeNull();
});

test("private channel membership loss closes a pending reaction profile without reopening it", async () => {
  const person = channelProfile({
    id: foreign,
    username: "private-person",
    firstName: "Private name",
  });
  const account = mount(true, true, {
    privateChannel: true,
    rootAuthor: foreign,
    directProfile: person,
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [fixtureReaction(root.id, "heart", foreign)],
  });
  const held = deferred<typeof person>();
  account.refreshVisiblePerson.mockReturnValueOnce(held.promise);
  const counter = await screen.findByRole("button", {
    name: /^Reaction heart/,
  });
  fireEvent.keyDown(counter, { key: "F10", shiftKey: true });
  fireEvent.click(
    await screen.findByRole("button", { name: "Private name @private-person" }),
  );
  expect(
    within(screen.getByRole("dialog", { name: "Profile" })).getByText(
      "@private-person",
    ),
  ).toBeTruthy();
  const directory = await account.readTeamSidebar();
  account.readTeamSidebar.mockResolvedValue({
    selectedChannel: design,
    data: {
      ...directory.data,
      channels: directory.data.channels.filter(
        (room: ReturnType<typeof projectTeamSidebar>["channels"][number]) =>
          room.id !== general,
      ),
    },
  });
  await act(async () => account.setOnline(false));
  await act(async () => account.setOnline(true));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(account.refreshVisiblePerson.mock.calls[0][1]?.aborted).toBe(true);
  await act(async () => held.resolve(person));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("@private-person")).toBeNull();
});

test("the participant card opens a newly confirmed direct conversation with a read-only retry", async () => {
  const person = channelProfile({
    id: foreign,
    username: "direct-peer",
    firstName: "Direct peer",
  });
  const account = mount(true, true, {
    rootAuthor: foreign,
    directProfile: person,
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [fixtureReaction(root.id, "heart", foreign)],
  });
  account.refreshVisiblePerson.mockResolvedValueOnce(person);
  const counter = await screen.findByRole("button", {
    name: /^Reaction heart/,
  });
  fireEvent.keyDown(counter, { key: "F10", shiftKey: true });
  fireEvent.click(
    await screen.findByRole("button", { name: "Direct peer @direct-peer" }),
  );
  const profile = within(screen.getByRole("dialog", { name: "Profile" }));
  account.openRecipientConversation.mockResolvedValueOnce({
    kind: "applied",
    channelId: design,
    channelKind: "D",
  });
  account.refreshTeamSidebar.mockRejectedValueOnce(
    new TypeError("Fixture lost the sidebar read"),
  );
  fireEvent.click(profile.getByRole("button", { name: "Send message" }));
  const retry = await profile.findByRole("button", { name: "Retry opening" });
  expect(account.openRecipientConversation).toHaveBeenCalledWith(
    [foreign],
    expect.any(AbortSignal),
  );
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  const directory = await account.readTeamSidebar();
  account.readTeamSidebar.mockResolvedValue({
    selectedChannel: general,
    data: {
      ...directory.data,
      channels: directory.data.channels.map(
        (room: ReturnType<typeof projectTeamSidebar>["channels"][number]) =>
          room.id === design
            ? { ...room, kind: "D", name: [userId, foreign].sort().join("__") }
            : room,
      ),
    },
  });
  account.refreshTeamSidebar.mockResolvedValueOnce(true);
  fireEvent.click(retry);
  await waitFor(() =>
    expect(account.selectSidebarChannel).toHaveBeenCalledWith(team.id, design),
  );
  expect(account.openRecipientConversation).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
});

test.each(["received", "disconnected", "absent", "cancelled"])(
  "a lost direct message receipt can only read the exact recipient (%s)",
  async (outcome) => {
    const person = channelProfile({
      id: foreign,
      username: "chosen-peer",
      firstName: "Same Reader",
    });
    const account = mount(true, true, {
      rootAuthor: foreign,
      directProfile: person,
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [fixtureReaction(root.id, "heart", foreign)],
    });
    account.refreshVisiblePerson.mockResolvedValue(person);
    fireEvent.keyDown(
      await screen.findByRole("button", { name: /^Reaction heart/ }),
      {
        key: "F10",
        shiftKey: true,
      },
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Same Reader @chosen-peer" }),
    );
    const profile = within(screen.getByRole("dialog", { name: "Profile" }));
    const local = await account.readTeamSidebar();
    const row = local.data.channels.find(
      (room: ReturnType<typeof projectTeamSidebar>["channels"][number]) =>
        room.id === design,
    );
    const otherRoom = {
      ...row,
      id: "w".repeat(26),
      kind: "D",
      displayName: "Same Reader",
      name: ["n".repeat(26), userId].sort().join("__"),
    };
    const exactRoomId = "e".repeat(26);
    const correctRoom = {
      ...row,
      id: exactRoomId,
      kind: "D",
      displayName: "Same Reader",
      name: [userId, foreign].sort().join("__"),
    };
    let appliedOnServer = false;
    account.openRecipientConversation.mockImplementation(async () => {
      appliedOnServer = outcome !== "absent";
      if (outcome === "disconnected")
        throw new FetchError(new TypeError("server response lost"));
      return { kind: "unconfirmed" };
    });
    fireEvent.click(profile.getByRole("button", { name: "Send message" }));
    const check = await profile.findByRole("button", { name: "Check" });
    expect(account.openRecipientConversation).toHaveBeenCalledWith(
      [foreign],
      expect.any(AbortSignal),
    );
    expect(
      profile.getByText("Couldn’t confirm that the conversation was created."),
    ).toBeTruthy();
    expect(account.selectSidebarChannel).not.toHaveBeenCalled();
    account.refreshTeamSidebar.mockClear();
    const publish = deferred<void>();
    if (outcome !== "cancelled") publish.resolve();
    account.refreshTeamSidebar.mockImplementation(async () => {
      await publish.promise;
      account.readTeamSidebar.mockResolvedValue({
        ...local,
        data: {
          ...local.data,
          channels: [
            ...local.data.channels,
            otherRoom,
            ...(appliedOnServer ? [correctRoom] : []),
          ],
        },
      });
      return true;
    });
    fireEvent.click(check);
    await waitFor(() =>
      expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(1),
    );
    if (outcome === "absent") {
      await profile.findByText("The conversation isn’t in the updated list.");
      expect(account.selectSidebarChannel).not.toHaveBeenCalled();
      fireEvent.click(profile.getByRole("button", { name: "Check" }));
      await waitFor(() =>
        expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(2),
      );
      await profile.findByText("The conversation isn’t in the updated list.");
      expect(account.selectSidebarChannel).not.toHaveBeenCalled();
    } else if (outcome === "cancelled") {
      fireEvent.keyDown(window, { key: "Escape" });
      expect(
        screen.getByRole("dialog", { name: "Reaction participants" }),
      ).toBeTruthy();
      await act(async () => publish.resolve());
      expect(account.selectSidebarChannel).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
    } else {
      await waitFor(() =>
        expect(account.selectSidebarChannel).toHaveBeenCalledWith(
          team.id,
          exactRoomId,
        ),
      );
      expect(account.selectSidebarChannel).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
    }
    expect(account.openRecipientConversation).toHaveBeenCalledTimes(1);
  },
);

test("offline reactions retain the stored count without issuing a request", async () => {
  fixtureClipboard();
  const account = mount(true, false, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [fixtureReaction(root.id, "heart")],
  });
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing offline message");
  const heart = within(row).getByRole("button", { name: /^Reaction heart, 1/ });
  const warning = "Offline. The reaction won’t change.";
  fireEvent.click(heart);
  const first = await screen.findByText(warning);
  expect(first.hasAttribute("data-feedback-covered")).toBe(false);
  fireEvent.click(await rowActions(root.message));
  fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  await screen.findByText("Message link copied.");
  await waitFor(() =>
    expect(first.hasAttribute("data-feedback-covered")).toBe(true),
  );
  fireEvent.click(heart);
  await waitFor(() =>
    expect(
      screen.getByText(warning).hasAttribute("data-feedback-covered"),
    ).toBe(false),
  );
  expect(heart.getAttribute("aria-pressed")).toBe("true");
  expect(account.readPostReactions).not.toHaveBeenCalled();
  expect(account.removeOwnReaction).not.toHaveBeenCalled();
});

test("reaction notices schedule exact visible rows across both panes and leave the rest for opening", async () => {
  const live = liveWorkspace(true, true);
  await live.openThread();
  const main = document.querySelector<HTMLElement>(
    ".channels-conversation .timeline-scroll",
  );
  const thread = document.querySelector<HTMLElement>(".thread-feed");
  if (!main || !thread) throw Error("Missing open history");
  let secondVisible = false;
  Object.defineProperty(main, "clientHeight", { value: 120 });
  Object.defineProperty(thread, "clientHeight", { value: 120 });
  for (const pane of [main, thread]) {
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 390, 120),
    );
    for (const row of pane.querySelectorAll<HTMLElement>("[data-post-id]"))
      vi.spyOn(row, "getBoundingClientRect").mockImplementation(
        () =>
          new DOMRect(
            0,
            row.dataset.postId === secondRoot.id && !secondVisible ? 200 : 10,
            390,
            30,
          ),
      );
  }
  const rootAddress = { channelId: general, postId: root.id };
  const replyAddress = { channelId: general, postId: reply.id };
  const hiddenAddress = { channelId: general, postId: secondRoot.id };
  const otherChannel = { ...rootAddress, channelId: "z".repeat(26) };
  const target = live.target();
  const feeds = [main, thread].map((pane) =>
    vi.spyOn(pane, "querySelectorAll"),
  );
  await act(async () => {
    const delivery = target.apply(
      {
        kind: "reactions",
        addresses: [rootAddress, replyAddress, hiddenAddress, otherChannel],
      },
      target.signal,
    );
    // Count only delivery, before the next animation frame checks for new rows.
    for (const feed of feeds) {
      expect(
        feed.mock.calls.filter(([selector]) => selector === "[data-post-id]"),
      ).toHaveLength(1);
      feed.mockRestore();
    }
    await delivery;
  });
  expect(live.account.refreshLivePostReactions).toHaveBeenCalledWith(
    [rootAddress, replyAddress],
    target.signal,
  );
  live.account.refreshLivePostReactions.mockClear();
  secondVisible = true;
  fireEvent.scroll(main);
  await waitFor(() =>
    expect(live.account.refreshLivePostReactions).toHaveBeenCalled(),
  );
  const opened = live.account.refreshLivePostReactions.mock.lastCall?.[0];
  expect(opened).toContainEqual(hiddenAddress);
  expect(opened).not.toContainEqual(otherChannel);
  live.account.refreshLivePostReactions.mockClear();
  live.account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  await act(async () => target.apply({ kind: "reconcile" }, target.signal));
  await waitFor(() =>
    expect(live.account.refreshLivePostReactions).toHaveBeenCalledWith(
      expect.arrayContaining([rootAddress, replyAddress]),
      target.signal,
    ),
  );
});
