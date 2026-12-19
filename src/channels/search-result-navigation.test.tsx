import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, onTestFinished, test, vi } from "vitest";
import {
  Configuration,
  PostsApi,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import { App } from "../App.tsx";
import * as androidMotion from "../appearance/android-screen-motion.ts";
import * as buildPlatform from "../build-platform.ts";
import { isAndroid, isMobile } from "../build-platform.ts";
import { observeTextTooltips } from "../controls/text-tooltip.ts";
import { accountPostCollections } from "../mattermost/account-post-collections.ts";
import { accountProfilesFor } from "../mattermost/account-profile-observations.ts";
import { accountSearch } from "../mattermost/account-search.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { getDeviceLaunchContext } from "../mattermost/device-launch.ts";
import {
  listInstallations,
  readInstallationSelection,
} from "../mattermost/installation-registry.ts";
import { readPostAnchor } from "../mattermost/message-anchors.ts";
import {
  getCurrentAccountId,
  openAccountRestConnection,
} from "../mattermost/native-rest.ts";
import { createOriginalObservations } from "../mattermost/observed-original.ts";
import { sidebarReadsFor } from "../mattermost/sidebar-read-queue.ts";
import { watchSystemChannelsLinks } from "../mattermost/system-channels-links.ts";
import { ForbiddenProfileBatch } from "../mattermost/visible-profiles.ts";
import { sidebarPreferences } from "../mattermost/workspace-preferences.ts";
import * as updateClient from "../updates/client.ts";
import { compactScreenMotion } from "./android-screen-motion.test-utils.ts";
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
import {
  observePageMarkers,
  workspaceCommandModifier,
} from "./workspace-dom.test-utils.ts";
import { inboxItem } from "./workspace-thread.test-utils.ts";

vi.mock("../mattermost/device-launch.ts", () => ({
  getDeviceLaunchContext: vi.fn(),
}));
vi.mock("../mattermost/installation-registry.ts", () => ({
  listInstallations: vi.fn(),
  readInstallationSelection: vi.fn(),
}));
vi.mock("../mattermost/native-rest.ts", () => ({
  getCurrentAccountId: vi.fn(),
  openAccountRestConnection: vi.fn(),
}));
vi.mock("../mattermost/system-channels-links.ts", () => ({
  watchSystemChannelsLinks: vi.fn<typeof watchSystemChannelsLinks>(
    async (_start, _error, _signal, observers) => {
      observers?.onEmpty?.();
      return { retry: vi.fn(), dismiss: vi.fn() };
    },
  ),
}));
let nativeBack: (() => void) | undefined;
vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async (pressed: () => void) => {
    nativeBack = pressed;
    return {
      unregister() {
        if (nativeBack === pressed) nativeBack = undefined;
      },
    };
  }),
}));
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

function provideCachedPdf(account: ReturnType<typeof fixture>["account"]) {
  Object.assign(account, {
    observeOriginal: createOriginalObservations(async () => true, vi.fn())
      .observe,
    openCachedPdf: vi.fn().mockResolvedValue(pdfViewportFixture()),
  });
}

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

function holdNextPostRead(account: ReturnType<typeof fixture>["account"]) {
  const read = account.readPostAnchor.getMockImplementation();
  if (!read) throw Error("Missing signed post fixture");
  let release!: () => void;
  let interrupted: AbortSignal | undefined;
  account.readPostAnchor.mockImplementationOnce(async (id, signal) => {
    interrupted = signal;
    await new Promise<void>((done) => {
      release = done;
    });
    return read(id, signal);
  });
  return { signal: () => interrupted, release: () => release() };
}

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

async function openPins(room: string) {
  fireEvent.click(
    await screen.findByRole("button", { name: `Channel menu, ${room}` }),
  );
  fireEvent.click(screen.getByRole("menuitem", { name: "Pinned messages" }));
  return within(screen.getByRole("complementary", { name: "Pinned messages" }));
}

function pendingResult<T>() {
  let resolve!: (result: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });
  return { promise, resolve, reject };
}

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

test.each([
  ["O", "Public channel", "Home", "Message #Home…"],
  ["P", "Private channel", "Home", "Message #Home…"],
  ["D", "Direct message", "Direct message", "Write a message…"],
  ["G", "Group message", "Home", "Message Home…"],
] as const)(
  "describes a %s conversation with no saved topic",
  async (homeKind, description, title, composer) => {
    fixture({
      homeKind,
      homeHeader: " \n ",
      homeName: homeKind === "G" ? "group-wire-name" : undefined,
    });
    const button = await screen.findByRole("button", {
      name: `Channel menu, ${title}`,
      description,
    });
    await screen.findByRole("textbox", { name: composer });
    expect(button.closest("h1")?.getAttribute("aria-label")).toBe(title);
    expect(
      button
        .querySelector(".conversation-heading-mark")
        ?.getAttribute("aria-hidden"),
    ).toBe("true");
  },
);

test("describes the known conversation with yourself through its channel identity", async () => {
  fixture({ homeKind: "D", homeName: `${user}__${user}` });
  expect(
    await screen.findByRole("button", {
      name: /^Channel menu,/,
      description: "Notes to yourself",
    }),
  ).toBeTruthy();
  await screen.findByRole("textbox", { name: "Message yourself…" });
});

test("opens the formatted saved topic and restores its opener before switching conversations", async () => {
  resizeWorkspace(1180);
  const address = "https://example.test/releases";
  const topic = "Релиз Release مرحباً · Guide :wave:";
  fixture({
    homeHeader: `  **Релиз** Release \n مرحباً · [Guide](${address}) \`:wave:\`  `,
  });
  const button = await screen.findByRole("button", {
    name: `About this channel · ${topic}`,
  });
  expect(within(button).queryByRole("link")).toBeNull();
  expect(button.parentElement?.querySelector("strong")?.textContent).toBe(
    "Релиз",
  );
  expect(screen.getByRole("link", { name: "Guide" }).getAttribute("href")).toBe(
    address,
  );
  expect(button.parentElement?.querySelector("code")?.textContent).toBe(
    ":wave:",
  );
  fireEvent.click(button);
  const info = within(
    await screen.findByRole("complementary", { name: "About this channel" }),
  );
  expect(info.getByRole("link", { name: "Guide" }).getAttribute("href")).toBe(
    address,
  );
  expect(button.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(button);
  expect(
    screen.queryByRole("complementary", { name: "About this channel" }),
  ).toBeNull();
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  fireEvent.click(screen.getByRole("button", { name: "Close channel info" }));
  expect(document.activeElement).toBe(button);
  fireEvent.click(screen.getByRole("button", { name: "Third channel" }));
  expect(
    await screen.findByRole("button", {
      name: "Channel menu, Third channel",
      description: "Public channel",
    }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: `About this channel · ${topic}` }),
  ).toBeNull();
});

test("does not show conversation metadata while its sidebar is unavailable", async () => {
  const { account } = fixture({ homeHeader: "Private topic" });
  const read = account.readTeamSidebar.getMockImplementation();
  if (!read) throw Error("Expected a saved team sidebar fixture");
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  account.readTeamSidebar.mockImplementation(async (team) => {
    await pending;
    return read(team);
  });
  await waitFor(() => expect(account.readTeamSidebar).toHaveBeenCalled());
  expect(screen.queryByRole("heading", { name: "Home" })).toBeNull();
  expect(screen.queryByText("Private topic")).toBeNull();
  release();
  expect(
    await screen.findByRole("button", {
      name: "Channel menu, Home",
      description: "Private topic",
    }),
  ).toBeTruthy();
});

test.each(["O", "P", "G"] as const)(
  "opens personal notifications from an active %s channel title",
  async (homeKind) => {
    const { account } = fixture({ homeKind });
    fireEvent.click(
      await screen.findByRole("button", { name: /^Channel menu,/ }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Notifications" }));
    const form = within(
      await screen.findByRole("dialog", { name: "Notifications" }),
    );
    await form.findByRole("checkbox", {
      name: homeKind === "G" ? /Mute conversation/ : /Mute channel/,
    });
    expect(account.readChannelNotifications).toHaveBeenCalledWith(
      home,
      expect.any(AbortSignal),
    );
  },
);

test("opens channel information from the header, saves notifications and returns focus to each opener", async () => {
  const { account } = fixture();
  const info = await screen.findByRole("button", { name: "Channel info" });
  expect(account.readChannelMemberCount).not.toHaveBeenCalled();
  fireEvent.click(info);
  const panel = within(
    await screen.findByRole("complementary", { name: "About this channel" }),
  );
  await panel.findByText("7");
  const row = await panel.findByRole("button", {
    name: /Notifications.*Follows your account/,
  });
  fireEvent.click(row);
  const dialog = within(
    await screen.findByRole("dialog", { name: "Notifications" }),
  );
  fireEvent.click(
    await dialog.findByRole("checkbox", { name: /Mute channel/ }),
  );
  account.readChannelNotifications.mockResolvedValue({
    account: {},
    channel: { markUnread: "mention" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  expect(
    await panel.findByRole("button", { name: /Notifications.*Channel muted/ }),
  ).toBe(row);
  expect(document.activeElement).toBe(row);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(
    screen.queryByRole("complementary", { name: "About this channel" }),
  ).toBeNull();
  expect(document.activeElement).toBe(info);
  expect(account.readChannelMemberCount).toHaveBeenCalledOnce();
});

test.each([
  ["Channel menu, Home", "menuitem", "Conversation info"],
  ["Channel actions", "button", "Info"],
] as const)(
  "opens channel information from %s and restores its own button",
  async (name, role, item) => {
    const { account } = fixture();
    const opener = await screen.findByRole("button", { name });
    fireEvent.click(opener);
    const menu =
      role === "button" || isMobile
        ? await screen.findByRole("dialog", { name: "Home" })
        : await screen.findByRole("menu", { name: "Channel menu" });
    const action = await within(menu).findByRole(role, { name: item });
    if (role === "button") {
      expect(within(menu).getByRole("button", { name: "Mute" })).toBeTruthy();
      expect(
        within(menu).getByRole("button", { name: "Copy link" }),
      ).toBeTruthy();
      expect(within(menu).queryByRole("menu")).toBeNull();
      expect(menu.querySelector(".collection-sheet-mark")).toBeNull();
    } else {
      const heading = screen.getByRole("heading", { name: "Home", level: 2 });
      expect(
        heading.parentElement?.querySelector(".collection-sheet-mark"),
      ).toBeTruthy();
    }
    expect(document.activeElement).toBe(action);
    expect(account.readChannelMemberCount).not.toHaveBeenCalled();
    expect(account.readChannelMemberDirectory).not.toHaveBeenCalled();
    expect(account.readFileSearchPage).not.toHaveBeenCalled();
    fireEvent.click(action);
    const about = await screen.findByRole("complementary", {
      name: "About this channel",
    });
    await within(about).findByText("7");
    expect(screen.queryByRole("menu")).toBeNull();
    const close = within(about).getByRole("button", {
      name: "Close channel info",
    });
    fireEvent.click(close);
    expect(document.activeElement).toBe(opener);
  },
);

test("pins opened from channel details restore the post, the pins action and the header in order", async () => {
  const { account } = fixture();
  fireEvent.click(await screen.findByRole("button", { name: "Design" }));
  await screen.findByRole("heading", { level: 1, name: "Design" });
  account.readPinnedChannelPosts.mockResolvedValue({
    items: [
      {
        id: root.id,
        channelId: design,
        message: "Pinned project note",
        cards: [],
      },
    ],
    firstInaccessiblePostTime: 0,
  });
  const info = screen.getByRole("button", { name: "Channel info" });
  fireEvent.click(info);
  const open = await screen.findByRole("button", { name: "Pinned messages" });
  expect(account.readPinnedChannelPosts).not.toHaveBeenCalled();
  fireEvent.click(open);
  const pin = await screen.findByRole("button", {
    name: /Pinned project note/,
  });
  expect(screen.getByText("# Design · visible to all members")).toBeTruthy();
  fireEvent.click(pin);
  await screen.findByRole("button", { name: "Back to pinned messages" });
  const back = () => fireEvent.keyDown(window, { key: "Escape" });
  back();
  const restored = await screen.findByRole("button", {
    name: /Pinned project note/,
  });
  await waitFor(() => expect(document.activeElement).toBe(restored));
  back();
  const action = await screen.findByRole("button", { name: "Pinned messages" });
  expect(document.activeElement).toBe(action);
  back();
  expect(document.activeElement).toBe(info);
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Design…",
    }).value,
  ).toBe("Target draft");
});

test("going back from an empty pins list restores details above an addressed search reply", async () => {
  const { account } = fixture();
  account.readPinnedChannelPosts.mockResolvedValue({
    items: [],
    firstInaccessiblePostTime: 0,
  });
  const results = await search();
  fireEvent.click(
    await results.findByRole("button", { name: "Search reply snippet" }),
  );
  await screen.findByText(reply.message);
  fireEvent.click(screen.getByRole("button", { name: "Channel info" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Pinned messages" }),
  );
  await screen.findByText("No pinned messages in this channel.");
  fireEvent.click(screen.getByRole("button", { name: "Back to channel info" }));
  const pins = await screen.findByRole("button", { name: "Pinned messages" });
  expect(document.activeElement).toBe(pins);
  // The pane is mounted before its SQLite reply window finishes loading.
  account.readThreadPage.mockReturnValue(new Promise(() => {}));
  fireEvent.keyDown(window, { key: "Escape" });
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  expect(await within(thread).findByText(reply.message)).toBeTruthy();
});

test("a refused pins list still returns to its source row", async () => {
  const { account } = fixture();
  account.readPinnedChannelPosts.mockRejectedValue(
    new ResponseError(new Response(null, { status: 403 })),
  );
  const info = await screen.findByRole("button", { name: "Channel info" });
  fireEvent.click(info);
  fireEvent.click(
    await screen.findByRole("button", { name: "Pinned messages" }),
  );
  const list = await screen.findByRole("complementary", {
    name: "Pinned messages",
  });
  await within(list).findByRole("alert");
  fireEvent.keyDown(window, { key: "Escape" });
  const overview = screen.getByRole("complementary", {
    name: "About this channel",
  });
  expect(document.activeElement).toBe(
    within(overview).getByRole("button", { name: "Pinned messages" }),
  );
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(info);
});

test("changing channels cancels the pins read and discards its return to the previous channel details", async () => {
  const { account } = fixture();
  account.readPinnedChannelPosts.mockImplementationOnce(
    () => new Promise(() => {}),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Channel info" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Pinned messages" }),
  );
  await waitFor(() =>
    expect(account.readPinnedChannelPosts).toHaveBeenCalledOnce(),
  );
  const signal = account.readPinnedChannelPosts.mock.calls[0][1];
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await screen.findByRole("heading", { level: 1, name: "Design" });
  expect(signal?.aborted).toBe(true);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(
    screen.queryByRole("complementary", {
      name: /About this channel|Pinned messages/,
    }),
  ).toBeNull();
});

test("losing access while reading channel details moves focus to the access notice heading", async () => {
  const { account } = fixture();
  let denyHistory!: (e: Error) => void;
  account.refreshChannelHistory.mockImplementation(
    () =>
      new Promise((_resolve, reject) => {
        denyHistory = reject;
      }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Channel info" }));
  const heading = await screen.findByRole("heading", {
    name: "About this channel",
  });
  expect(document.activeElement).toBe(heading);
  await waitFor(() => expect(denyHistory).toBeTypeOf("function"));
  await act(async () =>
    denyHistory(new ResponseError(new Response(null, { status: 403 }))),
  );
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Channel info" })).toBeNull(),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("heading", {
      level: 1,
      name: "This content is no longer available to your account.",
    }),
  );
});

test("switching channels cancels both open detail reads and ignores their late results", async () => {
  let finishCount!: (count: number) => void;
  const countCanceled = vi.fn();
  const { account } = fixture({
    readMemberCount(channelId, signal) {
      if (channelId !== home) return Promise.resolve(7);
      signal?.addEventListener("abort", countCanceled, { once: true });
      return new Promise((resolve) => {
        finishCount = resolve;
      });
    },
  });
  let finishRule!: (
    rule: Awaited<ReturnType<typeof account.readChannelNotifications>>,
  ) => void;
  account.readChannelNotifications.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishRule = resolve;
      }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Channel info" }));
  await waitFor(() =>
    expect(account.readChannelNotifications).toHaveBeenCalledOnce(),
  );
  const oldRule = account.readChannelNotifications.mock.calls[0][1];
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await screen.findByRole("heading", { level: 1, name: "Design" });
  await waitFor(() => {
    expect(countCanceled).toHaveBeenCalled();
    expect(oldRule?.aborted).toBe(true);
  });
  fireEvent.click(screen.getByRole("button", { name: "Channel info" }));
  const panel = within(
    await screen.findByRole("complementary", { name: "About this channel" }),
  );
  await panel.findByText("7");
  await act(async () => {
    finishCount(99);
    finishRule({ account: {}, channel: { markUnread: "mention" } });
  });
  expect(panel.queryByText("99")).toBeNull();
  expect(
    panel.getByRole("button", { name: /Notifications.*Follows your account/ }),
  ).toBeTruthy();
});

test("revoked member statistics dismiss channel details and refresh the directory", async () => {
  const { account } = fixture();
  const info = await screen.findByRole("button", { name: "Channel info" });
  let rejectCount!: (reason: Error) => void;
  account.readChannelMemberCount.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectCount = reject;
      }),
  );
  fireEvent.click(info);
  await screen.findByRole("complementary", { name: "About this channel" });
  const refreshes = account.refreshTeamSidebar.mock.calls.length;
  await act(async () =>
    rejectCount(new ResponseError(new Response(null, { status: 403 }))),
  );
  await waitFor(() =>
    expect(account.refreshTeamSidebar.mock.calls.length).toBeGreaterThan(
      refreshes,
    ),
  );
  expect(
    screen.queryByRole("complementary", { name: "About this channel" }),
  ).toBeNull();
  expect(info.getAttribute("aria-expanded")).toBe("false");
});

test("a direct conversation keeps pins available and excludes channel notifications", async () => {
  const { account } = fixture({ homeKind: "D" });
  fireEvent.click(
    await screen.findByRole("button", { name: /^Channel menu,/ }),
  );
  expect(
    screen.getByRole("menuitem", { name: "Pinned messages" }),
  ).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "Notifications" })).toBeNull();
  expect(account.readChannelNotifications).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("menuitem", { name: "Pinned messages" }));
  expect(
    screen.getByRole("heading", {
      name: "Pinned messages",
      description: "Visible to channel members",
    }),
  ).toBeTruthy();
});

