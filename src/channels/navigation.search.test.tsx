import {
  holdNextPostRead,
  nativeBack,
  pendingResult,
  provideCachedPdf,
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
import { expect, test, vi } from "vitest";
import {
  Configuration,
  PostsApi,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import { isAndroid } from "../build-platform.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import {
  listInstallations,
  readInstallationSelection,
} from "../mattermost/installation-registry.ts";
import { readPostAnchor } from "../mattermost/message-anchors.ts";
import { getCurrentAccountId } from "../mattermost/native-rest.ts";
import { createOriginalObservations } from "../mattermost/observed-original.ts";
import { sidebarReadsFor } from "../mattermost/sidebar-read-queue.ts";
import { watchSystemChannelsLinks } from "../mattermost/system-channels-links.ts";
import { sidebarPreferences } from "../mattermost/workspace-preferences.ts";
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
  secondFile,
  summer,
  user,
  winter,
} from "./navigation-app.test-utils.tsx";
import { pdfViewportFixture } from "./pdf-viewport.test-utils.ts";
import { searchHighlightName } from "./search-post-highlight.ts";

test("an edit to the exact reply opened from search keeps the current draft and the result to return to", async () => {
  const { account } = fixture({ collapsed: true });
  const results = await search();
  const trigger = await results.findByRole("button", {
    name: "Search reply snippet",
  });
  fireEvent.click(trigger);
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await pane.findByText(reply.message);
  const input = await pane.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  input.focus();
  fireEvent.change(input, { target: { value: "From the search result 🐻" } });
  const changed = {
    ...reply,
    updateAt: reply.updateAt + 1,
    message: "Independently edited reply",
  };
  account.applyChannelPostEvents.mockResolvedValue({
    result: { kind: "applied" },
    changes: [{ kind: "save", ...changed }],
  });
  const [apply, owner] = account.observeChannelEvents.mock.calls[0];
  await act(async () =>
    apply(
      {
        kind: "posts",
        changes: [
          {
            kind: "edited",
            channelId: reply.channelId,
            postId: reply.id,
            rootId: root.id,
          },
        ],
      },
      owner,
    ),
  );
  await pane.findByText(changed.message);
  expect(input.isConnected).toBe(true);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("From the search result 🐻");
  fireEvent.click(screen.getByRole("button", { name: /^Back to results/ }));
  const restored = within(
    await screen.findByRole("complementary", { name: "Search results" }),
  );
  const selected = await restored.findByRole("button", {
    name: "Search reply snippet",
  });
  await waitFor(() => expect(document.activeElement).toBe(selected));
  expect(account.applyChannelPostEvents).toHaveBeenCalledOnce();
});

test.each(["back", "revoked"] as const)(
  "the thread opened from a search reply keeps its deleted draft until %s",
  async (exit) => {
    const { account } = fixture({ collapsed: true });
    const results = await search();
    fireEvent.click(
      await results.findByRole("button", { name: "Search reply snippet" }),
    );
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    await pane.findByText(reply.message);
    const field = await pane.findByRole("textbox", {
      name: "Reply in thread…",
    });
    const message = "Own unsent draft from this result\n";
    fireEvent.change(field, { target: { value: message } });
    account.applyChannelPostEvents.mockImplementation(async (channelId) => {
      const changes = [{ kind: "remove" as const, id: root.id, channelId }];
      account.notifyChannelHistoryChanged(channelId, undefined, changes);
      return { result: { kind: "applied" }, changes };
    });
    const [apply, owner] = account.observeChannelEvents.mock.calls[0];
    await act(async () =>
      apply(
        {
          kind: "posts",
          changes: [
            {
              kind: "deleted",
              channelId: root.channelId,
              postId: root.id,
              rootId: null,
            },
          ],
        },
        owner,
      ),
    );
    const locked = await pane.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
      description: "Message deleted",
    });
    expect(locked.value).toBe(message);
    expect(locked.readOnly).toBe(true);
    expect(pane.queryByText(reply.message)).toBeNull();
    expect(pane.queryByText(root.message)).toBeNull();
    if (exit === "revoked") {
      account.refreshChannelHistory.mockRejectedValue(
        new ResponseError(new Response(null, { status: 403 })),
      );
      await act(async () => apply({ kind: "reconcile" }, owner));
      await waitFor(() =>
        expect(screen.queryByDisplayValue(message)).toBeNull(),
      );
    }
    fireEvent.click(screen.getByRole("button", { name: /^Back to results/ }));
    const returned = within(
      await screen.findByRole("complementary", { name: "Search results" }),
    );
    const selected = await returned.findByRole("button", {
      name: "Search reply snippet",
    });
    await waitFor(() => expect(document.activeElement).toBe(selected));
  },
);

test.each([
  [true, root],
  [false, reply],
  [true, reply],
] as const)(
  "opens a search row at the exact published post and restores the originating draft %#",
  async (collapsed, target) => {
    const { account } = fixture({ collapsed });
    const results = await search();
    const targetLabel = {
      name: target === root ? "Search root snippet" : "Search reply snippet",
    };
    const trigger = await results.findByRole("button", targetLabel);
    const list = trigger.closest(".search-result-list");
    if (!list) throw Error("Expected the result's scroll container");
    list.scrollTop = 37;
    fireEvent.click(trigger);
    const row = await screen.findByText(target.message);
    await waitFor(() =>
      expect(document.activeElement).toBe(row.closest("article")),
    );
    expect(row.closest("article")?.hasAttribute("data-post-arrival")).toBe(
      true,
    );
    expect(account.readPostAnchor).toHaveBeenCalledTimes(1);
    expect(
      account.readChannelWindow.mock.calls.some(
        ([q]) => q.channelId === design && q.kind === "latest",
      ),
    ).toBe(false);
    if (collapsed && target === reply) {
      const thread = screen.getByRole("complementary", { name: "Thread" });
      expect(thread.contains(row)).toBe(true);
      expect(
        within(thread).getByRole("heading", {
          name: "Thread",
          description: "# Design",
        }),
      ).toBeTruthy();
      await waitFor(() =>
        expect(
          screen.getByRole<HTMLTextAreaElement>("textbox", {
            name: "Reply in thread…",
          }).value,
        ).toBe("Unfinished reply"),
      );
    } else
      await waitFor(() =>
        expect(
          screen.getByRole<HTMLTextAreaElement>("textbox", {
            name: "Message #Design…",
          }).value,
        ).toBe("Target draft"),
      );
    fireEvent.click(screen.getByRole("button", { name: /^Back to results/ }));
    const restored = await screen.findByRole("button", targetLabel);
    await waitFor(() => expect(document.activeElement).toBe(restored));
    expect(restored.closest(".search-result-list")?.scrollTop).toBe(37);
    expect(restored.getAttribute("aria-current")).toBe("true");
    expect(account.readPostSearchPage).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLTextAreaElement>("textbox", {
          name: "Message #Home…",
        }).value,
      ).toBe("Original unfinished draft"),
    );
    expect(account.selectSidebarChannel).toHaveBeenCalledWith(winter, home);
    expect(account.reopenKnownConversation).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(restored);
  },
);
test.each([root, reply])(
  "one Escape from an addressed post restores its search row",
  async (target) => {
    const { account } = fixture();
    const results = await search();
    const action = {
      name: target === root ? "Search root snippet" : "Search reply snippet",
    };
    fireEvent.click(await results.findByRole("button", action));
    const addressed = await screen.findByText(target.message);
    await waitFor(() =>
      expect(document.activeElement).toBe(addressed.closest("article")),
    );
    fireEvent.keyDown(addressed, { key: "Escape" });
    const restored = await screen.findByRole("button", action);
    await waitFor(() => expect(document.activeElement).toBe(restored));
    expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
    expect(account.readPostSearchPage).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLTextAreaElement>("textbox", {
          name: "Message #Home…",
        }).value,
      ).toBe("Original unfinished draft"),
    );
  },
);

test("a thread opened manually above an addressed channel closes before returning to search", async () => {
  fixture();
  const results = await search();
  const action = { name: "Search root snippet" };
  fireEvent.click(await results.findByRole("button", action));
  const addressed = (await screen.findByText(root.message)).closest("article");
  if (!addressed) throw Error("Expected the addressed row");
  fireEvent.click(
    within(addressed).getByRole("button", { name: /Open thread/ }),
  );
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  fireEvent.keyDown(thread, { key: "Escape" });
  expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
  expect(screen.queryByRole("button", action)).toBeNull();
  expect(screen.getByRole("button", { name: /^Back to results/ })).toBeTruthy();
  fireEvent.keyDown(addressed, { key: "Escape" });
  const restored = await screen.findByRole("button", action);
  await waitFor(() => expect(document.activeElement).toBe(restored));
});

test("the compact destination keeps a visible way back when its channel disappears", async () => {
  const { account } = fixture();
  const results = await search();
  const action = { name: "Search reply snippet" };
  fireEvent.click(await results.findByRole("button", action));
  await screen.findByText(reply.message);
  const read = account.readTeamSidebar.getMockImplementation();
  if (!read) throw Error("Fixture needs a saved sidebar");
  account.readTeamSidebar.mockImplementation(async (team) => {
    const saved = await read(team);
    if (!saved) return null;
    return {
      ...saved,
      data: {
        ...saved.data,
        channels: saved.data.channels.filter((row) => row.id !== design),
      },
    };
  });
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    act(() => window.dispatchEvent(new Event("offline")));
    await waitFor(() => expect(screen.queryByText(reply.message)).toBeNull());
    const back = screen.getByRole("button", { name: /^Back to results/ });
    expect(back.closest(".channels-panes")?.getAttribute("data-page")).toBe(
      "conversation",
    );
    expect(
      within(screen.getByRole("main")).getByText(
        "This content is no longer available to your account.",
      ),
    ).toBeTruthy();
    fireEvent.click(back);
    const restored = await screen.findByRole("button", action);
    await waitFor(() => expect(document.activeElement).toBe(restored));
    expect(account.readPostSearchPage).toHaveBeenCalledTimes(1);
  } finally {
    online.mockRestore();
  }
});
test.each([
  ["on:2026-07-01 summer", "Jul 1"],
  ['"summer on:2026-07-01', "Jul 1"],
  ['"summer on:2026-07-01"', "Jul 2"],
])(
  "search results use the date flags in the submitted query %s",
  async (terms, date) => {
    const now = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.UTC(2026, 11, 12, 12));
    try {
      const { account } = fixture();
      account.readSearchTimezone.mockResolvedValue("Europe/Berlin");
      account.readPostSearchPage.mockResolvedValue({
        items: [
          {
            id: root.id,
            channelId: design,
            userId: user,
            message: "Summer midnight result",
            createAt: Date.UTC(2026, 6, 1, 22, 30),
            cards: [],
          },
        ],
        isEnd: true,
        firstInaccessiblePostTime: 0,
        matches: null,
      });
      const results = await search(false, terms);
      const row = await results.findByRole("button", {
        name: "Summer midnight result",
      });
      expect(row.closest("li")?.querySelector("time")?.textContent).toBe(date);
      expect(account.readPostSearchPage).toHaveBeenCalledWith(
        expect.objectContaining({ terms, timeZoneOffsetSeconds: 3600 }),
        expect.any(AbortSignal),
      );
    } finally {
      now.mockRestore();
    }
  },
);

