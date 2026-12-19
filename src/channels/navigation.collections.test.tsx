import {
  holdNextPostRead,
  nativeBack,
  openPins,
  pendingResult,
  resizeWorkspace,
} from "./navigation.test-utils.ts";

// Install the native mocks before importing the application.

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import { Configuration, ResponseError } from "../../vendor/mattermost/index.js";
import * as buildPlatform from "../build-platform.ts";
import { isAndroid } from "../build-platform.ts";
import { accountPostCollections } from "../mattermost/account-post-collections.ts";
import { accountSearch } from "../mattermost/account-search.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { ForbiddenProfileBatch } from "../mattermost/visible-profiles.ts";
import * as updateClient from "../updates/client.ts";
import {
  bookmark,
  design,
  firstFile,
  fixture,
  home,
  other,
  reply,
  root,
  search,
  summer,
  user,
  winter,
} from "./navigation-app.test-utils.tsx";
import { workspaceCommandModifier } from "./workspace-dom.test-utils.ts";

async function setupSavedDraft() {
  const width = vi
    .spyOn(Element.prototype, "clientWidth", "get")
    .mockReturnValue(1180);
  onTestFinished(() => width.mockRestore());
  const { account } = fixture();
  account.readDraft.mockResolvedValue({ message: "", revision: null });
  const files = await account.openDraftFileWorkspace();
  vi.spyOn(account, "openDraftFileWorkspace").mockResolvedValue(files);
  return async (main: HTMLElement, channelId: string) => {
    const message = "Unsent note";
    fireEvent.change(main, { target: { value: message } });
    files.readWorkingDrafts.mockResolvedValue({
      kind: "list",
      server: { kind: "available" },
      drafts: [
        {
          channelId,
          rootId: null,
          origin: "local",
          message,
          fileCount: 0,
          editedAt: 100,
          serverAlternative: null,
        },
      ],
    });
    const notify = account.subscribeToDraftChanges.mock.calls.at(-1)?.[0];
    if (!notify) throw Error("Missing draft subscription");
    await act(async () => {
      notify();
    });
  };
}

test.skipIf(!buildPlatform.targetPlatform).each([false, true])(
  "the Saved panel beside Home keeps its composer active (opened before typing: %s)",
  async (opened) => {
    const typeDraft = await setupSavedDraft();
    const main = await screen.findByRole("textbox", { name: "Message #Home…" });
    const open = async () => {
      fireEvent.click(
        await screen.findByRole("button", { name: "Saved messages" }),
      );
      await screen.findByRole("button", { name: /Saved root preview/ });
    };
    if (opened) await open();
    await typeDraft(main, home);
    if (!opened) await open();
    expect(screen.getByRole("textbox", { name: "Message #Home…" })).toBe(main);
    expect(screen.queryByRole("button", { name: /^Drafts/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Saved root preview/ }));
    await screen.findByRole("textbox", { name: "Message #Design…" });
    expect(
      (await screen.findByRole("button", { name: /^Drafts/ })).textContent,
    ).toBe("Drafts1");
  },
);

test.skipIf(!buildPlatform.targetPlatform)(
  "a draft started from Saved messages counts only on return to the collection",
  async () => {
    const typeDraft = await setupSavedDraft();
    fireEvent.click(
      await screen.findByRole("button", { name: "Saved messages" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Saved root preview/ }),
    );
    const back = await screen.findByRole("button", {
      name: "Back to saved messages",
    });
    const main = await screen.findByRole("textbox", {
      name: "Message #Design…",
    });
    await typeDraft(main, design);
    expect(screen.queryByRole("button", { name: /^Drafts/ })).toBeNull();
    fireEvent.click(back);
    expect(
      (await screen.findByRole("button", { name: /^Drafts/ })).textContent,
    ).toBe("Drafts1");
  },
);

test("the header and shortcut scope a conversation reached from Saved messages", async () => {
  fixture();
  fireEvent.click(
    await screen.findByRole("button", { name: "Saved messages" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: /Saved root preview/ }),
  );
  await screen.findByRole("button", { name: "Back to saved messages" });
  const opener = await screen.findByRole("button", {
    name: "Search in this conversation",
  });
  for (const action of ["header", "shortcut"]) {
    if (action === "header") fireEvent.click(opener);
    else
      fireEvent.keyDown(opener, {
        key: "F",
        code: "KeyF",
        shiftKey: true,
        metaKey: buildPlatform.usesMacOSOverlay,
        ctrlKey: !buildPlatform.usesMacOSOverlay,
      });
    const field = await screen.findByRole<HTMLInputElement>("combobox", {
      name: "Search messages",
    });
    expect(field.value).toBe("in:Design ");
    fireEvent.keyDown(field, { key: "Escape" });
    expect(
      screen.getByRole("button", { name: "Back to saved messages" }),
    ).toBeTruthy();
  }
});

test.each(["cancel", "failure"])(
  "retains the Saved return route when search preparation ends in %s",
  async (outcome) => {
    const { account } = fixture();
    fireEvent.click(
      await screen.findByRole("button", { name: "Saved messages" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Saved root preview/ }),
    );
    const back = { name: "Back to saved messages" };
    await screen.findByRole("button", back);
    const opener = screen.getByRole("button", {
      name: "Search in this conversation",
    });
    const pending = pendingResult<string>();
    account.readSearchTimezone.mockReturnValueOnce(pending.promise);
    fireEvent.click(opener);
    const form = within(await screen.findByRole("dialog"));
    fireEvent.click(form.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(account.readSearchTimezone).toHaveBeenCalled());
    if (outcome === "failure") {
      await act(async () => pending.reject(Error("unavailable")));
      await form.findByRole("alert");
    }
    fireEvent.click(form.getByRole("button", { name: "Close search" }));
    if (outcome === "cancel") await act(async () => pending.resolve("UTC"));
    expect(document.activeElement).toBe(opener);
    expect(account.readPostSearchPage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", back));
    await screen.findByRole("complementary", { name: "Saved messages" });
  },
);

test.each([root, reply])(
  "opens a saved root or collapsed reply by ID, then returns to its scroll position and channel draft $id",
  async (target) => {
    const { account } = fixture();
    const trigger = await screen.findByRole("button", {
      name: "Saved messages",
    });
    fireEvent.click(trigger);
    const pane = await screen.findByRole("complementary", {
      name: "Saved messages",
    });
    const title =
      target === root ? "Saved root preview" : "Saved reply preview";
    const button = await within(pane).findByRole("button", {
      name: new RegExp(title),
    });
    expect(within(pane).getAllByRole("listitem")[0].textContent).toContain(
      "Saved reply preview",
    );
    expect(within(pane).getByText("Pinned")).toBeTruthy();
    const scroll = pane.querySelector(".collection-rows") as HTMLElement;
    scroll.scrollTop = 17;
    fireEvent.click(button);
    const post = await screen.findByText(target.message);
    if (target === reply)
      expect(
        screen.getByRole("complementary", { name: "Thread" }).contains(post),
      ).toBe(true);
    expect(account.readPostAnchor).toHaveBeenCalledWith(
      target.id,
      expect.any(AbortSignal),
      target.channelId,
    );
    if (target === root)
      fireEvent.click(
        screen.getByRole("button", { name: "Back to saved messages" }),
      );
    else fireEvent.keyDown(window, { key: "Escape" });
    const restored = await screen.findByRole("button", {
      name: new RegExp(title),
    });
    await waitFor(() => expect(document.activeElement).toBe(restored));
    expect(restored.closest(".collection-rows")?.scrollTop).toBe(17);
    expect(account.readSavedPosts).toHaveBeenCalledTimes(1);
    const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Home…",
    });
    await waitFor(() => expect(draft.value).toBe("Original unfinished draft"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.activeElement).toBe(trigger);
  },
);