test("revoked channel history closes its notifications and cancels the pending read", async () => {
  const { account } = fixture({ homeHeader: "Restricted topic" });
  let rejectRefresh!: (reason: Error) => void;
  account.refreshChannelHistory.mockImplementation(
    () =>
      new Promise((_resolve, reject) => {
        rejectRefresh = reject;
      }),
  );
  account.readChannelNotifications.mockImplementation(
    () => new Promise(() => {}),
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Channel menu, Home",
      description: "Restricted topic",
    }),
  );
  fireEvent.click(screen.getByRole("menuitem", { name: "Notifications" }));
  await screen.findByRole("dialog", { name: "Notifications" });
  const signal = account.readChannelNotifications.mock.calls[0]?.[1];
  expect(signal?.aborted).toBe(false);
  await waitFor(() => expect(account.refreshChannelHistory).toHaveBeenCalled());
  await act(async () =>
    rejectRefresh(new ResponseError(new Response(null, { status: 403 }))),
  );
  await waitFor(() => expect(signal?.aborted).toBe(true));
  expect(screen.queryByRole("dialog", { name: "Notifications" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Channel menu, Home" }),
  ).toBeNull();
  expect(screen.queryByRole("heading", { name: "Home" })).toBeNull();
  expect(screen.queryByText("Restricted topic")).toBeNull();
  expect(account.updateChannelNotifications).not.toHaveBeenCalled();
});

test("removing the selected channel from the joined sidebar closes its notification form", async () => {
  const { account } = fixture();
  fireEvent.click(
    await screen.findByRole("button", { name: "Channel menu, Home" }),
  );
  fireEvent.click(screen.getByRole("menuitem", { name: "Notifications" }));
  const form = await screen.findByRole("dialog", { name: "Notifications" });
  await within(form).findByRole("checkbox", { name: /Mute channel/ });
  const before = await account.readTeamSidebar(winter);
  if (!before) throw Error("Fixture sidebar required");
  account.readTeamSidebar.mockResolvedValue({
    selectedChannel: null,
    selection: { kind: "initial", version: before.selection.version },
    data: { ...before.data, channels: [] },
  });
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    act(() => window.dispatchEvent(new Event("offline")));
    await waitFor(() => expect(form.isConnected).toBe(false));
    expect(screen.queryByRole("button", { name: /^Channel menu,/ })).toBeNull();
    expect(account.updateChannelNotifications).not.toHaveBeenCalled();
  } finally {
    online.mockRestore();
  }
});

test("archived channels show the pinned messages and keep the shared action hidden", async () => {
  const { account } = fixture({
    archivedHome: true,
    homeHeader: "Previous topic",
  });
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Channel menu, Home",
      description: "Archived channel",
    }),
  );
  expect(screen.queryByText("Previous topic")).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "Notifications" })).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "Pinned messages" }));
  const pins = within(
    await screen.findByRole("complementary", { name: "Pinned messages" }),
  );
  await pins.findByText("Home pin");
  expect(pins.queryByRole("button", { name: "Unpin for everyone" })).toBeNull();
  fireEvent.click(pins.getByRole("button", { name: "Close collection" }));
  account.readPinnedChannelPosts.mockImplementationOnce(
    () => new Promise(() => {}),
  );
  const reopened = await openPins("Home");
  expect(reopened.getByText("Home pin")).toBeTruthy();
  expect(
    reopened.queryByRole("button", { name: "Unpin for everyone" }),
  ).toBeNull();
  expect(account.setPostPinned).not.toHaveBeenCalled();
});

test.each(["Saved messages", "Pinned messages", "Mentions and reactions"])(
  "the compact %s header places Back before its heading and the scroll target after it",
  async (name) => {
    fixture();
    if (name === "Pinned messages") {
      fireEvent.click(
        await screen.findByRole("button", { name: "Channel menu, Home" }),
      );
      fireEvent.click(screen.getByRole("menuitem", { name }));
    } else {
      const trigger = await screen.findByRole<HTMLButtonElement>("button", {
        name,
      });
      await waitFor(() => expect(trigger.disabled).toBe(false));
      fireEvent.click(trigger);
    }
    const pane = within(await screen.findByRole("complementary", { name }));
    const heading = pane.getByRole("heading", { name });
    const back = pane.getByRole("button", {
      name:
        name === "Mentions and reactions"
          ? "Close panel"
          : name === "Pinned messages"
            ? "Back to conversation"
            : "Close collection",
    });
    const contents =
      name === "Mentions and reactions"
        ? pane.getByRole("tabpanel", { name: "Mentions" })
        : pane.getByRole("region", { name: "Side panel contents" });
    expect(
      back.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      heading.compareDocumentPosition(contents) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(contents.tabIndex).toBe(0);
  },
);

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

test("the channel heading can receive WebKit's pointer focus before a pin-menu click", async () => {
  fixture();
  const menu = await screen.findByRole("button", {
    name: "Channel menu, Home",
  });
  fireEvent.click(menu);
  const item = screen.getByRole("menuitem", { name: "Pinned messages" });
  fireEvent.pointerDown(item);
  fireEvent.mouseDown(item);
  const heading = screen.getByRole("heading", { level: 1, name: "Home" });
  heading.focus();
  expect(item.isConnected).toBe(true);
  fireEvent.mouseUp(item);
  fireEvent.click(item);
  expect(
    await screen.findByRole("complementary", { name: "Pinned messages" }),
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

test("received reactions show all badges, open a reply and restore the row and toolbar", async () => {
  resizeWorkspace(1440);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { account, profileReads } = fixture();
  const vera = channelProfile({ id: other, username: "vera" });
  profileReads.mockResolvedValue([vera]);
  account.readSavedProfiles.mockResolvedValue({
    profiles: { [other]: vera },
    usernames: { vera: other },
  });
  account.readReactionActivity.mockResolvedValue({
    membership: "0",
    seenThrough: 50,
    compactTab: "mentions",
    hasNew: true,
  });
  const reactions = Array.from({ length: 20 }, (_, i) => ({
    postId: reply.id,
    channelId: reply.channelId,
    userId: other,
    emojiName: i === 0 ? "heart" : "party" + i,
    createAt: 100,
    updateAt: 100,
    deleteAt: 0,
    remoteId: "",
  }));
  account.readReceivedReactions.mockResolvedValue({
    membership: "0",
    items: [
      {
        at: 100,
        post: { ...reply, message: "## Release **ready**", reactions },
      },
    ],
    next: null,
  });
  const trigger = await screen.findByRole("button", {
    name: /^Reactions to my messages, New/,
  });
  fireEvent.click(trigger);
  const row = await screen.findByRole("button", { name: /Release ready/ });
  expect(row.querySelectorAll(".post-reaction")).toHaveLength(20);
  expect(row.querySelector("button")).toBeNull();
  await waitFor(() =>
    expect(
      row
        .querySelector('[data-reaction-name="heart"]')
        ?.getAttribute("data-tooltip"),
    ).toBe("vera"),
  );
  expect(row.querySelector(".inbox-excerpt")?.textContent).toBe(
    "Release ready",
  );
  expect(account.markReactionActivitySeen).not.toHaveBeenCalled();
  const list = row.closest(".collection-rows") as HTMLElement;
  list.scrollTop = 19;
  fireEvent.click(row.querySelector(".post-reaction") as HTMLElement);
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  expect(await within(thread).findByText(reply.message)).toBeTruthy();
  expect(account.markReactionActivitySeen).toHaveBeenCalledWith(
    winter,
    100,
    "0",
  );
  fireEvent.click(screen.getByRole("button", { name: "Back to reactions" }));
  const restored = await screen.findByRole("button", { name: /Release ready/ });
  await waitFor(() => expect(document.activeElement).toBe(restored));
  expect(restored.getAttribute("aria-current")).toBe("true");
  expect(restored.closest(".collection-rows")?.scrollTop).toBe(19);
  fireEvent.keyDown(restored, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

test.each([0, 1, 39])(
  "reopening reactions follows the head only at the start (scroll %i)",
  async (scroll) => {
    resizeWorkspace(1440);
    const { account } = fixture();
    const first = { post: { ...root, message: "Earlier reaction" }, at: 90 };
    const next = { post: { ...reply, message: "Newest reaction" }, at: 100 };
    const page = { membership: "0", next: null };
    account.readReceivedReactions.mockResolvedValue({
      ...page,
      items: [first],
    });
    const opener = await screen.findByRole("button", {
      name: "Reactions to my messages",
    });
    const geometry = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    onTestFinished(() => geometry.mockRestore());
    geometry.mockImplementation(function (this: HTMLElement) {
      const pane = this.closest<HTMLElement>(".collection-rows");
      if (!pane || !this.hasAttribute("data-collection-post"))
        return new DOMRect(0, 0, 300, 180);
      const rows = [...pane.querySelectorAll("[data-collection-post]")];
      return new DOMRect(0, rows.indexOf(this) * 90 - pane.scrollTop, 300, 90);
    });
    fireEvent.click(opener);
    const row = await screen.findByRole("button", { name: /Earlier reaction/ });
    const pane = row.closest<HTMLElement>(".collection-rows");
    if (!pane) throw new Error("Missing reaction list");
    pane.scrollTop = scroll;
    fireEvent.click(opener);
    account.readReceivedReactions.mockResolvedValue({
      ...page,
      items: [next, first],
    });
    fireEvent.click(opener);
    const newest = await screen.findByRole("button", {
      name: /Newest reaction/,
    });
    expect(newest.closest(".collection-rows")?.scrollTop).toBe(
      scroll <= 1 ? 0 : 90 + scroll,
    );
  },
);

test.each(["list", "post"])(
  "stepping to the next result cancels a Reactions revisit when the %s finishes first",
  async (first) => {
    resizeWorkspace(1440);
    const { account } = fixture();
    const page = {
      membership: "0",
      items: [
        { post: { ...root, message: "First result" }, at: 120 },
        { post: reply, at: 100 },
      ],
      next: null,
    };
    account.readReceivedReactions.mockResolvedValue(page);
    const entry = await screen.findByRole("button", {
      name: "Reactions to my messages",
    });
    fireEvent.click(entry);
    fireEvent.click(
      await screen.findByRole("button", { name: /First result/ }),
    );
    const back = await screen.findByRole("button", {
      name: "Back to reactions",
    });
    let finishList!: () => void;
    let finishPost!: () => void;
    account.refreshReceivedReactions.mockClear();
    account.readReceivedReactions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishList = () => resolve(page);
        }),
    );
    const read = account.readPostAnchor.getMockImplementation();
    if (!read) throw Error("Missing post fixture");
    account.readPostAnchor.mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => {
        finishPost = resolve;
      });
      return read(...args);
    });
    fireEvent.click(entry);
    fireEvent.keyDown(window, {
      key: "g",
      code: "KeyG",
      ...workspaceCommandModifier(),
    });
    await waitFor(() =>
      expect(account.readPostAnchor.mock.calls.at(-1)?.[0]).toBe(reply.id),
    );
    if (first === "list") await act(async () => finishList());
    expect(back.isConnected).toBe(true);
    await act(async () => finishPost());
    await screen.findByText("2 of 2");
    if (first === "post") await act(async () => finishList());
    expect(screen.getByText("2 of 2")).toBeTruthy();
    expect(account.refreshReceivedReactions).not.toHaveBeenCalled();
  },
);

test("canceling a pending Reactions revisit preserves the result return route and row", async () => {
  resizeWorkspace(1440);
  const { account } = fixture();
  const page = {
    membership: "0",
    items: [{ post: { ...reply, message: "Retained result" }, at: 100 }],
    next: null,
  };
  account.readReceivedReactions.mockResolvedValue(page);
  const open = () =>
    screen.getByRole("button", { name: "Reactions to my messages" });
  fireEvent.click(
    await screen.findByRole("button", { name: "Reactions to my messages" }),
  );
  const row = () => screen.findByRole("button", { name: /Retained result/ });
  fireEvent.click(await row());
  const back = await screen.findByRole("button", { name: "Back to reactions" });
  let finish!: () => void;
  account.readReceivedReactions.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ ...page, items: [] });
      }),
  );
  fireEvent.click(open());
  expect(back.isConnected).toBe(true);
  fireEvent.keyDown(open(), { key: "Escape" });
  await act(async () => finish());
  expect(back.isConnected).toBe(true);
  fireEvent.click(back);
  expect((await row()).getAttribute("aria-current")).toBe("true");
});

test("back to reactions keeps the opened row at its viewport offset after insertion", async () => {
  resizeWorkspace(1440);
  const { account } = fixture();
  const first = { post: { ...root, message: "First reaction" }, at: 110 };
  const selected = { post: { ...reply, message: "Offset reaction" }, at: 100 };
  const page = { membership: "0", items: [first, selected], next: null };
  account.readReceivedReactions.mockResolvedValue(page);
  const geometry = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
  onTestFinished(() => {
    geometry.mockRestore();
  });
  geometry.mockImplementation(function (this: HTMLElement) {
    if (this.matches(".collection-rows")) return new DOMRect(0, 20, 320, 400);
    const list = this.closest(".collection-rows");
    if (!list || !this.matches("[data-collection-post]")) return new DOMRect();
    const index = [...list.querySelectorAll("[data-collection-post]")].indexOf(
      this,
    );
    return new DOMRect(0, 20 + 100 * index - list.scrollTop, 320, 100);
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Reactions to my messages" }),
  );
  const row = () => screen.findByRole("button", { name: /Offset reaction/ });
  const opened = await row();
  (opened.closest(".collection-rows") as HTMLElement).scrollTop = 73;
  expect(opened.getBoundingClientRect().top).toBe(47);
  fireEvent.click(opened);
  const back = await screen.findByRole("button", { name: "Back to reactions" });
  account.readReceivedReactions.mockResolvedValue({
    ...page,
    items: [
      {
        post: { ...root, id: "z".repeat(26), message: "New reaction" },
        at: 120,
      },
      ...page.items,
    ],
  });
  await act(async () => {
    for (const [notify] of account.subscribeToReactionActivity.mock.calls)
      notify();
  });
  fireEvent.click(back);
  const returned = await row();
  expect(document.activeElement === returned).toBe(true);
  expect(returned.getBoundingClientRect().top).toBe(47);
});

test.each(["neighbor", "empty", "pending", "late neighbor"])(
  "back to reactions after removal restores the neighbor or empty state (%s)",
  async (mode) => {
    const neighbor = mode.endsWith("neighbor");
    resizeWorkspace(1440);
    const { account } = fixture();
    let finish!: () => void;
    if (mode === "pending" || mode === "late neighbor")
      account.refreshReceivedReactions.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve("updated");
          }),
      );
    const survivor = {
      post: { ...root, message: "Adjacent reaction" },
      at: 90,
    };
    const page = { membership: "0", next: null };
    account.readReceivedReactions.mockResolvedValue({
      ...page,
      items: [
        { post: { ...reply, message: "Vanishing reaction" }, at: 100 },
        survivor,
      ],
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Reactions to my messages" }),
    );
    const row = await screen.findByRole("button", {
      name: /Vanishing reaction/,
    });
    (row.closest(".collection-rows") as HTMLElement).scrollTop = 73;
    fireEvent.click(row);
    const back = await screen.findByRole("button", {
      name: "Back to reactions",
    });
    account.readReceivedReactions.mockResolvedValue({
      ...page,
      items: mode === "neighbor" ? [survivor] : [],
    });
    await act(async () => {
      for (const [notify] of account.subscribeToReactionActivity.mock.calls)
        notify();
    });
    fireEvent.click(back);
    if (mode === "pending" || mode === "late neighbor") {
      await screen.findByText("Loading reactions…");
      if (neighbor)
        account.readReceivedReactions.mockResolvedValue({
          ...page,
          items: [
            {
              post: { ...root, id: "z".repeat(26), message: "New reaction" },
              at: 120,
            },
            survivor,
          ],
        });
      await act(async () => finish());
    }
    const target = neighbor
      ? await screen.findByRole("button", { name: /Adjacent reaction/ })
      : await screen.findByRole("heading", { name: "No reactions yet" });
    if (neighbor)
      expect(target.closest(".collection-rows")?.scrollTop).toBe(73);
    expect(document.activeElement === target).toBe(true);
  },
);

test.each(["ready", "cancel", "slow"])(
  "switching from Saved waits for the local reaction page (%s)",
  async (mode) => {
    resizeWorkspace(1440);
    const { account } = fixture();
    const saved = await screen.findByRole("button", { name: "Saved messages" });
    fireEvent.click(saved);
    const previous = await screen.findByRole("button", {
      name: /Saved reply preview/,
    });
    const page = {
      membership: "0",
      items: [{ post: { ...root, message: "Local reaction" }, at: 100 }],
      next: null,
    };
    let release!: (value: typeof page) => void;
    const local = new Promise<typeof page>((resolve) => {
      release = resolve;
    });
    account.readReceivedReactions.mockReturnValueOnce(local);
    account.refreshReceivedReactions.mockReturnValueOnce(new Promise(() => {}));
    fireEvent.click(
      screen.getByRole("button", { name: "Reactions to my messages" }),
    );
    expect(previous.isConnected).toBe(true);
    expect(screen.queryByRole("heading", { name: "Reactions" })).toBeNull();
    if (mode === "cancel") fireEvent.click(saved);
    if (mode === "slow") await screen.findByText("Loading reactions…");
    await act(async () => release(page));
    expect(previous.isConnected).toBe(false);
    if (mode === "cancel") {
      expect(screen.queryByRole("heading", { name: "Reactions" })).toBeNull();
      expect(account.refreshReceivedReactions).not.toHaveBeenCalled();
      expect(account.markReactionActivitySeen).not.toHaveBeenCalled();
    } else {
      expect(
        screen.getByRole("button", { name: /Local reaction/ }),
      ).toBeTruthy();
      expect(account.readReceivedReactions).toHaveBeenCalledTimes(1);
      expect(account.refreshReceivedReactions).toHaveBeenCalledTimes(1);
    }
  },
);