test.skipIf(!isAndroid)(
  "a search for a login highlights the confirmed name in the Android table preview",
  async () => {
    const highlights = new Map<string, Set<Range>>();
    vi.stubGlobal("Highlight", Set);
    vi.stubGlobal("CSS", { ...globalThis.CSS, highlights });
    const vera = channelProfile({
      id: "v".repeat(26),
      username: "vera",
      firstName: "Aria",
      lastName: "North",
    });
    const message = "| Owner |\n| --- |\n| **@vera** confirmed |";
    const post = { ...root, message };
    const { account, profileReads, view } = fixture({
      preferences: { ...sidebarPreferences(user, []), nameFormat: "full_name" },
    });
    profileReads.mockResolvedValue([vera]);
    account.readSavedProfiles.mockResolvedValue({
      profiles: { [vera.id]: vera },
      usernames: { vera: vera.id },
    });
    account.readPostSearchPage.mockResolvedValue({
      items: [
        { id: post.id, channelId: design, userId: user, message, cards: [] },
      ],
      isEnd: true,
      firstInaccessiblePostTime: 0,
      matches: { [post.id]: ["vera"] },
    });
    account.readPostAnchor.mockResolvedValue({
      channelId: design,
      postId: post.id,
      rootId: null,
      post,
    });
    account.readChannelWindow.mockImplementation(async ({ kind }) => ({
      posts: kind === "around" ? [post] : [],
      newer: { kind: "end" },
      older: { kind: "end" },
      firstInaccessiblePostTime: 0,
    }));
    try {
      const results = await search(false, "vera");
      const result = await results.findByRole("button", {
        name: /@Aria North confirmed/,
      });
      expect(result.closest("li")?.querySelector("mark")?.textContent).toBe(
        "@Aria North",
      );
      fireEvent.click(result);
      const opener = await screen.findByRole("button", {
        name: /^Open table:/u,
      });
      const article = opener.closest("article");
      if (!article) throw Error("The table is outside the addressed post");
      await waitFor(() => expect(document.activeElement).toBe(article));
      expect(article.dataset.postId).toBe(post.id);
      const table = within(article).getByRole("table");
      expect(within(table).queryByRole("button")).toBeNull();
      expect(
        [...(highlights.get(searchHighlightName) ?? [])].map(String),
      ).toEqual(["@Aria North"]);
      fireEvent.click(opener);
      const reader = within(
        await screen.findByRole("dialog", { name: "Table" }),
      );
      expect(reader.getByRole("button", { name: "@Aria North" })).toBeTruthy();
      fireEvent.click(reader.getByRole("button", { name: "Back" }));
      await waitFor(() => expect(document.activeElement).toBe(opener));
    } finally {
      view.unmount();
      vi.unstubAllGlobals();
    }
  },
);

test("distinguishes identically named team rooms and resolves each unknown room once", async () => {
  const { account } = fixture();
  const foreign = "x".repeat(26);
  const unknown = "y".repeat(26);
  account.readChannelIdentity.mockImplementation(async (id) => ({
    id,
    kind: "O",
    teamId: id === foreign ? summer : "q".repeat(26),
    name: "design",
    displayName: "Design",
    deleteAt: 0,
  }));
  account.readPostSearchPage.mockResolvedValue({
    items: [design, foreign, foreign, unknown].map((channelId, index) => ({
      id: String(index + 1).repeat(26),
      channelId,
      message: "match " + index,
      cards: [],
    })),
    isEnd: true,
    firstInaccessiblePostTime: 0,
    matches: null,
  });
  const result = await search(true);
  await result.findByText("# Design · Winter");
  await waitFor(() =>
    expect(result.getAllByText("# Design · Summer")).toHaveLength(2),
  );
  expect(result.getByText("# Design")).toBeTruthy();
  expect(
    account.readChannelIdentity.mock.calls.filter(([id]) => id === foreign),
  ).toHaveLength(1);
});

test("opens a standalone file from search and returns to its name without fetching the page again", async () => {
  const { account } = fixture();
  provideCachedPdf(account);
  const results = await search();
  fireEvent.click(await results.findByRole("button", { name: "Files" }));
  const filename = await results.findByRole("button", { name: "bookmark.pdf" });
  // jsdom provides no layout boxes, even for an unobscured button.
  vi.spyOn(filename, "getClientRects").mockReturnValue([
    new DOMRect(0, 0, 180, 44),
  ] as unknown as DOMRectList);
  filename.focus();
  fireEvent.click(filename);
  const details = within(
    await screen.findByRole("dialog", { name: "bookmark.pdf" }),
  );
  expect(details.getByRole("heading", { name: "bookmark.pdf" })).toBeTruthy();
  expect(account.readChannelFile).toHaveBeenCalledExactlyOnceWith(
    design,
    bookmark,
    expect.any(AbortSignal),
  );
  fireEvent.click(details.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(document.activeElement).toBe(filename));
  expect(account.readFileAnchor).not.toHaveBeenCalled();
  expect(account.readFileSearchPage).toHaveBeenCalledTimes(1);
});

test.each(["search", "channel"])(
  "%s file previews step in list order and keep the open file visible until its neighbor is ready",
  async (source) => {
    const { account } = fixture();
    provideCachedPdf(account);
    const files = [
      { id: bookmark, name: "notes.md" },
      { id: firstFile, name: "first.pdf" },
      { id: secondFile, name: "bundle.zip" },
      { id: "x".repeat(26), name: "last.pdf" },
    ].map((file) => ({ ...file, channelId: design, postId: root.id }));
    account.readFileSearchPage.mockResolvedValue({
      items: files,
      isEnd: true,
      firstInaccessibleFileTime: 0,
    });
    let ready!: () => void;
    const pending = new Promise<void>((resolve) => {
      ready = resolve;
    });
    Object.assign(account, { readMessageDocument: async () => "# Notes" });
    account.readChannelFile.mockImplementation(async (_, id) => {
      if (id === firstFile) await pending;
      const file = files.find((item) => item.id === id);
      if (!file) throw Error("Unexpected preview request");
      return { file, postId: root.id };
    });
    if (source === "search") {
      const results = await search();
      fireEvent.click(await results.findByRole("button", { name: "Files" }));
    } else {
      fireEvent.click(await screen.findByRole("button", { name: "Design" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Channel menu, Design" }),
      );
      fireEvent.click(screen.getByRole("menuitem", { name: "Channel files" }));
    }
    const filename =
      source === "search" ? "notes.md" : "Open attachment notes.md";
    fireEvent.click(await screen.findByRole("button", { name: filename }));
    const first = await screen.findByRole("dialog", { name: "notes.md" });
    expect(
      within(first).queryByRole("button", { name: "Previous file" }),
    ).toBeNull();
    const nextButton = within(first).getByRole("button", { name: "Next file" });
    expect(nextButton.getAttribute("aria-keyshortcuts")).toBe("ArrowRight");
    expect(fireEvent.keyDown(first, { key: "ArrowLeft" })).toBe(true);
    expect(fireEvent.keyDown(first, { key: "ArrowRight", altKey: true })).toBe(
      true,
    );
    if (source === "channel") {
      expect(fireEvent.keyDown(nextButton, { key: "ArrowRight" })).toBe(false);
    } else {
      fireEvent.click(nextButton);
    }
    await waitFor(() =>
      expect(account.readChannelFile).toHaveBeenCalledWith(
        design,
        firstFile,
        expect.any(AbortSignal),
      ),
    );
    expect(screen.getAllByRole("dialog")).toEqual([first]);
    await act(async () => ready());
    const next = await screen.findByRole("dialog", { name: "first.pdf" });
    expect(screen.getAllByRole("dialog")).toEqual([next]);
    expect(
      within(next).queryByRole("button", { name: "Next file" }),
    ).toBeNull();
    const pages = within(next).getByRole("document");
    // jsdom has no layout. Model a zoomed PDF wider than its viewport.
    Object.defineProperty(pages, "scrollWidth", {
      configurable: true,
      value: 900,
    });
    Object.defineProperty(pages, "clientWidth", {
      configurable: true,
      value: 400,
    });
    pages.style.overflowX = "auto";
    expect(fireEvent.keyDown(pages, { key: "ArrowLeft" })).toBe(true);
    expect(fireEvent.keyDown(next, { key: "ArrowRight" })).toBe(true);
    expect(screen.getByRole("dialog")).toBe(next);
    if (source === "search") {
      Object.defineProperty(pages, "scrollWidth", { value: 400 });
      expect(fireEvent.keyDown(pages, { key: "ArrowLeft" })).toBe(false);
    } else {
      fireEvent.click(
        within(next).getByRole("button", { name: "Previous file" }),
      );
    }
    const previous = await screen.findByRole("dialog", { name: "notes.md" });
    const opener = screen.getByRole("button", { name: filename, hidden: true });
    const reveal = vi.fn();
    Object.defineProperty(opener, "scrollIntoView", {
      value: reveal,
      configurable: true,
    });
    // jsdom has no layout. The opener is above the simulated scroll viewport.
    vi.spyOn(opener, "getClientRects").mockReturnValue([
      new DOMRect(0, -180, 160, 40),
    ] as unknown as DOMRectList);
    expect(
      within(previous)
        .getByRole("button", { name: "Next file" })
        .getAttribute("data-tooltip"),
    ).toBe("Next file");
    fireEvent.click(within(previous).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(reveal).toHaveBeenCalledWith({
        block: "nearest",
        inline: "nearest",
      }),
    );
    expect(document.activeElement).toBe(opener);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(account.readChannelFile.mock.calls.map(([, id]) => id)).toEqual([
      bookmark,
      firstFile,
      bookmark,
    ]);
    expect(account.readFileSearchPage).toHaveBeenCalledTimes(1);
  },
);

test("a stale search result cannot trigger a download when stepping to its preview", async () => {
  const { account } = fixture();
  provideCachedPdf(account);
  const save = vi.fn();
  Object.assign(account, { saveMessageFile: save });
  const results = await search();
  fireEvent.click(await results.findByRole("button", { name: "Files" }));
  fireEvent.click(await results.findByRole("button", { name: "bookmark.pdf" }));
  const current = await screen.findByRole("dialog", { name: "bookmark.pdf" });
  account.readChannelFile.mockResolvedValueOnce({
    file: { id: firstFile, name: "bundle.zip" },
    postId: root.id,
  });
  fireEvent.click(within(current).getByRole("button", { name: "Next file" }));
  await results.findByRole("alert");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(save).not.toHaveBeenCalled();
  expect(
    results
      .getByRole("button", { name: "first.pdf" })
      .closest("li")
      ?.contains(document.activeElement),
  ).toBe(true);
});

test("closing the visible file cancels the pending step and a late reply cannot reopen it", async () => {
  const { account } = fixture();
  provideCachedPdf(account);
  const results = await search();
  fireEvent.click(await results.findByRole("button", { name: "Files" }));
  fireEvent.click(await results.findByRole("button", { name: "bookmark.pdf" }));
  const current = await screen.findByRole("dialog", { name: "bookmark.pdf" });
  let ready!: () => void;
  account.readChannelFile.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      ready = resolve;
    });
    return { file: { id: firstFile, name: "first.pdf" }, postId: root.id };
  });
  fireEvent.click(within(current).getByRole("button", { name: "Next file" }));
  await waitFor(() => expect(account.readChannelFile).toHaveBeenCalledTimes(2));
  const signal = account.readChannelFile.mock.lastCall?.[2];
  fireEvent.click(within(current).getByRole("button", { name: "Close" }));
  expect(signal?.aborted).toBe(true);
  await act(async () => ready());
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("opening the channel picker cancels a late search file preview and leaves focus in the picker", async () => {
  const { account } = fixture();
  const read = account.readChannelFile.getMockImplementation();
  if (!read) throw Error("Missing file metadata fixture");
  let release!: () => void;
  let signal: AbortSignal | undefined;
  account.readChannelFile.mockImplementationOnce(
    async (channel, id, request) => {
      signal = request;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return read(channel, id, request);
    },
  );
  const results = await search();
  fireEvent.click(await results.findByRole("button", { name: "Files" }));
  fireEvent.click(await results.findByRole("button", { name: "first.pdf" }));
  await waitFor(() => expect(signal).toBeDefined());
  fireEvent.click(screen.getByRole("button", { name: "Find a channel" }));
  const picker = await screen.findByRole("dialog", { name: "Find a channel" });
  const query = within(picker).getByRole("combobox");
  expect(document.activeElement).toBe(query);
  expect(signal?.aborted).toBe(true);
  await act(async () => release());
  expect(screen.getAllByRole("dialog")).toEqual([picker]);
  expect(document.activeElement).toBe(query);
});

