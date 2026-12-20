import {
  type Connection,
  deferred,
  mount,
} from "./workspace-thread-mount.test-utils.tsx";

// Install the native mocks before importing Tauri.

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import { type Reaction, ResponseError } from "../../vendor/mattermost/index.js";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { observePageMarkers } from "./workspace-dom.test-utils.ts";
import {
  foreign,
  general,
  inboxItem,
  localRoot,
  page,
  reply,
  replyNotification,
  root,
  team,
} from "./workspace-thread.test-utils.ts";
import {
  fixtureReaction,
  openReactionHint,
} from "./workspace-thread-actions.test-utils.tsx";

test.each([
  { total: 32, known: 32, duplicate: true, more: 0 },
  { total: 33, known: 33, duplicate: false, more: 1 },
  { total: 33, known: 31, duplicate: true, more: 2 },
])(
  "the reaction hint shows up to 32 names out of $total unique participants",
  async ({ total, known, duplicate, more }) => {
    const people = Array.from({ length: total }, (_, index) =>
      channelProfile({
        id: `participant${index}`.padEnd(26, "a"),
        username: `actor-${index + 1}`,
        firstName: index < 2 ? "Shared name" : `Participant ${index + 1}`,
      }),
    );
    const rows = people.map((person) =>
      fixtureReaction(root.id, "wave", person.id),
    );
    if (duplicate) rows.unshift(rows[0]);
    mount(true, true, {
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: rows,
      directProfile: people[0],
      additionalProfiles: people.slice(1, known),
      additionalPosts: people.map((person, index) => ({
        ...root,
        id: `participantpost${index}`.padEnd(26, "a"),
        userId: person.id,
        createAt: root.createAt - index - 1,
        message: `Cached author ${index + 1}`,
        messageSource: null,
        rootId: null,
      })),
    });
    const badge = await screen.findByRole("button", {
      name: /^Reaction wave,/,
    });
    openReactionHint(badge);
    const visible = people
      .slice(0, Math.min(known, 32))
      .map((person) => person.firstName);
    const expected = more
      ? `${visible.join(", ")} and ${more} more`
      : new Intl.ListFormat("en").format(visible);
    await waitFor(() =>
      expect(badge.getAttribute("data-tooltip")).toBe(expected),
    );
  },
);

test("a sole optimistic removal moves focus to an available action and keeps exact names", async () => {
  const eyes = fixtureReaction(root.id, "eyes");
  const alias = fixtureReaction(root.id, "thumbsup", foreign);
  const canonical = fixtureReaction(root.id, "+1", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [eyes, alias, canonical],
  });
  account.readRecentEmoji.mockResolvedValue([
    { kind: "standard", name: "eyes" },
  ]);
  account.readPostReactions.mockResolvedValue([eyes, alias, canonical]);
  const receipt = deferred<void>();
  const reconciled = deferred<void>();
  account.removeOwnReaction.mockReturnValue(receipt.promise);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) => {
    void reconciled.promise.then(() => done?.(true));
  });
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing channel message");
  const shown = within(row);
  const viewport = row.closest(".timeline-scroll");
  if (!viewport) throw Error("Missing channel viewport");
  Object.defineProperty(viewport, "clientHeight", { value: 480 });
  const badge = await shown.findByRole("button", {
    name: /^Reaction eyes, 1: You/,
  });
  await shown.findByRole("button", { name: "Remove reaction :eyes:" });
  const palette = row.querySelector<HTMLButtonElement>(
    ".post-reaction-palette",
  );
  if (!palette) throw Error("Missing channel palette action");
  vi.spyOn(palette, "getClientRects").mockReturnValue([
    new DOMRect(0, 0, 28, 28),
  ] as unknown as DOMRectList);
  expect(
    shown.getByRole("button", { name: /^Reaction thumbsup, 1/ }),
  ).toBeTruthy();
  expect(shown.getByRole("button", { name: /^Reaction \+1, 1/ })).toBeTruthy();

  badge.focus();
  fireEvent.click(badge);
  await waitFor(() =>
    expect(account.removeOwnReaction).toHaveBeenCalledTimes(1),
  );
  expect(shown.queryByRole("button", { name: /^Reaction eyes,/ })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(palette));
  expect(account.removeOwnReaction).toHaveBeenCalledTimes(1);
  await act(async () => receipt.resolve());
  expect(
    account.refreshAcknowledgedPostReactions,
  ).toHaveBeenCalledExactlyOnceWith(
    { channelId: general, postId: root.id },
    expect.any(Function),
  );
  expect(account.rememberRecentEmoji).not.toHaveBeenCalled();

  await act(async () => {
    account.publishReaction(root.id, [alias, canonical]);
    reconciled.resolve();
  });
  await waitFor(() =>
    expect(shown.queryByRole("button", { name: /^Reaction eyes,/ })).toBeNull(),
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(
      row.querySelector(".post-reaction-palette"),
    ),
  );
});

test("the message picker keeps common groups and at-limit existing choices", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const mine = fixtureReaction(root.id, "thumbsup");
  const peer = fixtureReaction(root.id, "qa_unlisted", foreign);
  const added = fixtureReaction(root.id, peer.emojiName);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactionLimit: "2",
    reactions: [mine, peer],
  });
  account.readPostReactions.mockResolvedValue([mine, peer]);
  account.readCustomEmoji.mockImplementation(async (name) =>
    name === peer.emojiName
      ? {
          kind: "found",
          emoji: {
            id: "e".repeat(26),
            name,
            creatorId: foreign,
            createAt: 1,
            updateAt: 1,
            deleteAt: 0,
          },
        }
      : { kind: "missing" },
  );
  account.addOwnReaction.mockResolvedValue(added);
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const opener = row.querySelector<HTMLButtonElement>(".post-reaction-palette");
  if (!opener) throw Error("Missing reaction palette action");
  const open = () => {
    fireEvent.click(opener);
    return within(screen.getByRole("dialog", { name: "Add reaction" }));
  };
  const palette = open();
  expect(palette.queryByRole("button", { name: "On this message" })).toBeNull();
  expect(
    palette.queryByRole("rowgroup", { name: "On this message" }),
  ).toBeNull();
  expect(palette.getByText("Emoji you use will appear here.")).toBeTruthy();
  expect(
    palette
      .getAllByRole("rowgroup")
      .slice(0, 2)
      .map((group) => group.getAttribute("aria-label")),
  ).toEqual(["Recent", "Custom"]);
  const search = palette.getByRole("combobox");
  expect(palette.getByRole("note").id).toBe(
    search.getAttribute("aria-describedby"),
  );
  fireEvent.change(search, { target: { value: "eyes" } });
  const newName = await palette.findByRole("gridcell", { name: "eyes" });
  expect(newName.getAttribute("aria-disabled")).toBe("true");
  expect(newName.getAttribute("aria-description")).toMatch(/reaction limit/);
  fireEvent.click(newName);
  expect(account.addOwnReaction).not.toHaveBeenCalled();

  fireEvent.change(search, { target: { value: "+1" } });
  const selected = await palette.findByRole("gridcell", { name: "+1" });
  expect(selected.hasAttribute("data-own")).toBe(true);
  expect(selected.getAttribute("aria-disabled")).toBeNull();
  // The exact server name remains visible in the post and canonical selection does not create a second name.
  expect(
    within(row).getByRole("button", { name: /Reaction thumbsup, 1/ }),
  ).toBeTruthy();

  fireEvent.change(search, { target: { value: peer.emojiName } });
  const existing = await palette.findByRole("gridcell", {
    name: peer.emojiName,
  });
  expect(existing.getAttribute("aria-disabled")).toBeNull();
  expect(existing.getAttribute("aria-description")).toBe("On message · 1");
  fireEvent.click(existing);
  await waitFor(() =>
    expect(account.addOwnReaction).toHaveBeenCalledExactlyOnceWith(
      root.id,
      peer.emojiName,
      expect.any(AbortSignal),
    ),
  );
  expect(account.searchCustomEmoji).toHaveBeenCalledWith(
    peer.emojiName,
    expect.any(AbortSignal),
  );
  expect(account.removeOwnReaction).not.toHaveBeenCalled();
});