test("opens pins in the selected channel, distinguishes a confirmed personal mark, and forgets it after unsaving", async () => {
  const { account } = fixture();
  const trigger = await screen.findByRole("button", { name: "Saved messages" });
  fireEvent.click(trigger);
  await screen.findByRole("button", { name: /Saved root preview/ });
  const menu = screen.getByRole("button", { name: "Channel menu, Home" });
  const pins = async () => {
    fireEvent.click(menu);
    const item = screen.getByRole("menuitem", { name: "Pinned messages" });
    expect(document.activeElement).toBe(
      screen.getByRole("menuitem", { name: "Conversation info" }),
    );
    fireEvent.click(item);
    return within(
      await screen.findByRole("complementary", { name: "Pinned messages" }),
    );
  };
  let opened = await pins();
  await opened.findByText("Home pin");
  expect(opened.getByText("Saved by you")).toBeTruthy();
  expect(account.readPinnedChannelPosts).toHaveBeenCalledWith(
    home,
    expect.any(AbortSignal),
  );
  expect(
    opened.getByRole("button", { name: "Unpin for everyone" }),
  ).toBeTruthy();
  fireEvent.click(opened.getByRole("button", { name: "Close collection" }));
  expect(document.activeElement).toBe(menu);
  fireEvent.click(trigger);
  const row = (
    await screen.findByRole("button", { name: /Saved root preview/ })
  ).closest("li") as HTMLElement;
  const remove = within(row).getByRole("button", { name: "Remove from saved" });
  remove.focus();
  fireEvent.click(remove);
  await waitFor(() => expect(row.isConnected).toBe(false));
  expect(account.writeSavedPost).toHaveBeenCalledWith(
    root.id,
    false,
    expect.any(AbortSignal),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Remove from saved" }),
  );
  opened = await pins();
  await opened.findByText("Home pin");
  expect(opened.queryByText("Saved by you")).toBeNull();
  expect(account.setPostPinned).not.toHaveBeenCalled();
  account.setPostPinned.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  const action = opened.getByRole("button", { name: "Unpin for everyone" });
  fireEvent.click(action);
  expect(await opened.findByRole("alert")).toBeTruthy();
  expect(opened.getByText("Home pin")).toBeTruthy();
  fireEvent.click(action);
  await opened.findByText("No pinned messages in this channel.");
  expect(
    opened.getByRole("heading", {
      name: "Pinned messages",
      description: "# Home · visible to all members",
    }),
  ).toBeTruthy();
  expect(account.setPostPinned).toHaveBeenCalledTimes(2);
});

test("pins identify their source during first read and after a channel switch", async () => {
  const { account } = fixture();
  account.readPinnedChannelPosts.mockImplementationOnce(
    () => new Promise(() => {}),
  );
  account.readPinnedChannelPosts.mockResolvedValueOnce({
    items: [],
    firstInaccessiblePostTime: 0,
  });
  const initial = await openPins("Home");
  expect(initial.getByText("Loading messages…")).toBeTruthy();
  expect(document.activeElement).toBe(
    initial.getByRole("heading", {
      name: "Pinned messages",
      description: "# Home · visible to all members",
    }),
  );
  const signal = account.readPinnedChannelPosts.mock.calls[0]?.[1];
  fireEvent.click(screen.getByRole("button", { name: "Third channel" }));
  expect(signal?.aborted).toBe(true);
  expect(
    screen.queryByRole("complementary", { name: "Pinned messages" }),
  ).toBeNull();
  const next = await openPins("Third channel");
  await next.findByText("No pinned messages in this channel.");
  expect(
    next.getByRole("heading", {
      name: "Pinned messages",
      description: "# Third channel · visible to all members",
    }),
  ).toBeTruthy();
  expect(account.readPinnedChannelPosts.mock.calls.map(([id]) => id)).toEqual([
    home,
    other,
  ]);
  expect(account.readChannelIdentity).not.toHaveBeenCalled();
});

test("reopens pins with the same rows and reading place while revisiting the channel", async () => {
  const { account } = fixture();
  type Result = Awaited<ReturnType<typeof account.readPinnedChannelPosts>>;
  const messages = (channelId: string, rows: string[]): Result => ({
    items: rows.map((message, i) => ({
      id: String(i + 1).repeat(26),
      channelId,
      userId: user,
      message,
      cards: [],
      isPinned: true,
    })),
    firstInaccessiblePostTime: 0,
  });
  const late = pendingResult<Result>();
  const renewed = pendingResult<Result>();
  const emptyRead = pendingResult<Result>();
  account.readPinnedChannelPosts
    .mockResolvedValueOnce(messages(home, ["First pin", "Second pin"]))
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce(messages(other, ["Other channel pin"]))
    .mockReturnValueOnce(renewed.promise)
    .mockReturnValueOnce(emptyRead.promise);
  const second = { name: /Second pin/ };
  let pane = await openPins("Home");
  const remembered = await pane.findByRole("button", second);
  const list = remembered.closest<HTMLElement>(".collection-rows");
  if (!list) throw new Error("Expected the collection scroll container");
  list.scrollTop = 37;
  remembered.focus();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Channel menu, Home" }),
  );

  pane = await openPins("Home");
  const reopened = pane.getByRole("button", second);
  expect(pane.getAllByRole("listitem")).toHaveLength(2);
  expect(reopened.closest(".collection-rows")?.scrollTop).toBe(37);
  expect(document.activeElement).toBe(reopened);
  await waitFor(() =>
    expect(account.readPinnedChannelPosts).toHaveBeenCalledTimes(2),
  );
  const closing = account.readPinnedChannelPosts.mock.calls[1]?.[1];
  fireEvent.click(screen.getByRole("button", { name: "Third channel" }));
  expect(closing?.aborted).toBe(true);
  pane = await openPins("Third channel");
  await pane.findByText("Other channel pin");
  await act(async () => late.resolve(messages(home, ["Late Home pin"])));
  expect(pane.queryByText("Late Home pin")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  pane = await openPins("Home");
  expect(pane.getByRole("button", second)).toBeTruthy();
  expect(pane.queryByText("Other channel pin")).toBeNull();
  expect(pane.queryByText("Late Home pin")).toBeNull();
  await waitFor(() =>
    expect(account.readPinnedChannelPosts.mock.calls.map(([id]) => id)).toEqual(
      [home, home, other, home],
    ),
  );
  pane.getByRole("button", second).focus();
  await act(async () => renewed.resolve(messages(home, [])));
  const empty = pane.getByText("No pinned messages in this channel.");
  expect(document.activeElement).toBe(empty);
  fireEvent.click(pane.getByRole("button", { name: "Close collection" }));
  pane = await openPins("Home");
  expect(pane.getByText("No pinned messages in this channel.")).toBeTruthy();
  expect(pane.queryByText("Loading messages…")).toBeNull();
  await act(async () => emptyRead.resolve(messages(home, [])));
});

test.each([403, 404])(
  "discarding pinned results after HTTP %s makes the next visit cold",
  async (status) => {
    const { account } = fixture();
    const denied =
      pendingResult<
        Awaited<ReturnType<typeof account.readPinnedChannelPosts>>
      >();
    account.readPinnedChannelPosts
      .mockImplementationOnce(async () => ({
        items: [
          {
            id: root.id,
            channelId: home,
            userId: user,
            message: "Home pin",
            cards: [],
            isPinned: true,
          },
        ],
        firstInaccessiblePostTime: 0,
      }))
      .mockReturnValueOnce(denied.promise)
      .mockImplementationOnce(() => new Promise(() => {}));
    let pane = await openPins("Home");
    await pane.findByText("Home pin");
    fireEvent.click(pane.getByRole("button", { name: "Close collection" }));
    pane = await openPins("Home");
    pane.getByRole("button", { name: /Home pin/ }).focus();
    await act(async () =>
      denied.reject(new ResponseError(new Response(null, { status }))),
    );
    const heading = pane.getByRole("heading", { name: "Pinned messages" });
    expect(pane.getByRole("alert")).toBeTruthy();
    expect(pane.queryByText("Home pin")).toBeNull();
    expect(heading.hasAttribute("aria-describedby")).toBe(false);
    expect(document.activeElement).toBe(heading);
    fireEvent.click(pane.getByRole("button", { name: "Close collection" }));
    pane = await openPins("Home");
    expect(pane.getByText("Loading messages…")).toBeTruthy();
    expect(pane.queryByText("Home pin")).toBeNull();
  },
);