test("a slow reaction refresh shows progress above usable rows after the collection delay", async () => {
  resizeWorkspace(1440);
  const { account } = fixture();
  const first = {
    membership: "0",
    items: [{ post: { ...root, message: "Cached reaction" }, at: 70 }],
    next: null,
  };
  let release!: (page: typeof first) => void;
  let finish!: (result: "updated") => void;
  account.readReceivedReactions.mockResolvedValue(first).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  account.refreshReceivedReactions.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Reactions to my messages" }),
  );
  await waitFor(() => expect(release).toBeDefined());
  expect(screen.queryByText("Loading reactions…")).toBeNull();
  await act(async () => release(first));
  const row = await screen.findByRole("button", { name: /Cached reaction/ });
  row.focus();
  const list = row.closest<HTMLElement>(".collection-rows");
  if (!list) throw new Error("Missing reaction list");
  Object.defineProperty(list, "clientHeight", { value: 120 });
  list.scrollTop = 40;
  vi.spyOn(row, "getBoundingClientRect").mockImplementation(() => {
    const visible = list.querySelector(
      ".panel-state--refresh:not([data-quiet])",
    );
    return new DOMRect(0, (visible ? 32 : 0) - list.scrollTop, 300, 180);
  });
  const before = row.getBoundingClientRect().top;
  expect(screen.queryByText("Updating the list…")).toBeNull();
  const notice = await screen.findByText(
    "Updating the list…",
    {},
    { timeout: 4500 },
  );
  expect(
    notice.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(document.activeElement).toBe(row);
  expect(row.getBoundingClientRect().top).toBe(before);
  await act(async () => finish("updated"));
  expect(screen.queryByText("Updating the list…")).toBeNull();
  expect(row.getBoundingClientRect().top).toBe(before);
  expect(document.activeElement).toBe(row);
});

test.each(["failure", "success", "interim"])(
  "reaction paging keeps focus after a queued refresh (%s)",
  async (mode) => {
    const failed = mode === "failure";
    resizeWorkspace(1440);
    const { account } = fixture();
    const first = {
      membership: "0",
      items: [{ post: { ...root, message: "First reaction" }, at: 70 }],
      next: { at: 70, id: root.id },
    };
    let refresh!: () => void;
    let finish!: () => void;
    account.refreshReceivedReactions.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          refresh = () =>
            failed ? reject(new Error("network")) : resolve("updated");
        }),
    );
    account.readReceivedReactions.mockResolvedValueOnce(first);
    if (mode === "interim")
      account.readReceivedReactions.mockResolvedValueOnce({
        ...first,
        next: null,
      });
    if (!failed)
      account.readReceivedReactions.mockResolvedValueOnce({
        ...first,
        items: [
          {
            post: { ...root, id: "x".repeat(26), message: "Refreshed head" },
            at: 80,
          },
          ...first.items,
        ],
      });
    account.readReceivedReactions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              membership: "0",
              items: [
                { post: { ...reply, message: "Final reaction" }, at: 20 },
              ],
              next: null,
            });
        }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Reactions to my messages" }),
    );
    const load = await screen.findByRole("button", { name: "Load more" });
    load.focus();
    fireEvent.click(load);
    if (mode === "interim")
      await act(async () => {
        for (const [notify] of account.subscribeToReactionActivity.mock.calls)
          notify();
      });
    await act(async () => refresh());
    await waitFor(() => expect(finish).toBeDefined());
    await act(async () => finish());
    const appended = await screen.findByRole("button", {
      name: /Final reaction/,
    });
    expect(document.activeElement === appended).toBe(true);
  },
);

test("reaction paging retry rebuilds a failed refreshed head before appending", async () => {
  resizeWorkspace(1440);
  const { account } = fixture();
  const cached = {
    membership: "0",
    items: [{ post: { ...root, message: "First reaction" }, at: 70 }],
    next: { at: 70, id: root.id },
  };
  const cursor = { at: 100, id: "z".repeat(26) };
  let finish!: () => void;
  account.refreshReceivedReactions.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve("updated");
      }),
  );
  const read = account.readReceivedReactions;
  read
    .mockResolvedValueOnce(cached)
    .mockRejectedValueOnce(new Error("storage"))
    .mockResolvedValueOnce({
      ...cached,
      items: [
        { post: { ...root, id: cursor.id, message: "New reaction" }, at: 100 },
      ],
      next: cursor,
    })
    .mockImplementation(async (_team, next, _limit, retained) => {
      if (retained) return { ...cached, items: [], next: null };
      if (!next) throw new Error("Missing continuation cursor");
      return {
        ...cached,
        items: [{ post: { ...reply, message: "Older reaction" }, at: 20 }],
        next: null,
      };
    });
  fireEvent.click(
    await screen.findByRole("button", { name: "Reactions to my messages" }),
  );
  const load = await screen.findByRole("button", { name: "Load more" });
  load.focus();
  fireEvent.click(load);
  await act(async () => finish());
  await waitFor(() =>
    expect(
      document.activeElement?.classList.contains("page-edge__action"),
    ).toBe(true),
  );
  const retry = document.activeElement as HTMLButtonElement;
  expect(retry.textContent).toBe("Try again");
  fireEvent.click(retry);
  await waitFor(() => expect(read).toHaveBeenLastCalledWith(winter, cursor));
  const appended = await screen.findByRole("button", {
    name: /Older reaction/,
  });
  await waitFor(() => expect(document.activeElement === appended).toBe(true));
  expect(account.refreshReceivedReactions).toHaveBeenCalledTimes(1);
});

test("the visible reactions edge reads the next local page offline", async () => {
  resizeWorkspace(1440);
  const markers = observePageMarkers();
  const { account } = fixture();
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    act(() => window.dispatchEvent(new Event("offline")));
    const read = account.readReceivedReactions;
    const cursor = { at: 70, id: root.id };
    read.mockResolvedValue({
      membership: "0",
      items: [{ post: { ...root, message: "First reaction" }, at: 70 }],
      next: cursor,
    });
    const opener = await screen.findByRole("button", {
      name: "Reactions to my messages",
    });
    await act(async () => {
      fireEvent.click(opener);
    });
    const load = screen.getByRole("button", { name: "Load more" });
    const visible = markers.get(load);
    if (!visible) throw new Error("Missing reaction page observer");
    read.mockResolvedValueOnce({
      membership: "0",
      items: [{ post: { ...reply, message: "Older reaction" }, at: 20 }],
      next: null,
    });
    await act(async () => visible());
    expect(read).toHaveBeenLastCalledWith(winter, cursor);
    expect(account.refreshReceivedReactions).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Older reaction/ })).toBeTruthy();
    expect(markers.has(load)).toBe(false);
  } finally {
    online.mockRestore();
  }
});

test("reaction paging returns focus to retry and then the first appended post", async () => {
  resizeWorkspace(1440);
  const { account } = fixture();
  const first = {
    membership: "0",
    items: [{ post: { ...root, message: "First reaction" }, at: 70 }],
    next: { at: 70, id: root.id },
  };
  account.readReceivedReactions.mockResolvedValue(first);
  fireEvent.click(
    await screen.findByRole("button", { name: "Reactions to my messages" }),
  );
  const load = await screen.findByRole("button", { name: "Load more" });
  await waitFor(() =>
    expect(
      account.readReceivedReactions.mock.calls.length,
    ).toBeGreaterThanOrEqual(2),
  );
  account.readReceivedReactions
    .mockRejectedValueOnce(new Error("storage"))
    .mockResolvedValueOnce({
      membership: "0",
      items: [{ post: { ...reply, message: "Older reaction" }, at: 20 }],
      next: null,
    });
  load.focus();
  fireEvent.click(load);
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(document.activeElement).toBe(retry);
  fireEvent.click(retry);
  const older = await screen.findByRole("button", { name: /Older reaction/ });
  expect(document.activeElement).toBe(older);
});

test("pressing a modifier while Reactions opens does not cancel keyboard activation", async () => {
  resizeWorkspace(1440);
  const keyboard = userEvent.setup();
  const { account } = fixture();
  const page = {
    membership: "0",
    items: [{ post: { ...root, message: "Accessible reaction" }, at: 70 }],
    next: null,
  };
  let finish!: () => void;
  account.readReceivedReactions.mockResolvedValue(page).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(page);
      }),
  );
  const entry = await screen.findByRole("button", {
    name: "Reactions to my messages",
  });
  entry.focus();
  await keyboard.keyboard("{Enter}{Shift}");
  await act(async () => finish());
  expect(
    screen.getByRole("button", { name: /Accessible reaction/ }),
  ).toBeTruthy();
});

test.each(["Escape", "tooltip", "switcher", "unread", "next thread"])(
  "canceling a pending Reactions open via %s leaves Threads visible",
  async (via) => {
    resizeWorkspace(1440);
    const { account } = fixture();
    let finish!: () => void;
    account.readReceivedReactions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ membership: "0", items: [], next: null });
        }),
    );
    if (via === "next thread")
      account.readFollowedThreads.mockResolvedValue({
        items: [
          inboxItem(root),
          inboxItem({ ...root, id: "z".repeat(26), message: "Another topic" }),
        ],
        nextBefore: null,
      });
    const threads = await screen.findByRole("button", { name: /^Threads/ });
    fireEvent.click(threads);
    const entry = await screen.findByRole("button", {
      name: "Reactions to my messages",
    });
    expect(threads.getAttribute("aria-current")).toBe("page");
    const followed =
      via === "unread"
        ? await screen.findByRole("tab", { name: "Followed threads" })
        : null;
    followed?.focus();
    const first =
      via === "next thread"
        ? await screen.findByRole("button", { name: /Published root/ })
        : null;
    if (first) {
      fireEvent.click(first);
      await waitFor(() =>
        expect(first.getAttribute("aria-current")).toBe("true"),
      );
      first.focus();
      account.readThreadWindow
        .mockClear()
        .mockImplementation(() => new Promise(() => {}));
    }
    if (via === "tooltip") {
      const stop = observeTextTooltips(window);
      onTestFinished(() => {
        stop();
        document.documentElement.removeAttribute("data-keyboard-navigation");
      });
      const rect = new DOMRect(100, 50, 24, 24);
      vi.spyOn(entry, "getClientRects").mockReturnValue(
        Object.assign([rect], { item: () => rect }),
      );
      document.documentElement.setAttribute("data-keyboard-navigation", "");
      entry.focus();
      await userEvent.setup().keyboard("{Enter}");
      expect(document.querySelector<HTMLElement>(".text-tooltip")?.hidden).toBe(
        false,
      );
    } else fireEvent.click(entry);
    expect(threads.getAttribute("aria-current")).toBe("page");
    if (first) {
      fireEvent.keyDown(first, { key: "ArrowDown" });
      await waitFor(() => expect(account.readThreadWindow).toHaveBeenCalled());
    } else if (followed) {
      fireEvent.keyDown(followed, { key: "ArrowRight" });
      await screen.findByRole("tab", { name: /^Unread/, selected: true });
    } else if (via === "switcher") {
      fireEvent.keyDown(document, findChannelShortcut);
      await screen.findByRole("dialog", { name: "Find a channel" });
    } else fireEvent.keyDown(entry, { key: "Escape" });
    if (via === "tooltip")
      expect(document.querySelector<HTMLElement>(".text-tooltip")?.hidden).toBe(
        true,
      );
    await act(async () => finish());
    if (via === "switcher") fireEvent.keyDown(document, findChannelShortcut);
    expect(threads.getAttribute("aria-current")).toBe("page");
    expect(account.refreshReceivedReactions).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Reactions" })).toBeNull();
  },
);

test("reactions from the Threads list use the main area even with a retained channel", async () => {
  resizeWorkspace(1440);
  fixture();
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Reactions to my messages" }),
  );
  const heading = await screen.findByRole("heading", { name: "Reactions" });
  expect(
    heading.closest(".reactions-pane")?.hasAttribute("data-standalone"),
  ).toBe(true);
});

test("the opposite arrow cancels a pending compact Reactions switch", async () => {
  resizeWorkspace(390);
  const { account } = fixture();
  account.readReactionActivity.mockResolvedValue({
    membership: "0",
    hasNew: false,
    compactTab: "mentions",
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
  const mentions = await screen.findByRole("tab", {
    name: "Mentions",
    selected: true,
  });
  mentions.focus();
  await userEvent.setup().keyboard("{ArrowRight}{ArrowLeft}");
  await act(async () => finish());
  expect(account.readReceivedReactions).toHaveBeenCalledOnce();
  expect(mentions.getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(mentions);
  expect(account.refreshReceivedReactions).not.toHaveBeenCalled();
});

test.each(["tab", "search", "interim"])(
  "reaction tabs retain selection and scrolling without stealing focus from %s when SQLite returns",
  async (target) => {
    const resize = resizeWorkspace(1440);
    const { account } = fixture();
    account.openRecentMentions.mockResolvedValue({
      readPage: vi.fn().mockResolvedValue({
        items: [],
        nextPage: null,
        firstInaccessiblePostTime: 0,
      }),
      filterKey: "mentions",
    });
    const page = {
      membership: "0",
      items: [{ post: { ...reply, message: "Current reaction" }, at: 100 }],
      next: null,
    };
    account.readReceivedReactions.mockResolvedValue(page);
    fireEvent.click(
      await screen.findByRole("button", { name: "Reactions to my messages" }),
    );
    const row = () => screen.findByRole("button", { name: /Current reaction/ });
    fireEvent.click(await row());
    fireEvent.click(
      await screen.findByRole("button", { name: "Back to reactions" }),
    );
    const restored = await row();
    expect(restored.getAttribute("aria-current")).toBe("true");
    resize(390);
    const pane = restored.closest(".collection-rows") as HTMLElement;
    pane.scrollTop = 39;
    restored.focus();
    fireEvent.click(await screen.findByRole("tab", { name: "Mentions" }));
    const mentions = await screen.findByRole("tab", {
      name: "Mentions",
      selected: true,
    });
    await waitFor(() => expect(document.activeElement === mentions).toBe(true));
    let finish!: () => void;
    if (target === "interim") {
      account.readReceivedReactions.mockResolvedValueOnce({
        ...page,
        items: [],
      });
      account.refreshReceivedReactions.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve("updated");
          }),
      );
    } else
      account.readReceivedReactions.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(page);
          }),
      );
    fireEvent.keyDown(mentions, { key: "ArrowRight" });
    if (target === "interim") {
      const pending = await screen.findByText("Loading reactions…");
      // A real viewport clamps the scroll offset when the list is empty.
      (pending.closest(".collection-rows") as HTMLElement).scrollTop = 0;
    }
    fireEvent.keyDown(
      await screen.findByRole("tab", { name: "Reactions", selected: true }),
      { key: "ArrowLeft" },
    );
    await act(async () => finish());
    account.readReceivedReactions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(page);
        }),
    );
    fireEvent.keyDown(
      await screen.findByRole("tab", { name: "Mentions", selected: true }),
      { key: "ArrowRight" },
    );
    const tab = await screen.findByRole("tab", {
      name: "Reactions",
      selected: true,
    });
    await waitFor(() => expect(document.activeElement === tab).toBe(true));
    const control =
      target === "tab"
        ? tab
        : await screen.findByRole("button", { name: "Search" });
    control.focus();
    await act(async () => finish());
    const current = await row();
    expect(current.getAttribute("aria-current")).toBe("true");
    expect(current.closest(".collection-rows")?.scrollTop).toBe(39);
    expect(document.activeElement === control).toBe(true);
  },
);

test("the desktop toolbar puts reactions before mentions and saved messages", async () => {
  const resize = resizeWorkspace(741);
  fixture();
  const reactions = await screen.findByRole("button", {
    name: "Reactions to my messages",
  });
  const mentions = reactions.nextElementSibling;
  expect(mentions?.getAttribute("aria-label")).toBe("Mentions");
  expect(mentions?.nextElementSibling?.getAttribute("aria-label")).toBe(
    "Saved messages",
  );
  resize(740);
  expect(reactions.isConnected).toBe(false);
  await screen.findByRole("button", { name: "Mentions and reactions" });
});

test("closing reactions returns focus to the compact entry while the initial tab is pending", async () => {
  const resize = resizeWorkspace(741);
  const { account } = fixture();
  let finish!: () => void;
  account.readReactionActivity.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({
            membership: "0",
            hasNew: false,
            compactTab: "reactions",
            seenThrough: 50,
          });
      }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Reactions to my messages" }),
  );
  resize(740);
  const tab = await screen.findByRole("tab", {
    name: "Reactions",
    selected: true,
  });
  tab.focus();
  fireEvent.keyDown(tab, { key: "Escape" });
  const compact = await screen.findByRole("button", {
    name: "Mentions and reactions",
  });
  expect(document.activeElement === compact).toBe(true);
  fireEvent.click(compact);
  expect(screen.queryByRole("tab")).toBeNull();
  await act(async () => finish());
  expect(document.activeElement === compact).toBe(true);
  fireEvent.click(compact);
  expect(
    await screen.findByRole("tab", { name: "Reactions", selected: true }),
  ).toBeTruthy();
});

test("closing reactions after both breakpoints restores the remounted desktop trigger", async () => {
  const resize = resizeWorkspace(741);
  fixture();
  const opener = () =>
    screen.findByRole("button", { name: "Reactions to my messages" });
  fireEvent.click(await opener());
  resize(740);
  await screen.findByRole("tab", { name: "Reactions", selected: true });
  resize(741);
  fireEvent.keyDown(await screen.findByRole("heading", { name: "Reactions" }), {
    key: "Escape",
  });
  const button = await opener();
  await waitFor(() => expect(document.activeElement === button).toBe(true));
});

test.each(["ready", "refreshing", "search"])(
  "removing the only reaction row respects the active control (%s)",
  async (mode) => {
    resizeWorkspace(1440);
    const { account } = fixture();
    let finish!: () => void;
    if (mode !== "ready")
      account.refreshReceivedReactions.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve("updated");
          }),
      );
    account.readReceivedReactions.mockResolvedValue({
      membership: "0",
      items: [{ post: { ...root, message: "Last reaction" }, at: 70 }],
      next: null,
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Reactions to my messages" }),
    );
    (await screen.findByRole("button", { name: /Last reaction/ })).focus();
    account.readReceivedReactions.mockResolvedValue({
      membership: "0",
      items: [],
      next: null,
    });
    await act(async () => {
      for (const [notify] of account.subscribeToReactionActivity.mock.calls)
        notify();
    });
    const control =
      mode === "search"
        ? await screen.findByRole("button", { name: "Search" })
        : undefined;
    control?.focus();
    if (mode !== "ready") await act(async () => finish());
    const empty = await screen.findByRole("heading", {
      name: "No reactions yet",
    });
    expect(document.activeElement === (control ?? empty)).toBe(true);
  },
);