test.each(["first.pdf", "second.pdf"])(
  "requesting the message for %s supersedes a pending file preview",
  async (name) => {
    const { account } = fixture();
    const read = account.readChannelFile.getMockImplementation();
    if (!read) throw Error("Missing file metadata fixture");
    let release!: () => void;
    let metadata: AbortSignal | undefined;
    account.readChannelFile.mockImplementationOnce(
      async (channel, id, request) => {
        metadata = request;
        await new Promise<void>((done) => {
          release = done;
        });
        return read(channel, id, request);
      },
    );
    let finish!: () => void;
    account.readFileAnchor.mockImplementationOnce(async (fileId) => {
      await new Promise<void>((done) => {
        finish = done;
      });
      return { fileId, channelId: design, postId: root.id };
    });
    const pane = await search();
    fireEvent.click(await pane.findByRole("button", { name: "Files" }));
    if (name === "second.pdf") {
      fireEvent.click(await pane.findByRole("button", { name: "Load more" }));
      await pane.findByRole("button", { name });
    }
    fireEvent.click(await pane.findByRole("button", { name: "first.pdf" }));
    await waitFor(() => expect(metadata).toBeDefined());
    fireEvent.click(
      pane.getByRole("button", { name: "Show message with file " + name }),
    );
    await waitFor(() => expect(account.readFileAnchor).toHaveBeenCalledOnce());
    expect(metadata?.aborted).toBe(true);
    await act(async () => release());
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => finish());
  },
);

test.each(["preview", "tab"])(
  "choosing another %s cancels a held file message jump",
  async (action) => {
    const { account } = fixture();
    provideCachedPdf(account);
    const original = account.readFileAnchor.getMockImplementation();
    if (!original) throw Error("Missing file anchor fixture");
    let signal: AbortSignal | undefined;
    let release!: () => void;
    account.readFileAnchor.mockImplementationOnce(async (id, request) => {
      signal = request;
      await new Promise<void>((done) => {
        release = done;
      });
      return original(id, request);
    });
    const results = await search();
    fireEvent.click(await results.findByRole("button", { name: "Files" }));
    fireEvent.click(
      await results.findByRole("button", {
        name: "Show message with file first.pdf",
      }),
    );
    await waitFor(() => expect(signal).toBeDefined());
    if (action === "preview")
      fireEvent.click(results.getByRole("button", { name: "bookmark.pdf" }));
    else fireEvent.click(results.getByRole("button", { name: /^Messages/ }));
    expect(signal?.aborted).toBe(true);
    await act(async () => release());
    if (action === "preview")
      await screen.findByRole("dialog", { name: "bookmark.pdf" });
    else await results.findByRole("button", { name: "Search root snippet" });
    expect(account.readPostAnchor).not.toHaveBeenCalled();
    expect(account.readFileSearchPage).toHaveBeenCalledTimes(1);
  },
);

test("restores the second file for one post and keeps bookmarks without a post action", async () => {
  const { account } = fixture();
  const results = await search();
  fireEvent.click(await results.findByRole("button", { name: "Files" }));
  await results.findByText("bookmark.pdf");
  expect(
    results.queryByRole("button", {
      name: "Show message with file bookmark.pdf",
    }),
  ).toBeNull();
  fireEvent.click(results.getByRole("button", { name: "Load more" }));
  fireEvent.click(
    await results.findByRole("button", {
      name: "Show message with file second.pdf",
    }),
  );
  await screen.findByText(root.message);
  expect(account.readFileAnchor.mock.calls[0]?.[0]).toBe(secondFile);
  fireEvent.click(screen.getByRole("button", { name: /^Back to results/ }));
  const target = await screen.findByRole("button", {
    name: "Show message with file second.pdf",
  });
  await waitFor(() => expect(document.activeElement).toBe(target));
  expect(account.readFileSearchPage).toHaveBeenCalledTimes(2);
  expect(account.rememberTeamSearch).toHaveBeenCalledTimes(1);
});

test("file search keeps Show message when its host cannot open the result", async () => {
  const { account } = fixture();
  account.canReadImagePreviews = false;
  account.canReadPdf = false;
  account.readFileSearchPage
    .mockResolvedValueOnce({
      items: [
        {
          id: firstFile,
          channelId: design,
          postId: root.id,
          name: "first.pdf",
        },
      ],
      isEnd: false,
      firstInaccessibleFileTime: 0,
    })
    .mockResolvedValueOnce({
      items: [
        {
          id: secondFile,
          channelId: design,
          postId: root.id,
          name: "second.pdf",
        },
      ],
      isEnd: true,
      firstInaccessibleFileTime: 0,
    });
  const results = await search();
  fireEvent.click(await results.findByRole("button", { name: "Files" }));
  const preview = await results.findByRole<HTMLButtonElement>("button", {
    name: "first.pdf",
  });
  expect(preview.disabled).toBe(true);
  fireEvent.click(preview);
  expect(account.readChannelFile).not.toHaveBeenCalled();
  const more = results.getByRole("button", { name: "Load more" });
  more.focus();
  fireEvent.click(more);
  const nextJump = await results.findByRole("button", {
    name: "Show message with file second.pdf",
  });
  await waitFor(() => expect(document.activeElement).toBe(nextJump));

  fireEvent.click(
    results.getByRole("button", { name: "Show message with file first.pdf" }),
  );
  await waitFor(() =>
    expect(account.readFileAnchor).toHaveBeenCalledWith(
      firstFile,
      expect.any(AbortSignal),
    ),
  );
});

test.each(["pdf", "png"])(
  "previews a found %s through the authorized file without jumping to its message",
  async (ext) => {
    const { account } = fixture();
    const name = "first." + ext;
    account.readChannelFile.mockResolvedValue({
      file: { id: firstFile, name, extension: ext, size: 512 },
      postId: root.id,
    });
    const openCachedPdf = vi
      .fn()
      .mockResolvedValue(ext === "pdf" ? pdfViewportFixture() : null);
    Object.assign(account, {
      observeOriginal: createOriginalObservations(async () => true, vi.fn())
        .observe,
      imageSources: {
        peek: () => ({
          url: "ummka-image://localhost/test",
          result: async () => null,
        }),
        acquire: async () => ({
          url: "ummka-image://localhost/test",
          result: async () => null,
        }),
      },
      openCachedPdf,
    });
    const results = await search();
    fireEvent.click(await results.findByRole("button", { name: "Files" }));
    fireEvent.click(await results.findByRole("button", { name: "first.pdf" }));
    if (ext === "png") {
      const image = await waitFor(() => {
        const node = document.querySelector(
          "dialog:not([open]) .file-image-preview img",
        );
        expect(node).toBeTruthy();
        return node as HTMLImageElement;
      });
      fireEvent.load(image);
    }
    const modal = await screen.findByRole("dialog", { name });
    if (ext === "pdf") {
      await within(modal).findByRole("document", { name: /Pages of/ });
      expect(openCachedPdf).toHaveBeenCalledExactlyOnceWith(
        firstFile,
        undefined,
        expect.any(AbortSignal),
      );
    } else expect(modal.classList.contains("media-gallery")).toBe(true);
    expect(account.readChannelFile).toHaveBeenCalledExactlyOnceWith(
      design,
      firstFile,
      expect.any(AbortSignal),
    );
    expect(account.readFileAnchor).not.toHaveBeenCalled();
  },
);
test("opening search results cancels a held attachment from the conversation", async () => {
  const { account } = fixture();
  const file = { id: firstFile, name: "first.pdf", extension: "pdf" };
  const published = {
    ...root,
    attachments: { fileIds: [firstFile], files: [] },
  };
  account.readChannelWindow.mockImplementation(async (query) => ({
    posts: query.channelId === design ? [published] : [],
    newer: { kind: "end" },
    older: { kind: "end" },
    firstInaccessiblePostTime: 0,
  }));
  let request: AbortSignal | undefined;
  let release!: () => void;
  Object.assign(account, {
    async readPostFiles(_channel: string, _post: string, signal: AbortSignal) {
      request = signal;
      await new Promise<void>((done) => {
        release = done;
      });
      return [file];
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Design" }));
  fireEvent.click(
    await screen.findByRole("button", { name: /^Open attachment/ }),
  );
  await waitFor(() => expect(request).toBeDefined());
  const results = await search();
  await results.findByRole("button", { name: "Search root snippet" });
  expect(request?.aborted).toBe(true);
  await act(async () => release());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(results.getByRole("heading", { name: "Search results" })).toBe(
    document.activeElement,
  );
});

test("opens the PDF on the published card addressed from file search and returns to the same result", async () => {
  const { account } = fixture();
  const published = {
    ...root,
    attachments: {
      fileIds: [firstFile],
      files: [{ id: firstFile, name: "first.pdf", extension: "pdf" }],
    },
  };
  account.readPostAnchor.mockResolvedValue({
    postId: root.id,
    channelId: design,
    rootId: null,
    post: published,
  });
  account.readChannelWindow.mockImplementation(async (query) => ({
    posts: query.channelId === design ? [published] : [],
    newer: { kind: "end" },
    older: { kind: "end" },
    firstInaccessiblePostTime: 0,
  }));
  const acquire = vi.fn();
  const openCachedPdf = vi.fn().mockResolvedValue({
    pages: 1,
    readPageSize: vi.fn(),
    readPage: vi.fn(),
    renderPageRegion: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined),
  });
  Object.assign(account, {
    observeOriginal: createOriginalObservations(async () => true, acquire)
      .observe,
    openCachedPdf,
  });
  const results = await search();
  fireEvent.click(await results.findByRole("button", { name: "Files" }));
  const resultName = "Show message with file first.pdf";
  fireEvent.click(await results.findByRole("button", { name: resultName }));
  const card = await screen.findByRole("button", {
    name: "Open attachment first.pdf",
  });
  expect(card.getAttribute("data-navigation-file")).toBe("true");
  expect(openCachedPdf).not.toHaveBeenCalled();
  card.focus();
  fireEvent.click(card);
  await screen.findByRole("document", { name: /Pages of “first.pdf”/u });
  expect(openCachedPdf).toHaveBeenCalledExactlyOnceWith(
    firstFile,
    undefined,
    expect.any(AbortSignal),
  );
  expect(acquire).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "first.pdf" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Back to results/ }));
  const returned = await screen.findByRole("button", { name: resultName });
  await waitFor(() => expect(document.activeElement).toBe(returned));
  expect(account.readFileSearchPage).toHaveBeenCalledTimes(1);
});