test("a confirmed removal from the joined sidebar evicts the closed pinned collection", async () => {
  const { account } = fixture();
  let pins = await openPins("Home");
  await pins.findByText("Home pin");
  fireEvent.click(pins.getByRole("button", { name: "Close collection" }));
  const before = await account.readTeamSidebar(winter);
  if (!before) throw Error("Fixture sidebar required");
  account.readTeamSidebar.mockResolvedValue({
    selectedChannel: other,
    selection: {
      kind: "channel",
      channelId: other,
      version: before.selection.version,
    },
    data: {
      ...before.data,
      channels: before.data.channels.filter(({ id }) => id !== home),
    },
  });
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const refreshes = account.refreshTeamSidebar.mock.calls.length;
  try {
    act(() => window.dispatchEvent(new Event("offline")));
    await screen.findByRole("button", { name: "Channel menu, Third channel" });
    online.mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event("online")));
    expect(account.refreshTeamSidebar.mock.calls.length).toBeGreaterThan(
      refreshes,
    );
    expect(screen.queryByRole("button", { name: "Home" })).toBeNull();

    account.readTeamSidebar.mockResolvedValue(before);
    online.mockReturnValue(false);
    act(() => window.dispatchEvent(new Event("offline")));
    online.mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event("online")));
    fireEvent.click(await screen.findByRole("button", { name: "Home" }));
    account.readPinnedChannelPosts.mockImplementationOnce(
      () => new Promise(() => {}),
    );
    pins = await openPins("Home");
    expect(pins.getByText("Loading messages…")).toBeTruthy();
    expect(pins.queryByText("Home pin")).toBeNull();
  } finally {
    online.mockRestore();
  }
});