test.each([true, false])(
  "one-click actions honor the signed preference and emoji picker policy %s in the channel and thread",
  async (emojiPickerEnabled) => {
    const recorded = fixtureReaction(root.id, "thumbsup");
    const account = mount(true, true, {
      quickReactions: null,
      emojiPickerEnabled,
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [recorded],
    });
    account.readRecentEmoji.mockResolvedValue([
      { kind: "standard", name: "+1" },
    ]);
    const row = (await screen.findByText(root.message)).closest("article");
    if (!row) throw Error("Missing ordinary channel message");
    const shown = within(row);

    fireEvent.click(shown.getByRole("button", { name: /Open thread/ }));
    const thread = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    const threadRow = (await thread.findByText(root.message)).closest(
      "article",
    );
    if (!threadRow) throw Error("Missing thread root");
    const posts = [row, threadRow];
    await waitFor(() => expect(account.readRecentEmoji).toHaveBeenCalled());

    async function checkControls(enabled: boolean) {
      for (const post of posts) {
        const controls = within(post);
        await controls.findByRole("button", { name: /^Reaction thumbsup, 1/ });
        expect(post.querySelector(".post-reaction-palette")).toBeTruthy();
        if (enabled) {
          const quick = await controls.findByRole("button", {
            name: "Remove reaction :+1:",
          });
          expect(quick.getAttribute("aria-pressed")).toBe("true");
        } else {
          expect(post.querySelector(".post-reaction-quick")).toBeNull();
        }
      }
    }

    await checkControls(false);
    account.confirmQuickReactions(false);
    await checkControls(false);
    account.confirmQuickReactions(true);
    await checkControls(emojiPickerEnabled);
    account.confirmQuickReactions(false);
    await checkControls(false);
    account.confirmQuickReactions();
    await checkControls(emojiPickerEnabled);

    expect(account.readPostReactions).not.toHaveBeenCalled();
    expect(account.addOwnReaction).not.toHaveBeenCalled();
    expect(account.removeOwnReaction).not.toHaveBeenCalled();
  },
);

test("a mounted quick reaction follows connectivity without changing the post", async () => {
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [],
  });
  account.readRecentEmoji.mockResolvedValue([
    { kind: "standard", name: "eyes" },
  ]);
  account.addOwnReaction.mockResolvedValue(fixtureReaction(root.id, "eyes"));
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const quick = await within(row).findByRole("button", {
    name: "Add reaction :eyes:",
  });
  account.setOnline(false);
  fireEvent.click(quick);
  await screen.findByText("Offline. The reaction won’t change.");
  expect(account.addOwnReaction).not.toHaveBeenCalled();
  account.setOnline(true);
  fireEvent.click(quick);
  await waitFor(() =>
    expect(account.addOwnReaction).toHaveBeenCalledExactlyOnceWith(
      root.id,
      "eyes",
      expect.any(AbortSignal),
    ),
  );
});

test("the first reaction can be picked before any badges exist", async () => {
  mount(true, true, {
    directoryPermissions: ["add_reaction"],
    reactions: [],
  });
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  expect(row.querySelector(".post-reactions")).toBeNull();
  const opener = within(row).getByRole("button", { name: "Add reaction" });
  fireEvent.click(opener);
  const palette = await screen.findByRole("dialog", { name: "Add reaction" });
  expect(opener.getAttribute("aria-expanded")).toBe("true");
  fireEvent(palette, new Event("cancel", { cancelable: true }));
  await waitFor(() => expect(palette.isConnected).toBe(false));
  expect(opener.getAttribute("aria-expanded")).toBe("false");
});

test("the reaction palette marks only its actual source when both panes show the same post", async ({
  onTestFinished,
}) => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [fixtureReaction(root.id, "eyes", foreign)],
  });
  const channel = (await screen.findByText(root.message)).closest("article");
  if (!channel) throw Error("Missing channel root");
  fireEvent.click(within(channel).getByRole("button", { name: /Open thread/ }));
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  const thread = (await within(pane).findByText(root.message)).closest(
    "article",
  );
  if (!thread) throw Error("Missing thread root");

  for (const [row, selector] of [
    [channel, ".post-reaction-add"],
    [thread, ".post-reaction-palette"],
    [thread, ".timeline-post-actions"],
  ] as const) {
    const opener = row.querySelector<HTMLButtonElement>(selector);
    if (!opener) throw Error("Missing reaction picker action");
    vi.spyOn(opener, "getClientRects").mockReturnValue([
      new DOMRect(0, 0, 28, 28),
    ] as unknown as DOMRectList);
    fireEvent.click(opener);
    const fromMenu = selector === ".timeline-post-actions";
    if (fromMenu) {
      const menu = await screen.findByRole("dialog", {
        name: "Message actions",
      });
      fireEvent.click(
        within(menu).getByRole("button", { name: "Add reaction" }),
      );
    }
    const palette = await screen.findByRole("dialog", { name: "Add reaction" });
    expect(opener.getAttribute("aria-expanded")).toBe(String(!fromMenu));
    expect(
      Array.from(document.querySelectorAll("[data-post-tools-open]")),
    ).toEqual([opener]);
    fireEvent(palette, new Event("cancel", { cancelable: true }));
    await waitFor(() =>
      expect(document.querySelector("[data-post-tools-open]")).toBeNull(),
    );
  }
});