test("steps between independently listed files of the same post and restores the second file action", async () => {
  const { account } = fixture();
  const results = await search();
  fireEvent.click(await results.findByRole("button", { name: "Files" }));
  await results.findByRole("button", {
    name: "Show message with file first.pdf",
  });
  fireEvent.click(results.getByRole("button", { name: "Load more" }));
  await results.findByRole("button", {
    name: "Show message with file second.pdf",
  });
  fireEvent.click(
    results.getByRole("button", { name: "Show message with file first.pdf" }),
  );
  const bar = within(
    await screen.findByRole("group", { name: "«window» · Files" }),
  );
  expect(bar.getByRole("status").textContent).toBe("1 of 2");
  account.readFileAnchor.mockResolvedValueOnce({
    fileId: secondFile,
    channelId: design,
    postId: null,
  });
  fireEvent.click(bar.getByRole("button", { name: "Next result" }));
  await waitFor(() =>
    expect(bar.getByRole("status").textContent).toBe(
      "File 2 is no longer attached to its message",
    ),
  );
  expect(account.readPostAnchor).toHaveBeenCalledOnce();
  fireEvent.click(bar.getByRole("button", { name: "Next result" }));
  await waitFor(() =>
    expect(bar.getByRole("status").textContent).toBe("2 of 2"),
  );
  expect(account.readFileAnchor.mock.calls.map(([id]) => id)).toEqual([
    firstFile,
    secondFile,
    secondFile,
  ]);
  fireEvent.click(bar.getByRole("button", { name: /^Back to results/ }));
  const restored = await screen.findByRole("button", {
    name: "Show message with file second.pdf",
  });
  expect(restored.closest("li")?.getAttribute("aria-current")).toBe("true");
  expect(document.activeElement).toBe(restored);
  expect(account.readFileSearchPage).toHaveBeenCalledTimes(2);
});

test("empty messages and files keep the ordinary query editor available", async () => {
  const { account } = fixture();
  account.readPostSearchPage.mockResolvedValueOnce({
    items: [],
    matches: null,
    isEnd: true,
    firstInaccessiblePostTime: 0,
  });
  account.readFileSearchPage.mockResolvedValueOnce({
    items: [],
    isEnd: true,
    firstInaccessibleFileTime: 0,
  });
  const results = await search();
  await results.findByRole("heading", { name: "No results for “window”" });
  expect(results.getByText(/switch to Files/)).toBeTruthy();
  fireEvent.click(results.getByRole("button", { name: "Files" }));
  await results.findByText(/switch to Messages/);
  const edit = results.getByRole("button", {
    name: "Edit search",
  });
  edit.focus();
  fireEvent.click(edit);
  const field = within(
    await screen.findByRole("dialog"),
  ).getByRole<HTMLInputElement>("combobox");
  expect(field.value).toBe("window");
  await waitFor(() => expect(document.activeElement).toBe(field));
  const longQuery = "запросбезпробелов".repeat(14);
  account.readFileSearchPage.mockResolvedValueOnce({
    items: [],
    isEnd: true,
    firstInaccessibleFileTime: 0,
  });
  fireEvent.change(field, { target: { value: longQuery } });
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "Search",
    }),
  );
  await screen.findByRole("heading", { name: `No results for “${longQuery}”` });
  expect(account.readFileSearchPage).toHaveBeenLastCalledWith(
    expect.objectContaining({ terms: longQuery, page: 0 }),
    expect.any(AbortSignal),
  );
});

test("search continuation keeps rows, waits before announcing and retries the same page", async () => {
  const { account } = fixture();
  const page = (id: string, message: string, isEnd: boolean) => ({
    items: [{ id, channelId: design, message, cards: [] }],
    matches: null,
    isEnd,
    firstInaccessiblePostTime: 0,
  });
  let rejectPage!: (error: Error) => void;
  const held = new Promise<ReturnType<typeof page>>((_resolve, reject) => {
    rejectPage = reject;
  });
  account.readPostSearchPage
    .mockResolvedValueOnce(page(root.id, "First result", false))
    .mockReturnValueOnce(held)
    .mockResolvedValueOnce(page(reply.id, "Second result", true));
  const results = await search();
  const first = await results.findByRole("button", { name: "First result" });
  const more = results.getByRole("button", { name: "Load more" });
  more.focus();
  fireEvent.click(more);
  expect(results.getByRole("button", { name: "Load more" })).toBe(more);
  expect(more.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(more);
  expect(results.queryByText("Updating the list…")).toBeNull();
  fireEvent.click(more);
  await results.findByText("Updating the list…", {}, { timeout: 2000 });
  expect(results.getByRole("button", { name: "First result" })).toBe(first);
  await act(async () => rejectPage(new TypeError("Disconnected")));
  expect(results.getByRole("alert").textContent).toBe("Couldn’t load results.");
  const retry = results.getByRole("button", { name: "Try again" });
  expect(retry).toBe(more);
  expect(document.activeElement).toBe(retry);
  fireEvent.click(retry);
  const second = await results.findByRole("button", { name: "Second result" });
  expect(results.getByRole("button", { name: "First result" })).toBe(first);
  expect(document.activeElement).toBe(second);
  expect(
    account.readPostSearchPage.mock.calls.map(([request]) => request.page),
  ).toEqual([0, 1, 1]);
});

const firstSearchPage = {
  items: [
    {
      id: root.id,
      channelId: design,
      message: "Search root snippet",
      cards: [],
    },
  ],
  matches: null,
  isEnd: false,
  firstInaccessiblePostTime: 0,
};

test.each([
  [false, "The next results haven’t loaded yet."],
  [true, "This is the last result."],
])(
  "describes both navigation boundaries and any incomplete result list (%s)",
  async (isEnd, nextReason) => {
    const { account } = fixture();
    account.readPostSearchPage.mockResolvedValueOnce({
      ...firstSearchPage,
      isEnd,
    });
    const results = await search();
    fireEvent.click(
      await results.findByRole("button", { name: "Search root snippet" }),
    );
    const bar = within(await screen.findByRole("group", { name: "«window»" }));
    expect(
      bar.getByRole("button", {
        name: "Previous result",
        description: "This is the first result.",
      }),
    ).toBeTruthy();
    expect(
      bar.getByRole("button", {
        name: "Next result",
        description: nextReason,
      }),
    ).toBeTruthy();
    expect(
      bar.getByRole("status", {
        description: isEnd ? "" : "The rest of the list hasn’t loaded yet.",
      }),
    ).toBeTruthy();
  },
);

test.each([403, 404])(
  "a revoked search page clears the message count across tabs and can be searched again (%i)",
  async (status) => {
    const { account } = fixture();
    account.readPostSearchPage
      .mockResolvedValueOnce(firstSearchPage)
      .mockRejectedValueOnce(new ResponseError(new Response(null, { status })));
    const results = await search();
    await results.findByRole("button", { name: "Search root snippet" });
    fireEvent.click(results.getByRole("button", { name: "Load more" }));
    await results.findByText("These results are no longer available.");
    expect(
      results.queryByRole("button", { name: "Search root snippet" }),
    ).toBeNull();
    expect(results.queryByRole("button", { name: "Try again" })).toBeNull();
    const messages = results.getByRole("button", { name: /^Messages/ });
    const unavailableCount = messages.textContent;
    fireEvent.click(results.getByRole("button", { name: /^Files/ }));
    await results.findByRole("button", {
      name: "Show message with file first.pdf",
    });
    const inactiveCount = messages.textContent;
    fireEvent.click(messages);
    await results.findByText("These results are no longer available.");
    expect(
      results.queryByRole("button", { name: "Search root snippet" }),
    ).toBeNull();
    expect(
      await (await search()).findByRole("button", {
        name: "Search root snippet",
      }),
    ).toBeTruthy();
    expect(
      account.readPostSearchPage.mock.calls.map(([request]) => request.page),
    ).toEqual([0, 1, 0]);
    expect([unavailableCount, inactiveCount]).toEqual(["Messages", "Messages"]);
  },
);

test("an active 401 during search continuation goes to the account session owner", async () => {
  const { account } = fixture();
  account.readPostSearchPage
    .mockResolvedValueOnce(firstSearchPage)
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 401 })),
    );
  const results = await search();
  await results.findByRole("button", { name: "Search root snippet" });
  fireEvent.click(results.getByRole("button", { name: "Load more" }));
  await waitFor(() => expect(account.signOutOnDevice).toHaveBeenCalledOnce());
  expect(
    screen.queryByRole("complementary", { name: "Search results" }),
  ).toBeNull();
});