test.each([
  ["P", "# Home"],
  ["D", "aurora"],
  ["G", "Home"],
] as const)(
  "pins use the display name for conversation kind %s",
  async (homeKind, caption) => {
    const peer = "z".repeat(26);
    const { account, profileReads } = fixture({
      homeKind,
      homeName: [user, peer].join("__"),
    });
    const profile = channelProfile({ id: peer, username: "aurora" });
    account.readSavedProfiles.mockResolvedValue({
      profiles: { [peer]: profile },
      usernames: {},
    });
    profileReads.mockImplementation(async ({ ids }) =>
      ids.includes(peer) ? [profile] : [],
    );
    const name = homeKind === "D" ? "aurora" : "Home";
    fireEvent.click(
      await screen.findByRole("button", { name: `Channel menu, ${name}` }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Pinned messages" }));
    expect(
      screen.getByRole("heading", {
        name: "Pinned messages",
        description: `${caption} · visible to all members`,
      }),
    ).toBeTruthy();
    expect(account.readChannelIdentity).not.toHaveBeenCalled();
  },
);

test.each(["saved", "pins"] as const)(
  "a cold offline %s collection can be retried explicitly and keeps focus through failure and success",
  async (kind) => {
    const { account } = fixture();
    const trigger = await screen.findByRole("button", {
      name: "Saved messages",
    });
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      act(() => window.dispatchEvent(new Event("offline")));
      if (kind === "saved") fireEvent.click(trigger);
      else {
        fireEvent.click(
          screen.getByRole("button", { name: "Channel menu, Home" }),
        );
        fireEvent.click(
          screen.getByRole("menuitem", { name: "Pinned messages" }),
        );
      }
      const name = kind === "saved" ? "Saved messages" : "Pinned messages";
      const pane = within(await screen.findByRole("complementary", { name }));
      const read =
        kind === "saved"
          ? account.readSavedPosts
          : account.readPinnedChannelPosts;
      expect(read).not.toHaveBeenCalled();
      read.mockRejectedValueOnce(new TypeError("Disconnected"));
      let retry = await pane.findByRole("button", { name: "Try again" });
      retry.focus();
      fireEvent.click(retry);
      await pane.findByRole("alert");
      expect(document.activeElement).toBe(pane.getByRole("heading", { name }));
      retry = pane.getByRole("button", { name: "Try again" });
      retry.focus();
      fireEvent.click(retry);
      const label = kind === "saved" ? "Saved root preview" : "Home pin";
      const row = await pane.findByRole("button", { name: new RegExp(label) });
      expect(document.activeElement).toBe(pane.getByRole("heading", { name }));
      expect(row.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(row);
      expect(account.readPostAnchor).not.toHaveBeenCalled();
      online.mockReturnValue(true);
      act(() => window.dispatchEvent(new Event("online")));
      expect(account.readPostAnchor).not.toHaveBeenCalled();
      fireEvent.click(row);
      await waitFor(() =>
        expect(account.readPostAnchor).toHaveBeenCalledOnce(),
      );
    } finally {
      online.mockRestore();
    }
  },
);

test("a saved direct message keeps its known location when absent from the sidebar", async () => {
  const { account, profileReads } = fixture({ direct: true });
  const trigger = await screen.findByRole("button", { name: "Saved messages" });
  const peer = "z".repeat(26);
  const profile = channelProfile({ id: peer, username: "aurora" });
  account.readSavedProfiles.mockResolvedValue({
    profiles: { [peer]: profile },
    usernames: {},
  });
  profileReads.mockImplementation(async ({ ids }) =>
    ids.includes(peer) ? [profile] : [],
  );
  fireEvent.click(trigger);
  const saved = within(
    await screen.findByRole("complementary", { name: "Saved messages" }),
  );
  expect(await saved.findByText("aurora · direct message")).toBeTruthy();
  expect(
    saved.getByText("aurora · direct message · reply in thread"),
  ).toBeTruthy();
});

test("labels empty published bodies and attachments in saved rows", async () => {
  const { account } = fixture();
  const trigger = await screen.findByRole("button", { name: "Saved messages" });
  account.readSavedPosts.mockResolvedValueOnce({
    items: [
      { id: root.id, channelId: design, message: "---", cards: [] },
      {
        id: reply.id,
        channelId: design,
        message: "",
        fileIds: [bookmark],
        cards: [],
      },
    ],
    firstInaccessiblePostTime: 0,
  });
  fireEvent.click(trigger);
  const pane = within(
    await screen.findByRole("complementary", { name: "Saved messages" }),
  );
  expect(await pane.findByText("Attachment")).toBeTruthy();
  expect(pane.getByText("Message")).toBeTruthy();
});

test.each(["search", "saved"] as const)(
  "%s rejects a malformed result page before display and retries the same query with partial file details",
  async (source) => {
    const { account } = fixture();
    const fetchApi = vi.fn<typeof fetch>();
    const config = new Configuration({
      basePath: "https://fixture.test/site",
      fetchApi,
    });
    const named = {
      id: root.id,
      channel_id: design,
      message: "[note]: https://example.test",
      file_ids: [bookmark],
      metadata: {
        files: [
          {
            id: bookmark,
            post_id: root.id,
            channel_id: design,
            name: "verified.log",
          },
        ],
      },
    };
    const partial = {
      id: reply.id,
      channel_id: design,
      message: "",
      file_ids: [firstFile],
    };
    const page = (second: typeof partial & { metadata?: object }) =>
      Response.json({
        order: [root.id, reply.id],
        posts: { [root.id]: named, [reply.id]: second },
        matches: {},
        first_inaccessible_post_time: 0,
      });
    fetchApi
      .mockResolvedValueOnce(
        page({
          ...partial,
          message: "Visible text cannot mask a corrupt file",
          metadata: {
            files: [{ id: firstFile, post_id: root.id, name: "foreign.log" }],
          },
        }),
      )
      .mockResolvedValueOnce(page(partial));
    let panel: ReturnType<typeof within>;
    if (source === "search") {
      account.readPostSearchPage.mockImplementation(
        accountSearch(config, (read) => read()).readPostSearchPage,
      );
      panel = await search();
    } else {
      account.readSavedPosts.mockImplementation(
        accountPostCollections(config, user, (read) => read()).readSavedPosts,
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Saved messages" }),
      );
      panel = within(
        await screen.findByRole("complementary", { name: "Saved messages" }),
      );
    }
    const retry = await panel.findByRole("button", { name: "Try again" });
    expect(panel.queryByText("verified.log")).toBeNull();
    expect(panel.queryByText("foreign.log")).toBeNull();
    expect(
      panel.queryByText("Visible text cannot mask a corrupt file"),
    ).toBeNull();
    fireEvent.click(retry);
    expect(await panel.findByText("verified.log")).toBeTruthy();
    expect(
      panel.getByText(source === "search" ? "Attachment 1" : "Attachment"),
    ).toBeTruthy();
    expect(panel.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(fetchApi).toHaveBeenCalledTimes(2);
    const first = fetchApi.mock.calls[0],
      second = fetchApi.mock.calls[1];
    expect(second[0]).toEqual(first[0]);
    expect(second[1]?.body).toEqual(first[1]?.body);
  },
);

test("saved rows use the current card title and reveal an available filename after the cards are cleared", async () => {
  const { account } = fixture();
  const trigger = await screen.findByRole("button", { name: "Saved messages" });
  const source = {
    id: root.id,
    channelId: design,
    message: "",
    fileIds: [bookmark],
    attachments: {
      fileIds: [bookmark],
      files: [{ id: bookmark, name: "release-notes.txt" }],
    },
  };
  async function show(cards: [{ title: string; fields: [] }] | []) {
    account.readSavedPosts.mockResolvedValue({
      items: [{ ...source, cards }],
      firstInaccessiblePostTime: 0,
    });
    fireEvent.click(trigger);
    return within(
      await screen.findByRole("complementary", { name: "Saved messages" }),
    );
  }
  let pane = await show([{ title: "Original release", fields: [] }]);
  expect(await pane.findByText("Original release")).toBeTruthy();
  expect(pane.queryByText("release-notes.txt")).toBeNull();
  fireEvent.click(pane.getByRole("button", { name: "Close collection" }));
  pane = await show([{ title: "Updated release", fields: [] }]);
  expect(await pane.findByText("Updated release")).toBeTruthy();
  expect(pane.queryByText("Original release")).toBeNull();
  fireEvent.click(pane.getByRole("button", { name: "Close collection" }));
  pane = await show([]);
  expect(await pane.findByText("release-notes.txt")).toBeTruthy();
  expect(pane.queryByText("Updated release")).toBeNull();
});

test("a hidden saved page remains traversable, preserves the previous rows on retry, and discards a revoked response", async () => {
  const { account } = fixture();
  const trigger = await screen.findByRole("button", { name: "Saved messages" });
  account.readPreferences.mockResolvedValue({
    ids: new Set([root.id, reply.id, bookmark]),
    upperBound: 121,
  });
  account.readSavedPostsAtOffset
    .mockResolvedValueOnce({ items: [], firstInaccessiblePostTime: 0 })
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValueOnce({
      items: [
        {
          id: bookmark,
          channelId: design,
          message: "Oldest visible",
          cards: [],
        },
      ],
      firstInaccessiblePostTime: 1,
    });
  let onVisible: (() => void) | undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        private readonly notify: (
          rows: { isIntersecting: boolean; intersectionRatio: number }[],
        ) => void,
      ) {}
      observe(el: Element) {
        if (el.classList.contains("collection-edge"))
          onVisible = () =>
            this.notify([{ isIntersecting: true, intersectionRatio: 1 }]);
      }
      disconnect() {}
    },
  );
  fireEvent.click(trigger);
  const pane = within(
    await screen.findByRole("complementary", { name: "Saved messages" }),
  );
  await pane.findByText("Earlier saved messages haven’t loaded yet.");
  await waitFor(() => expect(onVisible).toBeTypeOf("function"));
  await act(async () => onVisible?.());
  await waitFor(() =>
    expect(account.readSavedPostsAtOffset).toHaveBeenCalledTimes(1),
  );
  await act(async () => onVisible?.());
  await pane.findByRole("alert");
  expect(pane.getByText("Saved reply preview")).toBeTruthy();
  fireEvent.click(
    pane.getByRole("button", { name: "Retry loading earlier saved messages" }),
  );
  await pane.findByText("Oldest visible");
  expect(
    pane.queryByText("Earlier saved messages haven’t loaded yet."),
  ).toBeNull();
  expect(
    account.readSavedPostsAtOffset.mock.calls.map(([, offset]) => offset),
  ).toEqual([60, 120, 120]);
  expect(account.readPreferences).toHaveBeenCalledTimes(1);
  account.readSavedPosts.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  fireEvent.click(pane.getByRole("button", { name: "Close collection" }));
  fireEvent.click(trigger);
  const reopened = within(
    await screen.findByRole("complementary", { name: "Saved messages" }),
  );
  await reopened.findByRole("heading", { name: "No access to saved messages" });
  expect(
    reopened.queryByRole("button", { name: /Saved root preview/ }),
  ).toBeNull();
  expect(reopened.queryByText("Oldest visible")).toBeNull();
});

test("reopening Saved keeps the previous rows through a failed refresh and retries with focus", async () => {
  const { account } = fixture();
  const trigger = await screen.findByRole("button", { name: "Saved messages" });
  fireEvent.click(trigger);
  const pane = () =>
    within(screen.getByRole("complementary", { name: "Saved messages" }));
  const options = { name: /Saved reply preview/ };
  await pane().findByRole("button", options);
  expect(pane().queryByRole("button", { name: "Refresh" })).toBeNull();
  fireEvent.click(trigger);
  let fail!: (error: Error) => void;
  account.readSavedPosts.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  fireEvent.click(trigger);
  await waitFor(() => expect(fail).toBeTypeOf("function"));
  const stale = pane().getByRole("button", options);
  stale.focus();
  expect(stale.getAttribute("aria-disabled")).toBe("false");
  await act(async () =>
    fail(new TypeError("Native REST request failed", { cause: "network" })),
  );
  const retry = await pane().findByRole("button", {
    name: "Retry update: Saved messages",
  });
  expect(document.activeElement).toBe(stale);
  expect(
    pane().getByText(
      "Saved messages couldn’t update: no connection. Showing the previous response",
    ),
  ).toBeTruthy();
  let finish!: (
    value: Awaited<ReturnType<typeof account.readSavedPosts>>,
  ) => void;
  const previous = await account.readSavedPosts.mock.results[0].value;
  account.readSavedPosts.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  retry.focus();
  fireEvent.click(retry);
  const waiting = await pane().findByText("Updating the list…", undefined, {
    timeout: 4500,
  });
  expect(document.activeElement).toBe(waiting.parentElement);
  await act(async () => finish(previous));
  await pane().findByText("Saved messages updated");
  expect(document.activeElement).toBe(stale);
  expect(account.readSavedPosts.mock.calls.map(([, offset]) => offset)).toEqual(
    [0, 0, 0],
  );
});