test.each([
  ["+1", "thumbsup"],
  ["thumbsup", "+1"],
])(
  "quick :%s: removes exactly the owned wire name :%s:",
  async (recentName, wireName) => {
    const recorded = fixtureReaction(root.id, wireName);
    const account = mount(true, true, {
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: [recorded],
    });
    account.readRecentEmoji.mockResolvedValue([
      { kind: "standard", name: recentName },
    ]);
    account.readPostReactions.mockResolvedValue([recorded]);
    account.removeOwnReaction.mockResolvedValue(undefined);
    const row = (await screen.findByText(root.message)).closest("article");
    if (!row) throw Error("Missing original post");
    const control = await within(row).findByRole("button", {
      name: `Remove reaction :${recentName}:`,
    });
    expect(control.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(control);
    await waitFor(() =>
      expect(account.removeOwnReaction).toHaveBeenCalledExactlyOnceWith(
        root.id,
        wireName,
        expect.any(AbortSignal),
      ),
    );
    expect(account.addOwnReaction).not.toHaveBeenCalled();
  },
);

test.each(["notification", "Threads"] as const)(
  "a quick reaction on a reply opened from %s shows after the write, ahead of the list",
  async (entry) => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const previous =
      entry === "Threads" ? [fixtureReaction(reply.id, "wave", foreign)] : [];
    const account = mount(true, true, {
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactionLimit: String(previous.length + 1),
    });
    const post = localRoot();
    const target = {
      ...reply,
      createAt: 202,
      updateAt: 202,
      userId: foreign,
      reactions: previous,
    };
    const mine = fixtureReaction(target.id, "+1");
    account.readRecentEmoji.mockResolvedValue([
      { kind: "standard", name: "+1" },
    ]);
    account.readPostReactions.mockResolvedValue(previous);
    account.addOwnReaction.mockResolvedValue(mine);
    account.readThreadPage.mockImplementation(async (request) => ({
      ...page,
      replies:
        request.direction === "up" && request.fromCreateAt ? [] : [target],
    }));
    const settled = deferred<boolean>();
    account.refreshAcknowledgedPostReactions.mockImplementation((_, done) => {
      void settled.promise.then((published) => done?.(published));
    });

    if (entry === "notification") {
      account.setPosition(replyNotification(account.rid, target));
    } else {
      account.readFollowedThreads.mockResolvedValue({
        items: [inboxItem(post)],
        nextBefore: null,
      });
      account.readPostDestination.mockResolvedValue({
        postId: post.id,
        channel: {
          id: general,
          displayName: "General",
          kind: "O",
          joined: true,
        },
        team: {
          id: team.id,
          displayName: team.displayName,
          kind: "O",
          joined: true,
        },
      });
      account.readPostAnchor.mockResolvedValue({
        postId: post.id,
        channelId: general,
        rootId: null,
        post,
      });
      fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
      fireEvent.click(
        await screen.findByRole("button", { name: /Original question/ }),
      );
    }

    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    const row = (await pane.findByText(target.message)).closest("article");
    if (!row) throw Error("Missing thread reply");
    const shown = within(row);
    const quick = await shown.findByRole("button", {
      name: "Add reaction :+1:",
    });
    fireEvent.click(quick);
    await waitFor(() =>
      expect(account.addOwnReaction).toHaveBeenCalledExactlyOnceWith(
        target.id,
        "+1",
        expect.any(AbortSignal),
      ),
    );
    const badge = await shown.findByRole("button", {
      name: /^Reaction \+1, 1\b/,
    });
    expect(badge.getAttribute("aria-pressed")).toBe("true");
    expect(quick.getAttribute("aria-pressed")).toBe("true");
    const opener = row.querySelector<HTMLButtonElement>(
      ".post-reaction-palette",
    );
    if (!opener) throw Error("Missing reaction palette action");
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "Add reaction" });
    const palette = within(dialog);
    const search = palette.getByRole("combobox");
    fireEvent.change(search, { target: { value: "+1" } });
    const selected = await palette.findByRole("gridcell", { name: "+1" });
    expect(selected.getAttribute("aria-description")).toBe("Yours");
    fireEvent.change(search, { target: { value: "eyes" } });
    const other = await palette.findByRole("gridcell", { name: "eyes" });
    expect(other.getAttribute("aria-disabled")).toBe("true");
    fireEvent(dialog, new Event("cancel", { cancelable: true }));

    if (entry === "notification") fireEvent.contextMenu(badge);
    else fireEvent.keyDown(badge, { key: "F10", shiftKey: true });
    const participants = await screen.findByRole("dialog", {
      name: "Reaction participants",
    });
    const roster = within(participants);
    expect(
      roster.getByRole("tab", { name: ":+1: (1)", selected: true }),
    ).toBeTruthy();
    expect(roster.getByRole("button", { name: "You" })).toBeTruthy();
    fireEvent.click(roster.getByRole("button", { name: "Close" }));

    await act(async () => settled.resolve(false));
    const check = await shown.findByRole("button", { name: "Check" });
    expect(badge.getAttribute("aria-pressed")).toBe("true");
    account.verifySelectedPostReactions.mockImplementationOnce(async () => {
      const current = [...previous, mine];
      account.publishReaction(target.id, current);
      return current;
    });
    fireEvent.click(check);
    await waitFor(() =>
      expect(shown.queryByRole("button", { name: "Check" })).toBeNull(),
    );
    expect(badge.getAttribute("aria-pressed")).toBe("true");
    expect(account.verifySelectedPostReactions).toHaveBeenCalledExactlyOnceWith(
      { channelId: general, postId: target.id },
      expect.any(AbortSignal),
    );
    expect(account.addOwnReaction).toHaveBeenCalledOnce();
  },
);

test("a queued counter click shares the acknowledged removal and retains Check", async () => {
  const mine = fixtureReaction(root.id, "+1");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [mine],
  });
  const removal = deferred<void>();
  account.readRecentEmoji.mockResolvedValue([{ kind: "standard", name: "+1" }]);
  account.readPostReactions.mockResolvedValue([mine]);
  account.removeOwnReaction.mockReturnValue(removal.promise);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );

  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  const quick = await shown.findByRole("button", {
    name: "Remove reaction :+1:",
  });
  const badge = shown.getByRole("button", { name: /^Reaction \+1, 1\b/ });
  fireEvent.click(quick);
  await waitFor(() => expect(account.removeOwnReaction).toHaveBeenCalledOnce());
  fireEvent.click(badge);

  account.readPostReactions.mockResolvedValue([]);
  await act(async () => removal.resolve());
  await shown.findByRole("button", { name: "Check" });
  expect(
    shown.queryByRole("button", { name: /^Reaction \+1, 1\b/ }),
  ).toBeNull();
  expect(quick.getAttribute("aria-pressed")).toBe("false");
  expect(account.readPostReactions).toHaveBeenCalledOnce();
  expect(account.removeOwnReaction).toHaveBeenCalledOnce();
  expect(account.addOwnReaction).not.toHaveBeenCalled();
});