test("received reactions keep the focused post through a resize and restore focus to the visible trigger", async () => {
  const resize = resizeWorkspace(741);
  const { account } = fixture();
  account.readReceivedReactions.mockResolvedValue({
    membership: "0",
    items: [{ post: { ...root, message: "One reaction" }, at: 70 }],
    next: null,
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Reactions to my messages" }),
  );
  const row = await screen.findByRole("button", { name: /One reaction/ });
  row.focus();
  resize(740);
  expect(
    await screen.findByRole("tab", { name: "Reactions", selected: true }),
  ).toBeTruthy();
  expect(document.activeElement).toBe(row);
  resize(741);
  expect(screen.queryByRole("tab", { name: "Reactions" })).toBeNull();
  expect(document.activeElement).toBe(row);
  resize(740);
  (
    await screen.findByRole("tab", { name: "Reactions", selected: true })
  ).focus();
  resize(741);
  expect(document.activeElement).toBe(
    await screen.findByRole("heading", { name: "Reactions" }),
  );
  resize(740);
  expect(account.markReactionActivitySeen).not.toHaveBeenCalled();
  expect(account.setCompactActivityTab).not.toHaveBeenCalled();
  fireEvent.keyDown(row, { key: "Escape" });
  const compact = await screen.findByRole("button", {
    name: "Mentions and reactions",
  });
  await waitFor(() => expect(document.activeElement).toBe(compact));
});

test.each(
  isAndroid ? ["channel drawer", "full-screen search"] : ["full-screen search"],
)(
  "the %s only acknowledges reactions visible before it opened",
  async (cover) => {
    vi.stubGlobal("innerWidth", 390);
    resizeWorkspace(390);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { account } = fixture();
    account.readReactionActivity.mockResolvedValue({
      membership: "0",
      seenThrough: 1,
      compactTab: "reactions",
      hasNew: false,
    });
    const show = (at: number) =>
      account.readReceivedReactions.mockResolvedValue({
        membership: "0",
        items: [{ post: { ...root, message: "Covered reaction " + at }, at }],
        next: null,
      });
    show(70);
    fireEvent.click(
      await screen.findByRole("button", { name: "Mentions and reactions" }),
    );
    await screen.findByRole("button", { name: /Covered reaction 70/ });
    const drawer = cover === "channel drawer";
    fireEvent.click(
      await screen.findByRole("button", {
        name: drawer ? "Open channels" : "Search",
      }),
    );
    if (!drawer)
      await waitFor(() =>
        expect(
          document.querySelector("dialog[open][data-covers-viewport]"),
        ).toBeTruthy(),
      );
    show(80);
    await act(async () => {
      for (const [notify] of account.subscribeToReactionActivity.mock.calls)
        notify();
    });
    expect(account.markReactionActivitySeen).not.toHaveBeenCalled();
    if (drawer)
      fireEvent.click(await screen.findByRole("button", { name: "Home" }));
    else {
      const dialog = within(screen.getByRole("dialog"));
      fireEvent.change(dialog.getByRole("combobox"), {
        target: { value: "window" },
      });
      fireEvent.click(dialog.getByRole("button", { name: "Search" }));
    }
    await waitFor(() =>
      expect(account.markReactionActivitySeen).toHaveBeenCalledExactlyOnceWith(
        winter,
        70,
        "0",
      ),
    );
  },
);

test("received reactions remember the compact tab across visits and a fresh workspace", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(390);
  const { account, view } = fixture();
  account.openRecentMentions.mockResolvedValue({
    readPage: vi.fn().mockResolvedValue({
      items: [],
      nextPage: null,
      firstInaccessiblePostTime: 0,
    }),
    filterKey: "mentions",
  });
  const open = async () =>
    fireEvent.click(
      await screen.findByRole("button", { name: /^Mentions and reactions/ }),
    );
  await open();
  const checkPanel = async (name: string) => {
    const tab = await screen.findByRole("tab", { name, selected: true });
    const panel = screen.getByRole("tabpanel", { name });
    expect(tab.id).toBeTruthy();
    expect(panel.getAttribute("aria-labelledby")).toBe(tab.id);
    expect(panel.id).toBeTruthy();
    for (const button of screen.getAllByRole("tab"))
      expect(button.getAttribute("aria-controls")).toBe(panel.id);
  };
  await checkPanel("Mentions");
  expect(screen.queryByRole("button", { name: /^Reactions to my/ })).toBeNull();
  fireEvent.keyDown(
    await screen.findByRole("tab", { name: "Mentions", selected: true }),
    { key: "End" },
  );
  const selected = () =>
    screen.findByRole("tab", { name: /^Reactions/, selected: true });
  await checkPanel("Reactions");
  fireEvent.keyDown(await selected(), { key: "Escape" });
  expect(account.setCompactActivityTab).toHaveBeenCalledWith(
    winter,
    "reactions",
    "0",
  );
  await open();
  await selected();
  view.unmount();
  const fresh = fixture().account;
  fresh.readReactionActivity.mockResolvedValue({
    membership: "0",
    seenThrough: 50,
    compactTab: "reactions",
    hasNew: false,
  });
  await open();
  await selected();
  expect(fresh.openRecentMentions).not.toHaveBeenCalled();
});

test("reopening Mentions at the head checks page zero after filtered pages", async () => {
  resizeWorkspace(1440);
  const { account } = fixture();
  const readPage = vi
    .fn()
    .mockResolvedValueOnce({
      items: [{ ...reply, message: "Match on page four" }],
      page: 4,
      nextPage: 5,
      firstInaccessiblePostTime: 0,
    })
    .mockResolvedValue({
      items: [{ ...root, message: "New mention" }],
      page: 0,
      nextPage: null,
      firstInaccessiblePostTime: 0,
    });
  account.openRecentMentions.mockResolvedValue({
    readPage,
    filterKey: "mentions",
  });
  const entry = await screen.findByRole("button", { name: "Mentions" });
  fireEvent.click(entry);
  const row = await screen.findByRole("button", { name: /Match on page four/ });
  vi.spyOn(row, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 300, 70),
  );
  fireEvent.click(entry);
  fireEvent.click(entry);
  await screen.findByRole("button", { name: /New mention/ });
  expect(readPage.mock.calls.map(([page]) => page)).toEqual([0, 0]);
  expect(
    screen.queryByRole("button", { name: "Load newer mentions" }),
  ).toBeNull();
});