test.each([false, true])(
  "a late denial after the Saved retry control appears respects the current attempt (retried: %s)",
  async (retried) => {
    const { account } = fixture();
    const opener = await screen.findByRole("button", {
      name: "Saved messages",
    });
    fireEvent.click(opener);
    let pane = within(
      await screen.findByRole("complementary", { name: "Saved messages" }),
    );
    await pane.findByRole("button", { name: /Saved root preview/ });
    let refuse!: (error: Error) => void;
    account.readPreferences.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          refuse = reject;
        }),
    );
    account.readSavedPosts.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 503 })),
    );
    fireEvent.click(pane.getByRole("button", { name: "Close collection" }));
    fireEvent.click(opener);
    pane = within(
      await screen.findByRole("complementary", { name: "Saved messages" }),
    );
    const retry = await pane.findByRole("button", {
      name: "Retry update: Saved messages",
    });
    expect(
      pane.getByText(
        "Saved messages couldn’t update. Showing the previous response",
      ),
    ).toBeTruthy();
    retry.focus();
    if (retried) {
      fireEvent.click(retry);
      await pane.findByText("Saved messages updated");
    }
    await act(async () =>
      refuse(new ResponseError(new Response(null, { status: 403 }))),
    );
    if (retried) {
      expect(
        pane.getByRole("button", { name: /Saved root preview/ }),
      ).toBeTruthy();
      expect(pane.queryByText("No access to saved messages")).toBeNull();
    } else {
      expect(pane.getByRole("alert").textContent).toBe(
        "No access to saved messages",
      );
      expect(
        pane.queryByRole("button", { name: /Saved root preview/ }),
      ).toBeNull();
      expect(pane.queryByText(/showing the previous response/i)).toBeNull();
      expect(document.activeElement).toBe(
        pane.getByRole("heading", { name: "No access to saved messages" }),
      );
    }
    expect(account.readSavedPosts).toHaveBeenCalledTimes(retried ? 3 : 2);
  },
);

test("closing the collection cancels its pending read including a late unauthorized response", async () => {
  const { account } = fixture();
  const trigger = await screen.findByRole("button", { name: "Saved messages" });
  let fail!: (error: Error) => void;
  account.readSavedPosts.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  fireEvent.click(trigger);
  const pane = within(
    await screen.findByRole("complementary", { name: "Saved messages" }),
  );
  await pane.findByText("Loading saved messages…");
  await waitFor(() => expect(account.readSavedPosts).toHaveBeenCalledTimes(1));
  const signal = account.readSavedPosts.mock.calls[0][2];
  fireEvent.click(pane.getByRole("button", { name: "Close collection" }));
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    fail(new ResponseError(new Response(null, { status: 401 }))),
  );
  expect(document.activeElement).toBe(trigger);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Channel menu, Home" }),
  ).toBeTruthy();
});

test.each(
  ["Reactions", "Mentions", "Saved messages", "Pinned messages"].flatMap(
    (source) =>
      ["header", "keyboard", "bar"].map((control) => [control, source]),
  ),
)(
  "%s Back cancels a pending %s step before restoring the selected row",
  async (control, source) => {
    resizeWorkspace(947, ".workspace-window, .channels-frame");
    const { account } = fixture();
    const items = [
      { ...reply, message: "Selected reply" },
      { ...root, message: "Earlier message" },
    ];
    if (source === "Pinned messages") {
      account.readPinnedChannelPosts.mockResolvedValue({
        items: items.map(({ id, channelId, message, userId, rootId }) => ({
          id,
          channelId,
          userId,
          message,
          rootId: rootId ?? undefined,
          isPinned: true,
          cards: [],
        })),
        firstInaccessiblePostTime: 0,
      });
      fireEvent.click(await screen.findByRole("button", { name: "Design" }));
      await openPins("Design");
    } else {
      if (source === "Mentions") {
        account.openRecentMentions.mockResolvedValue({
          filterKey: "mentions",
          readPage: vi.fn().mockResolvedValue({
            items,
            nextPage: null,
            firstInaccessiblePostTime: 0,
          }),
        });
      } else if (source === "Reactions") {
        account.readReceivedReactions.mockResolvedValue({
          membership: "0",
          items: items.map((post, index) => ({ post, at: 100 - index })),
          next: null,
        });
      }
      const trigger = await screen.findByRole("button", {
        name: source === "Reactions" ? "Reactions to my messages" : source,
      });
      await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
      fireEvent.click(trigger);
    }
    const item = {
      name:
        source === "Saved messages" ? /Saved reply preview/ : /Selected reply/,
    };
    fireEvent.click(await screen.findByRole("button", item));
    const thread = await screen.findByRole("complementary", { name: "Thread" });
    const pane = within(thread);
    await pane.findByText(reply.message);
    const pending = holdNextPostRead(account);
    fireEvent.click(pane.getByRole("button", { name: "Next in list" }));
    await waitFor(() => expect(pending.signal()?.aborted).toBe(false));
    const back = () => {
      if (control === "keyboard") {
        if (nativeBack) nativeBack();
        else fireEvent.keyDown(window, { key: "Escape" });
      } else {
        const area =
          control === "header"
            ? thread.querySelector("header")
            : pane.getByRole("group", { name: new RegExp(source) });
        if (!area) throw Error("Missing thread header");
        fireEvent.click(
          within(area).getByRole("button", {
            name: `Back to ${source.toLowerCase()}`,
          }),
        );
      }
    };
    act(back);
    expect(pending.signal()?.aborted).toBe(true);
    await act(async () => pending.release());
    expect(thread.isConnected).toBe(true);
    expect(pane.getByText(reply.message)).toBeTruthy();
    expect(pane.getByRole("button", { name: "Next in list" })).toBeTruthy();
    act(back);
    const restored = await screen.findByRole("button", item);
    await waitFor(() => expect(document.activeElement).toBe(restored));
    expect(restored.getAttribute("aria-current")).toBe("true");
  },
);