test("a result in another team keeps the all-team search and restores its exact row without searching again", async () => {
  const { account } = fixture({ cross: true });
  const results = await search(true);
  const edit = await results.findByRole("button", {
    name: /Edit search, window/i,
  });
  fireEvent.click(edit);
  const input = within(await screen.findByRole("dialog")).getByRole("combobox");
  fireEvent.change(input, { target: { value: "refinement to retain" } });
  fireEvent.keyDown(input, { key: "Escape" });
  fireEvent.click(
    await results.findByRole("button", { name: "Search root snippet" }),
  );
  const row = await screen.findByText(root.message);
  await waitFor(() =>
    expect(document.activeElement).toBe(row.closest("article")),
  );
  expect(account.selectJoinedTeam).toHaveBeenCalledExactlyOnceWith(summer);
  expect(
    screen.getByRole("button", { name: /Team menu, Summer/i }),
  ).toBeTruthy();
  const entered = pendingResult<void>();
  const verified = pendingResult<void>();
  const background = vi.fn(async () => {});
  account.refreshTeamSidebar.mockImplementationOnce(async (team) => {
    expect(team).toBe(winter);
    entered.resolve();
    await verified.promise;
    return true;
  });
  fireEvent.click(screen.getByRole("button", { name: /^Back to results/ }));
  await entered.promise;
  const passive = sidebarReadsFor(account.lifetime, winter).passive(
    account.lifetime,
    background,
  );
  try {
    await act(async () => {});
    expect(background).not.toHaveBeenCalled();
  } finally {
    await act(async () => {
      verified.resolve();
      await passive;
    });
  }
  expect(background).toHaveBeenCalledOnce();
  await screen.findByRole("button", { name: /Team menu, Winter/i });
  const restored = await screen.findByRole("button", {
    name: "Search root snippet",
  });
  expect(document.activeElement).toBe(restored);
  expect(restored.getAttribute("aria-current")).toBe("true");
  expect(account.selectJoinedTeam.mock.calls).toEqual([[summer], [winter]]);
  expect(account.readPostSearchPage).toHaveBeenCalledOnce();
  expect(
    account.refreshChannelHistory.mock.calls
      .flat()
      .some((q) => q.channelId === other),
  ).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: /Edit search, window/i }));
  const editor = within(await screen.findByRole("dialog"));
  expect(editor.getByRole<HTMLInputElement>("combobox").value).toBe(
    "refinement to retain",
  );
});

test("finishing an all-team search in another team preserves that team's draft", async () => {
  fixture({ cross: true });
  async function switchTeam(from: string, to: string) {
    fireEvent.click(
      await screen.findByRole("button", { name: `Team menu, ${from}` }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
    fireEvent.click(await screen.findByRole("button", { name: to }));
    await screen.findByRole("button", { name: `Team menu, ${to}` });
  }
  await switchTeam("Winter", "Summer");
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  const draft = within(await screen.findByRole("dialog")).getByRole("combobox");
  fireEvent.change(draft, { target: { value: "summer draft" } });
  fireEvent.keyDown(draft, { key: "Escape" });
  await switchTeam("Summer", "Winter");
  const results = await search(true);
  fireEvent.click(
    await results.findByRole("button", { name: "Search root snippet" }),
  );
  await screen.findByText(root.message);
  const finish = await screen.findByRole("button", {
    name: "Finish browsing results",
  });
  const heading = within(screen.getByRole("main")).getByRole("heading", {
    level: 1,
  });
  finish.focus();
  fireEvent.click(finish);
  expect(document.activeElement).toBe(heading);
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  const restored = within(
    await screen.findByRole("dialog"),
  ).getByRole<HTMLInputElement>("combobox");
  expect(restored.value).toBe("summer draft");
});

test("the active account still owns a search page refused after crossing teams", async () => {
  const { account } = fixture({ cross: true });
  const initial = account.readPostSearchPage.getMockImplementation();
  if (!initial) throw Error("Missing search fixture");
  let reject!: (error: unknown) => void;
  account.readPostSearchPage
    .mockImplementationOnce(async (...args) => ({
      ...(await initial(...args)),
      isEnd: false,
    }))
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, failed) => {
          reject = failed;
        }),
    );
  const results = await search(true);
  const first = await results.findByRole("button", {
    name: "Search root snippet",
  });
  fireEvent.click(results.getByRole("button", { name: "Load more" }));
  await waitFor(() =>
    expect(account.readPostSearchPage).toHaveBeenCalledTimes(2),
  );
  fireEvent.click(first);
  await screen.findByRole("button", { name: /Team menu, Summer/i });
  await screen.findByText(root.message);
  await act(async () =>
    reject(new ResponseError(new Response(null, { status: 401 }))),
  );
  await waitFor(() => expect(account.signOutOnDevice).toHaveBeenCalledOnce());
  expect(screen.queryByRole("button", { name: /^Back to results/ })).toBeNull();
  expect(screen.queryByText(root.message)).toBeNull();
});

test("a crossed search cannot return into a team removed from the confirmed directory", async () => {
  const { account } = fixture({ cross: true });
  const results = await search(true);
  fireEvent.click(
    await results.findByRole("button", { name: "Search root snippet" }),
  );
  await screen.findByRole("button", { name: /Team menu, Summer/i });
  const post = (await screen.findByText(root.message)).closest("article");
  const read = account.readJoinedTeams.getMockImplementation();
  if (!read) throw Error("Missing fixture directory");
  account.refreshJoinedTeams.mockImplementationOnce(async () => {
    account.readJoinedTeams.mockImplementation(async () => {
      const directory = await read();
      return (
        directory && {
          ...directory,
          teams: directory.teams.filter(({ id }) => id !== winter),
        }
      );
    });
    return true;
  });
  fireEvent.click(screen.getByRole("button", { name: /^Back to results/ }));
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: /^Back to results/ }),
    ).toBeNull(),
  );
  expect(post?.isConnected).toBe(true);
  expect(
    screen.getByRole("button", { name: /Team menu, Summer/i }),
  ).toBeTruthy();
  expect(account.selectJoinedTeam.mock.calls).toEqual([[summer]]);
  expect(account.readPostSearchPage).toHaveBeenCalledOnce();
});

test.each([
  [403, "Result 2 is unavailable"],
  [404, "Result 2 is unavailable"],
  ["deleted", "Result 2 was deleted"],
  ["local", "Result 2 is unavailable"],
] as const)(
  "a %s search step keeps the confirmed message and retries the same ID",
  async (reason, notice) => {
    const { account } = fixture();
    const results = await search();
    fireEvent.click(
      await results.findByRole("button", { name: "Search root snippet" }),
    );
    const bar = within(await screen.findByRole("group", { name: "«window»" }));
    expect(bar.getByRole("status").textContent).toBe("1 of 2");
    const rootRow = (await screen.findByText(root.message)).closest("article");
    const next = bar.getByRole("button", { name: "Next result" });
    if (typeof reason === "number")
      account.readPostAnchor.mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: reason })),
      );
    else
      account.readPostAnchor.mockResolvedValueOnce({
        postId: reply.id,
        channelId: reply.channelId,
        post: null,
        deleted: reason === "deleted" ? true : undefined,
      });
    next.focus();
    fireEvent.click(next);
    await waitFor(() =>
      expect(bar.getByRole("status").textContent).toBe(notice),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(rootRow?.isConnected).toBe(true);
    expect(document.activeElement).toBe(next);
    fireEvent.click(next);
    await waitFor(() =>
      expect(bar.getByRole("status").textContent).toBe("2 of 2"),
    );
    await within(
      await screen.findByRole("complementary", { name: "Thread" }),
    ).findByText(reply.message);
    expect(account.readPostSearchPage).toHaveBeenCalledOnce();
    expect(account.readPostAnchor.mock.calls.map(([id]) => id)).toEqual([
      root.id,
      reply.id,
      reply.id,
    ]);
  },
);

test.each(["keyboard", "header"])(
  "%s Back cancels a pending search step before it returns to the confirmed result",
  async (control) => {
    const header = control === "header";
    if (header) resizeWorkspace(947, ".workspace-window, .channels-frame");
    const name = header ? "Search reply snippet" : "Search root snippet";
    const { account } = fixture();
    const results = await search();
    fireEvent.click(await results.findByRole("button", { name }));
    const addressed = (
      await screen.findByText(header ? reply.message : root.message)
    ).closest("article");
    const bar = within(await screen.findByRole("group", { name: "«window»" }));
    const pending = holdNextPostRead(account);
    const next = bar.getByRole("button", {
      name: header ? "Previous result" : "Next result",
    });
    fireEvent.click(next);
    await waitFor(() =>
      expect(account.readPostAnchor).toHaveBeenCalledTimes(2),
    );
    expect(next.getAttribute("aria-busy")).toBe("true");
    const back = () => {
      if (header)
        fireEvent.click(
          screen.getByRole("button", { name: "Back to results" }),
        );
      else if (nativeBack) nativeBack();
      else fireEvent.keyDown(window, { key: "Escape" });
    };
    act(back);
    await waitFor(() => expect(next.getAttribute("aria-busy")).toBeNull());
    expect(pending.signal()?.aborted).toBe(true);
    expect(bar.getByRole("status").textContent).toBe(
      header ? "2 of 2" : "1 of 2",
    );
    expect(addressed?.isConnected).toBe(true);
    await act(async () => pending.release());
    expect(addressed?.isConnected).toBe(true);
    if (!header) expect(screen.queryByText(reply.message)).toBeNull();
    act(back);
    const restored = await screen.findByRole("button", {
      name,
    });
    expect(document.activeElement).toBe(restored);
    expect(account.readPostSearchPage).toHaveBeenCalledOnce();
  },
);
test.each(["deleted", "archived", "unattached"] as const)(
  "a %s result leaves its origin available",
  async (reason) => {
    const { account } = fixture();
    const results = await search();
    let button: HTMLElement;
    if (reason === "unattached") {
      account.readFileAnchor.mockResolvedValueOnce({
        fileId: firstFile,
        channelId: design,
        postId: null,
      });
      fireEvent.click(await results.findByRole("button", { name: "Files" }));
      button = await results.findByRole("button", {
        name: "Show message with file first.pdf",
      });
    } else {
      account.readPostAnchor.mockRejectedValueOnce(
        new ResponseError(
          new Response(null, {
            status: reason === "deleted" ? 404 : 403,
            headers:
              reason === "archived"
                ? { "first-inaccessible-post-time": "1" }
                : {},
          }),
        ),
      );
      button = await results.findByRole("button", {
        name: "Search root snippet",
      });
    }
    fireEvent.click(button);
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByRole("alert").textContent).toMatch(
      reason === "deleted"
        ? /deleted/
        : reason === "archived"
          ? /history/
          : /no longer attached/,
    );
    fireEvent.click(dialog.getByRole("button", { name: "OK" }));
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  },
);
test("private consent can be dismissed before joining and a confirmed join opens the fresh message", async () => {
  const { account, targetInfo } = fixture();
  const unjoined = {
    ...targetInfo,
    channel: { ...targetInfo.channel, kind: "P" as const, joined: false },
  };
  account.readPostDestination.mockResolvedValue(unjoined);
  const results = await search(),
    row = await results.findByRole("button", { name: "Search root snippet" });
  fireEvent.click(row);
  const first = within(await screen.findByRole("dialog"));
  await act(async () =>
    fireEvent.click(first.getByRole("button", { name: "Cancel" })),
  );
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
  fireEvent.click(row);
  const prompt = within(await screen.findByRole("dialog"));
  account.changeOwnMembership.mockImplementationOnce(async () => {
    account.readPostDestination.mockResolvedValue(targetInfo);
    return { kind: "applied" };
  });
  fireEvent.click(prompt.getByRole("button", { name: "Join and open" }));
  await screen.findByText(root.message);
  expect(account.changeOwnMembership).toHaveBeenCalledExactlyOnceWith(
    { kind: "channel", id: design, teamId: winter },
    "join",
    expect.any(AbortSignal),
  );
});
test.each(["finish", "dismiss", "unmount", "unmountDuringSave"] as const)(
  "a server-confirmed result join retains the local receipt until %s",
  async (action) => {
    const { account, targetInfo, view } = fixture({ cross: true });
    const outside = {
      ...targetInfo,
      channel: { ...targetInfo.channel, joined: false },
    };
    account.readPostDestination.mockResolvedValue(outside);
    const released = vi.fn(async () => {});
    let saved!: () => void;
    const retryLocal = vi.fn(
      () =>
        new Promise<{ kind: "applied" }>((resolve) => {
          saved = () => {
            account.readPostDestination.mockResolvedValue(targetInfo);
            resolve({ kind: "applied" });
          };
        }),
    );
    account.changeOwnMembership.mockImplementationOnce(
      async (_, __, signal) => {
        signal?.addEventListener("abort", released);
        return { kind: "localPending", retryLocal, release: released };
      },
    );
    const panel = await search();
    const origin = await panel.findByRole("button", {
      name: "Search root snippet",
    });
    fireEvent.click(origin);
    const modal = within(await screen.findByRole("dialog"));
    const save = modal.getByRole("button", { name: "Save on this device" });
    expect(modal.getByRole("status").textContent).toContain(
      "You joined the channel.",
    );
    expect(account.changeOwnMembership).toHaveBeenCalledExactlyOnceWith(
      { kind: "channel", id: design, teamId: summer },
      "join",
      expect.any(AbortSignal),
    );
    expect(account.selectSidebarChannel).not.toHaveBeenCalled();
    const saving = action === "finish" || action === "unmountDuringSave";
    if (saving) {
      fireEvent.click(save);
      fireEvent.click(save);
      await waitFor(() => expect(retryLocal).toHaveBeenCalledTimes(1));
      expect(account.selectSidebarChannel).not.toHaveBeenCalled();
      if (action === "unmountDuringSave") view.unmount();
      await act(async () => saved());
      if (action === "finish") {
        await screen.findByText(root.message);
        expect(account.selectSidebarChannel).toHaveBeenCalledWith(
          summer,
          design,
        );
      } else expect(account.selectSidebarChannel).not.toHaveBeenCalled();
    } else if (action === "dismiss") {
      fireEvent.click(modal.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(document.activeElement).toBe(origin));
    } else view.unmount();
    await waitFor(() => expect(released).toHaveBeenCalledTimes(1));
    expect(retryLocal).toHaveBeenCalledTimes(saving ? 1 : 0);
    expect(account.changeOwnMembership).toHaveBeenCalledTimes(1);
  },
);
test("manual channel selection cancels a delayed result, including a late 401", async () => {
  const { account } = fixture();
  let reject!: (reason: unknown) => void;
  account.readPostAnchor.mockReturnValueOnce(
    new Promise((_resolve, no) => {
      reject = no;
    }),
  );
  const results = await search();
  fireEvent.click(
    await results.findByRole("button", { name: "Search root snippet" }),
  );
  await waitFor(() => expect(account.readPostAnchor).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "Third channel" }));
  await act(async () =>
    reject(new ResponseError(new Response(null, { status: 401 }))),
  );
  expect(account.signOutOnDevice).not.toHaveBeenCalled();
  expect(screen.queryByText(root.message)).toBeNull();
  expect(screen.getByRole("heading", { name: "Third channel" })).toBeTruthy();
});