test("opens a mentioned reply and returns to its row, scroll position and toolbar opener", async () => {
  const { account } = fixture();
  const readPage = vi.fn().mockResolvedValue({
    items: [{ ...reply, message: "A mention for @reader" }],
    nextPage: null,
    firstInaccessiblePostTime: 0,
  });
  account.openRecentMentions.mockResolvedValue({
    readPage,
    filterKey: "mentions",
  });
  const trigger = await screen.findByRole("button", {
    name: "Mentions and reactions",
  });
  await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
  fireEvent.click(trigger);
  const row = await screen.findByRole("button", {
    name: /A mention for @reader/,
  });
  const list = row.closest(".collection-rows") as HTMLElement;
  list.scrollTop = 19;
  fireEvent.click(row);
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  expect(await within(thread).findByText(reply.message)).toBeTruthy();
  expect(account.readPostAnchor).toHaveBeenCalledWith(
    reply.id,
    expect.any(AbortSignal),
    reply.channelId,
  );
  fireEvent.click(screen.getByRole("button", { name: "Back to mentions" }));
  const restored = await screen.findByRole("button", {
    name: /A mention for @reader/,
  });
  await waitFor(() => expect(document.activeElement).toBe(restored));
  expect(restored.getAttribute("aria-current")).toBe("true");
  expect(restored.closest(".collection-rows")?.scrollTop).toBe(19);
  expect(readPage).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

test("a temporary mention read failure is distinct from empty and retries the same query", async () => {
  const { account } = fixture();
  const readPage = vi
    .fn()
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValue({
      items: [],
      page: 0,
      nextPage: null,
      firstInaccessiblePostTime: 0,
    });
  account.openRecentMentions.mockResolvedValue({
    readPage,
    filterKey: "mentions",
  });
  const trigger = await screen.findByRole("button", {
    name: "Mentions and reactions",
  });
  await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
  fireEvent.click(trigger);
  const pane = within(
    await screen.findByRole("complementary", {
      name: "Mentions and reactions",
    }),
  );
  await pane.findByRole("alert");
  expect(pane.queryByText("No mentions yet")).toBeNull();
  const retry = pane.getByRole("button", { name: "Try again" });
  retry.focus();
  fireEvent.click(retry);
  await pane.findByText("No mentions yet");
  expect(document.activeElement).toBe(
    pane.getByRole("heading", { name: "Mentions and reactions" }),
  );
  expect(account.openRecentMentions).toHaveBeenCalledTimes(1);
  expect(readPage.mock.calls.map((call) => call[0])).toEqual([0, 0]);
});

test("keyboard pagination returns to retry after a refusal and focuses the first new mention", async () => {
  const { account } = fixture();
  const first = { ...root, message: "First mention" };
  const second = { ...reply, message: "Earlier mention" };
  const readPage = vi
    .fn()
    .mockResolvedValueOnce({
      items: [first],
      page: 0,
      nextPage: 1,
      firstInaccessiblePostTime: 0,
    })
    .mockRejectedValueOnce(new TypeError("connection lost"))
    .mockResolvedValueOnce({
      items: [first, second],
      page: 1,
      nextPage: null,
      firstInaccessiblePostTime: 0,
    });
  account.openRecentMentions.mockResolvedValue({
    readPage,
    filterKey: "mentions",
  });
  const trigger = await screen.findByRole("button", {
    name: "Mentions and reactions",
  });
  await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
  fireEvent.click(trigger);
  const pane = within(
    await screen.findByRole("complementary", {
      name: "Mentions and reactions",
    }),
  );
  const next = await pane.findByRole("button", {
    name: "Load earlier mentions",
  });
  next.focus();
  fireEvent.click(next);
  const retry = await pane.findByRole("button", { name: "Try again" });
  expect(document.activeElement).toBe(retry);
  fireEvent.click(retry);
  const item = await pane.findByRole("button", { name: /Earlier mention/ });
  expect(document.activeElement).toBe(item);
  expect(readPage.mock.calls.map(([index]) => index)).toEqual([0, 1, 1]);
});

test("mentions paint immediately, resolve a repeated outside channel once and forget a previous view's late name", async () => {
  const { account } = fixture();
  const outside = "v".repeat(26);
  const identity = {
    id: outside,
    kind: "P" as const,
    teamId: summer,
    name: "release",
    displayName: "Release team",
    deleteAt: 0,
  };
  let finish!: (value: typeof identity) => void;
  account.readChannelIdentity.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  account.openRecentMentions.mockResolvedValue({
    filterKey: "mentions",
    readPage: vi.fn().mockResolvedValue({
      items: [
        { ...root, channelId: outside },
        { ...reply, channelId: outside },
      ],
      page: 0,
      nextPage: null,
      firstInaccessiblePostTime: 0,
    }),
  });
  const open = await screen.findByRole("button", {
    name: "Mentions and reactions",
  });
  await waitFor(() => expect(open.hasAttribute("disabled")).toBe(false));
  fireEvent.click(open);
  await screen.findByText(root.message);
  await screen.findByText(reply.message);
  expect(account.readChannelIdentity).toHaveBeenCalledTimes(1);
  const old = account.readChannelIdentity.mock.calls[0][1];
  fireEvent.keyDown(window, { key: "Escape" });
  expect(old?.aborted).toBe(true);
  account.readChannelIdentity.mockResolvedValueOnce({
    ...identity,
    displayName: "New team",
  });
  fireEvent.click(open);
  const pane = within(
    await screen.findByRole("complementary", {
      name: "Mentions and reactions",
    }),
  );
  await waitFor(() => expect(pane.getAllByText(/# New team/)).toHaveLength(2));
  await act(async () => finish(identity));
  expect(pane.queryByText(/Release team/)).toBeNull();
  expect(account.readChannelIdentity).toHaveBeenCalledTimes(2);
});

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

test("members open from details, restore the opening row and cancel a pending read when changing channels", async () => {
  const { account } = fixture();
  const info = await screen.findByRole("button", { name: "Channel info" });
  fireEvent.click(info);
  const members = await screen.findByRole("button", { name: /^Members/ });
  expect(account.readChannelMemberDirectory).not.toHaveBeenCalled();
  fireEvent.click(members);
  const panel = within(
    await screen.findByRole("complementary", { name: "Members" }),
  );
  await panel.findByText("No members");
  expect(account.readChannelMemberDirectory).toHaveBeenCalledWith(
    home,
    { kind: "page", page: 0 },
    expect.any(AbortSignal),
  );
  fireEvent.keyDown(window, { key: "Escape" });
  const returned = await screen.findByRole("button", { name: /^Members/ });
  expect(document.activeElement).toBe(returned);
  account.readChannelMemberDirectory.mockImplementationOnce(
    () => new Promise(() => {}),
  );
  fireEvent.click(returned);
  expect(screen.getByText("No members")).toBeTruthy();
  await waitFor(() =>
    expect(account.readChannelMemberDirectory).toHaveBeenCalledTimes(2),
  );
  const signal = account.readChannelMemberDirectory.mock.calls.at(-1)?.[2];
  expect(signal?.aborted).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await screen.findByRole("heading", { level: 1, name: "Design" });
  expect(signal?.aborted).toBe(true);
  expect(screen.queryByRole("complementary", { name: "Members" })).toBeNull();
});

test("Escape restores the same member row after its profile access is revoked", async () => {
  const { account } = fixture();
  const profile = channelProfile({
    id: user,
    username: "ada",
    firstName: "Ada",
    updateAt: 100,
  });
  const refreshVisiblePerson = vi.fn(async () => profile);
  Object.assign(account, { refreshVisiblePerson });
  account.readChannelWindow.mockImplementation(async ({ channelId }) => ({
    posts: channelId === design ? [root] : [],
    newer: { kind: "end" },
    older: { kind: "end" },
    firstInaccessiblePostTime: 0,
  }));
  account.readSavedProfiles.mockResolvedValue({
    profiles: { [user]: profile },
    usernames: { ada: user },
  });
  account.readChannelMemberDirectory.mockResolvedValueOnce({
    members: [{ profile, roles: "", schemeAdmin: false, schemeGuest: false }],
    nextPage: null,
  });
  fireEvent.click(await screen.findByRole("button", { name: "Design" }));
  await screen.findByText(root.message);
  fireEvent.click(screen.getByRole("button", { name: "Channel info" }));
  fireEvent.click(await screen.findByRole("button", { name: /^Members/ }));
  const roster = within(
    await screen.findByRole("complementary", { name: "Members" }),
  );
  const trigger = await roster.findByRole("button", { name: /ada.*@ada/u });
  const row = trigger.closest("li");
  if (!row) throw Error("Missing member row");
  fireEvent.click(trigger);
  const dialog = () => within(screen.getByRole("dialog", { name: "Profile" }));
  await dialog().findByRole("heading", { name: "ada" });
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  await dialog().findByRole("heading", { name: "ada" });
  const denied = accountProfilesFor(account.lifetime).begin([profile.id]);
  act(() => denied.publish([profile.id], () => undefined, "exact"));
  denied.stop();
  await dialog().findByRole("heading", { name: "Profile unavailable" });
  expect(trigger.isConnected).toBe(false);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
  expect(document.activeElement).toBe(row);
  expect(roster.getByText("@ada").closest("li")).toBe(row);
  expect(refreshVisiblePerson).toHaveBeenCalledTimes(2);
});

test.each(["before render", "after render"] as const)(
  "an exact refusal from another profile source prevents reopening a retained member %s",
  async (click) => {
    const { account } = fixture();
    const profile = channelProfile({
      id: "n".repeat(26),
      username: "ada",
      firstName: "Ada",
      updateAt: 100,
    });
    const refreshVisiblePerson = vi.fn(async () => profile);
    Object.assign(account, { refreshVisiblePerson });
    account.readChannelMemberDirectory.mockResolvedValueOnce({
      members: [{ profile, roles: "", schemeAdmin: false, schemeGuest: false }],
      nextPage: null,
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Channel info" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Members/ }));
    const roster = within(
      await screen.findByRole("complementary", { name: "Members" }),
    );
    const trigger = await roster.findByRole("button", { name: /ada.*@ada/u });
    const row = trigger.closest("li");
    const authors = accountProfilesFor(account.lifetime);
    const denial = authors.begin([profile.id]);
    act(() => {
      denial.publish([profile.id], () => undefined, "exact");
      if (click === "before render") fireEvent.click(trigger);
    });
    denial.stop();
    expect(roster.queryByRole("button", { name: /ada.*@ada/u })).toBeNull();
    expect(roster.getByText("@ada").closest("li")).toBe(row);
    expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
    expect(refreshVisiblePerson).not.toHaveBeenCalled();
    if (click === "after render") {
      const ids = Array.from(
        { length: 385 },
        (_, index) => `m${index.toString(36).padStart(25, "0")}`,
      );
      const unrelated = authors.begin(ids);
      act(() => unrelated.publish(ids, (id) => ({ ...profile, id }), "saved"));
      unrelated.stop();
      expect(roster.queryByRole("button", { name: /ada.*@ada/u })).toBeNull();
    }
    const fresh = authors.begin([profile.id]);
    act(() =>
      fresh.publish(
        [profile.id],
        () => ({ ...profile, updateAt: 200 }),
        "exact",
      ),
    );
    fresh.stop();
    const restored = await roster.findByRole("button", { name: /ada.*@ada/u });
    expect(restored.closest("li")).toBe(row);
    expect(account.readChannelMemberDirectory).toHaveBeenCalledOnce();
    expect(refreshVisiblePerson).not.toHaveBeenCalled();
    fireEvent.click(restored);
    await within(
      await screen.findByRole("dialog", { name: "Profile" }),
    ).findByRole("heading", { name: "ada" });
    expect(refreshVisiblePerson).toHaveBeenCalledExactlyOnceWith(
      profile.id,
      expect.any(AbortSignal),
    );
  },
);

test("members in the channel menu are loaded only by selecting the item and Back returns to the title", async () => {
  const { account } = fixture();
  const menu = await screen.findByRole("button", {
    name: "Channel menu, Home",
  });
  fireEvent.click(menu);
  const action = screen.getByRole("menuitem", { name: "Members" });
  expect(account.readChannelMemberDirectory).not.toHaveBeenCalled();
  fireEvent.click(action);
  const panel = await screen.findByRole("complementary", { name: "Members" });
  await within(panel).findByText("No members");
  expect(account.readChannelMemberDirectory).toHaveBeenCalledWith(
    home,
    { kind: "page", page: 0 },
    expect.any(AbortSignal),
  );
  expect(account.readChannelMemberCount).not.toHaveBeenCalled();
  fireEvent.click(
    within(panel).getByRole("button", { name: "Back to conversation" }),
  );
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(document.activeElement).toBe(menu);
});

test("files from the title menu are scoped to the selected channel and Back skips details", async () => {
  const { account } = fixture();
  fireEvent.click(await screen.findByRole("button", { name: "Design" }));
  const menu = await screen.findByRole("button", {
    name: "Channel menu, Design",
  });
  fireEvent.click(menu);
  const action = screen.getByRole("menuitem", { name: "Channel files" });
  expect(account.readFileSearchPage).not.toHaveBeenCalled();
  fireEvent.click(action);
  const panel = await screen.findByRole("complementary", {
    name: "Channel files",
  });
  await within(panel).findByRole("button", {
    name: "Open attachment first.pdf",
  });
  expect(account.readFileSearchPage).toHaveBeenCalledWith(
    expect.objectContaining({ terms: `channel:${design}`, page: 0 }),
    expect.any(AbortSignal),
  );
  expect(account.readChannelMemberCount).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(document.activeElement).toBe(menu);
});

test("the source action in channel files cancels a preview before starting the message lookup", async () => {
  const { account } = fixture();
  fireEvent.click(await screen.findByRole("button", { name: "Design" }));
  await screen.findByRole("heading", { level: 1, name: "Design" });
  fireEvent.click(screen.getByRole("button", { name: "Channel info" }));
  fireEvent.click(await screen.findByRole("button", { name: "Channel files" }));
  const open = await screen.findByRole("button", {
    name: "Open attachment first.pdf",
  });
  const row = open.closest("li");
  if (!row) throw Error("Missing file row");
  const readFile = account.readChannelFile.getMockImplementation();
  if (!readFile) throw Error("Missing file read");
  let release!: () => void;
  account.readChannelFile.mockImplementationOnce(async (...args) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return readFile(...args);
  });
  account.readPostAnchor.mockImplementationOnce(() => new Promise(() => {}));
  fireEvent.click(open);
  const signal = account.readChannelFile.mock.lastCall?.[2];
  expect(signal?.aborted).toBe(false);
  fireEvent.click(within(row).getByRole("button", { name: "Go to message" }));
  await waitFor(() => expect(account.readPostAnchor).toHaveBeenCalled());
  expect(signal?.aborted).toBe(true);
  await act(async () => release());
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("opening a different channel file cancels a pending source jump", async () => {
  const { account } = fixture();
  fireEvent.click(await screen.findByRole("button", { name: "Design" }));
  await screen.findByRole("heading", { level: 1, name: "Design" });
  fireEvent.click(screen.getByRole("button", { name: "Channel info" }));
  fireEvent.click(await screen.findByRole("button", { name: "Channel files" }));
  const open = await screen.findByRole("button", {
    name: "Open attachment first.pdf",
  });
  const row = open.closest("li");
  if (!row) throw Error("Missing file row");
  const readAnchor = account.readPostAnchor.getMockImplementation();
  if (!readAnchor) throw Error("Missing destination fixture");
  let release!: () => void;
  account.readPostAnchor.mockImplementationOnce(async (...args) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return readAnchor(...args);
  });
  fireEvent.click(within(row).getByRole("button", { name: "Go to message" }));
  await waitFor(() => expect(account.readPostAnchor).toHaveBeenCalled());
  const signal = account.readPostAnchor.mock.lastCall?.[1];
  expect(signal?.aborted).toBe(false);
  account.readChannelFile.mockImplementationOnce(() => new Promise(() => {}));
  fireEvent.click(
    screen.getByRole("button", { name: "Open attachment bookmark.pdf" }),
  );
  expect(signal?.aborted).toBe(true);
  await act(async () => release());
  expect(
    screen.getByRole("complementary", { name: "Channel files" }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Back to channel files" }),
  ).toBeNull();
});

test("opens scoped files from channel info and returns from the message to the same file and list", async () => {
  const { account } = fixture();
  provideCachedPdf(account);
  fireEvent.click(await screen.findByRole("button", { name: "Design" }));
  await screen.findByRole("heading", { level: 1, name: "Design" });
  const info = screen.getByRole("button", { name: "Channel info" });
  fireEvent.click(info);
  const files = await screen.findByRole("button", { name: "Channel files" });
  expect(account.readFileSearchPage).not.toHaveBeenCalled();
  fireEvent.click(files);
  const panel = await screen.findByRole("complementary", {
    name: "Channel files",
  });
  const standalone = await within(panel).findByRole("button", {
    name: "Open attachment bookmark.pdf",
  });
  fireEvent.click(standalone);
  const bookmarkDetails = await screen.findByRole("dialog", {
    name: "bookmark.pdf",
  });
  expect(
    within(bookmarkDetails).getByRole("heading", { name: "bookmark.pdf" }),
  ).toBeTruthy();
  expect(
    within(bookmarkDetails).queryByRole("button", { name: "Go to message" }),
  ).toBeNull();
  const motion = isAndroid ? compactScreenMotion() : null;
  fireEvent.click(
    within(bookmarkDetails).getByRole("button", { name: "Close" }),
  );
  if (motion)
    await waitFor(() => expect(motion.mock.calls).toEqual([[panel, "back"]]));
  fireEvent.click(
    within(panel).getByRole("button", { name: "Show more files" }),
  );
  const second = await within(panel).findByRole("button", {
    name: "Open attachment second.pdf",
  });
  const body = panel.querySelector<HTMLElement>("[data-channel-files]");
  if (!body) throw new Error("Missing channel file list");
  body.scrollTop = 35;
  fireEvent.click(second);
  const details = await screen.findByRole("dialog", { name: "second.pdf" });
  motion?.mockClear();
  fireEvent.click(
    within(details).getByRole("button", { name: "Go to message" }),
  );
  const back = await screen.findByRole("button", {
    name: "Back to channel files",
  });
  const returnBar = back.closest<HTMLElement>(".collection-result-steps");
  if (!returnBar) throw Error("Missing shared outcomes bar for Files");
  expect(within(returnBar).getAllByRole("button")).toEqual([back]);
  expect(
    screen.queryByRole("complementary", { name: "Channel files" }),
  ).toBeNull();
  await screen.findByText(root.message);
  if (motion) {
    const conversation = back.closest(".channels-conversation");
    expect(conversation).toBeTruthy();
    expect(motion.mock.calls).toEqual([[conversation, "forward"]]);
    motion.mockClear();
  }
  fireEvent.click(back);
  expect(
    await screen.findByRole("complementary", { name: "Channel files" }),
  ).toBe(panel);
  await waitFor(() => expect(document.activeElement).toBe(second));
  if (motion) expect(motion.mock.calls).toEqual([[panel, "back"]]);
  expect(body.scrollTop).toBe(35);
  expect(account.readFileSearchPage).toHaveBeenCalledTimes(2);
  expect(
    account.readChannelFile.mock.calls.map(([channel, id]) => [channel, id]),
  ).toEqual([
    [design, bookmark],
    [design, secondFile],
  ]);
  fireEvent.keyDown(window, { key: "Escape" });
  const restored = await screen.findByRole("button", { name: "Channel files" });
  expect(document.activeElement).toBe(restored);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(info);
});

test.each([true, false])(
  "channel file pagination restores focus when PDF preview is unavailable (linked %s)",
  async (linked) => {
    const { account } = fixture();
    account.canReadImagePreviews = false;
    account.canReadPdf = false;
    fireEvent.click(await screen.findByRole("button", { name: "Design" }));
    await screen.findByRole("heading", { level: 1, name: "Design" });
    fireEvent.click(screen.getByRole("button", { name: "Channel info" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Channel files" }),
    );
    const panel = within(
      await screen.findByRole("complementary", { name: "Channel files" }),
    );
    const more = await panel.findByRole("button", { name: "Show more files" });
    account.readFileSearchPage.mockResolvedValueOnce({
      items: [
        {
          id: secondFile,
          channelId: design,
          postId: linked ? root.id : null,
          name: "second.pdf",
        },
      ],
      isEnd: true,
      firstInaccessibleFileTime: 0,
    });
    more.focus();
    fireEvent.click(more);
    const preview = await panel.findByRole<HTMLButtonElement>("button", {
      name: "Open attachment second.pdf",
    });
    expect(preview.disabled).toBe(true);
    const row = preview.closest("li");
    if (!row) throw Error("Missing file row");
    const expected = linked
      ? within(row).getByRole("button", { name: "Go to message" })
      : panel.getByRole("heading", { name: "Channel files" });
    await waitFor(() => expect(document.activeElement).toBe(expected));
  },
);

test("channel files discard loaded rows after removal and retry the same page on a connection error", async () => {
  const { account } = fixture();
  fireEvent.click(await screen.findByRole("button", { name: "Design" }));
  await screen.findByRole("heading", { level: 1, name: "Design" });
  fireEvent.click(screen.getByRole("button", { name: "Channel info" }));
  fireEvent.click(await screen.findByRole("button", { name: "Channel files" }));
  const panel = within(
    await screen.findByRole("complementary", { name: "Channel files" }),
  );
  const card = await panel.findByRole("button", {
    name: "Open attachment first.pdf",
  });
  account.readFileSearchPage.mockRejectedValueOnce(new Error("disconnected"));
  fireEvent.click(panel.getByRole("button", { name: "Show more files" }));
  await panel.findByText(
    "Couldn’t load the rest: the server didn’t return the list",
  );
  expect(card.isConnected).toBe(true);
  account.readFileSearchPage.mockResolvedValueOnce({
    items: [],
    isEnd: true,
    firstInaccessibleFileTime: 0,
  });
  account.readChannelIdentity.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  fireEvent.click(panel.getByRole("button", { name: "Try again" }));
  await panel.findByText("No access to channel files");
  expect(card.isConnected).toBe(false);
  expect(account.readFileSearchPage.mock.calls.map(([q]) => q.page)).toEqual([
    0, 1, 1,
  ]);
});

test("the server's file-search policy controls the channel info action", async () => {
  const { account } = fixture({ fileSearch: false });
  const menu = await screen.findByRole("button", {
    name: "Channel menu, Home",
  });
  fireEvent.click(menu);
  expect(screen.queryByRole("menuitem", { name: "Channel files" })).toBeNull();
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.click(await screen.findByRole("button", { name: "Channel info" }));
  const about = await screen.findByRole("complementary", {
    name: "About this channel",
  });
  expect(
    within(about).queryByRole("button", { name: "Channel files" }),
  ).toBeNull();
  expect(account.readFileSearchPage).not.toHaveBeenCalled();
});

test("leaving a channel aborts the pending file read before a late row can appear", async () => {
  const { account } = fixture();
  let finish!: (
    value: Awaited<ReturnType<typeof account.readFileSearchPage>>,
  ) => void;
  account.readFileSearchPage.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Channel info" }));
  fireEvent.click(await screen.findByRole("button", { name: "Channel files" }));
  await waitFor(() =>
    expect(account.readFileSearchPage).toHaveBeenCalledOnce(),
  );
  const signal = account.readFileSearchPage.mock.calls[0][1];
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await screen.findByRole("heading", { level: 1, name: "Design" });
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    finish({
      items: [
        { id: firstFile, channelId: home, postId: null, name: "old-file.txt" },
      ],
      isEnd: true,
      firstInaccessibleFileTime: 0,
    }),
  );
  expect(screen.queryByText("old-file.txt")).toBeNull();
});

function resizeWorkspace(initialWidth: number, target = ".workspace-window") {
  let width = initialWidth;
  const observers = new Set<() => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: () => void) {}
      observe(node: HTMLElement) {
        if (!node.matches(target)) return;
        Object.defineProperty(node, "clientWidth", {
          configurable: true,
          get: () => width,
        });
        observers.add(this.callback);
        this.callback();
      }
      unobserve() {}
      disconnect() {
        observers.delete(this.callback);
      }
    },
  );
  return (nextWidth: number) => {
    width = nextWidth;
    act(() => {
      for (const resize of [...observers]) resize();
    });
  };
}

test.each([
  [947, 976],
  [976, 975],
])(
  "search controls follow keyboard focus from %i to %i and restore the selected reply",
  async (start, end) => {
    const user = userEvent.setup();
    const resize = resizeWorkspace(start, ".workspace-window, .channels-frame");
    fixture({ collapsed: true });
    const results = await search();
    const action = { name: "Search reply snippet" };
    fireEvent.click(await results.findByRole("button", action));
    const thread = await screen.findByRole("complementary", { name: "Thread" });
    await within(thread).findByText(reply.message);
    const back = { name: end < 976 ? "Back to results" : /^Back to results/ };
    const pane = (width: number) =>
      within(width < 976 ? thread : screen.getByRole("main"));
    const previous = { name: "Previous result" };
    const control = pane(start).getByRole("button", previous);
    // jsdom has no layout boxes. Both the original and the replacement are visible.
    const boxes = vi
      .spyOn(HTMLButtonElement.prototype, "getClientRects")
      .mockReturnValue([new DOMRect(0, 0, 32, 32)] as unknown as DOMRectList);
    onTestFinished(() => {
      boxes.mockRestore();
    });
    control.focus();
    resize(end);
    expect(document.activeElement).toBe(
      pane(end).getByRole("button", previous),
    );
    await user.keyboard("{Enter}");
    await waitFor(() => expect(thread.isConnected).toBe(false));
    const next = screen.getByRole("button", { name: "Next result" });
    await waitFor(() => expect(document.activeElement).toBe(next));
    await user.keyboard("{Enter}");
    const reopened = await screen.findByRole("complementary", {
      name: "Thread",
    });
    fireEvent.click(
      await within(end < 976 ? reopened : screen.getByRole("main")).findByRole(
        "button",
        back,
      ),
    );
    const selected = await screen.findByRole("button", action);
    await waitFor(() => expect(document.activeElement).toBe(selected));
  },
);

test.skipIf(isMobile)(
  "zoom keeps focus in the default notification panel",
  async () => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const resize = resizeWorkspace(805);
    const { account } = fixture();
    Object.assign(account, {
      readOwnNotificationSettings: async () => ({
        desktopNotificationSound: "Bing",
      }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const sound = await screen.findByRole("button", { name: "Sound Bing" });
    act(() => sound.focus());
    resize(732);
    expect(sound.isConnected).toBe(true);
    expect(document.activeElement).toBe(sound);
  },
);

test.skipIf(isMobile)(
  "zoom preserves the Settings close button's focus",
  async () => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const resize = resizeWorkspace(805);
    fixture();
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    const close = within(dialog).getByRole("button", { name: "Close" });
    const panel = within(dialog).getByRole("tabpanel", {
      name: "Notifications",
    });
    close.focus();
    resize(732);
    expect(panel.isConnected).toBe(true);
    expect(document.activeElement).toBe(close);
    resize(805);
    expect(document.activeElement).toBe(close);
    // Reset returns focus to the dialog when its original Back button is gone.
    dialog.tabIndex = -1;
    dialog.focus();
    expect(document.activeElement).toBe(
      within(dialog).getByRole("tab", { name: "Notifications" }),
    );
  },
);

test.skipIf(isMobile)(
  "compact Settings starts at the list and keeps the section opened by widening",
  async () => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const resize = resizeWorkspace(732);
    fixture();
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    expect(
      within(dialog).getByRole("button", { name: "Notifications" }),
    ).toBeTruthy();
    resize(805);
    const panel = within(dialog).getByRole("tabpanel", {
      name: "Notifications",
    });
    resize(732);
    expect(panel.isConnected).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Back" }));
    expect(within(dialog).getByRole("button", { name: "Notifications" })).toBe(
      document.activeElement,
    );
  },
);

test.skipIf(!isAndroid)(
  "rotating the phone preserves the leave alert and both levels of system Back",
  async () => {
    const resize = resizeWorkspace(390);
    const { account } = fixture();
    const opener = await screen.findByRole("button", {
      name: "Channel actions",
    });
    fireEvent.click(opener);
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Leave channel",
      }),
    );
    const alert = screen.getByRole("dialog", { name: "Leave channel?" });
    expect(alert.dataset.presentation).toBe("alert");
    expect(
      within(alert).getByText(
        "You can rejoin this public channel at any time.",
      ),
    ).toBeTruthy();
    expect(within(alert).getByRole("button", { name: "Cancel" })).toBe(
      document.activeElement,
    );
    resize(844);
    expect(screen.getByRole("dialog", { name: "Leave channel?" })).toBe(alert);
    expect(
      screen.getByRole("button", { name: "Channel actions", hidden: true }),
    ).toBe(opener);
    expect(nativeBack).toBeTypeOf("function");
    await act(async () => nativeBack?.());
    expect(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Leave channel",
      }),
    ).toBe(document.activeElement);
    await act(async () => nativeBack?.());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
  },
);

test("the title menu keeps its keyboard choice across the compact breakpoint", async () => {
  const resize = resizeWorkspace(820);
  const { account } = fixture();
  const opener = await screen.findByRole("button", {
    name: "Channel menu, Home",
  });
  fireEvent.click(opener);
  const popover = screen.getByRole("menu");
  expect(screen.getByRole("heading", { name: "Home", level: 2 })).toBeTruthy();
  const items = within(popover).getAllByRole("menuitem");
  expect(
    items.every((item) => item.querySelector('svg[aria-hidden="true"]')),
  ).toBe(true);
  expect(document.activeElement).toBe(items[0]);
  fireEvent.keyDown(items[0], { key: "ArrowDown" });
  expect(document.activeElement).toBe(items[1]);

  resize(390);
  if (isMobile)
    expect(screen.getByRole("dialog", { name: "Home" })).toBeTruthy();
  else {
    expect(screen.queryByRole("dialog", { name: "Home" })).toBeNull();
    expect(screen.getByRole("menu")).toBe(popover);
  }
  expect(document.activeElement).toBe(
    screen.getByRole("menuitem", { name: "Members" }),
  );
  resize(820);
  expect(document.activeElement).toBe(
    screen.getByRole("menuitem", { name: "Members" }),
  );

  const close = screen.getByRole("button", { name: "Close channel menu" });
  act(() => close.focus());
  expect(screen.getByRole("menu")).toBeTruthy();
  fireEvent.click(close);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(opener);
  expect(account.readChannelMemberCount).not.toHaveBeenCalled();
  expect(account.readChannelMemberDirectory).not.toHaveBeenCalled();
  expect(account.readFileSearchPage).not.toHaveBeenCalled();
});

test("the wide member button shares the overview count and returns focus after resizing", async () => {
  const resize = resizeWorkspace(901);
  const { account } = fixture();
  const header = await screen.findByRole("button", { name: "Members · 7" });
  const info = screen.getByRole("button", { name: "Channel info" });
  fireEvent.click(info);
  const about = await screen.findByRole("complementary", {
    name: "About this channel",
  });
  expect(within(about).getByText("7")).toBeTruthy();
  expect(account.readChannelMemberCount).toHaveBeenCalledOnce();
  fireEvent.click(header);
  const roster = await screen.findByRole("complementary", { name: "Members" });
  expect(
    within(roster).queryByRole("button", { name: "Back to channel info" }),
  ).toBeNull();
  fireEvent.click(header);
  expect(roster.isConnected).toBe(false);
  expect(document.activeElement).toBe(header);
  fireEvent.click(header);
  await screen.findByRole("complementary", { name: "Members" });
  resize(900);
  expect(header.isConnected).toBe(false);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(info);
  expect(account.readChannelMemberCount).toHaveBeenCalledOnce();
});

test("confirmed roster changes refresh the wide member count without a WebSocket event", async () => {
  resizeWorkspace(901);
  let count = 7;
  const { account } = fixture({ readMemberCount: async () => count });
  account.readSavedTeamRoles.mockResolvedValue({
    systemRoles: "",
    definitions: [
      {
        name: "writer",
        permissions: [
          "create_post",
          "read_channel_content",
          "manage_public_channel_members",
        ],
      },
    ],
  });
  const candidate = channelProfile({
    id: "x".repeat(26),
    username: "candidate",
  });
  const rosterMember = {
    profile: candidate,
    schemeAdmin: false,
    schemeGuest: false,
    roles: "channel_user",
  };
  const write = vi.fn(async (_address, action: { kind: string }) => {
    count += action.kind === "add" ? 1 : -1;
    return { kind: "applied" };
  });
  Object.assign(account, {
    changeChannelMember: write,
    readChannelMemberCandidates: vi
      .fn()
      .mockResolvedValue({ profiles: [candidate], nextPage: null }),
  });
  account.readChannelMemberDirectory.mockImplementation(async () => ({
    members: count === 8 ? [rosterMember] : [],
    nextPage: null,
  }));
  fireEvent.click(await screen.findByRole("button", { name: "Members · 7" }));
  const roster = within(
    await screen.findByRole("complementary", { name: "Members" }),
  );
  fireEvent.click(await roster.findByRole("button", { name: "Add members" }));
  const picker = within(
    await screen.findByRole("dialog", { name: "Add members" }),
  );
  fireEvent.click(await picker.findByRole("checkbox", { name: /candidate/ }));
  fireEvent.click(picker.getByRole("button", { name: "Add" }));
  await screen.findByRole("button", { name: "Members · 8" });
  await roster.findByText("@candidate");
  fireEvent.click(roster.getByRole("button", { name: "Manage" }));
  fireEvent.click(
    roster.getByRole("button", { name: "Actions for candidate" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove from channel" }));
  const confirmation = within(
    await screen.findByRole("dialog", { name: "Remove from channel?" }),
  );
  fireEvent.click(confirmation.getByRole("button", { name: "Remove" }));
  await screen.findByRole("button", { name: "Members · 7" });
  await waitFor(() => expect(roster.queryByText("@candidate")).toBeNull());
  expect(account.readChannelMemberCount).toHaveBeenCalledTimes(3);
  expect(write.mock.calls.map(([, action]) => action.kind)).toEqual([
    "add",
    "remove",
  ]);
});

test.each(["P", "G", "D"] as const)(
  "wide member entry respects conversation kind %s",
  async (homeKind) => {
    resizeWorkspace(1180);
    const { account } = fixture({ homeKind });
    const info = await screen.findByRole("button", { name: "Channel info" });
    if (homeKind === "D") {
      expect(screen.queryByRole("button", { name: /^Members/ })).toBeNull();
      expect(account.readChannelMemberCount).not.toHaveBeenCalled();
      fireEvent.click(info);
      const about = await screen.findByRole("complementary", {
        name: "About this channel",
      });
      fireEvent.click(within(about).getByRole("button", { name: /^Members/ }));
    } else {
      fireEvent.click(
        await screen.findByRole("button", { name: "Members · 7" }),
      );
    }
    await screen.findByRole("complementary", { name: "Members" });
    expect(account.readChannelMemberDirectory.mock.calls[0][0]).toBe(home);
  },
);

test("channel bookmarks read only on opening and return to the selected overview row", async () => {
  const { account } = fixture();
  const info = await screen.findByRole("button", { name: "Channel info" });
  fireEvent.click(info);
  const open = await screen.findByRole("button", { name: "Channel bookmarks" });
  expect(account.readChannelBookmarks).not.toHaveBeenCalled();
  fireEvent.click(open);
  const panel = await screen.findByRole("complementary", {
    name: "Channel bookmarks",
  });
  await within(panel).findByText("No bookmarks yet");
  expect(account.readChannelBookmarks).toHaveBeenCalledExactlyOnceWith(
    home,
    expect.any(AbortSignal),
  );
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Channel bookmarks" }),
  );
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(info);
});

test("direct bookmarks report the confirmed license state only after selection and return to the title", async () => {
  const { account } = fixture();
  account.readChannelBookmarks.mockResolvedValue({ kind: "unlicensed" });
  const menu = await screen.findByRole("button", {
    name: "Channel menu, Home",
  });
  fireEvent.click(menu);
  const items = screen.getAllByRole("menuitem");
  const files = screen.getByRole("menuitem", { name: "Channel files" });
  const bookmarks = screen.getByRole("menuitem", { name: "Channel bookmarks" });
  expect(items.indexOf(bookmarks)).toBe(items.indexOf(files) + 1);
  expect(account.readChannelBookmarks).not.toHaveBeenCalled();
  fireEvent.click(bookmarks);
  const panel = await screen.findByRole("complementary", {
    name: "Channel bookmarks",
  });
  await within(panel).findByText("This server doesn’t offer channel bookmarks");
  expect(within(panel).queryByRole("button", { name: "Try again" })).toBeNull();
  expect(account.readChannelBookmarks).toHaveBeenCalledExactlyOnceWith(
    home,
    expect.any(AbortSignal),
  );
  fireEvent.click(
    within(panel).getByRole("button", { name: "Back to conversation" }),
  );
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(document.activeElement).toBe(menu);
});

test.each([
  ["Members", "No members", "No access to channel members"],
  ["Channel files", "No files yet", "No access to channel files"],
  ["Channel bookmarks", "No bookmarks yet", "No access to channel bookmarks"],
] as const)(
  "keeps the confirmed empty %s until a delayed denial and clears that reading",
  async (section, empty, denied) => {
    const { account } = fixture();
    let reject!: (error: ResponseError) => void;
    const failure = new Promise<never>((_, fail) => {
      reject = fail;
    });
    const next = new Promise<never>(() => {});
    if (section === "Members") {
      account.readChannelMemberDirectory
        .mockResolvedValueOnce({ members: [], nextPage: null })
        .mockReturnValueOnce(failure)
        .mockReturnValueOnce(next);
    } else if (section === "Channel files") {
      account.readChannelIdentity.mockResolvedValueOnce({
        id: home,
        kind: "O",
        teamId: winter,
        name: "home",
        displayName: "Home",
        deleteAt: 0,
      });
      account.readFileSearchPage
        .mockResolvedValueOnce({
          items: [],
          isEnd: true,
          firstInaccessibleFileTime: 0,
        })
        .mockReturnValueOnce(failure)
        .mockReturnValueOnce(next);
    } else {
      account.readChannelBookmarks
        .mockResolvedValueOnce({ kind: "available", bookmarks: [] })
        .mockReturnValueOnce(failure)
        .mockReturnValueOnce(next);
    }
    const read = () => {
      if (section === "Members") return account.readChannelMemberDirectory;
      if (section === "Channel files") return account.readFileSearchPage;
      return account.readChannelBookmarks;
    };
    const info = await screen.findByRole("button", { name: "Channel info" });
    const row = () =>
      within(
        screen.getByRole("complementary", { name: "About this channel" }),
      ).getByRole("button", {
        name: section === "Members" ? /^Members/ : section,
      });
    const open = () => {
      fireEvent.click(row());
      return within(screen.getByRole("complementary", { name: section }));
    };
    const back = () => {
      fireEvent.keyDown(window, { key: "Escape" });
      expect(document.activeElement).toBe(row());
    };
    fireEvent.click(info);
    const first = await open().findByRole("heading", { name: empty });
    back();
    expect(first.isConnected).toBe(false);
    const returned = open();
    expect(returned.getByRole("heading", { name: empty })).toBeTruthy();
    expect(document.activeElement).toBe(
      returned.getByRole("heading", { name: section }),
    );
    await waitFor(() => expect(read()).toHaveBeenCalledTimes(2));
    await act(async () => {
      reject(new ResponseError(new Response(null, { status: 403 })));
    });
    await returned.findByRole("heading", { name: denied });
    back();
    const deniedReturn = open();
    expect(deniedReturn.queryByRole("heading", { name: empty })).toBeNull();
    await waitFor(() => expect(read()).toHaveBeenCalledTimes(3));
  },
);

test("restores a confirmed member filter and forgets it when cleared before a new answer", async () => {
  const { account } = fixture();
  const ada = {
    profile: channelProfile({ id: user, username: "ada", firstName: "Ada" }),
    roles: "",
    schemeAdmin: false,
    schemeGuest: false,
  };
  const pending = new Promise<never>(() => {});
  account.readChannelMemberDirectory
    .mockResolvedValueOnce({ members: [ada], nextPage: null })
    .mockResolvedValueOnce({ members: [], nextPage: null })
    .mockReturnValue(pending);
  fireEvent.click(await screen.findByRole("button", { name: "Channel info" }));
  const open = () => {
    fireEvent.click(screen.getByRole("button", { name: /^Members/ }));
    return within(screen.getByRole("complementary", { name: "Members" }));
  };
  const panel = open();
  await panel.findByText("@ada");
  fireEvent.change(panel.getByRole("searchbox"), {
    target: { value: "missing" },
  });
  const empty = "No members match “missing”";
  await panel.findByRole("heading", { name: empty });
  fireEvent.keyDown(window, { key: "Escape" });
  const returned = open();
  const term = returned.getByRole<HTMLInputElement>("searchbox");
  expect(term.value).toBe("missing");
  expect(returned.getByRole("heading", { name: empty })).toBeTruthy();
  expect(account.readChannelMemberDirectory).toHaveBeenLastCalledWith(
    home,
    { kind: "search", term: "missing" },
    expect.any(AbortSignal),
  );
  const old = account.readChannelMemberDirectory.mock.calls.at(-1)?.[2];
  fireEvent.change(term, { target: { value: "" } });
  expect(old?.aborted).toBe(true);
  fireEvent.keyDown(window, { key: "Escape" });
  const cleared = open();
  expect(cleared.getByRole<HTMLInputElement>("searchbox").value).toBe("");
  expect(cleared.queryByRole("heading", { name: empty })).toBeNull();
  expect(account.readChannelMemberDirectory).toHaveBeenLastCalledWith(
    home,
    { kind: "page", page: 0 },
    expect.any(AbortSignal),
  );
});

test("forgets the opened section when the same channel ID is present in a different team", async () => {
  const { account } = fixture();
  const ada = {
    profile: channelProfile({ id: user, username: "ada", firstName: "Ada" }),
    roles: "",
    schemeAdmin: false,
    schemeGuest: false,
  };
  account.readChannelMemberDirectory.mockResolvedValueOnce({
    members: [ada],
    nextPage: null,
  });
  fireEvent.click(await screen.findByRole("button", { name: "Third channel" }));
  await screen.findByRole("heading", { level: 1, name: "Third channel" });
  const open = async () => {
    fireEvent.click(
      await screen.findByRole("button", { name: "Channel info" }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Members/ }));
    return within(screen.getByRole("complementary", { name: "Members" }));
  };
  await (await open()).findByText("@ada");
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "Team menu, Winter" }));
  fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
  fireEvent.click(await screen.findByRole("button", { name: "Summer" }));
  await screen.findByRole("heading", { level: 1, name: "Other" });
  account.readChannelMemberDirectory.mockReturnValueOnce(new Promise(() => {}));
  const another = await open();
  expect(another.queryByText("@ada")).toBeNull();
  expect(another.getByText("Loading members…")).toBeTruthy();
  expect(
    account.readChannelMemberDirectory.mock.calls.map(([id]) => id),
  ).toEqual([other, other]);
});