test.each(["visible", "omitted", "forbidden"] as const)(
  "saved messages label an unlisted direct conversation after its peer profile is %s",
  async (result) => {
    const { account, profileReads } = fixture();
    const outside = "v".repeat(26),
      peer = "z".repeat(26);
    account.readChannelIdentity.mockResolvedValue({
      id: outside,
      kind: "D",
      teamId: "",
      name: [user, peer].join("__"),
      displayName: "",
      deleteAt: 0,
    });
    const profile = channelProfile({ id: peer, username: "aurora" });
    account.readSavedProfiles.mockImplementation(
      async (query: { ids: string[] }) => ({
        profiles: query.ids.includes(peer) ? { [peer]: profile } : {},
        usernames: {},
      }),
    );
    let finish!: (rows: ReturnType<typeof channelProfile>[]) => void;
    let refuse!: (error: ResponseError) => void;
    const refresh = new Promise<ReturnType<typeof channelProfile>[]>(
      (resolve, reject) => {
        finish = resolve;
        refuse = reject;
      },
    );
    profileReads.mockImplementation(async ({ ids }) =>
      ids.includes(peer) ? refresh : [],
    );
    account.readSavedPosts.mockResolvedValue({
      items: [
        {
          id: root.id,
          channelId: outside,
          message: "Saved outside",
          cards: [],
        },
      ],
      firstInaccessiblePostTime: 0,
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Saved messages" }),
    );
    const pane = within(
      await screen.findByRole("complementary", { name: "Saved messages" }),
    );
    await pane.findByText("aurora · direct message");
    await waitFor(() =>
      expect(profileReads).toHaveBeenCalledWith(
        expect.objectContaining({ ids: expect.arrayContaining([peer]) }),
        expect.any(AbortSignal),
      ),
    );
    await act(async () => {
      if (result === "forbidden")
        refuse(
          new ForbiddenProfileBatch(
            new ResponseError(new Response(null, { status: 403 })),
            [peer],
          ),
        );
      else finish(result === "visible" ? [profile] : []);
    });
    expect(
      pane.getByText(
        result === "forbidden" ? "direct message" : "aurora · direct message",
      ),
    ).toBeTruthy();
    if (result === "forbidden") expect(pane.queryByText(/aurora/)).toBeNull();
    expect(pane.getByText("Saved outside")).toBeTruthy();
    expect(pane.queryByText(/__/)).toBeNull();
    expect(account.readChannelIdentity).toHaveBeenCalledTimes(1);
  },
);

test("search labels an outside channel and retains its result when another channel refuses metadata", async () => {
  const { account } = fixture();
  const outside = "v".repeat(26),
    unavailable = "z".repeat(26);
  account.readPostSearchPage.mockResolvedValue({
    items: [
      { id: root.id, channelId: outside, message: "Release note", cards: [] },
      {
        id: reply.id,
        channelId: unavailable,
        message: "Other note",
        cards: [],
      },
    ],
    matches: null,
    isEnd: true,
    firstInaccessiblePostTime: 0,
  });
  account.readChannelIdentity.mockImplementation(async (id) => {
    if (id === unavailable)
      throw new ResponseError(new Response(null, { status: 403 }));
    return {
      id,
      kind: "O",
      name: "release",
      displayName: "Shared releases",
      teamId: summer,
      deleteAt: 0,
    };
  });
  const results = await search();
  await results.findByText("# Shared releases");
  expect(results.getByRole("button", { name: "Other note" })).toBeTruthy();
  expect(results.queryByText(unavailable)).toBeNull();
  expect(account.readChannelIdentity).toHaveBeenCalledTimes(2);
});

test("resuming all-team results over Saved keeps the labels of both sets", async () => {
  const { account } = fixture();
  const foreign = "v".repeat(26);
  account.readPostSearchPage.mockResolvedValue({
    items: [
      { id: root.id, channelId: foreign, message: "Release note", cards: [] },
    ],
    matches: null,
    isEnd: true,
    firstInaccessiblePostTime: 0,
  });
  account.readChannelIdentity.mockResolvedValue({
    id: foreign,
    kind: "O",
    name: "release",
    displayName: "Shared releases",
    teamId: summer,
    deleteAt: 0,
  });
  const first = await search(true);
  await first.findByText("# Shared releases · Summer");
  fireEvent.click(first.getByRole("button", { name: "Collapse results" }));
  fireEvent.click(screen.getByRole("button", { name: "Saved messages" }));
  const saved = within(
    await screen.findByRole("complementary", { name: "Saved messages" }),
  );
  const savedRow = await saved.findByRole("button", {
    name: /Saved root preview/,
  });
  const previous = savedRow.textContent;
  fireEvent.click(screen.getByRole("button", { name: /^Back to results/ }));
  await screen.findByText("# Shared releases · Summer");
  fireEvent.click(screen.getByRole("button", { name: "Collapse results" }));
  expect(savedRow.isConnected).toBe(true);
  expect(savedRow.textContent).toBe(previous);
  expect(account.readPostSearchPage).toHaveBeenCalledOnce();
});

test("steps between a saved channel post and reply, then Back opens the same selected row without rereading the list", async () => {
  resizeWorkspace(947, ".workspace-window, .channels-frame");
  const { account } = fixture();
  const trigger = await screen.findByRole("button", { name: "Saved messages" });
  fireEvent.click(trigger);
  const pane = within(
    await screen.findByRole("complementary", { name: "Saved messages" }),
  );
  fireEvent.click(
    await pane.findByRole("button", { name: /Saved root preview/ }),
  );
  const group = () =>
    within(screen.getByRole("group", { name: "Saved messages" }));
  await screen.findByRole("group", { name: "Saved messages" });
  expect(group().getByRole("status").textContent).toBe("2 of 2");
  expect(group().getByRole("button", { name: "Next in list" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.click(group().getByRole("button", { name: "Previous in list" }));
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  await within(thread).findByText(reply.message);
  expect(
    within(thread).getByRole("group", { name: "Saved messages" }),
  ).toBeTruthy();
  expect(group().getByRole("status").textContent).toBe("1 of 2");
  fireEvent.click(group().getByRole("button", { name: "Next in list" }));
  await waitFor(() =>
    expect(group().getByRole("status").textContent).toBe("2 of 2"),
  );
  expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
  fireEvent.click(group().getByRole("button", { name: "Previous in list" }));
  await within(
    await screen.findByRole("complementary", { name: "Thread" }),
  ).findByText(reply.message);
  await waitFor(() => expect(account.readPostAnchor).toHaveBeenCalledTimes(4));
  if (nativeBack) await act(async () => nativeBack?.());
  else fireEvent.keyDown(window, { key: "Escape" });
  const selected = await screen.findByRole("button", {
    name: /Saved reply preview/,
  });
  expect(selected.getAttribute("aria-current")).toBe("true");
  expect(document.activeElement).toBe(selected);
  expect(account.readSavedPosts).toHaveBeenCalledTimes(1);
  expect(
    (
      await screen.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Message #Home…",
      })
    ).value,
  ).toBe("Original unfinished draft");
});

test("removing the opening Saved row cancels the pending cross-team address", async () => {
  const { account } = fixture({ cross: true });
  fireEvent.click(
    await screen.findByRole("button", { name: "Saved messages" }),
  );
  const collection = within(
    await screen.findByRole("complementary", { name: "Saved messages" }),
  );
  const selected = await collection.findByRole("button", {
    name: /Saved root preview/,
  });
  const row = selected.closest("li");
  if (!row) throw Error("Missing Saved result row");
  const get =
    pendingResult<Awaited<ReturnType<typeof account.readPostAnchor>>>();
  account.readPostAnchor.mockReturnValueOnce(get.promise);
  fireEvent.click(selected);
  await waitFor(() => expect(account.readPostAnchor).toHaveBeenCalledOnce());
  const signal = account.readPostAnchor.mock.calls[0]?.[1];
  expect(signal?.aborted).toBe(false);
  fireEvent.click(
    within(row).getByRole("button", { name: "Remove from saved" }),
  );
  await waitFor(() => expect(row.isConnected).toBe(false));
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    get.resolve({
      postId: root.id,
      channelId: root.channelId,
      rootId: root.rootId,
      post: root,
    }),
  );
  expect(account.selectJoinedTeam).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: /Team menu, Winter/i }),
  ).toBeTruthy();
  expect(
    collection.getByRole("button", { name: /Saved reply preview/ }),
  ).toBeTruthy();
  expect(screen.queryByText(root.message)).toBeNull();
});

test("a collection return requests the visible channel anchor from local history", async () => {
  const { account } = fixture();
  const anchor = {
    ...root,
    id: "s".repeat(26),
    channelId: home,
    message: "Reading from the middle",
    rootId: null,
  };
  const read = account.readChannelWindow.getMockImplementation();
  account.readChannelWindow.mockImplementation(async (query) =>
    query.channelId === home
      ? {
          posts: [anchor],
          older: { kind: "end" },
          newer: { kind: "more", postId: anchor.id },
          firstInaccessiblePostTime: 0,
        }
      : (read?.(query) ?? null),
  );
  const text = await screen.findByText(anchor.message);
  const article = text.closest("article");
  const viewport = text.closest(".timeline-scroll");
  if (!article || !viewport) throw Error("Missing channel timeline fixture");
  Object.defineProperty(viewport, "clientHeight", { value: 300 });
  Object.defineProperty(viewport, "scrollHeight", { value: 1200 });
  viewport.scrollTop = 330;
  vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(
    new DOMRect(30, 20, 400, 300),
  );
  vi.spyOn(article, "getBoundingClientRect").mockReturnValue(
    new DOMRect(40, 55, 380, 100),
  );
  fireEvent.click(screen.getByRole("button", { name: "Saved messages" }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Saved root preview/ }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Back to saved messages" }),
  );
  await waitFor(() =>
    expect(account.readChannelWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "around",
        channelId: home,
        postId: anchor.id,
      }),
      { signal: expect.any(AbortSignal) },
    ),
  );
  expect(account.readSavedPosts).toHaveBeenCalledTimes(1);
  expect(await screen.findByText(anchor.message)).toBeTruthy();
});