async function openSystemReply() {
  const watcher = vi.mocked(watchSystemChannelsLinks).mock.lastCall;
  if (!watcher) throw Error("Missing system permalink watcher");
  const [receive, , lifetime] = watcher;
  const serverUrl = "https://example.test";
  vi.mocked(readInstallationSelection).mockResolvedValueOnce({
    installations: [serverUrl],
    selected: serverUrl,
  });
  vi.mocked(listInstallations).mockResolvedValueOnce([serverUrl]);
  vi.mocked(getCurrentAccountId).mockResolvedValueOnce(user);
  await act(async () => {
    void receive(
      {
        id: "fixture-system-link",
        href: `${serverUrl}/winter/pl/${reply.id}`,
        resolveRoute: async () => ({
          status: "ready",
          userId: user,
          target: {
            kind: "permalink",
            serverUrl,
            team: "winter",
            postId: reply.id,
          },
        }),
      },
      lifetime,
    );
  });
}

test("a system permalink supersedes a pending compact Reactions visit", async () => {
  resizeWorkspace(390);
  const { account } = fixture();
  account.readReactionActivity.mockResolvedValue({
    membership: "0",
    hasNew: false,
    compactTab: "reactions",
    seenThrough: 50,
  });
  let finish!: () => void;
  account.readReceivedReactions.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ membership: "0", items: [], next: null });
      }),
  );
  const entry = await screen.findByRole("button", {
    name: "Mentions and reactions",
  });
  await waitFor(() => expect(entry.hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(entry);
  expect(account.readReceivedReactions).toHaveBeenCalledOnce();
  await openSystemReply();
  const exact = await screen.findByText(reply.message);
  expect(exact.closest("article[data-navigation-target]")).toBeTruthy();
  await act(async () => finish());
  expect(screen.queryByRole("tab", { name: "Reactions" })).toBeNull();
  expect(exact.isConnected).toBe(true);
  expect(exact.closest("article[data-navigation-target]")).toBeTruthy();
  expect(account.refreshReceivedReactions).not.toHaveBeenCalled();
});

test.each(["channel", "team", "system permalink"] as const)(
  "%s navigation cancels the signed GET for the next search result",
  async (target) => {
    const { account } = fixture();
    const rows = await search();
    fireEvent.click(
      await rows.findByRole("button", { name: "Search root snippet" }),
    );
    await screen.findByText(root.message);
    const bar = within(await screen.findByRole("group", { name: "«window»" }));
    expect(bar.getByRole("status").textContent).toBe("1 of 2");

    let replyToGet!: (response: Response) => void;
    const fetchApi = vi.fn(
      (input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          expect(String(input)).toBe(
            `https://search.example/api/v4/posts/${reply.id}`,
          );
          expect(init?.method).toBe("GET");
          expect(new Headers(init?.headers).get("Authorization")).toBe(
            "Bearer test-member",
          );
          replyToGet = resolve;
        }),
    );
    const posts = new PostsApi(
      new Configuration({
        basePath: "https://search.example",
        headers: { Authorization: "Bearer test-member" },
        fetchApi,
      }),
    );
    account.readPostAnchor.mockImplementationOnce((id, signal) =>
      readPostAnchor(posts, id, signal),
    );
    const next = bar.getByRole("button", { name: "Next result" });
    fireEvent.click(next);
    await waitFor(() => expect(fetchApi).toHaveBeenCalledOnce());
    expect(next.getAttribute("aria-busy")).toBe("true");
    const signal = fetchApi.mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(false);

    if (target === "system permalink") {
      await openSystemReply();
      const exact = await screen.findByText(reply.message);
      expect(signal?.aborted).toBe(true);
      await act(async () => replyToGet(new Response(null, { status: 401 })));
      expect(exact.isConnected).toBe(true);
      expect(exact.closest("article[data-navigation-target]")).toBeTruthy();
      expect(account.readPostAnchor.mock.calls.map(([id]) => id)).toEqual([
        root.id,
        reply.id,
        reply.id,
      ]);
      expect(screen.queryByRole("group", { name: "«window»" })).toBeNull();
      expect(account.signOutOnDevice).not.toHaveBeenCalled();
      return;
    }
    if (target === "channel") {
      fireEvent.click(screen.getByRole("button", { name: "Third channel" }));
    } else {
      fireEvent.click(
        screen.getByRole("button", { name: /Team menu, Winter/i }),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Teams and servers" }),
      );
      fireEvent.click(await screen.findByRole("button", { name: /Summer/i }));
      await screen.findByRole("button", { name: /Team menu, Summer/i });
    }
    const heading = target === "channel" ? "Third channel" : "Other";
    await screen.findByRole("heading", { name: heading });
    expect(signal?.aborted).toBe(true);
    await act(async () => replyToGet(new Response(null, { status: 401 })));
    expect(screen.getByRole("heading", { name: heading })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "«window»" })).toBeNull();
    expect(screen.queryByText(reply.message)).toBeNull();
    expect(account.signOutOnDevice).not.toHaveBeenCalled();
  },
);

test.each([
  [
    "published without the channel",
    "Message unavailable",
    /may not have access/,
  ],
  ["not published", "Open message", /couldn’t open the message/i],
  ["refused by the server", "Open message", /server refused access/i],
] as const)(
  "a search hit whose sidebar was %s describes what was confirmed",
  async (snapshot, heading, description) => {
    const { account } = fixture();
    const results = await search();
    const trigger = await results.findByRole("button", {
      name: "Search root snippet",
    });
    const sidebar = await account.readTeamSidebar(winter);
    const anchor = await account.readPostAnchor(root.id);
    if (!sidebar?.data.channels.some(({ id }) => id === design))
      throw Error("Expected the destination channel in the original sidebar");
    account.readPostAnchor.mockClear();
    account.refreshTeamSidebar.mockClear();
    let publish: (value: typeof anchor) => void = () => {};
    account.readPostAnchor.mockReturnValueOnce(
      new Promise((resolve) => {
        publish = resolve;
      }),
    );
    fireEvent.click(trigger);
    await waitFor(() =>
      expect(account.readPostAnchor).toHaveBeenCalledExactlyOnceWith(
        root.id,
        expect.any(AbortSignal),
        root.channelId,
      ),
    );
    account.readTeamSidebar.mockResolvedValue(
      snapshot === "published without the channel"
        ? {
            ...sidebar,
            data: {
              ...sidebar.data,
              channels: sidebar.data.channels.filter(({ id }) => id !== design),
            },
          }
        : null,
    );
    if (snapshot === "refused by the server")
      account.refreshTeamSidebar.mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 403 })),
      );
    await act(async () => publish(anchor));
    const refused = within(
      await screen.findByRole("dialog", { name: heading }),
    );
    expect(refused.getByRole("alert").textContent).toMatch(description);
    expect(account.refreshTeamSidebar).toHaveBeenCalledExactlyOnceWith(
      winter,
      expect.any(AbortSignal),
    );
    expect(account.selectSidebarChannel).not.toHaveBeenCalled();
    expect(screen.queryByText(root.message)).toBeNull();
  },
);