test.each(["channel", "files", "cancelled"] as const)(
  "scopes %s file denial to the authority of its request",
  async (source) => {
    const { account } = fixture({ homeKind: "P" });
    const member = {
      profile: channelProfile({ id: user, username: "ada", firstName: "Ada" }),
      roles: "",
      schemeAdmin: false,
      schemeGuest: false,
    };
    const bookmark = {
      id: "bookmark-id",
      name: "Old source",
      destination: {
        kind: "link" as const,
        href: "https://example.test/source",
      },
    };
    account.readChannelMemberDirectory.mockResolvedValueOnce({
      members: [member],
      nextPage: null,
    });
    account.readChannelBookmarks.mockResolvedValueOnce({
      kind: "available",
      bookmarks: [bookmark],
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Channel info" }),
    );
    const open = (name: string) => {
      fireEvent.click(
        screen.getByRole("button", {
          name: name === "Members" ? /^Members/ : name,
        }),
      );
      return within(screen.getByRole("complementary", { name }));
    };
    const back = () => fireEvent.keyDown(window, { key: "Escape" });
    await open("Members").findByText("@ada");
    back();
    await open("Channel bookmarks").findByRole("button", {
      name: "Old source",
    });
    back();
    const denied = new ResponseError(new Response(null, { status: 403 }));
    let rejectIdentity!: (cause: ResponseError) => void;
    if (source === "files")
      account.readFileSearchPage.mockRejectedValueOnce(denied);
    else {
      account.readFileSearchPage.mockResolvedValueOnce({
        items: [],
        isEnd: true,
        firstInaccessibleFileTime: 0,
      });
      account.readChannelIdentity.mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectIdentity = reject;
          }),
      );
    }
    const files = open("Channel files");
    if (source !== "files") {
      await waitFor(() =>
        expect(account.readChannelIdentity).toHaveBeenCalledTimes(1),
      );
      if (source === "cancelled") back();
      await act(async () => rejectIdentity(denied));
    }
    if (source !== "cancelled") {
      await files.findByRole("heading", { name: "No access to channel files" });
      back();
    }
    account.readChannelBookmarks.mockReturnValueOnce(new Promise(() => {}));
    account.readChannelMemberDirectory.mockReturnValueOnce(
      new Promise(() => {}),
    );
    const bookmarks = open("Channel bookmarks");
    expect(
      Boolean(bookmarks.queryByRole("button", { name: "Old source" })),
    ).toBe(source !== "channel");
    back();
    expect(Boolean(open("Members").queryByText("@ada"))).toBe(
      source !== "channel",
    );
  },
);

test.skipIf(!isAndroid).each(["channel", "navigation"])(
  "system Back cancels the pending compact Reactions entry from %s",
  async (source) => {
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
    if (source === "navigation") {
      fireEvent.click(
        await screen.findByRole("button", { name: "Open channels" }),
      );
      fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
      await act(async () => nativeBack?.());
      expect(nativeBack).toBeUndefined();
    }
    const entry = await screen.findByRole("button", {
      name: "Mentions and reactions",
    });
    await waitFor(() =>
      expect(entry.hasAttribute("aria-disabled")).toBe(false),
    );
    fireEvent.click(entry);
    expect(account.readReceivedReactions).toHaveBeenCalledOnce();
    await act(async () => nativeBack?.());
    if (source === "channel")
      await screen.findByRole("button", { name: "Close channels" });
    await act(async () => finish());
    if (source === "channel") await act(async () => nativeBack?.());
    expect(screen.queryByRole("tab", { name: "Reactions" })).toBeNull();
    expect(account.refreshReceivedReactions).not.toHaveBeenCalled();
  },
);

test.skipIf(!isAndroid)(
  "system Back opens the channel drawer and restores the bear, draft and reading place",
  async () => {
    resizeWorkspace(390);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const { account } = fixture();
    account.readChannelWindow.mockResolvedValue({
      posts: [{ ...root, channelId: home }],
      older: { kind: "end" },
      newer: { kind: "end" },
      firstInaccessiblePostTime: 0,
    });
    await screen.findByText(root.message);
    const draft = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Home…",
    });
    const viewport = screen.getByRole("region", { name: "Channel messages" });
    viewport.scrollTop = 137;
    const message = "Still composing in Home";
    fireEvent.change(draft, { target: { value: message } });
    const bear = screen.getByRole("button", { name: "Open channels" });

    fireEvent.keyDown(window, { key: "Escape" });
    expect(bear.getAttribute("aria-expanded")).toBe("false");
    expect(nativeBack).toBeTypeOf("function");
    await act(async () => nativeBack?.());
    expect(bear.getAttribute("aria-expanded")).toBe("true");
    const close = screen.getByRole("button", { name: "Close channels" });
    expect(document.activeElement).toBe(close);

    await act(async () => nativeBack?.());
    expect(bear.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(bear);
    expect(screen.getByRole("region", { name: "Channel messages" })).toBe(
      viewport,
    );
    expect(viewport.scrollTop).toBe(137);
    expect(screen.getByRole("textbox", { name: "Message #Home…" })).toBe(draft);
    expect(draft.value).toBe(message);
    expect(account.selectSidebarChannel).not.toHaveBeenCalled();

    fireEvent.click(bear);
    expect(bear.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Close channels" }),
    );
  },
);

test.skipIf(!isAndroid)(
  "search submission reveals the results from the drawer and cancellation keeps the drawer open",
  async () => {
    fixture();
    const bear = await screen.findByRole("button", { name: "Open channels" });
    fireEvent.click(bear);
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(bear.getAttribute("aria-expanded")).toBe("true");
    const results = await search();
    await results.findByRole("button", { name: "Search reply snippet" });
    expect(bear.getAttribute("aria-expanded")).toBe("false");
  },
);

test.skipIf(!isAndroid)(
  "system Back returns from category sorting to the menu and then to its opener",
  async () => {
    fixture({ collapsed: true });
    fireEvent.click(
      await screen.findByRole("button", { name: "Open channels" }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Team menu,/ }));
    fireEvent.click(screen.getByRole("button", { name: "Channel directory" }));
    await screen.findByRole("main", { name: "Directory" });
    async function pressBack() {
      expect(nativeBack).toBeTypeOf("function");
      await act(async () => nativeBack?.());
    }
    await pressBack();
    const opener = await screen.findByRole("button", {
      name: "Actions for Channels",
    });
    fireEvent.click(opener);
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: /^Sort by/,
      }),
    );
    await screen.findByRole("dialog", { name: "Sort by" });
    await pressBack();
    expect(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: /^Sort by/,
      }),
    ).toBe(document.activeElement);
    await pressBack();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  },
);