test("a counter can queue an opposite action after a live update while the quick removal is still pending", async () => {
  const mine = fixtureReaction(root.id, "+1");
  const peer = fixtureReaction(root.id, "+1", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [mine, peer],
  });
  const removal = deferred<void>();
  const firstProjection = deferred<boolean>();
  account.readRecentEmoji.mockResolvedValue([{ kind: "standard", name: "+1" }]);
  account.readPostReactions.mockResolvedValue([mine, peer]);
  account.removeOwnReaction.mockReturnValue(removal.promise);
  account.addOwnReaction.mockResolvedValue(mine);
  account.refreshAcknowledgedPostReactions
    .mockImplementationOnce(
      (_, done) =>
        void firstProjection.promise.then((published) => done?.(published)),
    )
    .mockImplementationOnce((_, done) => done?.(false));

  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  fireEvent.click(
    await shown.findByRole("button", { name: "Remove reaction :+1:" }),
  );
  await waitFor(() => expect(account.removeOwnReaction).toHaveBeenCalledOnce());
  await act(async () => account.publishReaction(root.id, [peer]));
  fireEvent.click(
    await shown.findByRole("button", { name: /^Reaction \+1, 1\b/ }),
  );
  expect(account.addOwnReaction).not.toHaveBeenCalled();

  account.readPostReactions.mockResolvedValue([peer]);
  await act(async () => removal.resolve());
  await shown.findByRole("button", { name: "Check" });
  await act(async () => firstProjection.resolve(false));
  expect(
    shown
      .getByRole("button", { name: /^Reaction \+1, 2\b/ })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(account.addOwnReaction).toHaveBeenCalledOnce();
  expect(account.removeOwnReaction).toHaveBeenCalledOnce();
});

test("an add followed by a remove keeps Check when a read from before the writes publishes an empty list", async () => {
  const mine = fixtureReaction(root.id, "+1");
  const peer = fixtureReaction(root.id, "+1", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [],
  });
  const addProjection = deferred<boolean>();
  const removeProjection = deferred<boolean>();
  const removal = deferred<void>();
  account.readRecentEmoji.mockResolvedValue([{ kind: "standard", name: "+1" }]);
  account.addOwnReaction.mockResolvedValue(mine);
  account.removeOwnReaction.mockReturnValue(removal.promise);
  account.refreshAcknowledgedPostReactions
    .mockImplementationOnce(
      (_, done) =>
        void addProjection.promise.then((published) => done?.(published)),
    )
    .mockImplementationOnce(
      (_, done) =>
        void removeProjection.promise.then((published) => done?.(published)),
    );

  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const startedBeforeWrite = performance.now();
  await act(async () =>
    account.deliverReaction(root.id, [], "20", startedBeforeWrite),
  );
  const shown = within(row);
  fireEvent.click(
    await shown.findByRole("button", { name: "Add reaction :+1:" }),
  );
  const remove = await shown.findByRole("button", {
    name: "Remove reaction :+1:",
  });
  account.readPostReactions.mockResolvedValue([mine]);
  fireEvent.click(remove);
  await waitFor(() => expect(account.removeOwnReaction).toHaveBeenCalledOnce());
  // This read has a higher observation than the cached list but started before either write.
  await act(async () =>
    account.deliverReaction(root.id, [], "21", startedBeforeWrite),
  );
  await act(async () => removal.resolve());
  await shown.findByRole("button", { name: "Add reaction :+1:" });
  await act(async () => {
    addProjection.resolve(false);
    removeProjection.resolve(false);
  });
  const check = await shown.findByRole("button", { name: "Check" });
  await act(async () =>
    account.deliverReaction(root.id, [], "22", startedBeforeWrite),
  );
  expect(shown.getByRole("button", { name: "Check" })).toBe(check);
  account.verifySelectedPostReactions.mockImplementationOnce(async () => {
    account.publishReaction(root.id, [peer]);
    return [peer];
  });
  fireEvent.click(check);
  const badge = await shown.findByRole("button", {
    name: /^Reaction \+1, 1\b/,
  });
  expect(badge.getAttribute("aria-pressed")).toBe("false");
  await waitFor(() =>
    expect(shown.queryByRole("button", { name: "Check" })).toBeNull(),
  );
  expect(account.addOwnReaction).toHaveBeenCalledOnce();
  expect(account.removeOwnReaction).toHaveBeenCalledOnce();
});

test("a later signed thread page reconciles a quick reaction after its exact refresh failed", async () => {
  const mine = fixtureReaction(root.id, "+1");
  const peer = fixtureReaction(root.id, "wave", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [mine],
  });
  account.readRecentEmoji.mockResolvedValue([{ kind: "standard", name: "+1" }]);
  account.readPostReactions.mockResolvedValue([mine]);
  account.removeOwnReaction.mockResolvedValue();
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  fireEvent.click(
    await shown.findByRole("button", { name: "Remove reaction :+1:" }),
  );
  await shown.findByRole("button", { name: "Check" });
  expect(shown.getByRole("button", { name: "Add reaction :+1:" })).toBeTruthy();

  account.readThreadPage.mockImplementation(async () => {
    const signedReadStartedAt = performance.now();
    account.deliverReaction(root.id, [peer], "1020", signedReadStartedAt);
    return {
      ...page,
      root: {
        ...root,
        reactions: [peer],
        reactionObservation: "1020",
      },
    };
  });
  fireEvent.click(shown.getByRole("button", { name: /Open thread/ }));
  const thread = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await thread.findByRole("button", { name: /^Reaction wave, 1\b/ });
  await waitFor(() => {
    expect(thread.queryByRole("button", { name: "Check" })).toBeNull();
    expect(thread.queryByRole("button", { name: /^Reaction \+1,/ })).toBeNull();
    expect(shown.queryByRole("button", { name: "Check" })).toBeNull();
    expect(shown.queryByRole("button", { name: /^Reaction \+1,/ })).toBeNull();
    expect(
      shown.getByRole("button", { name: /^Reaction wave, 1\b/ }),
    ).toBeTruthy();
  });
  expect(account.removeOwnReaction).toHaveBeenCalledOnce();
  expect(account.verifySelectedPostReactions).not.toHaveBeenCalled();
});

test("a signed reaction list still reconciles the receipt when an overlapping Check fails", async () => {
  const mine = fixtureReaction(root.id, "+1");
  const peer = fixtureReaction(root.id, "wave", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [],
  });
  const checking = deferred<Reaction[]>();
  account.readRecentEmoji.mockResolvedValue([{ kind: "standard", name: "+1" }]);
  account.addOwnReaction.mockResolvedValue(mine);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );
  account.verifySelectedPostReactions.mockReturnValue(checking.promise);
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  fireEvent.click(
    await shown.findByRole("button", { name: "Add reaction :+1:" }),
  );
  const check = await shown.findByRole("button", { name: "Check" });
  fireEvent.click(check);
  expect(check.getAttribute("aria-busy")).toBe("true");
  await act(async () => account.publishReaction(root.id, [peer]));
  await shown.findByRole("button", { name: /^Reaction wave, 1\b/ });

  await act(async () => checking.reject(new TypeError("lost read")));
  await waitFor(() =>
    expect(shown.queryByRole("button", { name: "Check" })).toBeNull(),
  );
  expect(shown.queryByRole("button", { name: /^Reaction \+1,/ })).toBeNull();
  expect(account.addOwnReaction).toHaveBeenCalledOnce();
  expect(account.verifySelectedPostReactions).toHaveBeenCalledOnce();
});