test("only the selected account’s joined direct conversation can open within its current team", async () => {
  const { account, targetInfo } = fixture({ direct: true });
  const info = {
    postId: root.id,
    team: null,
    channel: { ...targetInfo.channel, kind: "D" as const, joined: false },
  };
  account.readPostDestination.mockResolvedValue(info);
  const results = await search(),
    button = await results.findByRole("button", {
      name: "Search root snippet",
    });
  fireEvent.click(button);
  const deny = within(
    await screen.findByRole("dialog", { name: "Message unavailable" }),
  );
  expect(deny.getByRole("alert").textContent).toMatch(/may not have access/);
  expect(account.readPostAnchor).not.toHaveBeenCalled();
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
  await act(async () =>
    fireEvent.click(deny.getByRole("button", { name: "OK" })),
  );
  account.readPostDestination.mockResolvedValue({
    ...info,
    channel: { ...info.channel, joined: true },
  });
  fireEvent.click(button);
  const row = await screen.findByText(root.message);
  await waitFor(() =>
    expect(document.activeElement).toBe(row.closest("article")),
  );
  expect(account.selectSidebarChannel).toHaveBeenCalledExactlyOnceWith(
    winter,
    design,
  );
  expect(account.selectJoinedTeam).not.toHaveBeenCalled();
});
test("offline results remain readable and only a new explicit online activation reads the target", async () => {
  const { account } = fixture();
  const results = await search();
  const row = await results.findByRole("button", {
    name: "Search root snippet",
  });
  const online = vi.spyOn(navigator, "onLine", "get");
  try {
    online.mockReturnValue(false);
    act(() => window.dispatchEvent(new Event("offline")));
    expect(row.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(row);
    expect(account.readPostAnchor).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    act(() => window.dispatchEvent(new Event("online")));
    expect(account.readPostDestination).not.toHaveBeenCalled();
    fireEvent.click(row);
    await screen.findByText(root.message);
    expect(account.readPostDestination).toHaveBeenCalledTimes(1);
  } finally {
    online.mockRestore();
  }
});
test("repeated activation shares one request and a different result supersedes a late session error", async () => {
  const { account } = fixture();
  let fail!: (error: unknown) => void;
  account.readPostAnchor.mockReturnValueOnce(
    new Promise((_, reject) => {
      fail = reject;
    }),
  );
  const results = await search();
  const old = await results.findByRole("button", {
    name: "Search root snippet",
  });
  fireEvent.click(old);
  fireEvent.click(old);
  await waitFor(() => expect(account.readPostAnchor).toHaveBeenCalledTimes(1));
  fireEvent.click(
    results.getByRole("button", { name: "Search reply snippet" }),
  );
  const row = await screen.findByText(reply.message);
  await act(async () =>
    fail(new ResponseError(new Response(null, { status: 401 }))),
  );
  expect(document.activeElement).toBe(row.closest("article"));
  expect(account.signOutOnDevice).not.toHaveBeenCalled();
});
test.each([false, true])(
  "the destination publishes a fresh signed catalog after joining, cached row %s",
  async (cached) => {
    const { account, targetInfo } = fixture();
    const original = account.readTeamSidebar.getMockImplementation();
    if (!original) throw Error("Fixture sidebar required");
    let published = false;
    account.readTeamSidebar.mockImplementation(async (team) => {
      const snapshot = await original(team);
      return cached || published || !snapshot
        ? snapshot
        : {
            ...snapshot,
            data: {
              ...snapshot.data,
              channels: snapshot.data.channels.filter(
                (item) => item.id !== design,
              ),
            },
          };
    });
    const results = await search();
    const refreshes = account.refreshTeamSidebar.mock.calls.length;
    account.readPostDestination.mockResolvedValueOnce({
      ...targetInfo,
      channel: { ...targetInfo.channel, joined: false },
    });
    account.refreshTeamSidebar.mockImplementationOnce(async () => {
      published = true;
      return true;
    });
    fireEvent.click(
      await results.findByRole("button", { name: "Search root snippet" }),
    );
    await screen.findByText(root.message);
    expect(await screen.findByText("You joined the channel.")).toBeTruthy();
    expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(refreshes + 1);
  },
);

test("an accepted team join followed by a server refusal reports both outcomes without switching teams", async () => {
  const { account, targetInfo } = fixture({ cross: true });
  const outside = {
    ...targetInfo,
    team: { ...targetInfo.team, joined: false },
    channel: { ...targetInfo.channel, joined: false, kind: "P" as const },
  };
  account.readPostDestination.mockResolvedValue(outside);
  account.changeOwnMembership.mockImplementation(async (membership) => {
    if (membership.kind === "team") {
      account.readPostDestination.mockResolvedValue({
        ...outside,
        team: targetInfo.team,
      });
      return { kind: "applied" };
    }
    return {
      kind: "refused",
      refusal: {
        status: 403,
        code: "channel.join.denied",
        message: "Channel invitation required",
      },
    };
  });
  const results = await search();
  const button = await results.findByRole("button", {
    name: "Search root snippet",
  });
  fireEvent.click(button);
  const prompt = within(await screen.findByRole("dialog"));
  fireEvent.click(prompt.getByRole("button", { name: "Join and open" }));
  const outcome = await screen.findByText(/You joined the team\./u);
  const notice = outcome.closest('[role="alert"]');
  expect(notice?.textContent).toContain("Channel invitation required");
  expect(account.selectJoinedTeam).not.toHaveBeenCalled();
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "OK" }));
  await waitFor(() => expect(document.activeElement).toBe(button));
});
test("manually switching teams while a result is being verified keeps the new team after a late unauthorized response", async () => {
  const { account } = fixture();
  let reject!: (reason: unknown) => void;
  account.readPostAnchor.mockReturnValueOnce(
    new Promise((_resolve, no) => {
      reject = no;
    }),
  );
  const results = await search();
  fireEvent.click(
    await results.findByRole("button", { name: "Search root snippet" }),
  );
  await waitFor(() => expect(account.readPostAnchor).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: /Team menu, Winter/i }));
  fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
  fireEvent.click(await screen.findByRole("button", { name: /Summer/i }));
  await screen.findByRole("button", { name: /Team menu, Summer/i });
  await act(async () =>
    reject(new ResponseError(new Response(null, { status: 401 }))),
  );
  expect(
    screen.queryByRole("complementary", { name: "Search results" }),
  ).toBeNull();
  expect(screen.getByRole("heading", { name: "Other" })).toBeTruthy();
  expect(account.signOutOnDevice).not.toHaveBeenCalled();
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
});

test("an accepted team selection invalidates an older result before the queued sidebar write resumes", async () => {
  const { account } = fixture();
  const readAnchor = account.readPostAnchor.getMockImplementation();
  const selectTeam = account.selectJoinedTeam.getMockImplementation();
  if (!readAnchor || !selectTeam)
    throw Error("Missing the account fixture implementations");
  let finishAnchor!: () => void;
  let finishTeam!: () => void;
  account.readPostAnchor.mockImplementationOnce(
    (...args) =>
      new Promise((resolve) => {
        finishAnchor = () => resolve(readAnchor(...args));
      }),
  );
  account.selectJoinedTeam.mockImplementationOnce(
    (...args) =>
      new Promise((resolve) => {
        finishTeam = () => resolve(selectTeam(...args));
      }),
  );
  const results = await search();
  fireEvent.click(
    await results.findByRole("button", { name: "Search root snippet" }),
  );
  await waitFor(() => expect(account.readPostAnchor).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "Team menu, Winter" }));
  fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Teams and servers" })).getByRole(
      "button",
      { name: "Summer" },
    ),
  );
  await waitFor(() =>
    expect(account.selectJoinedTeam).toHaveBeenCalledExactlyOnceWith(summer),
  );

  const before = account.readTeamSidebar.mock.calls.length;
  await act(async () => finishAnchor());
  expect(account.readTeamSidebar).toHaveBeenCalledTimes(before + 1);
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  await act(async () => finishTeam());
  await screen.findByRole("heading", { name: "Other" });
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  expect(screen.queryByText(root.message)).toBeNull();
});

test.each([root, reply])(
  "a refused team selection preserves the addressed $id and its search return",
  async (target) => {
    const { account } = fixture();
    const result = {
      name: target === root ? "Search root snippet" : "Search reply snippet",
    };
    fireEvent.click(await (await search()).findByRole("button", result));
    const addressed = (await screen.findByText(target.message)).closest(
      "article",
    );
    await waitFor(() => expect(document.activeElement).toBe(addressed));
    const backToResults = screen.getByRole("button", {
      name: /^Back to results/,
    });
    let replyToWrite!: (accepted: boolean) => void;
    account.selectJoinedTeam.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          replyToWrite = resolve;
        }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Team menu, Winter" }));
    fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
    const picker = within(
      screen.getByRole("dialog", { name: "Teams and servers" }),
    );
    const summerRow = picker.getByRole("button", { name: "Summer" });
    fireEvent.click(summerRow);
    await waitFor(() =>
      expect(account.selectJoinedTeam).toHaveBeenCalledWith(summer),
    );
    expect(addressed?.isConnected).toBe(true);
    expect(screen.queryByRole("button", { name: /^Back to results/ })).toBe(
      backToResults,
    );
    await act(async () => replyToWrite(false));
    expect(picker.getByRole("alert").textContent).toContain(
      "still in “Winter”",
    );
    expect(document.activeElement).toBe(summerRow);
    expect(addressed?.isConnected).toBe(true);
    fireEvent.click(picker.getByRole("button", { name: "Close team picker" }));
    expect(screen.getByRole("button", { name: /^Back to results/ })).toBe(
      backToResults,
    );
    fireEvent.click(backToResults);
    const original = await screen.findByRole("button", result);
    await waitFor(() => expect(document.activeElement).toBe(original));
    expect(account.readPostSearchPage).toHaveBeenCalledTimes(1);
    expect(
      (
        await screen.findByRole<HTMLTextAreaElement>("textbox", {
          name: "Message #Home…",
        })
      ).value,
    ).toBe("Original unfinished draft");
  },
);

test("Back while joining keeps ownership with the waiting dialog and keeps the controls disabled", async () => {
  const { account, targetInfo } = fixture();
  account.readPostDestination.mockResolvedValue({
    ...targetInfo,
    channel: { ...targetInfo.channel, kind: "P", joined: false },
  });
  let finish!: (value: { kind: "applied" }) => void;
  const joining = new Promise<{ kind: "applied" }>((resolve) => {
    finish = resolve;
  });
  account.changeOwnMembership.mockReturnValueOnce(joining);
  const results = await search();
  fireEvent.click(
    await results.findByRole("button", { name: "Search root snippet" }),
  );
  const button = within(await screen.findByRole("dialog")).getByRole("button", {
    name: "Join and open",
  });
  button.focus();
  fireEvent.click(button);
  const waiting = await screen.findByRole("dialog", {
    name: "Join the private channel?",
  });
  await within(waiting).findByText("Joining…");
  await waitFor(() =>
    expect(account.changeOwnMembership).toHaveBeenCalledTimes(1),
  );
  expect(document.activeElement).toBe(within(waiting).getByRole("heading"));
  expect(
    within(waiting).getByRole<HTMLButtonElement>("button", {
      name: "Joining…",
    }).disabled,
  ).toBe(true);
  expect(
    within(waiting).getByRole<HTMLButtonElement>("button", { name: "Close" })
      .disabled,
  ).toBe(true);
  if (process.env.TAURI_ENV_PLATFORM === "android") {
    expect(nativeBack).toBeTypeOf("function");
    act(() => nativeBack?.());
  } else fireEvent.keyDown(document.body, { key: "Escape" });
  expect(
    screen.getByRole("dialog", { name: "Join the private channel?" }),
  ).toBe(waiting);
  expect(
    screen.getByRole("complementary", { name: "Search results" }),
  ).toBeTruthy();
  account.readPostDestination.mockResolvedValue(targetInfo);
  await act(async () => finish({ kind: "applied" }));
  await screen.findByText(root.message);
  expect(account.changeOwnMembership).toHaveBeenCalledTimes(1);
});