test.skipIf(!isAndroid)(
  "the drawer distinguishes new searches from returning to the same search results",
  async () => {
    vi.stubGlobal("innerWidth", 390);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    fixture({ collapsed: true });
    const bear = await screen.findByRole("button", { name: "Open channels" });
    const motion = compactScreenMotion();
    fireEvent.click(bear);
    fireEvent.click(screen.getByRole("button", { name: /^Team menu,/ }));
    fireEvent.click(screen.getByRole("button", { name: "Channel directory" }));
    const directory = await screen.findByRole("main", { name: "Directory" });
    expect(motion).toHaveBeenLastCalledWith(directory, "forward");
    motion.mockClear();
    expect(nativeBack).toBeTypeOf("function");
    await act(async () => nativeBack?.());
    const navigation = screen.getByRole("navigation");
    expect(motion.mock.calls).toEqual([[navigation, "back"]]);
    fireEvent.click(screen.getByRole("button", { name: /^Team menu,/ }));
    fireEvent.click(screen.getByRole("button", { name: "Channel directory" }));
    await screen.findByRole("main", { name: "Directory" });
    fireEvent.click(bear);
    const results = await search();
    const match = await results.findByRole("button", {
      name: "Search reply snippet",
    });
    const pane = match.closest("aside");
    expect(pane).toBeInstanceOf(HTMLElement);
    expect(motion).toHaveBeenLastCalledWith(pane, "forward");
    expect(screen.queryByRole("button", { name: "Open channels" })).toBeNull();
    await act(async () => nativeBack?.());
    expect(pane?.isConnected).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /^Back to results/ }));
    const returned = await screen.findByRole("complementary", {
      name: "Search results",
    });
    expect(motion).toHaveBeenLastCalledWith(returned, "back");
    await act(async () => nativeBack?.());
    await search(false, "second query");
    await waitFor(() => expect(pane?.isConnected).toBe(false));
    const replyMatch = await screen.findByRole("button", {
      name: "Search reply snippet",
    });
    expect(replyMatch.closest("aside")).not.toBe(pane);
    expect(motion).toHaveBeenLastCalledWith(
      replyMatch.closest("aside"),
      "forward",
    );
    motion.mockClear();
    fireEvent.click(replyMatch);
    const thread = await screen.findByRole("complementary", {
      name: "Thread",
    });
    expect(motion.mock.calls).toEqual([[thread, "forward"]]);
    motion.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /^Back to results/ }));
    const restored = await screen.findByRole("complementary", {
      name: "Search results",
    });
    await within(restored).findByRole("button", {
      name: "Search reply snippet",
    });
    expect(motion.mock.calls).toEqual([[restored, "back"]]);
    motion.mockClear();
    fireEvent.click(
      within(restored).getByRole("button", { name: "Search root snippet" }),
    );
    await screen.findByRole("button", { name: /^Back to results/ });
    await waitFor(() =>
      expect(motion.mock.calls).toEqual([
        [screen.getByRole("main"), "forward"],
      ]),
    );
  },
);

test.skipIf(!isAndroid)(
  "opening a mentioned post animates its destination once and Back restores the list",
  async () => {
    const { account } = fixture({ collapsed: true });
    const motion = compactScreenMotion();
    account.openRecentMentions.mockResolvedValue({
      readPage: vi.fn().mockResolvedValue({
        items: [
          { ...reply, message: "Mentioned reply" },
          { ...root, message: "Mentioned root" },
        ],
        nextPage: null,
        firstInaccessiblePostTime: 0,
      }),
      filterKey: "mentions",
    });
    const trigger = await screen.findByRole("button", {
      name: "Mentions and reactions",
    });
    await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
    fireEvent.click(trigger);
    for (const [message, role, directionTarget] of [
      ["Mentioned reply", "complementary", "Thread"],
      ["Mentioned root", "main", undefined],
    ] as const) {
      const match = await screen.findByRole("button", {
        name: new RegExp(message),
      });
      motion.mockClear();
      fireEvent.click(match);
      const destination = await screen.findByRole(role, {
        name: directionTarget,
      });
      await waitFor(() =>
        expect(motion.mock.calls).toEqual([[destination, "forward"]]),
      );
      motion.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Back to mentions" }));
      const mentions = await screen.findByRole("complementary", {
        name: "Mentions and reactions",
      });
      expect(motion.mock.calls).toEqual([[mentions, "back"]]);
    }
  },
);

test.skipIf(!isAndroid)(
  "Android Back folds full-screen search to reveal the same Directory",
  async () => {
    vi.stubGlobal("innerWidth", 390);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    fixture();
    fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
    fireEvent.click(screen.getByRole("button", { name: "Channel directory" }));
    const directory = await screen.findByRole("main", { name: "Directory" });
    const results = await search();
    const match = await results.findByRole("button", {
      name: "Search reply snippet",
    });
    expect(directory.isConnected).toBe(true);
    expect(screen.queryByRole("button", { name: "Open channels" })).toBeNull();
    await act(async () => nativeBack?.());
    expect(match.isConnected).toBe(false);
    await screen.findByRole("main", { name: "Directory" });
  },
);

async function retainedChannelPicker(retainedName = "Design") {
  const { account, view } = fixture();
  account.readChannelWindow.mockImplementation(async ({ channelId }) => ({
    posts: [{ ...root, channelId, message: "Retained message" }],
    older: { kind: "end" },
    newer: { kind: "end" },
    firstInaccessiblePostTime: 0,
  }));
  const height = vi
    .spyOn(Element.prototype, "clientHeight", "get")
    .mockImplementation(function (this: Element) {
      return this.classList.contains("timeline-scroll") ? 600 : 0;
    });
  const motion = compactScreenMotion();
  onTestFinished(() => height.mockRestore());
  await screen.findByText("Retained message");
  for (const name of [retainedName, "Home"]) {
    fireEvent.click(screen.getByRole("button", { name: "Open channels" }));
    fireEvent.click(screen.getByRole("button", { name }));
    await screen.findByRole("main", { name });
    await screen.findByText("Retained message");
  }
  const conversation = screen.getByRole("main", { name: "Home" });
  const row = within(conversation)
    .getByText("Retained message")
    .closest("article");
  if (!row) throw Error("Missing retained message");
  async function selectChannel(drawerRow?: HTMLElement) {
    let choice = drawerRow;
    if (!choice) {
      fireEvent.keyDown(document, { code: "KeyK", key: "k", ctrlKey: true });
      const picker = within(
        await screen.findByRole("dialog", { name: "Find a channel" }),
      );
      fireEvent.change(picker.getByRole("combobox"), {
        target: { value: retainedName },
      });
      choice = await picker.findByRole("option", {
        name: new RegExp(retainedName),
      });
    }
    let finish!: (value: boolean) => void;
    const save = account.selectSidebarChannel.getMockImplementation();
    if (!save) throw Error("Missing sidebar storage");
    account.selectSidebarChannel.mockImplementationOnce(
      (team, id) =>
        new Promise((resolve) => {
          finish = (accepted) => resolve(accepted ? save(team, id) : null);
        }),
    );
    motion.mockClear();
    fireEvent.click(choice);
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    return finish;
  }
  return { account, view, row, motion, selectChannel };
}

test
  .skipIf(!isAndroid)
  .each([
    "initial result",
    "next result",
    "mention",
    "channel file",
    "pasted link",
  ] as const)(
  "a retained channel choice cancels the %s read before storage responds",
  async (source) => {
    const destination = "Third channel";
    const { account, selectChannel } = await retainedChannelPicker(destination);
    let trigger: HTMLElement;
    let drawerRow: HTMLElement | undefined;
    if (source === "pasted link") {
      vi.mocked(listInstallations).mockResolvedValue(["https://example.test"]);
      vi.mocked(getCurrentAccountId).mockResolvedValue(user);
      fireEvent.click(screen.getByRole("button", { name: "Open channels" }));
      drawerRow = screen.getByRole("button", { name: destination });
      fireEvent.click(screen.getByRole("button", { name: "Find a channel" }));
      const picker = within(
        await screen.findByRole("dialog", { name: "Find a channel" }),
      );
      fireEvent.change(picker.getByRole("combobox"), {
        target: { value: "https://example.test/_redirect/pl/" + root.id },
      });
      trigger = picker.getByRole("option", { name: "Go to message" });
    } else if (source === "mention") {
      account.openRecentMentions.mockResolvedValue({
        readPage: vi.fn().mockResolvedValue({
          items: [{ ...root, message: "Recent mention" }],
          page: 0,
          nextPage: null,
          firstInaccessiblePostTime: 0,
        }),
        filterKey: "mentions",
      });
      fireEvent.click(
        await screen.findByRole("button", { name: "Mentions and reactions" }),
      );
      trigger = await screen.findByRole("button", { name: /Recent mention/ });
    } else if (source === "channel file") {
      fireEvent.click(screen.getByRole("button", { name: "Open channels" }));
      fireEvent.click(screen.getByRole("button", { name: "Design" }));
      await screen.findByRole("main", { name: "Design" });
      fireEvent.click(screen.getByRole("button", { name: "Channel info" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Channel files" }),
      );
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Open attachment first.pdf",
        }),
      );
      trigger = await screen.findByRole("button", { name: "Go to message" });
    } else {
      const results = await search();
      trigger = await results.findByRole("button", {
        name: "Search root snippet",
      });
      if (source === "next result") {
        fireEvent.click(trigger);
        trigger = await screen.findByRole("button", { name: "Next result" });
      }
    }
    let fail!: (reason: unknown) => void;
    account.readPostAnchor.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    );
    fireEvent.click(trigger);
    await waitFor(() => expect(fail).toBeTypeOf("function"));
    const signal = account.readPostAnchor.mock.lastCall?.[1];
    expect(signal?.aborted).toBe(false);
    const finish = await selectChannel(drawerRow);
    expect(signal?.aborted).toBe(true);
    await act(async () =>
      fail(new ResponseError(new Response(null, { status: 401 }))),
    );
    expect(account.signOutOnDevice).not.toHaveBeenCalled();
    await act(async () => finish(true));
    await screen.findByRole("main", { name: destination });
  },
);

test.skipIf(!isAndroid).each([true, false])(
  "a newer result read keeps its source when a retained channel write resolves (%s)",
  async (accepted) => {
    const { account, selectChannel } =
      await retainedChannelPicker("Third channel");
    const results = await search();
    const match = await results.findByRole("button", {
      name: "Search reply snippet",
    });
    const finish = await selectChannel();
    const read = account.readPostAnchor.getMockImplementation();
    if (!read) throw Error("Missing signed post fixture");
    let deliver!: () => void;
    account.readPostAnchor.mockImplementationOnce(async (id, signal) => {
      await new Promise<void>((resolve) => {
        deliver = resolve;
      });
      return read(id, signal);
    });
    fireEvent.click(match);
    await waitFor(() => expect(deliver).toBeTypeOf("function"));
    const signal = account.readPostAnchor.mock.lastCall?.[1];
    await act(async () => finish(accepted));
    expect(signal?.aborted).toBe(false);
    expect(match.isConnected).toBe(true);
    expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(home);
    await act(async () => deliver());
    await screen.findByText(reply.message);
  },
);

test.skipIf(!isAndroid).each(["refused", "accepted", "superseded"])(
  "a keyboard channel choice retains its thread until the selection resolves (%s)",
  async (outcome) => {
    const { row, motion, selectChannel } = await retainedChannelPicker();
    fireEvent.click(within(row).getByRole("button", { name: /Open thread/ }));
    const thread = await screen.findByRole("complementary", {
      name: /Thread/,
    });
    const finish = await selectChannel();
    expect(thread.isConnected).toBe(true);
    expect(thread.closest(".channels-panes")?.getAttribute("data-page")).toBe(
      "thread",
    );
    expect(motion.mock.calls).toEqual([]);
    const newerMenu = outcome === "superseded";
    if (newerMenu) {
      fireEvent.click(
        within(thread).getAllByRole("button", { name: "Message actions" })[0],
      );
      await screen.findByRole("dialog", { name: "Message actions" });
    }
    await act(async () => finish(outcome !== "refused"));
    if (newerMenu) {
      const menu = screen.getByRole("dialog", { name: "Message actions" });
      expect(thread.isConnected).toBe(true);
      fireEvent(menu, new Event("cancel", { cancelable: true }));
      expect(thread.isConnected).toBe(true);
    }
    if (outcome !== "accepted") {
      expect(thread.isConnected).toBe(true);
      expect(motion.mock.calls).toEqual([]);
      return;
    }
    const designPane = await screen.findByRole("main", { name: "Design" });
    expect(motion.mock.calls).toEqual([
      [designPane.querySelector(".channel-timeline"), "switch"],
    ]);
  },
);

test.skipIf(!isAndroid).each([
  ["original", home, "Home"],
  ["earlier commit", other, "Third channel"],
  ["later commit", design, "Design"],
])(
  "a superseded channel selection opens the %s saved choice after restart",
  async (owner, channelId, name) => {
    const { account, view, row, selectChannel } = await retainedChannelPicker();
    const finish = await selectChannel();
    fireEvent.click(within(row).getByRole("button", { name: /Open thread/ }));
    await screen.findByRole("complementary", { name: "Thread" });
    if (owner === "earlier commit")
      await account.selectSidebarChannel(winter, other);
    if (owner === "later commit") {
      const restore = account.replaceSidebarSelection.getMockImplementation();
      if (!restore) throw Error("Missing conditional selection write");
      account.replaceSidebarSelection.mockImplementationOnce(
        async (...args) => {
          // A second window can choose even the same destination with a new version.
          await account.selectSidebarChannel(winter, design);
          return restore(...args);
        },
      );
    }
    await act(async () => finish(true));
    expect(account.replaceSidebarSelection).toHaveBeenCalledExactlyOnceWith(
      winter,
      expect.any(String),
      { kind: "channel", channelId: owner === "earlier commit" ? other : home },
      "restorePrevious",
    );
    expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(
      channelId,
    );
    view.unmount();
    render(<App language="en" />);
    await screen.findByRole("main", { name });
  },
);

test.skipIf(!isAndroid).each(["Channel actions", "Channel menu, Home"])(
  "opening %s during a retained selection keeps the current channel menu",
  async (name) => {
    const { selectChannel } = await retainedChannelPicker();
    const finish = await selectChannel();
    fireEvent.click(screen.getByRole("button", { name }));
    const menu = await screen.findByRole("dialog", { name: "Home" });
    await act(async () => finish(true));
    expect(screen.getByRole("dialog", { name: "Home" })).toBe(menu);
    expect(
      screen.getByRole("main", { name: "Home", hidden: true }),
    ).toBeTruthy();
  },
);

test.skipIf(!isAndroid).each(["Thread", "About this channel"])(
  "opening %s during a retained selection keeps the new page through acknowledgement",
  async (name) => {
    const { row, motion, selectChannel } = await retainedChannelPicker();
    const finish = await selectChannel();
    const button =
      name === "Thread"
        ? within(row).getByRole("button", { name: /Open thread/ })
        : screen.getByRole("button", { name: "Channel info" });
    fireEvent.click(button);
    const pane = await screen.findByRole("complementary", { name });
    await act(async () => finish(true));
    expect(screen.getByRole("complementary", { name })).toBe(pane);
    expect(screen.getByRole("main", { name: "Home" })).toBeTruthy();
    expect(motion.mock.calls).toEqual([[pane, "forward"]]);
  },
);

test.skipIf(!isAndroid)(
  "the channel switcher animates a return on cancel and only a fade on channel selection",
  async () => {
    const { account } = fixture();
    account.readChannelWindow.mockImplementation(async (query) => ({
      posts: [
        {
          ...root,
          channelId: query.channelId,
          message: "Retained channel message",
        },
      ],
      older: { kind: "end" },
      newer: { kind: "end" },
      firstInaccessiblePostTime: 0,
    }));
    const bear = await screen.findByRole("button", { name: "Open channels" });
    const width = vi
      .spyOn(HTMLElement.prototype, "offsetWidth", "get")
      .mockReturnValue(390);
    const height = vi
      .spyOn(Element.prototype, "clientHeight", "get")
      .mockImplementation(function (this: Element) {
        return this.classList.contains("timeline-scroll") ? 600 : 0;
      });
    const motion = vi
      .spyOn(androidMotion, "animateAndroidScreen")
      .mockImplementation(() => undefined);
    try {
      await screen.findByText("Retained channel message");
      fireEvent.click(bear);
      const open = async () => {
        fireEvent.click(screen.getByRole("button", { name: "Find a channel" }));
        return await screen.findByRole("dialog", { name: "Find a channel" });
      };
      const dialog = await open();
      motion.mockClear();
      fireEvent(dialog, new Event("cancel", { cancelable: true }));
      await waitFor(() =>
        expect(motion.mock.calls.map(([, direction]) => direction)).toEqual([
          "back",
        ]),
      );
      for (const name of ["Design", "Home"]) {
        const picker = within(await open());
        fireEvent.change(picker.getByRole("combobox"), {
          target: { value: name },
        });
        const room = await picker.findByRole("option", {
          name: new RegExp(name, "i"),
        });
        let commit: (() => void) | undefined;
        if (name === "Home") {
          account.selectSidebarChannel.mockImplementationOnce(
            () =>
              new Promise((resolve) => {
                commit = () =>
                  resolve({
                    version: "2".repeat(32),
                    previous: { kind: "channel", channelId: design },
                  });
              }),
          );
        }
        motion.mockClear();
        fireEvent.click(room);
        if (name === "Home") {
          await waitFor(() => expect(commit).toBeTypeOf("function"));
          expect(
            screen.queryByRole("dialog", { name: "Find a channel" }),
          ).toBeNull();
          expect(
            document
              .querySelector(".channels-panes")
              ?.getAttribute("data-page"),
          ).toBe("navigation");
          expect(bear.getAttribute("aria-expanded")).toBe("true");
          expect(motion).not.toHaveBeenCalled();
          await act(async () => commit?.());
        }
        await screen.findByRole("main", { name });
        expect(motion.mock.calls.map(([, direction]) => direction)).toEqual([
          "switch",
        ]);
        if (name === "Design") fireEvent.click(bear);
      }
    } finally {
      motion.mockRestore();
      height.mockRestore();
      width.mockRestore();
    }
  },
);