test("a signed reaction list reconciles the receipt while its channel row is unmounted", async () => {
  const mine = fixtureReaction(root.id, "+1");
  const peer = fixtureReaction(root.id, "wave", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [],
  });
  account.readRecentEmoji.mockResolvedValue([{ kind: "standard", name: "+1" }]);
  account.addOwnReaction.mockResolvedValue(mine);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  fireEvent.click(
    await shown.findByRole("button", { name: "Add reaction :+1:" }),
  );
  await shown.findByRole("button", { name: "Check" });

  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await screen.findByRole("main", { name: "Design" });
  await waitFor(() => expect(row.isConnected).toBe(false));
  await act(async () => account.publishReaction(root.id, [peer]));

  fireEvent.click(screen.getByRole("button", { name: "General" }));
  const reopened = (await screen.findByText(root.message)).closest("article");
  if (!reopened) throw Error("Missing reopened message");
  const current = within(reopened);
  await current.findByRole("button", { name: /^Reaction wave, 1\b/ });
  expect(current.queryByRole("button", { name: /^Reaction \+1,/ })).toBeNull();
  expect(current.queryByRole("button", { name: "Check" })).toBeNull();
  expect(account.addOwnReaction).toHaveBeenCalledOnce();
  expect(account.verifySelectedPostReactions).not.toHaveBeenCalled();
});

test.each([
  { own: true, refused: false },
  { own: false, refused: false },
  { own: true, refused: true },
  { own: false, refused: true },
])(
  "a badge changes before network; other participants survive (own=$own refused=$refused)",
  async ({ own, refused }) => {
    const mine = fixtureReaction(root.id, "eyes");
    const peer = fixtureReaction(root.id, "eyes", foreign);
    const visitor = fixtureReaction(root.id, "eyes", "d".repeat(26));
    const other = fixtureReaction(root.id, "+1", foreign);
    const start = own ? [peer, mine, other] : [peer, other];
    const live = [...start, visitor];
    const settled = own ? [peer, visitor, other] : [peer, visitor, mine, other];
    const account = mount(true, true, {
      directoryPermissions: ["add_reaction", "remove_reaction"],
      reactions: start,
    });
    const lookup = deferred<Reaction[]>();
    const add = deferred<Reaction>();
    const remove = deferred<void>();
    const reconciled = deferred<void>();
    account.readPostReactions.mockReturnValue(lookup.promise);
    account.addOwnReaction.mockReturnValue(add.promise);
    account.removeOwnReaction.mockReturnValue(remove.promise);
    account.refreshAcknowledgedPostReactions.mockImplementation((_, done) => {
      void reconciled.promise.then(() => done?.(true));
    });
    const row = (await screen.findByText(root.message)).closest("article");
    if (!row) throw Error("Missing channel row");
    const viewed = within(row);
    const eyes = () => viewed.getByRole("button", { name: /^Reaction eyes,/ });
    const thumbs = viewed.getByRole("button", { name: /^Reaction \+1,/ });
    const state = (count: number, pressed: boolean, busy: boolean) => {
      expect(eyes().getAttribute("aria-label")).toMatch(
        new RegExp(`^Reaction eyes, ${count}\\b`),
      );
      expect(eyes().getAttribute("aria-pressed")).toBe(String(pressed));
      expect(eyes().getAttribute("aria-busy")).toBe(busy ? "true" : null);
      expect(eyes().getAttribute("aria-disabled")).toBe(busy ? "true" : null);
      expect(thumbs.getAttribute("aria-busy")).toBeNull();
      expect(thumbs.getAttribute("aria-disabled")).toBeNull();
    };
    state(1 + Number(own), own, false);
    fireEvent.click(eyes());
    state(1 + Number(!own), !own, true);
    await waitFor(() =>
      expect(account.readPostReactions).toHaveBeenCalledOnce(),
    );
    await act(async () => lookup.resolve(start));
    const selectedWrite = own
      ? account.removeOwnReaction
      : account.addOwnReaction;
    await waitFor(() => expect(selectedWrite).toHaveBeenCalledOnce());
    fireEvent.click(eyes());
    expect(selectedWrite).toHaveBeenCalledOnce();

    await act(async () => account.publishReaction(root.id, live));
    state(2 + Number(!own), !own, true);
    if (refused) {
      const error = new ResponseError(
        Response.json(
          { id: "api.context.permissions.app_error", status_code: 403 },
          { status: 403 },
        ),
      );
      await act(async () => (own ? remove : add).reject(error));
      await waitFor(() => state(2 + Number(own), own, false));
      expect(account.refreshAcknowledgedPostReactions).not.toHaveBeenCalled();
      expect(account.rememberRecentEmoji).not.toHaveBeenCalled();
    } else {
      await act(async () => (own ? remove.resolve() : add.resolve(mine)));
      expect(
        account.refreshAcknowledgedPostReactions,
      ).toHaveBeenCalledExactlyOnceWith(
        { channelId: general, postId: root.id },
        expect.any(Function),
      );
      state(2 + Number(!own), !own, false);
      await act(async () => {
        account.publishReaction(root.id, settled);
        reconciled.resolve();
      });
      await waitFor(() => state(2 + Number(!own), !own, false));
    }
  },
);

test("a stale shown owned badge keeps explicit remove intent and makes no opposite write", async () => {
  const mine = fixtureReaction(root.id, "eyes");
  const peer = fixtureReaction(root.id, "eyes", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer, mine],
  });
  account.readPostReactions.mockResolvedValue([peer]);
  account.addOwnReaction.mockResolvedValue(mine);
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing channel row");
  const badge = within(row).getByRole("button", { name: /^Reaction eyes, 2/ });
  expect(badge.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(badge);
  await screen.findByText("Your reaction is no longer on the message.");
  expect(account.readPostReactions).toHaveBeenCalledOnce();
  expect(account.addOwnReaction).not.toHaveBeenCalled();
  expect(account.removeOwnReaction).not.toHaveBeenCalled();
});

test("a websocket-driven committed projection may win before REST, but a lost POST cannot credit recents", async () => {
  const mine = fixtureReaction(root.id, "eyes");
  const peer = fixtureReaction(root.id, "eyes", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer],
  });
  account.readPostReactions.mockResolvedValue([peer]);
  let lose!: () => void;
  account.addOwnReaction.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        lose = () => reject(new TypeError("lost POST delivery"));
      }),
  );
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing channel row");
  const viewport = row.closest(".timeline-scroll");
  if (!viewport) throw Error("Missing channel viewport");
  Object.defineProperty(viewport, "clientHeight", { value: 480 });
  const shown = within(row);
  fireEvent.click(shown.getByRole("button", { name: /^Reaction eyes, 1/ }));
  await waitFor(() => expect(account.addOwnReaction).toHaveBeenCalledOnce());
  await act(async () => account.publishReaction(root.id, [peer, mine]));
  const updated = await shown.findByRole("button", {
    name: /^Reaction eyes, 2/,
  });
  expect(updated.getAttribute("aria-pressed")).toBe("true");
  expect(updated.getAttribute("aria-busy")).toBe("true");
  await act(async () => lose());
  expect((await shown.findByRole("button", { name: "Check" })).tagName).toBe(
    "BUTTON",
  );
  expect(updated.getAttribute("aria-pressed")).toBe("true");
  expect(account.rememberRecentEmoji).not.toHaveBeenCalled();
  expect(account.refreshAcknowledgedPostReactions).not.toHaveBeenCalled();
});