test.each(["saved", "mentions"] as const)(
  "the account handles one rejected %s refresh while reading its result",
  async (kind) => {
    const { account } = fixture();
    const name = kind === "saved" ? "Saved messages" : "Mentions and reactions";
    const row = {
      name: kind === "saved" ? /Saved reply preview/ : /Mentioned reply/,
    };
    let reject!: (reason: Error) => void;
    const denied = () =>
      new Promise<never>((_, fail) => {
        reject = fail;
      });
    if (kind === "mentions") {
      const readPage = vi
        .fn()
        .mockResolvedValueOnce({
          items: [{ ...reply, message: "Mentioned reply" }],
          page: 0,
          nextPage: null,
          firstInaccessiblePostTime: 0,
        })
        .mockImplementationOnce(denied);
      account.openRecentMentions.mockResolvedValue({
        readPage,
        filterKey: "mentions",
      });
    }
    account.signOutOnDevice.mockImplementationOnce(() => new Promise(() => {}));
    const trigger = await screen.findByRole("button", { name });
    await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
    fireEvent.click(trigger);
    await screen.findByRole("button", row);
    fireEvent.click(trigger);
    if (kind === "saved") account.readSavedPosts.mockImplementationOnce(denied);
    fireEvent.click(trigger);
    await waitFor(() => expect(reject).toBeTypeOf("function"));
    fireEvent.click(screen.getByRole("button", row));
    const thread = await screen.findByRole("complementary", { name: "Thread" });
    await within(thread).findByText(reply.message);
    expect(screen.queryByRole("complementary", { name })).toBeNull();
    await act(async () =>
      reject(new ResponseError(new Response(null, { status: 401 }))),
    );
    await waitFor(() =>
      expect(account.signOutOnDevice).toHaveBeenCalledTimes(1),
    );
    expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
  },
);

test("a late rejected refresh from a closed account cannot sign out a newly opened account", async () => {
  const previous = fixture();
  const trigger = await screen.findByRole("button", { name: "Saved messages" });
  fireEvent.click(trigger);
  await screen.findByRole("button", { name: /Saved reply preview/ });
  fireEvent.click(trigger);
  let reject!: (reason: Error) => void;
  previous.account.readSavedPosts.mockImplementationOnce(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  fireEvent.click(trigger);
  await waitFor(() =>
    expect(previous.account.readSavedPosts).toHaveBeenCalledTimes(2),
  );
  const signal = previous.account.readSavedPosts.mock.calls[1][2];
  previous.view.unmount();
  expect(signal?.aborted).toBe(true);
  const next = fixture({
    launch: async () => ({
      status: "ready",
      serverUrl: "https://other.example.test",
      userId: "b".repeat(26),
      installations: ["https://other.example.test"],
    }),
  });
  const opener = await screen.findByRole("button", { name: "Saved messages" });
  await act(async () =>
    reject(new ResponseError(new Response(null, { status: 401 }))),
  );
  expect(opener.isConnected).toBe(true);
  expect(previous.account.signOutOnDevice).not.toHaveBeenCalled();
  expect(next.account.signOutOnDevice).not.toHaveBeenCalled();
});

test("file search navigation stays on the same result until the installer handoff ends", async () => {
  let fail!: (error: Error) => void;
  const stubs = [
    vi.spyOn(buildPlatform, "updatesFromGitHub", "get").mockReturnValue(true),
    vi
      .spyOn(buildPlatform, "usesMacOSOverlay", "get")
      .mockReturnValue(!isAndroid),
    vi.spyOn(updateClient, "nativeUpdateMenu").mockReturnValue(() => {}),
    vi
      .spyOn(updateClient, "checkUpdate")
      .mockResolvedValue({ version: "0.1.6", downloaded: true }),
    vi.spyOn(updateClient, "installUpdate").mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    ),
  ];
  onTestFinished(() => {
    for (const stub of stubs) stub.mockRestore();
  });
  const { account } = fixture();
  const results = await search();
  fireEvent.click(await results.findByRole("button", { name: "Files" }));
  fireEvent.click(await results.findByRole("button", { name: "Load more" }));
  await results.findByRole("button", {
    name: "Show message with file second.pdf",
  });
  fireEvent.click(
    results.getByRole("button", { name: "Show message with file first.pdf" }),
  );
  const group = within(
    await screen.findByRole("group", { name: "«window» · Files" }),
  );
  const position = group.getByRole("status");
  expect(position.textContent).toBe("1 of 2");
  const button = await screen.findByRole("button", {
    name: isAndroid ? "Install" : "Restart",
  });
  button.focus();
  fireEvent.click(button);
  await waitFor(() =>
    expect(updateClient.installUpdate).toHaveBeenCalledOnce(),
  );
  const next = { key: "g", code: "KeyG", ...workspaceCommandModifier() };
  fireEvent.keyDown(button, next);
  expect(account.readFileAnchor).toHaveBeenCalledTimes(1);
  await act(async () => fail(new Error("installer unavailable")));
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(position.textContent).toBe("1 of 2");
  fireEvent.keyDown(retry, next);
  await waitFor(() => expect(position.textContent).toBe("2 of 2"));
});

test("dropping offline during a collection step preserves the verified result and disables both inputs", async () => {
  const { account } = fixture();
  const read = account.readSavedPosts.getMockImplementation();
  account.readSavedPosts.mockImplementation(async (...args) => {
    const data = await read?.(...args);
    if (!data) throw Error("Fixture has no saved rows");
    return {
      ...data,
      items: [
        ...data.items,
        {
          id: bookmark,
          channelId: design,
          createAt: 1,
          message: "Old sample",
          cards: [],
        },
      ],
    };
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Saved messages" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: /Saved root preview/ }),
  );
  const group = within(
    await screen.findByRole("group", { name: "Saved messages" }),
  );
  const before = group.getByRole<HTMLButtonElement>("button", {
    name: "Previous in list",
  });
  const after = group.getByRole<HTMLButtonElement>("button", {
    name: "Next in list",
  });
  expect(before.disabled || after.disabled).toBe(false);
  let finish!: () => void;
  const resolveAnchor = account.readPostAnchor.getMockImplementation();
  if (!resolveAnchor) throw Error("Missing destination fixture");
  account.readPostAnchor.mockImplementationOnce(async (...args) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return resolveAnchor(...args);
  });
  fireEvent.click(before);
  await waitFor(() => expect(account.readPostAnchor).toHaveBeenCalledTimes(2));
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    act(() => window.dispatchEvent(new Event("offline")));
    await waitFor(() => expect(before.disabled && after.disabled).toBe(true));
    await act(async () => finish());
    fireEvent.click(before);
    fireEvent.click(after);
    fireEvent.keyDown(window, {
      code: "KeyG",
      key: "g",
      ctrlKey: true,
      shiftKey: true,
    });
    fireEvent.keyDown(window, { code: "KeyG", key: "g", ctrlKey: true });
    expect(account.readPostAnchor).toHaveBeenCalledTimes(2);
    expect(group.getByRole("status").textContent).toBe("2 of 3");
    expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
    expect(await screen.findByText(root.message)).toBeTruthy();
    fireEvent.click(
      group.getByRole("button", { name: "Back to saved messages" }),
    );
    expect(
      (
        await screen.findByRole("button", { name: /Saved root preview/ })
      ).getAttribute("aria-current"),
    ).toBe("true");
  } finally {
    online.mockRestore();
  }
});

