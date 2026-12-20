import {
  type Connection,
  deferred,
  inboxRow,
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
import { useSyncExternalStore } from "react";
import { expect, test, vi } from "vitest";
import { FetchError, type Reaction } from "../../vendor/mattermost/index.js";
import { isAndroid } from "../build-platform.ts";
import { channelPostChange } from "../mattermost/channel-post-records.ts";
import { findStandardEmoji } from "../mattermost/standard-emoji.ts";
import * as standardEmojiLookup from "./standard-emoji-lookup.ts";
import {
  design,
  foreign,
  general,
  localRoot,
  reply,
  root,
  secondRoot,
  team,
} from "./workspace-thread.test-utils.ts";
import {
  fixtureReaction,
  ownPostRights,
} from "./workspace-thread-actions.test-utils.tsx";

function retainedMessageWithLink() {
  return {
    message: root.message,
    cards: [
      {
        fields: [],
        linkPreview: {
          kind: "permalink" as const,
          postId: reply.id,
          channelId: general,
          channelName: "General",
          channelType: "O",
          team: team.id,
        },
      },
    ],
  };
}

test.runIf(isAndroid)(
  "a new Android inline edit cancels the deferred channel quote lookup",
  async () => {
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
    const account = mount(true, true, { directoryPermissions: ownPostRights });
    const read = account.readChannelWindow.getMockImplementation();
    if (!read) throw Error("Missing local reader");
    account.readChannelWindow.mockImplementation(async (q) =>
      q.channelId === design
        ? {
            posts: [
              {
                ...root,
                ...retainedMessageWithLink(),
                channelId: design,
                rootId: null,
                messageSource: null,
                message: "Saved Design row",
              },
            ],
            older: { kind: "end" },
            newer: { kind: "end" },
            firstInaccessiblePostTime: 0,
          }
        : read(q),
    );
    const select = async (label: string) => {
      fireEvent.click(
        await screen.findByRole("button", { name: "Open channels" }),
      );
      fireEvent.click(await screen.findByRole("button", { name: label }));
    };
    await screen.findByText(root.message);
    await select("Design");
    await screen.findByText("Saved Design row");
    await select("General");
    await screen.findByText(root.message);
    const held = deferred<void>();
    const authors = vi.fn();
    account.prepareOpeningPosts
      .mockClear()
      .mockImplementationOnce(async (posts, signal) => {
        await held.promise;
        signal?.throwIfAborted();
        authors();
        return posts;
      });
    account.selectSidebarChannel.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Find a channel" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Find a channel" }),
    );
    fireEvent.change(dialog.getByRole("combobox"), {
      target: { value: "Design" },
    });
    fireEvent.click(await dialog.findByRole("option", { name: "Design" }));
    await waitFor(() =>
      expect(account.prepareOpeningPosts).toHaveBeenCalledOnce(),
    );
    const field = screen.getByRole("textbox", { name: /Message.*General/i });
    field.focus();
    fireEvent.keyDown(field, { key: "ArrowUp" });
    const editor = await screen.findByRole("textbox", { name: "Edit message" });
    await act(async () => held.resolve());
    expect(editor.isConnected).toBe(true);
    expect(authors).not.toHaveBeenCalled();
    expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  },
);