test("an existing second badge queues a fresh preflight until the first REST acknowledgement", async () => {
  const mine = fixtureReaction(root.id, "eyes");
  const peer = fixtureReaction(root.id, "eyes", foreign);
  const other = fixtureReaction(root.id, "+1", foreign);
  const addMe = fixtureReaction(root.id, "+1");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer, mine, other],
  });
  const write = deferred<void>();
  const reconciled = deferred<void>();
  const added = deferred<Reaction>();
  account.readPostReactions
    .mockResolvedValueOnce([peer, mine, other])
    .mockResolvedValueOnce([peer, other]);
  account.removeOwnReaction.mockReturnValue(write.promise);
  account.addOwnReaction.mockReturnValue(added.promise);
  account.refreshAcknowledgedPostReactions
    .mockImplementationOnce((_, done) => {
      void reconciled.promise.then(() => done?.(true));
    })
    .mockImplementationOnce((_, done) => {
      account.publishReaction(root.id, [peer, other, addMe]);
      done?.(true);
    });
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing channel row");
  const view = within(row);
  const eyes = view.getByRole("button", { name: /^Reaction eyes, 2\b/ });
  const thumbs = view.getByRole("button", { name: /^Reaction \+1, 1\b/ });
  fireEvent.click(eyes);
  fireEvent.click(thumbs);
  fireEvent.click(thumbs);
  expect(eyes.getAttribute("aria-pressed")).toBe("false");
  expect(thumbs.getAttribute("aria-pressed")).toBe("true");
  expect(thumbs.getAttribute("aria-busy")).toBe("true");
  expect(thumbs.getAttribute("aria-label")).toMatch(/^Reaction \+1, 2\b/);
  await waitFor(() => expect(account.removeOwnReaction).toHaveBeenCalledOnce());
  expect(account.readPostReactions).toHaveBeenCalledOnce();
  expect(account.addOwnReaction).not.toHaveBeenCalled();

  await act(async () => write.resolve());
  await waitFor(() => expect(account.addOwnReaction).toHaveBeenCalledOnce());
  expect(eyes.getAttribute("aria-busy")).toBeNull();
  await act(async () => {
    account.publishReaction(root.id, [peer, other]);
    reconciled.resolve();
  });
  await act(async () => added.resolve(addMe));
  await waitFor(() => expect(thumbs.getAttribute("aria-busy")).toBeNull());
  expect(account.readPostReactions).toHaveBeenCalledTimes(2);
  expect(account.addOwnReaction).toHaveBeenCalledExactlyOnceWith(
    root.id,
    "+1",
    expect.any(AbortSignal),
  );
  expect(account.removeOwnReaction).toHaveBeenCalledExactlyOnceWith(
    root.id,
    "eyes",
    expect.any(AbortSignal),
  );
  expect(thumbs.getAttribute("aria-label")).toMatch(/^Reaction \+1, 2\b/);
  expect(eyes.getAttribute("aria-label")).toMatch(/^Reaction eyes, 1\b/);
});

test("a lost first badge write pauses a queued name until an explicit read succeeds", async () => {
  const peer = fixtureReaction(root.id, "eyes", foreign);
  const other = fixtureReaction(root.id, "+1", foreign);
  const mine = fixtureReaction(root.id, "eyes");
  const addMe = fixtureReaction(root.id, "+1");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer, mine, other],
  });
  const write = deferred<void>();
  account.removeOwnReaction.mockReturnValue(write.promise);
  account.readPostReactions
    .mockResolvedValueOnce([peer, mine, other])
    .mockResolvedValueOnce([peer, other]);
  account.addOwnReaction.mockResolvedValue(addMe);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) => {
    account.publishReaction(root.id, [peer, other, addMe]);
    done?.(true);
  });
  account.verifySelectedPostReactions
    .mockRejectedValueOnce(new TypeError("lost check"))
    .mockImplementationOnce(async () => {
      account.publishReaction(root.id, [peer, other]);
      return [peer, other];
    });
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing channel row");
  const view = within(row);
  fireEvent.click(view.getByRole("button", { name: /^Reaction eyes, 2\b/ }));
  fireEvent.click(view.getByRole("button", { name: /^Reaction \+1, 1\b/ }));
  await waitFor(() => expect(account.removeOwnReaction).toHaveBeenCalledOnce());
  await act(async () => write.reject(new TypeError("lost response")));
  const check = await view.findByRole("button", { name: "Check" });
  expect(
    view
      .getByRole("button", { name: /^Reaction eyes, 2\b/ })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(
    view
      .getByRole("button", { name: /^Reaction \+1, 2\b/ })
      .getAttribute("aria-busy"),
  ).toBe("true");
  expect(account.readPostReactions).toHaveBeenCalledOnce();
  expect(account.addOwnReaction).not.toHaveBeenCalled();

  fireEvent.click(check);
  await view.findByText("Couldn’t check. The reaction is still unconfirmed.");
  expect(account.addOwnReaction).not.toHaveBeenCalled();
  fireEvent.click(check);
  await waitFor(() => expect(account.addOwnReaction).toHaveBeenCalledOnce());
  expect(account.removeOwnReaction).toHaveBeenCalledOnce();
  expect(account.verifySelectedPostReactions).toHaveBeenCalledTimes(2);
  await waitFor(() =>
    expect(account.rememberRecentEmoji).toHaveBeenCalledExactlyOnceWith({
      kind: "standard",
      name: "+1",
    }),
  );
});