test.skipIf(!isAndroid)(
  "selecting the open Directory from the bear drawer reveals the same search",
  async () => {
    fixture();
    const directory = await screen.findByRole("button", {
      name: /^Team menu,/,
    });
    fireEvent.click(directory);
    fireEvent.click(screen.getByRole("button", { name: "Channel directory" }));
    const search = await screen.findByRole<HTMLInputElement>("searchbox", {
      name: "Find a channel",
    });
    fireEvent.change(search, { target: { value: "Des" } });
    const bear = screen.getByRole("button", { name: "Open channels" });
    fireEvent.click(bear);
    expect(bear.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(directory);
    fireEvent.click(screen.getByRole("button", { name: "Channel directory" }));
    expect(bear.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("searchbox", { name: "Find a channel" })).toBe(
      search,
    );
    expect(search.value).toBe("Des");
  },
);

test.skipIf(!isAndroid)(
  "opening a channel info section moves forward and its Back control returns to the overview",
  async () => {
    fixture();
    const info = await screen.findByRole("button", { name: "Channel info" });
    const width = vi
      .spyOn(HTMLElement.prototype, "offsetWidth", "get")
      .mockReturnValue(390);
    const motion = vi
      .spyOn(androidMotion, "animateAndroidScreen")
      .mockImplementation(() => undefined);
    try {
      fireEvent.click(info);
      for (const name of [
        /^Members/,
        "Channel files",
        "Channel bookmarks",
        "Pinned messages",
      ]) {
        const overview = await screen.findByRole("complementary", {
          name: "About this channel",
        });
        fireEvent.click(within(overview).getByRole("button", { name }));
        expect(motion).toHaveBeenLastCalledWith(
          expect.any(HTMLElement),
          "forward",
        );
        fireEvent.click(
          await screen.findByRole("button", { name: "Back to channel info" }),
        );
        expect(motion).toHaveBeenLastCalledWith(
          expect.any(HTMLElement),
          "back",
        );
      }
    } finally {
      motion.mockRestore();
      width.mockRestore();
    }
  },
);

test.each([
  ["Members", "Close members"],
  ["Channel files", "Close channel files"],
  ["Pinned messages", "Close collection"],
  ["Channel bookmarks", "Close channel bookmarks"],
] as const)(
  "opens %s from details with separate Back and Close destinations",
  async (name, closeName) => {
    fixture();
    const info = await screen.findByRole("button", { name: "Channel info" });
    const row = () =>
      within(
        screen.getByRole("complementary", { name: "About this channel" }),
      ).getByRole("button", { name: name === "Members" ? /^Members/ : name });
    const open = async () => {
      fireEvent.click(row());
      return within(await screen.findByRole("complementary", { name }));
    };
    fireEvent.click(info);
    const pane = await open();
    fireEvent.click(pane.getByRole("button", { name: "Back to channel info" }));
    expect(document.activeElement).toBe(row());
    fireEvent.click((await open()).getByRole("button", { name: closeName }));
    expect(
      screen.queryByRole("complementary", { name: "About this channel" }),
    ).toBeNull();
    expect(screen.queryByRole("complementary", { name })).toBeNull();
    expect(document.activeElement).toBe(info);
  },
);

test.each(["Saved messages", "Mentions and reactions"] as const)(
  "an ordinary %s reopen never paints the previous team's window or late response",
  async (name) => {
    const { account } = fixture();
    const saved = name === "Saved messages";
    const row = saved ? /Saved root preview/ : /Old mention/;
    const readPage = vi.fn().mockResolvedValue({
      items: [{ ...root, message: "Old mention" }],
      page: 0,
      nextPage: null,
      firstInaccessiblePostTime: 0,
    });
    account.openRecentMentions.mockResolvedValue({
      readPage,
      filterKey: "mentions",
    });
    const opener = await screen.findByRole("button", { name });
    await waitFor(() => expect(opener.hasAttribute("disabled")).toBe(false));
    fireEvent.click(opener);
    await screen.findByRole("button", { name: row });
    fireEvent.click(opener);
    let signal: AbortSignal | undefined;
    let finish!: () => void;
    if (saved) {
      account.readSavedPosts
        .mockImplementationOnce((_scope, _page, request) => {
          signal = request;
          return new Promise((resolve) => {
            finish = () =>
              resolve({
                items: [
                  {
                    id: root.id,
                    channelId: root.channelId,
                    cards: [],
                    message: "Late saved",
                  },
                ],
                firstInaccessiblePostTime: 0,
              });
          });
        })
        .mockReturnValueOnce(new Promise(() => {}));
    } else {
      readPage
        .mockImplementationOnce((_page, request) => {
          signal = request;
          return new Promise((resolve) => {
            finish = () =>
              resolve({
                items: [{ ...root, message: "Late mention" }],
                page: 0,
                nextPage: null,
                firstInaccessiblePostTime: 0,
              });
          });
        })
        .mockReturnValueOnce(new Promise(() => {}));
    }
    fireEvent.click(opener);
    await waitFor(() => expect(signal).toBeDefined());
    await screen.findByRole("button", { name: row });
    fireEvent.click(screen.getByRole("button", { name: "Team menu, Winter" }));
    fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
    fireEvent.click(await screen.findByRole("button", { name: "Summer" }));
    await screen.findByRole("heading", { level: 1, name: "Other" });
    expect(signal?.aborted).toBe(true);
    fireEvent.click(screen.getByRole("button", { name }));
    const pane = within(await screen.findByRole("complementary", { name }));
    expect(
      pane.getByText(saved ? "Loading saved messages…" : "Loading mentions…"),
    ).toBeTruthy();
    await act(async () => finish());
    expect(pane.queryByRole("button", { name: row })).toBeNull();
    expect(pane.queryByText(/Late (saved|mention)/)).toBeNull();
  },
);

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

test.skipIf(!isAndroid).each([
  { source: "drawer", target: "reply" },
  { source: "drawer", target: "root" },
  { source: "keyboard", target: "root" },
])(
  "a pasted $target from the $source animates only its accepted destination",
  async ({ source, target }) => {
    const post = target === "reply" ? reply : root;
    const { account } = fixture();
    vi.mocked(listInstallations).mockResolvedValue(["https://example.test"]);
    vi.mocked(getCurrentAccountId).mockResolvedValue(user);
    const read = account.readPostAnchor.getMockImplementation();
    if (!read) throw Error("Missing signed post anchor fixture");
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    account.readPostAnchor.mockImplementationOnce(async (...args) => {
      await pending;
      return read(...args);
    });
    const bear = await screen.findByRole("button", { name: "Open channels" });
    if (post === root) {
      fireEvent.click(bear);
      fireEvent.click(await screen.findByRole("button", { name: "Design" }));
      await screen.findByRole("main", { name: "Design" });
    }
    const open = async () => {
      fireEvent.click(screen.getByRole("button", { name: "Find a channel" }));
      return await screen.findByRole("dialog", { name: "Find a channel" });
    };
    if (source === "drawer") fireEvent.click(bear);
    else fireEvent.keyDown(document, { code: "KeyK", key: "k", ctrlKey: true });
    const picker = within(
      source === "drawer"
        ? await open()
        : await screen.findByRole("dialog", { name: "Find a channel" }),
    );
    fireEvent.change(picker.getByRole("combobox"), {
      target: { value: "https://example.test/_redirect/pl/" + post.id },
    });
    const motion = compactScreenMotion();
    fireEvent.click(picker.getByRole("option", { name: "Go to message" }));
    await waitFor(() =>
      expect(account.readPostAnchor).toHaveBeenCalledTimes(1),
    );
    expect(screen.queryByRole("dialog", { name: "Find a channel" })).toBeNull();
    expect(motion.mock.calls).toEqual([]);
    await act(async () => release());
    const row = await screen.findByText(post.message);
    expect(motion.mock.calls).toEqual([
      [
        row.closest(
          post === reply ? ".channels-thread" : ".channels-conversation",
        ),
        "forward",
      ],
    ]);
    fireEvent.click(bear);
    const cancel = await open();
    motion.mockClear();
    fireEvent(cancel, new Event("cancel", { cancelable: true }));
    await waitFor(() =>
      expect(motion.mock.calls).toEqual([
        [document.querySelector(".channels-sidebar"), "back"],
      ]),
    );
  },
);

test.each([
  [root, true],
  [root, false],
  [reply, false],
] as const)(
  "a pasted permalink opens the exact published %j across teams %s using one account route",
  async (post, cross) => {
    const { account } = fixture({ cross });
    vi.mocked(listInstallations).mockResolvedValue(["https://example.test"]);
    vi.mocked(getCurrentAccountId).mockResolvedValue(user);
    if (!cross && post === root) {
      fireEvent.click(await screen.findByRole("button", { name: "Home" }));
    }
    const original = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Home…",
    });
    await waitFor(() =>
      expect(original.value).toBe("Original unfinished draft"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Channels" }));
    const frame = original.closest(".channels-panes");
    expect(frame?.getAttribute("data-page")).toBe("navigation");
    fireEvent.click(screen.getByRole("button", { name: "Find a channel" }));
    const picker = within(
      await screen.findByRole("dialog", { name: "Find a channel" }),
    );
    const field = picker.getByRole("combobox");
    fireEvent.change(field, {
      target: { value: "https://example.test/summer/pl/" + post.id },
    });
    picker.getByRole("option", { name: "Go to message" });
    expect(listInstallations).not.toHaveBeenCalled();
    expect(account.readPostAnchor).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.keyDown(field, { key: "Enter", repeat: true });
    const destination = (await screen.findByText(post.message)).closest(
      "article",
    );
    await waitFor(() => expect(document.activeElement).toBe(destination));
    expect(
      destination?.closest(".channels-panes")?.getAttribute("data-page"),
    ).toBe(post === reply ? "thread" : "conversation");
    expect(listInstallations).toHaveBeenCalledTimes(1);
    expect(account.readPostAnchor.mock.calls.map((call) => call[0])).toEqual([
      post.id,
    ]);
    expect(account.readPostSearchPage).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: /^Back to results/ }),
    ).toBeNull();
    if (!cross && post === root) {
      fireEvent.click(screen.getByRole("button", { name: /^Team menu,/ }));
      fireEvent.click(
        screen.getByRole("button", { name: "Channel directory" }),
      );
      const directory = await screen.findByRole("main", { name: "Directory" });
      expect(document.activeElement).toBe(
        within(directory).getByRole("heading", { level: 1, name: "Directory" }),
      );
      fireEvent.keyDown(window, { key: "Escape" });
      await screen.findByRole("main", { name: "Design" });
    }
    if (cross)
      expect(account.selectJoinedTeam).toHaveBeenCalledExactlyOnceWith(summer);
    else if (post === reply)
      expect(screen.getByRole("heading", { name: "Thread" })).toBeTruthy();
  },
);
test.each([true, false])(
  "opens the exact recipient conversation after a pasted message link, saved membership %s",
  async (existing) => {
    const { account } = fixture();
    vi.mocked(listInstallations).mockResolvedValue(["https://example.test"]);
    vi.mocked(getCurrentAccountId).mockResolvedValue(user);
    const peer = channelProfile({
      id: "x".repeat(26),
      username: "recipient",
      deleteAt: 0,
    });
    const conversation = "m".repeat(26);
    const outdatedConversation = "n".repeat(26);
    const read = account.readTeamSidebar.getMockImplementation();
    if (!read) throw Error("Missing sidebar fixture");
    let permalink = false;
    let created = false;
    account.readTeamSidebar.mockImplementation(async (team) => {
      const sidebar = await read(team);
      const sampleRoom = sidebar?.data.channels[0];
      if (!sidebar || !sampleRoom)
        throw Error("Missing current workspace membership");
      // The navigation handoff may have an earlier complete snapshot than the sidebar observer.
      const id = permalink
        ? outdatedConversation
        : existing || created
          ? conversation
          : null;
      const channels = id
        ? [
            ...sidebar.data.channels,
            {
              ...sampleRoom,
              id,
              kind: "D",
              name: `${user}__${peer.id}`,
              displayName: "",
            },
          ]
        : sidebar.data.channels;
      return {
        ...sidebar,
        data: {
          channels,
          categories: [
            ...sidebar.data.categories,
            {
              id: "direct-category",
              kind: "direct_messages",
              displayName: "Direct messages",
              sorting: "recent",
              collapsed: false,
              muted: false,
              channelIds: id ? [id] : [],
            },
          ],
        },
      };
    });
    account.readConversationRecipients.mockResolvedValue({
      profiles: [peer],
      nextPage: null,
    });
    account.openRecipientConversation.mockImplementation(async () => {
      created = true;
      return { kind: "applied", channelId: conversation, channelKind: "D" };
    });
    await screen.findByRole("button", { name: "Direct message actions" });
    await waitFor(() =>
      expect(account.readTeamSidebar.mock.calls.length).toBeGreaterThanOrEqual(
        2,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Find a channel" }));
    const link = within(
      await screen.findByRole("dialog", { name: "Find a channel" }),
    );
    fireEvent.change(link.getByRole("combobox"), {
      target: { value: `https://example.test/winter/pl/${root.id}` },
    });
    permalink = true;
    fireEvent.click(link.getByRole("option", { name: "Go to message" }));
    await screen.findByText(root.message);
    permalink = false;
    account.selectSidebarChannel.mockClear();

    fireEvent.click(
      screen.getByRole("button", { name: "Direct message actions" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Write a message" }));
    const picker = within(
      await screen.findByRole("dialog", { name: "New direct message" }),
    );
    fireEvent.click(await picker.findByRole("checkbox", { name: "recipient" }));
    fireEvent.click(picker.getByRole("button", { name: "Open conversation" }));
    await waitFor(() =>
      expect(account.selectSidebarChannel).toHaveBeenCalledExactlyOnceWith(
        winter,
        conversation,
      ),
    );
    expect(account.openRecipientConversation).toHaveBeenCalledTimes(
      existing ? 0 : 1,
    );
    await waitFor(() =>
      expect(account.reopenKnownConversation).toHaveBeenCalledExactlyOnceWith(
        winter,
        conversation,
        expect.any(AbortSignal),
      ),
    );
  },
);

const findChannelShortcut = {
  code: "KeyK",
  key: "k",
  ...workspaceCommandModifier(),
};

test("refused pasted post returns to the source and its original draft", async () => {
  const { account } = fixture();
  vi.mocked(listInstallations).mockResolvedValue(["https://example.test"]);
  vi.mocked(getCurrentAccountId).mockResolvedValue(user);
  account.readPostAnchor.mockRejectedValue(
    new ResponseError(new Response(null, { status: 404 })),
  );
  const original = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Home…",
  });
  original.focus();
  if (findChannelShortcut.metaKey) {
    fireEvent.keyDown(original, { code: "KeyK", key: "k", ctrlKey: true });
    expect(screen.queryByRole("dialog", { name: "Find a channel" })).toBeNull();
  }
  fireEvent.keyDown(original, findChannelShortcut);
  const picker = within(
    await screen.findByRole("dialog", { name: "Find a channel" }),
  );
  fireEvent.change(picker.getByRole("combobox"), {
    target: { value: "https://example.test/_redirect/pl/" + reply.id },
  });
  fireEvent.click(picker.getByRole("option", { name: "Go to message" }));
  const error = within(
    await screen.findByRole("dialog", { name: "Message unavailable" }),
  );
  expect(error.getByRole("alert").textContent).toContain("may not have access");
  fireEvent.click(error.getByRole("button", { name: "OK" }));
  await waitFor(() => expect(document.activeElement).toBe(original));
  expect(original.value).toBe("Original unfinished draft");
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
});

test("a pasted post keeps the active search source until it has a destination", async () => {
  const { account } = fixture();
  vi.mocked(listInstallations).mockResolvedValue(["https://example.test"]);
  vi.mocked(getCurrentAccountId).mockResolvedValue(user);
  account.readPostAnchor.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 404 })),
  );
  const results = await search();
  const source = await results.findByRole("button", {
    name: "Search root snippet",
  });
  async function paste() {
    source.focus();
    fireEvent.keyDown(source, findChannelShortcut);
    const picker = within(
      await screen.findByRole("dialog", { name: "Find a channel" }),
    );
    fireEvent.change(picker.getByRole("combobox"), {
      target: { value: "https://example.test/_redirect/pl/" + root.id },
    });
    fireEvent.click(picker.getByRole("option", { name: "Go to message" }));
  }
  await paste();
  const error = within(
    await screen.findByRole("dialog", { name: "Message unavailable" }),
  );
  fireEvent.click(error.getByRole("button", { name: "OK" }));
  await waitFor(() => expect(document.activeElement).toBe(source));
  expect(source.isConnected).toBe(true);
  await paste();
  const destination = (await screen.findByText(root.message)).closest(
    "article",
  );
  await waitFor(() => expect(document.activeElement).toBe(destination));
  expect(source.isConnected).toBe(false);
  expect(screen.queryByRole("button", { name: /^Back to results/ })).toBeNull();
});

test("a replaced user cannot open a pasted post with an old workspace connection", async () => {
  const { account } = fixture();
  vi.mocked(listInstallations).mockResolvedValue(["https://example.test"]);
  vi.mocked(getCurrentAccountId).mockResolvedValue("x".repeat(26));
  fireEvent.click(
    await screen.findByRole("button", { name: "Find a channel" }),
  );
  const replacement = "x".repeat(26);
  vi.mocked(getDeviceLaunchContext).mockResolvedValue({
    status: "ready",
    serverUrl: "https://example.test",
    userId: replacement,
    installations: ["https://example.test"],
  });
  const next = {
    ...account,
    rid: account.rid + 1,
    lifetime: new AbortController().signal,
    close: vi.fn(async () => {}),
    readPostAnchor: vi.fn(),
  };
  vi.mocked(openAccountRestConnection).mockResolvedValue(
    next as unknown as Awaited<ReturnType<typeof openAccountRestConnection>>,
  );
  const picker = within(
    await screen.findByRole("dialog", { name: "Find a channel" }),
  );
  fireEvent.change(picker.getByRole("combobox"), {
    target: { value: "https://example.test/winter/pl/" + root.id },
  });
  fireEvent.click(picker.getByRole("option", { name: "Go to message" }));
  await waitFor(() => expect(account.close).toHaveBeenCalled());
  expect(next.close).not.toHaveBeenCalled();
  expect(account.readPostAnchor).not.toHaveBeenCalled();
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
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