test("switching again during a retained quote read cancels the author lookup", async () => {
  const account = mount(true, true, {
    contents: retainedMessageWithLink(),
  });
  const row = await screen.findByText(root.message);
  const viewport = row.closest(".timeline-scroll");
  if (!viewport) throw Error("Missing channel timeline");
  Object.defineProperty(viewport, "clientHeight", { value: 480 });
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await screen.findByRole("main", { name: "Design" });
  await waitFor(() => expect(row.isConnected).toBe(false));
  const held = deferred<void>();
  const authors = vi.fn();
  account.prepareOpeningPosts
    .mockClear()
    .mockImplementationOnce(async (posts, signal) => {
      await held.promise;
      signal?.throwIfAborted();
      authors();
      return posts;
    });
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  await waitFor(() =>
    expect(account.prepareOpeningPosts).toHaveBeenCalledOnce(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await act(async () => held.resolve());
  expect(account.prepareOpeningPosts.mock.calls[0][1]?.aborted).toBe(true);
  expect(authors).not.toHaveBeenCalled();
  expect(screen.getByRole("main", { name: "Design" })).toBeTruthy();
});

test.each([0, 3])(
  "the retained channel shows %i replies before SQLite responds",
  async (count) => {
    const account = mount(true, true, {
      directoryPermissions: ["add_reaction", "remove_reaction"],
      contents: retainedMessageWithLink(),
      reactions: [fixtureReaction(root.id, "wave", foreign)],
    });
    const first = await screen.findByRole("button", {
      name: /Open thread, 1 reply/,
    });
    await screen.findByRole("button", { name: /^Reaction wave, 1/ });
    const viewport = first.closest(".timeline-scroll");
    if (!viewport) throw Error("Missing channel timeline");
    Object.defineProperty(viewport, "clientHeight", { value: 480 });
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    await screen.findByRole("main", { name: "Design" });
    await waitFor(() => expect(first.isConnected).toBe(false));
    act(() => account.commitRootSummary(2, 400, [foreign]));
    const prepare = deferred<void>();
    account.prepareOpeningPosts
      .mockClear()
      .mockImplementation(async (posts) => {
        await prepare.promise;
        return posts;
      });
    const held =
      deferred<Awaited<ReturnType<Connection["readChannelWindow"]>>>();
    account.readChannelWindow.mockReturnValue(held.promise);
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    await waitFor(() =>
      expect(account.prepareOpeningPosts).toHaveBeenCalledOnce(),
    );
    await act(async () => {
      account.deliverReaction(root.id, [], "32");
      account.commitRootSummary(count, count ? 500 : 0, count ? [foreign] : []);
      account.notifyChannelHistoryChanged(general, undefined, [
        {
          ...localRoot(),
          kind: "save",
          message: "stale body",
          threadSummaryObservation: "1",
          threadSummary: {
            replyCount: 2,
            lastReplyAt: 400,
            participantIds: [foreign],
          },
        },
      ]);
      prepare.resolve();
    });
    const reopened = (await screen.findByText(root.message)).closest("article");
    if (!reopened) throw Error("Missing retained message");
    const current = within(reopened);
    expect(
      current.queryByRole("button", { name: /^Reaction wave,/ }),
    ).toBeNull();
    if (count) {
      const button = current.getByRole("button", {
        name: /Open thread, 3 replies/,
      });
      expect(button.querySelector("time")?.dateTime).toBe(
        new Date(500).toISOString(),
      );
    } else
      expect(
        current.queryByRole("button", { name: /Open thread,/ }),
      ).toBeNull();
  },
);

test("the retained channel receives a summary between selection and mount", async () => {
  const account = mount(true);
  const first = await screen.findByRole("button", {
    name: /Open thread, 1 reply/,
  });
  const pane = first.closest(".timeline-scroll");
  if (!pane) throw Error("Missing timeline");
  Object.defineProperty(pane, "clientHeight", { value: 480 });
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await screen.findByRole("main", { name: "Design" });
  await waitFor(() => expect(first.isConnected).toBe(false));
  const selected = deferred<boolean>();
  account.selectSidebarChannel
    .mockClear()
    .mockReturnValueOnce(selected.promise);
  account.readChannelWindow.mockReturnValue(
    deferred<Awaited<ReturnType<Connection["readChannelWindow"]>>>().promise,
  );
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  await waitFor(() =>
    expect(account.selectSidebarChannel).toHaveBeenCalledOnce(),
  );
  await act(async () => {
    selected.resolve(true);
    await selected.promise;
    expect(screen.queryByRole("main", { name: "General" })).toBeNull();
    account.commitRootSummary(0, 0, []);
  });
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing restored row");
  expect(
    within(row).queryByRole("button", { name: /Open thread,/ }),
  ).toBeNull();
});

test("the retained channel uses the signed reaction list before its background read returns", async () => {
  const mine = fixtureReaction(root.id, "+1");
  const peer = fixtureReaction(root.id, "wave", foreign);
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [mine],
    contents: retainedMessageWithLink(),
  });
  account.readRecentEmoji.mockResolvedValue([{ kind: "standard", name: "+1" }]);
  account.readPostReactions.mockResolvedValue([mine]);
  account.removeOwnReaction.mockResolvedValue();
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );
  const row = (await screen.findByText(root.message)).closest("article");
  const viewport = row?.closest(".timeline-scroll");
  if (!row || !viewport) throw Error("Missing channel timeline");
  Object.defineProperty(viewport, "clientHeight", { value: 480 });
  const shown = within(row);
  fireEvent.click(
    await shown.findByRole("button", { name: "Remove reaction :+1:" }),
  );
  await shown.findByRole("button", { name: "Check" });
  expect(shown.queryByRole("button", { name: /^Reaction \+1,/ })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await screen.findByRole("main", { name: "Design" });
  await waitFor(() => expect(row.isConnected).toBe(false));
  const prepare = deferred<void>();
  account.prepareOpeningPosts.mockClear().mockImplementation(async (posts) => {
    await prepare.promise;
    return posts;
  });
  const held = deferred<Awaited<ReturnType<Connection["readChannelWindow"]>>>();
  account.readChannelWindow.mockClear().mockReturnValue(held.promise);
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  await waitFor(() =>
    expect(account.prepareOpeningPosts).toHaveBeenCalledOnce(),
  );
  await act(async () => {
    account.deliverReaction(root.id, [peer], "32");
    account.deliverReaction(root.id, [mine], "31");
    prepare.resolve();
  });
  const reopened = (await screen.findByText(root.message)).closest("article");
  if (!reopened) throw Error("Missing retained message");
  const current = within(reopened);
  expect(
    current.getByRole("button", { name: /^Reaction wave, 1\b/ }),
  ).toBeTruthy();
  expect(current.queryByRole("button", { name: /^Reaction \+1,/ })).toBeNull();
  expect(current.queryByRole("button", { name: "Check" })).toBeNull();
  expect(account.removeOwnReaction).toHaveBeenCalledOnce();
  expect(account.verifySelectedPostReactions).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(account.readChannelWindow.mock.lastCall?.[0].channelId).toBe(
      general,
    ),
  );
});