test("a confirmed badge write survives a failed exact read until a later durable publication", async () => {
  const peer = fixtureReaction(root.id, "eyes", foreign);
  const own = fixtureReaction(root.id, "eyes");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer],
  });
  account.readPostReactions.mockResolvedValue([peer]);
  account.addOwnReaction.mockResolvedValue(own);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  fireEvent.click(shown.getByRole("button", { name: /^Reaction eyes, 1\b/ }));
  await waitFor(() =>
    expect(account.refreshAcknowledgedPostReactions).toHaveBeenCalledOnce(),
  );
  const saved = await shown.findByRole("button", {
    name: /^Reaction eyes, 2\b/,
  });
  expect(saved.getAttribute("aria-busy")).toBeNull();
  expect(saved.getAttribute("aria-pressed")).toBe("true");
  expect(saved.getAttribute("aria-disabled")).toBeNull();
  await shown.findByText("Reaction saved, but the list didn’t refresh.");
  expect(account.verifySelectedPostReactions).not.toHaveBeenCalled();
  expect(account.addOwnReaction).toHaveBeenCalledOnce();
  expect(account.rememberRecentEmoji).toHaveBeenCalledOnce();

  // Another client can remove the own row after this ACK. A newly committed
  // authoritative projection takes over instead of composing a stale intent.
  await act(async () => account.publishReaction(root.id, [peer]));
  await waitFor(() => expect(saved.getAttribute("aria-pressed")).toBe("false"));
  expect(saved.getAttribute("aria-label")).toMatch(/^Reaction eyes, 1\b/);
  expect(account.addOwnReaction).toHaveBeenCalledOnce();
  expect(account.verifySelectedPostReactions).not.toHaveBeenCalled();
});

test("a lost badge receipt and its queued neighbor disappear after a signed permission change", async () => {
  const peer = fixtureReaction(root.id, "eyes", foreign);
  const other = fixtureReaction(root.id, "+1", foreign);
  const mine = fixtureReaction(root.id, "eyes");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer, mine, other],
  });
  const write = deferred<void>();
  account.removeOwnReaction.mockReturnValue(write.promise);
  account.readPostReactions.mockResolvedValue([peer, mine, other]);
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  const palette = () => row.querySelector(".post-reaction-palette");
  expect(palette()).toBeTruthy();
  fireEvent.click(shown.getByRole("button", { name: /^Reaction eyes, 2\b/ }));
  fireEvent.click(shown.getByRole("button", { name: /^Reaction \+1, 1\b/ }));
  await waitFor(() => expect(account.removeOwnReaction).toHaveBeenCalledOnce());
  await act(async () => write.reject(new TypeError("lost response")));
  await shown.findByRole("button", { name: "Check" });

  account.readSavedTeamRoles.mockResolvedValue({
    systemRoles: "writer",
    definitions: [{ name: "writer", permissions: ["create_post"] }],
  });
  account.setOnline(false);
  await shown.findByRole("img", { name: /^Reaction eyes, 2\b/ });
  expect(shown.queryByRole("button", { name: "Check" })).toBeNull();
  expect(shown.getByRole("img", { name: /^Reaction \+1, 1\b/ })).toBeTruthy();

  expect(palette()).toBeNull();
  account.readSavedTeamRoles.mockResolvedValue({
    systemRoles: "writer",
    definitions: [
      {
        name: "writer",
        permissions: ["create_post", "add_reaction", "remove_reaction"],
      },
    ],
  });
  account.setOnline(true);
  await shown.findByRole("button", { name: /^Reaction eyes, 2\b/ });
  expect(shown.queryByRole("button", { name: "Check" })).toBeNull();
  expect(palette()).toBeTruthy();
  expect(account.readPostReactions).toHaveBeenCalledOnce();
  expect(account.addOwnReaction).not.toHaveBeenCalled();
  expect(account.verifySelectedPostReactions).not.toHaveBeenCalled();
});

test("checking a confirmed receipt reads only and keeps the selected chip active", async () => {
  const peer = fixtureReaction(root.id, "eyes", foreign);
  const own = fixtureReaction(root.id, "eyes");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer],
  });
  const first = deferred<Reaction[]>();
  account.readPostReactions.mockResolvedValue([peer]);
  account.addOwnReaction.mockResolvedValue(own);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );
  account.verifySelectedPostReactions
    .mockReturnValueOnce(first.promise)
    .mockImplementationOnce(async () => {
      account.publishReaction(root.id, [peer, own]);
      return [peer, own];
    });
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  fireEvent.click(shown.getByRole("button", { name: /^Reaction eyes, 1\b/ }));
  await shown.findByText("Reaction saved, but the list didn’t refresh.");
  const check = shown.getByRole("button", { name: "Check" });
  const chip = shown.getByRole("button", { name: /^Reaction eyes, 2\b/ });
  check.focus();
  fireEvent.click(check);
  fireEvent.click(check);
  expect(account.verifySelectedPostReactions).toHaveBeenCalledOnce();
  expect(check.getAttribute("aria-busy")).toBe("true");
  expect(chip.getAttribute("aria-disabled")).toBeNull();
  await act(async () => first.reject(new TypeError("lost check")));
  await shown.findByText("Couldn’t check: no connection.");
  expect(document.activeElement).toBe(check);
  expect(chip.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(check);
  await waitFor(() => expect(document.activeElement).toBe(chip));
  expect(shown.queryByRole("button", { name: "Check" })).toBeNull();
  expect(account.verifySelectedPostReactions).toHaveBeenCalledTimes(2);
  expect(account.addOwnReaction).toHaveBeenCalledOnce();
  expect(account.removeOwnReaction).not.toHaveBeenCalled();
  expect(account.rememberRecentEmoji).toHaveBeenCalledOnce();
});

test("an explicit same-name click supersedes a confirmed read failure without a stale callback", async () => {
  const peer = fixtureReaction(root.id, "eyes", foreign);
  const own = fixtureReaction(root.id, "eyes");
  const addProjection = deferred<boolean>();
  const remove = deferred<void>();
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer],
  });
  account.readPostReactions
    .mockResolvedValueOnce([peer])
    .mockResolvedValueOnce([peer, own]);
  account.addOwnReaction.mockResolvedValue(own);
  account.removeOwnReaction.mockReturnValue(remove.promise);
  account.refreshAcknowledgedPostReactions
    .mockImplementationOnce((_, done) => {
      void addProjection.promise.then(done);
    })
    .mockImplementationOnce((_, done) => {
      account.publishReaction(root.id, [peer]);
      done?.(true);
    });
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  const chip = shown.getByRole("button", { name: /^Reaction eyes, 1\b/ });
  fireEvent.click(chip);
  await waitFor(() => expect(chip.getAttribute("aria-busy")).toBeNull());
  expect(chip.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(chip);
  await waitFor(() =>
    expect(account.removeOwnReaction).toHaveBeenCalledExactlyOnceWith(
      root.id,
      "eyes",
      expect.any(AbortSignal),
    ),
  );
  expect(chip.getAttribute("aria-pressed")).toBe("false");
  await act(async () => addProjection.resolve(false));
  expect(shown.queryByRole("button", { name: "Check" })).toBeNull();
  expect(chip.getAttribute("aria-pressed")).toBe("false");
  await act(async () => remove.resolve());
  expect(account.addOwnReaction).toHaveBeenCalledTimes(1);
  expect(account.removeOwnReaction).toHaveBeenCalledTimes(1);
  expect(account.rememberRecentEmoji).toHaveBeenCalledTimes(1);
});