test("finishing the collection from a thread focuses its visible addressed reply", async () => {
  fixture();
  fireEvent.click(
    await screen.findByRole("button", { name: "Saved messages" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: /Saved reply preview/ }),
  );
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  const post = (await within(thread).findByText(reply.message)).closest(
    "article",
  );
  const main = screen.getByRole("main");
  if (!post) throw Error("Reply article missing");
  const hidden = post.cloneNode(false) as HTMLElement;
  hidden.hidden = true;
  main.append(hidden);
  vi.spyOn(post, "getClientRects").mockReturnValue([
    new DOMRect(0, 40, 300, 100),
  ] as unknown as DOMRectList);
  const end = await screen.findByRole("button", {
    name: "Finish browsing the list",
  });
  end.focus();
  fireEvent.click(end);
  expect(document.activeElement).toBe(post);
  expect(screen.queryByRole("group", { name: "Saved messages" })).toBeNull();
  expect(thread.isConnected).toBe(true);
  hidden.remove();
});

test.each(["Saved messages", "Mentions and reactions"] as const)(
  "reconnect revalidates the currently visible row in an open %s pane",
  async (name) => {
    const { account } = fixture();
    const saved = name === "Saved messages";
    const rows = Array.from({ length: 8 }, (_, n) => ({
      id: String(n).padStart(26, "0"),
      channelId: home,
      cards: [],
      message: `Window row ${n}`,
      createAt: 100 - n,
    }));
    const readPage = vi.fn(async (page: number) => ({
      page,
      items: [rows[page]],
      nextPage: page < 7 ? page + 1 : null,
      firstInaccessiblePostTime: 0,
    }));
    account.openRecentMentions.mockResolvedValue({
      readPage,
      filterKey: "mentions",
    });
    account.readPreferences.mockResolvedValue({
      ids: new Set(rows.map((row) => row.id)),
      upperBound: 480,
    });
    account.readSavedPosts.mockResolvedValue({
      items: [rows[0]],
      firstInaccessiblePostTime: 0,
    });
    account.readSavedPostsAtOffset.mockImplementation(
      async (_scope, offset) => ({
        items: [rows[offset / 60]],
        firstInaccessiblePostTime: 0,
      }),
    );
    let bottom: (() => void) | undefined;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private readonly notify: IntersectionObserverCallback) {}
        observe(element: Element) {
          if (element.classList.contains("collection-edge"))
            bottom = () =>
              this.notify(
                [
                  {
                    isIntersecting: true,
                    intersectionRatio: 1,
                    target: element,
                  } as IntersectionObserverEntry,
                ],
                this as unknown as IntersectionObserver,
              );
        }
        disconnect() {}
      },
    );
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    const geometry = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    try {
      const open = await screen.findByRole("button", { name });
      await waitFor(() => expect(open.hasAttribute("disabled")).toBe(false));
      fireEvent.click(open);
      const pane = within(await screen.findByRole("complementary", { name }));
      await pane.findByText("Window row 0");
      for (let index = 1; index <= 6; index++) {
        if (saved) {
          await waitFor(() => expect(bottom).toBeTypeOf("function"));
          await act(async () => bottom?.());
        } else
          fireEvent.click(
            pane.getByRole("button", { name: "Load earlier mentions" }),
          );
        await pane.findByText(`Window row ${index}`);
      }
      const scroller = saved
        ? pane.getByRole("region", {
            name: "Side panel contents",
          })
        : pane.getByRole("tabpanel", { name: "Mentions" });
      Object.defineProperty(scroller, "clientHeight", { value: 120 });
      geometry.mockImplementation(function (this: HTMLElement) {
        if (this === scroller) return new DOMRect(0, 20, 300, 120);
        if (!this.hasAttribute("data-collection-post")) return new DOMRect();
        const index = [
          ...scroller.querySelectorAll("[data-collection-post]"),
        ].indexOf(this);
        return new DOMRect(0, 20 + index * 40 - scroller.scrollTop, 300, 40);
      });
      scroller.scrollTop = 211;
      readPage.mockClear();
      account.readSavedPostsAtOffset.mockClear();
      online.mockReturnValue(false);
      act(() => window.dispatchEvent(new Event("offline")));
      online.mockReturnValue(true);
      await act(async () => window.dispatchEvent(new Event("online")));
      await waitFor(() =>
        expect(
          saved
            ? account.readSavedPostsAtOffset.mock.calls.map(
                ([, offset]) => offset,
              )
            : readPage.mock.calls.map(([raw]) => raw),
        ).toEqual(saved ? [240, 300, 360] : [4, 5, 6]),
      );
      const leading = pane.getByRole("button", { name: /Window row 5/ });
      expect(
        leading.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top,
      ).toBe(-11);
      expect(pane.queryByText("Window row 0")).toBeNull();
    } finally {
      geometry.mockRestore();
      online.mockRestore();
      vi.unstubAllGlobals();
    }
  },
);

test("removing a saved row keeps the next whole row in place through the replacement continuation", async () => {
  const { account } = fixture();
  const rows = Array.from({ length: 9 }, (_, n) => ({
    id: String(n).padStart(26, "0"),
    channelId: home,
    cards: [],
    message: `Saved test row ${n}`,
    createAt: 100 - n,
  }));
  account.readPreferences.mockResolvedValue({
    ids: new Set(rows.map(({ id }) => id)),
    upperBound: 121,
  });
  account.readSavedPosts.mockResolvedValue({
    items: rows.slice(0, 8),
    firstInaccessiblePostTime: 0,
  });
  let firstSignal: AbortSignal | undefined;
  let settle!: () => void;
  account.readSavedPostsAtOffset
    .mockImplementationOnce((_scope, _offset, signal) => {
      firstSignal = signal;
      return new Promise((resolve) => {
        settle = () => resolve({ items: [], firstInaccessiblePostTime: 0 });
      });
    })
    .mockResolvedValueOnce({ items: [rows[8]], firstInaccessiblePostTime: 0 });
  let showBoundary: (() => void) | undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        private readonly notify: (
          entries: { isIntersecting: boolean; intersectionRatio: number }[],
        ) => void,
      ) {}
      observe(node: Element) {
        if (node.classList.contains("collection-edge"))
          showBoundary = () =>
            this.notify([{ isIntersecting: true, intersectionRatio: 1 }]);
      }
      disconnect() {}
    },
  );
  const geometry = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
  try {
    fireEvent.click(
      await screen.findByRole("button", { name: "Saved messages" }),
    );
    const pane = within(
      await screen.findByRole("complementary", { name: "Saved messages" }),
    );
    const keep = await pane.findByRole("button", { name: /Saved test row 5/ });
    const remove = pane.getByRole("button", { name: /Saved test row 3/ });
    const scroller = pane.getByRole("region", { name: "Side panel contents" });
    Object.defineProperty(scroller, "clientHeight", { value: 180 });
    geometry.mockImplementation(function (this: HTMLElement) {
      if (this === scroller) return new DOMRect(0, 20, 300, 180);
      const index = [
        ...scroller.querySelectorAll("[data-collection-post]"),
      ].indexOf(this);
      return new DOMRect(0, 20 + index * 40 - scroller.scrollTop, 300, 40);
    });
    scroller.scrollTop = 91;
    const before = keep.getBoundingClientRect().top;
    await waitFor(() => expect(showBoundary).toBeTypeOf("function"));
    await act(async () => showBoundary?.());
    expect(firstSignal?.aborted).toBe(false);
    const item = remove.closest("li");
    if (!item) throw new Error("Missing Saved row");
    const unsave = within(item).getByRole("button", {
      name: "Remove from saved",
    });
    unsave.focus();
    fireEvent.click(unsave);
    await waitFor(() => expect(remove.isConnected).toBe(false));
    expect(firstSignal?.aborted).toBe(true);
    await act(async () => settle());
    await act(async () => showBoundary?.());
    await pane.findByText("Saved test row 8");
    expect(keep.getBoundingClientRect().top).toBe(before);
    expect(
      account.readSavedPostsAtOffset.mock.calls.map(([, offset]) => offset),
    ).toEqual([60, 59]);
  } finally {
    geometry.mockRestore();
    vi.unstubAllGlobals();
  }
});