test("a signed reaction list replaces the old reply reactions in a parked Threads pane", async () => {
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
  });
  const source = inboxRow(account);
  const mine = { ...fixtureReaction(reply.id, "+1"), channelId: design };
  const peer = {
    ...fixtureReaction(reply.id, "wave", foreign),
    channelId: design,
  };
  const answer = {
    ...reply,
    channelId: design,
    rootId: source.id,
    reactions: [mine],
    reactionObservation: "30",
  };
  const threadPage = {
    kind: "page" as const,
    root: { ...source, rootId: "", messageSource: undefined },
    replies: [answer],
    next: null,
  };
  account.readThreadPage.mockImplementation(async ({ cursor }) =>
    cursor ? { ...threadPage, replies: [] } : threadPage,
  );
  account.readRecentEmoji.mockResolvedValue([{ kind: "standard", name: "+1" }]);
  account.readPostReactions.mockResolvedValue([mine]);
  account.removeOwnReaction.mockResolvedValue();
  account.refreshAcknowledgedPostReactions.mockImplementation((_, done) =>
    done?.(false),
  );
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  async function openReply() {
    fireEvent.click(
      await screen.findByRole("button", { name: /Review this build/ }),
    );
    const pane = await screen.findByRole("complementary", { name: "Thread" });
    const row = (await within(pane).findByText(answer.message)).closest(
      "article",
    );
    if (!row) throw Error("Missing thread reply");
    return { pane, shown: within(row) };
  }
  const { pane, shown } = await openReply();
  fireEvent.click(
    await shown.findByRole("button", { name: "Remove reaction :+1:" }),
  );
  await shown.findByRole("button", { name: "Check" });
  expect(shown.queryByRole("button", { name: /^Reaction \+1,/ })).toBeNull();
  fireEvent.click(within(pane).getByRole("button", { name: "Close thread" }));
  await waitFor(() => expect(pane.isConnected).toBe(false));

  await act(async () => {
    account.deliverReaction(reply.id, [peer], "32", performance.now(), design);
    account.notifyChannelHistoryChanged(design, undefined, [
      channelPostChange(design, answer.id, {
        ...answer,
        updateAt: answer.updateAt + 1,
      }),
    ]);
    account.deliverReaction(reply.id, [mine], "31", performance.now(), design);
  });
  const reopened = (await openReply()).shown;
  await reopened.findByRole("button", { name: /^Reaction wave, 1\b/ });
  expect(reopened.queryByRole("button", { name: /^Reaction \+1,/ })).toBeNull();
  expect(reopened.queryByRole("button", { name: "Check" })).toBeNull();
  expect(account.removeOwnReaction).toHaveBeenCalledOnce();
  expect(account.verifySelectedPostReactions).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(account.readThreadPage.mock.lastCall?.[0]).toMatchObject({
      cursor: undefined,
      direction: "down",
    }),
  );
});