test.skipIf(!isAndroid)(
  "Back folds full-screen results above the open channel drawer",
  async () => {
    vi.stubGlobal("innerWidth", 390);
    vi.stubGlobal("innerHeight", 840);
    fixture();
    const results = await search();
    fireEvent.click(
      await results.findByRole("button", { name: "Collapse results" }),
    );
    const bear = screen.getByRole("button", { name: "Open channels" });
    fireEvent.click(bear);
    expect(bear.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /^Back to results/ }));
    await screen.findByRole("button", { name: "Search root snippet" });
    await act(async () => nativeBack?.());
    await screen.findByRole("button", { name: /^Back to results/ });
    expect(bear.getAttribute("aria-expanded")).toBe("true");
    await act(async () => nativeBack?.());
    expect(bear.getAttribute("aria-expanded")).toBe("false");
  },
);

test("closing the toolbar editor after resizing returns focus to the visible results", async () => {
  vi.stubGlobal("innerWidth", 1180);
  vi.stubGlobal("innerHeight", 840);
  const { account } = fixture();
  const results = await search();
  await results.findByRole("button", { name: "Search root snippet" });
  const trigger = screen.getByRole("button", { name: "Search" });
  fireEvent.click(trigger);
  const editor = await screen.findByRole("dialog");
  vi.stubGlobal("innerWidth", 390);
  fireEvent.resize(window);
  expect(trigger.closest("[inert]")).toBeTruthy();
  fireEvent.click(within(editor).getByRole("button", { name: "Close search" }));
  await waitFor(() =>
    expect(document.activeElement).toBe(
      results.getByRole("button", { name: /^Edit search/ }),
    ),
  );
  expect(account.readPostSearchPage).toHaveBeenCalledOnce();
});

test("moving focus from the toolbar into the reading pane folds results and keeps the query", async () => {
  vi.stubGlobal("innerWidth", 1560);
  vi.stubGlobal("innerHeight", 900);
  const { account } = fixture();
  const results = await search();
  await results.findByRole("button", { name: "Search root snippet" });
  const accountButton =
    document.querySelector<HTMLElement>(".channels-account");
  const composer = screen.getByRole("textbox", { name: /Message #/ });
  accountButton?.focus();
  expect(document.activeElement).toBe(accountButton);
  await act(async () => composer.focus());
  expect(document.activeElement).toBe(composer);
  const resume = screen.getByRole("button", { name: /^Back to results,/ });
  expect(resume.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(resume);
  await screen.findByRole("button", { name: "Search root snippet" });
  expect(account.readPostSearchPage).toHaveBeenCalledOnce();
});

test.each(["Escape", "Collapse"])(
  "folding via %s cancels a held destination but keeps the result list",
  async (action) => {
    const { account } = fixture({});
    const original = account.readPostAnchor.getMockImplementation();
    if (!original) throw Error("Missing signed post fixture");
    let release!: () => void;
    let request: AbortSignal | undefined;
    account.readPostAnchor.mockImplementationOnce(async (id, signal) => {
      request = signal;
      await new Promise<void>((done) => {
        release = done;
      });
      return original(id, signal);
    });
    const panel = await search();
    const origin = await panel.findByRole("button", {
      name: "Search root snippet",
    });
    fireEvent.click(origin);
    await waitFor(() => expect(request).toBeDefined());
    if (action === "Escape") fireEvent.keyDown(origin, { key: "Escape" });
    else
      fireEvent.click(panel.getByRole("button", { name: "Collapse results" }));
    expect(request?.aborted).toBe(true);
    await act(async () => release());
    const back = screen.getByRole("button", { name: /^Back to results,/ });
    fireEvent.click(back);
    const restored = await screen.findByRole("button", {
      name: "Search root snippet",
    });
    await waitFor(() => expect(document.activeElement).toBe(restored));
    expect(account.readPostSearchPage).toHaveBeenCalledOnce();
  },
);

test("opens an exact current-team message search from a channel's Markdown topic and purpose", async () => {
  resizeWorkspace(1180);
  const { account } = fixture({
    homeHeader: "Тема #test@example.com и #ab",
    homePurpose: "План #Этап-2",
  });
  const tag = await screen.findByRole("link", { name: "#test@example.com" });
  expect(screen.queryByRole("link", { name: "#ab" })).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: /About this channel · Тема/ }),
  );
  const about = within(
    await screen.findByRole("complementary", { name: "About this channel" }),
  );
  fireEvent.click(about.getByRole("link", { name: "#Этап-2" }));
  const results = within(
    await screen.findByRole("complementary", { name: "Search results" }),
  );
  await results.findByRole("button", { name: "Search root snippet" });
  expect(
    screen.queryByRole("complementary", { name: "About this channel" }),
  ).toBeNull();
  fireEvent.click(results.getByRole("button", { name: "Files" }));
  await results.findByRole("button", {
    name: "Show message with file first.pdf",
  });
  fireEvent.click(await results.findByRole("button", { name: /^Search in / }));
  fireEvent.click(
    within(screen.getByRole("listbox", { name: "Search in" })).getByRole(
      "option",
      { name: "Summer" },
    ),
  );
  await waitFor(() =>
    expect(account.readFileSearchPage.mock.calls.at(-1)?.[0].teamId).toBe(
      summer,
    ),
  );
  account.readFileSearchPage.mockClear();
  fireEvent.click(tag);
  await waitFor(() =>
    expect(
      account.readPostSearchPage.mock.calls.map(([q]) => [
        q.teamId,
        q.terms,
        q.page,
      ]),
    ).toEqual([
      [winter, "#Этап-2", 0],
      [winter, "#test@example.com", 0],
    ]),
  );
  expect(account.readFileSearchPage).not.toHaveBeenCalled();
});

test.each(["Mentions", "Saved messages"] as const)(
  "a hashtag and its message in %s have independent actions",
  async (name) => {
    resizeWorkspace(1180);
    const { account } = fixture();
    const post = {
      id: root.id,
      channelId: root.channelId,
      userId: root.userId,
      message: "Published #roadmap and `#roadmap`",
      cards: [],
    };
    const page = { items: [post], firstInaccessiblePostTime: 0 };
    account.readSavedPosts.mockResolvedValue(page);
    account.openRecentMentions.mockResolvedValue({
      filterKey: "mentions",
      readPage: vi.fn().mockResolvedValue({ ...page, nextPage: null }),
    });
    const trigger = await screen.findByRole("button", { name });
    await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
    fireEvent.click(trigger);
    const list = within(await screen.findByRole("complementary", { name }));
    const row = await list.findByRole("button", { name: /Published #roadmap/ });
    const tag = list.getByRole("link", { name: "#roadmap" });
    expect(row.contains(tag)).toBe(false);
    fireEvent.click(tag);
    await waitFor(() =>
      expect(account.readPostSearchPage.mock.calls.at(-1)?.[0]).toMatchObject({
        teamId: winter,
        terms: "#roadmap",
      }),
    );
    const found = within(
      await screen.findByRole("complementary", { name: "Search results" }),
    );
    await found.findByRole("button", { name: "Search root snippet" });
    expect(account.readPostAnchor).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    fireEvent.click(
      await within(
        await screen.findByRole("complementary", { name }),
      ).findByRole("button", { name: /Published #roadmap/ }),
    );
    await waitFor(() =>
      expect(account.readPostAnchor).toHaveBeenCalledWith(
        root.id,
        expect.any(AbortSignal),
        root.channelId,
      ),
    );
  },
);

test("cached Markdown waits for the signed hashtag length on warm startup", async () => {
  resizeWorkspace(1180);
  const { account } = fixture({
    homeHeader: "Тема #four и #длинный-тег-команды-релиза и #test@example.com",
  });
  const settings = await account.readWorkspaceSettings();
  const server = settings.server;
  let finish!: (value: boolean) => void;
  account.readWorkspaceSettings.mockResolvedValue({
    ...settings,
    server: { ...server, minimumHashtagLength: undefined },
  });
  account.refreshWorkspaceServerPolicy.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await screen.findByRole("button", { name: /About this channel · Тема/ });
  expect(screen.queryByRole("link", { name: /^#/ })).toBeNull();
  const mail = () =>
    screen.getByRole("link", { name: "test@example.com" }).getAttribute("href");
  expect(mail()).toBe("mailto:test@example.com");
  account.readWorkspaceSettings.mockResolvedValue({
    ...settings,
    server: { ...server, minimumHashtagLength: 20 },
  });
  await act(async () => finish(true));
  await screen.findByRole("link", { name: "#длинный-тег-команды-релиза" });
  expect(screen.queryByRole("link", { name: "#four" })).toBeNull();
  expect(mail()).toBe("mailto:test@example.com");
  expect(account.readPostSearchPage).not.toHaveBeenCalled();
});

test("an authored hashtag stays one link when only part of it matches the previous search", async () => {
  const { account } = fixture();
  account.readPostSearchPage.mockResolvedValue({
    items: [
      {
        id: root.id,
        channelId: design,
        cards: [],
        message: "Release #MoonRoadmap and `#MoonRoadmap`",
      },
    ],
    matches: null,
    isEnd: true,
    firstInaccessiblePostTime: 0,
  });
  const pane = await search(false, "road");
  const tag = await pane.findByRole("link", { name: "#MoonRoadmap" });
  expect(tag.closest("mark")?.textContent).toBe("#MoonRoadmap");
  expect(tag.closest("button")).toBeNull();
  fireEvent.click(tag);
  await waitFor(() =>
    expect(account.readPostSearchPage.mock.calls.at(-1)?.[0]).toMatchObject({
      teamId: winter,
      terms: "#MoonRoadmap",
      page: 0,
    }),
  );
  const results = within(
    await screen.findByRole("complementary", { name: /Search results/i }),
  );
  const same = await results.findByRole("link", { name: "#MoonRoadmap" });
  same.focus();
  expect(document.activeElement).toBe(same);
  const requests = account.readPostSearchPage.mock.calls.length;
  fireEvent.click(same);
  await waitFor(() =>
    expect(account.readPostSearchPage).toHaveBeenCalledTimes(requests + 1),
  );
  await results.findByRole("link", { name: "#MoonRoadmap" });
  expect(document.activeElement).toBe(
    results.getByRole("heading", { name: /Search results/i }),
  );
  expect(account.readPostAnchor).not.toHaveBeenCalled();
});