test("one later signed reaction list clears every failed acknowledged read on the post", async () => {
  const peerEyes = fixtureReaction(root.id, "eyes", foreign);
  const peerThumb = fixtureReaction(root.id, "+1", foreign);
  const ownedEyes = fixtureReaction(root.id, "eyes");
  const ownedThumb = fixtureReaction(root.id, "+1");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peerEyes, peerThumb],
  });
  account.readPostReactions
    .mockResolvedValueOnce([peerEyes, peerThumb])
    .mockResolvedValueOnce([peerEyes, peerThumb, ownedEyes]);
  account.addOwnReaction
    .mockResolvedValueOnce(ownedEyes)
    .mockResolvedValueOnce(ownedThumb);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  const shown = within(row);
  const eyes = shown.getByRole("button", { name: /^Reaction eyes, 1\b/ });
  const thumbs = shown.getByRole("button", { name: /^Reaction \+1, 1\b/ });
  fireEvent.click(eyes);
  await shown.findByText("Reaction saved, but the list didn’t refresh.");
  fireEvent.click(thumbs);
  await waitFor(() => expect(thumbs.getAttribute("aria-busy")).toBeNull());
  expect(account.refreshAcknowledgedPostReactions).toHaveBeenCalledTimes(2);
  expect(eyes.getAttribute("aria-pressed")).toBe("true");
  expect(thumbs.getAttribute("aria-pressed")).toBe("true");

  // Both changes were later reversed by another client. The signed list
  // contains the authoritative count for the entire post.
  await act(async () =>
    account.publishReaction(root.id, [peerEyes, peerThumb]),
  );
  expect(eyes.getAttribute("aria-label")).toMatch(/^Reaction eyes, 1\b/);
  expect(thumbs.getAttribute("aria-label")).toMatch(/^Reaction \+1, 1\b/);
  expect(eyes.getAttribute("aria-pressed")).toBe("false");
  expect(thumbs.getAttribute("aria-pressed")).toBe("false");
  expect(shown.queryByRole("button", { name: "Check" })).toBeNull();
  expect(account.addOwnReaction).toHaveBeenCalledTimes(2);
  expect(account.verifySelectedPostReactions).not.toHaveBeenCalled();
});

test("a dated thread page ignores an older notification when a reaction is acknowledged", async () => {
  const peer = fixtureReaction(root.id, "eyes", foreign);
  const own = fixtureReaction(root.id, "eyes");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer],
  });
  account.readThreadPage.mockResolvedValue({
    ...page,
    root: { ...page.root, reactions: [peer], reactionObservation: "1001" },
  });
  account.readPostReactions.mockResolvedValue([peer]);
  account.addOwnReaction.mockResolvedValue(own);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing message");
  await act(async () => account.publishReaction(root.id, [peer]));
  fireEvent.click(within(row).getByRole("button", { name: /Open thread/ }));
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  fireEvent.click(
    await pane.findByRole("button", { name: /^Reaction eyes, 1\b/ }),
  );
  await pane.findByText("Reaction saved, but the list didn’t refresh.");
  const confirmed = pane.getByRole("button", { name: /^Reaction eyes, 2\b/ });

  await act(async () => account.deliverReaction(root.id, [peer], "18"));
  expect(confirmed.getAttribute("aria-pressed")).toBe("true");
  expect(pane.getByRole("button", { name: "Check" })).toBeTruthy();

  await act(async () => account.publishReaction(root.id, [peer]));
  expect(confirmed.getAttribute("aria-pressed")).toBe("false");
  expect(pane.queryByRole("button", { name: "Check" })).toBeNull();
  expect(account.addOwnReaction).toHaveBeenCalledOnce();
});

test("keeps an accepted reaction when a latest thread prepends an older signed page", async () => {
  const intersections = observePageMarkers();

  const peer = fixtureReaction(root.id, "eyes", foreign);
  const own = fixtureReaction(root.id, "eyes");
  const earliest = {
    ...reply,
    id: "l".repeat(26),
    message: "Earlier tied reply",
  };
  const newest = {
    ...reply,
    id: "x".repeat(26),
    createAt: 300,
    updateAt: 300,
    message: "Newest reply in the thread",
  };
  const heldPage =
    deferred<Awaited<ReturnType<Connection["readThreadPage"]>>>();
  const boundary = { id: reply.id, createAt: reply.createAt };
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [peer],
  });

  account.readThreadPage
    .mockResolvedValueOnce({
      ...page,
      root: { ...page.root, reactions: [peer], reactionObservation: "1001" },
      replies: [newest, reply],
      next: boundary,
    })
    .mockReturnValueOnce(heldPage.promise);
  account.readPostReactions.mockResolvedValue([peer]);
  account.addOwnReaction.mockResolvedValue(own);
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) => {
    account.deliverReaction(root.id, [peer, own], "1002");
    done?.(true);
  });

  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await pane.findByText(newest.message);
  expect(account.readThreadPage).toHaveBeenCalledExactlyOnceWith(
    {
      channelId: general,
      rootId: root.id,
      collapsedThreads: true,
      direction: "up",
      cursor: undefined,
    },
    expect.any(AbortSignal),
  );
  const older = pane
    .getByRole("region", { name: "Replies" })
    .querySelector('[data-thread-edge="up"]');
  const hitOlder = older && intersections.get(older);
  if (!hitOlder) throw Error("Missing current upper edge");
  await act(async () => hitOlder());
  await waitFor(() =>
    expect(account.readThreadPage).toHaveBeenLastCalledWith(
      {
        channelId: general,
        rootId: root.id,
        collapsedThreads: true,
        direction: "up",
        cursor: boundary,
      },
      expect.any(AbortSignal),
    ),
  );

  // The root stays accessible in the channel until the first page
  // reaches the top of the thread.
  expect(pane.queryByText(root.message)).toBeNull();
  fireEvent.click(
    await screen.findByRole("button", { name: /^Reaction eyes, 1\b/ }),
  );
  const accepted = await screen.findByRole("button", {
    name: /^Reaction eyes, 2\b/,
    pressed: true,
  });
  await waitFor(() => expect(accepted.getAttribute("aria-busy")).toBeNull());
  await act(async () => account.deliverReaction(root.id, [peer], "1000"));
  await act(async () =>
    heldPage.resolve({
      ...page,
      root: {
        ...page.root,
        updateAt: 900,
        reactions: [peer],
        reactionObservation: "1000",
      },
      replies: [earliest],
    }),
  );
  await pane.findByText(earliest.message);
  expect(
    pane.getByRole("button", { name: /^Reaction eyes, 2\b/, pressed: true }),
  ).toBeTruthy();
  expect(accepted.isConnected).toBe(true);
  expect(pane.queryByRole("button", { name: "Check" })).toBeNull();
  expect(pane.getAllByRole("article").map((row) => row.dataset.postId)).toEqual(
    [root.id, earliest.id, reply.id, newest.id],
  );
  expect(account.addOwnReaction).toHaveBeenCalledExactlyOnceWith(
    root.id,
    "eyes",
    expect.any(AbortSignal),
  );
  expect(account.readThreadPage).toHaveBeenCalledTimes(2);
});