test("a cold standard catalog cannot offer an Add shortcut for an owned alias", async () => {
  let lookup: typeof findStandardEmoji | undefined;
  const catalog = new EventTarget();
  function subscribe(notify: () => void) {
    catalog.addEventListener("ready", notify);
    return () => catalog.removeEventListener("ready", notify);
  }
  const useCatalog = useSyncExternalStore<typeof findStandardEmoji | undefined>;
  vi.spyOn(standardEmojiLookup, "useStandardEmojiLookup").mockImplementation(
    useCatalog.bind(null, subscribe, () => lookup),
  );
  const recorded = fixtureReaction(root.id, "thumbsup");
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    reactions: [recorded],
  });
  account.readRecentEmoji.mockResolvedValue([
    { kind: "standard", name: "+1" },
    { kind: "custom", name: "fixture_custom", id: "e".repeat(26) },
  ]);
  account.readPostReactions.mockResolvedValue([recorded]);
  account.removeOwnReaction.mockResolvedValue(undefined);
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Missing original post");
  const shown = within(row);
  await shown.findByRole("button", { name: "Add reaction :fixture_custom:" });
  expect(shown.queryByRole("button", { name: /reaction :\+1:/ })).toBeNull();
  expect(
    shown.getAllByRole("button", { name: "Add reaction" }).length,
  ).toBeGreaterThan(0);
  expect(account.readPostReactions).not.toHaveBeenCalled();
  expect(account.addOwnReaction).not.toHaveBeenCalled();

  act(() => {
    lookup = findStandardEmoji;
    catalog.dispatchEvent(new Event("ready"));
  });
  const ready = await shown.findByRole("button", {
    name: "Remove reaction :+1:",
  });
  fireEvent.click(ready);
  await waitFor(() =>
    expect(account.removeOwnReaction).toHaveBeenCalledExactlyOnceWith(
      root.id,
      "thumbsup",
      expect.any(AbortSignal),
    ),
  );
  expect(account.addOwnReaction).not.toHaveBeenCalled();
});

test("a lost reply reaction keeps its original thread and retries only the read", async () => {
  const account = mount(true, true, {
    directoryPermissions: ["add_reaction", "remove_reaction"],
    second: true,
    quickReactions: false,
    reactions: [fixtureReaction(reply.id, "wave", foreign)],
  });
  account.readRecentEmoji.mockResolvedValue([
    { kind: "standard", name: "tada" },
  ]);
  const pending = deferred<Reaction>();
  account.addOwnReaction.mockReturnValue(pending.promise);
  const channelOriginal = (await screen.findByText(root.message)).closest(
    "article",
  );
  if (!channelOriginal) throw Error("Missing original root");
  fireEvent.click(
    within(channelOriginal).getByRole("button", { name: /Open thread/ }),
  );
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  const thread = within(pane);
  const field = await thread.findByRole("textbox", {
    name: "Reply in thread…",
  });
  fireEvent.change(field, { target: { value: "parked copy" } });
  const replyRow = (await thread.findByText(reply.message)).closest("article");
  if (!replyRow) throw Error("Missing original reply");
  const wave = within(replyRow).getByRole("button", {
    name: /^Reaction wave,/,
  });
  expect(replyRow.querySelector(".post-reaction-quick")).toBeNull();
  expect(replyRow.querySelector(".post-reaction-palette")).toBeTruthy();
  fireEvent.click(wave);
  await waitFor(() =>
    expect(account.addOwnReaction).toHaveBeenCalledExactlyOnceWith(
      reply.id,
      "wave",
      expect.any(AbortSignal),
    ),
  );

  const elsewhere = (await screen.findByText(secondRoot.message)).closest(
    "article",
  );
  if (!elsewhere) throw Error("Missing other thread");
  fireEvent.click(
    within(elsewhere).getByRole("button", { name: "Open thread" }),
  );
  await thread.findByText(secondRoot.message);
  await act(async () =>
    pending.reject(new FetchError(new TypeError("response dropped"))),
  );
  expect(thread.queryByRole("button", { name: "Check" })).toBeNull();
  fireEvent.click(
    within(channelOriginal).getByRole("button", { name: /Open thread/ }),
  );
  const check = await thread.findByRole("button", {
    name: "Check",
  });
  expect(
    await thread.findByRole("textbox", { name: "Reply in thread…" }),
  ).toHaveProperty("value", "parked copy");
  check.focus();
  account.verifySelectedPostReactions.mockRejectedValueOnce(
    new TypeError("lost read"),
  );
  fireEvent.click(check);
  await thread.findByText("Couldn’t check. The reaction is still unconfirmed.");
  expect(document.activeElement).toBe(check);
  const now = [
    fixtureReaction(reply.id, "wave", foreign),
    fixtureReaction(reply.id, "wave"),
  ];
  account.verifySelectedPostReactions.mockImplementationOnce(async () => {
    account.publishReaction(reply.id, now);
    return now;
  });
  fireEvent.click(check);
  const confirmed = await thread.findByRole("button", {
    name: /^Reaction wave, 2:/,
  });
  expect(confirmed.getAttribute("aria-pressed")).toBe("true");
  await waitFor(() => expect(document.activeElement).toBe(confirmed));
  expect(account.verifySelectedPostReactions).toHaveBeenCalledTimes(2);
  expect(account.addOwnReaction).toHaveBeenCalledTimes(1);
  expect(account.rememberRecentEmoji).not.toHaveBeenCalled();
});
