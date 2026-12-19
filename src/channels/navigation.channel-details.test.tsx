import {
  openPins,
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
import { ResponseError } from "../../vendor/mattermost/index.js";
import * as androidMotion from "../appearance/android-screen-motion.ts";
import { isAndroid, isMobile } from "../build-platform.ts";
import { accountProfilesFor } from "../mattermost/account-profile-observations.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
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
  user,
  winter,
} from "./navigation-app.test-utils.tsx";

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
