import {
  base,
  boot,
  deferred,
  nested,
  openSyntheticDesign,
  publishedConversation,
} from "./system-post-app.test-utils.ts";

// The native mocks must be installed before the application loads.

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { App } from "../App.tsx";
import { isAndroid, isMobile, usesMacOSOverlay } from "../build-platform.ts";
import { stubPlayback } from "../device/notification-playback.test-utils.ts";
import { useSystemPermalink } from "../entry/use-system-permalink.tsx";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { openAccountRestConnection } from "../mattermost/native-rest.ts";
import * as profileTimezone from "../mattermost/profile-timezone.ts";
import { preparePermalinkQuotes } from "../mattermost/saved-permalink-quotes.ts";
import { createDirectoryReadQueue } from "../mattermost/sidebar-read-queue";
import { workspaceServerPolicy } from "../mattermost/workspace-preferences.ts";
import {
  design,
  home,
  reply,
  root,
  user,
  winter,
} from "./navigation-app.test-utils.tsx";
import { workspaceFeedbackDuration } from "./WorkspaceFeedback.tsx";

test.each([false, true])(
  "settings follow platform composer behavior and server link previews %s",
  async (linkPreviewsEnabled) => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const { account } = publishedConversation("Settings availability");
    Object.assign(account, {
      readOwnNotificationSettings: vi
        .fn()
        .mockResolvedValue({ desktop: "mention" }),
    });
    const settings = await account.readWorkspaceSettings();
    account.readWorkspaceSettings.mockResolvedValue({
      ...settings,
      server: {
        ...settings.server,
        linkPreviewsEnabled,
        emojiPickerEnabled: linkPreviewsEnabled,
      },
    });
    await openSyntheticDesign();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    const findSection = (name: string) =>
      dialog.queryByRole("tab", { name }) ??
      dialog.queryByRole("button", { name });
    expect(Boolean(findSection("Messages"))).toBe(!isMobile);
    const display = findSection("Display");
    if (!display) throw Error("Missing Display");
    fireEvent.click(display);
    await dialog.findByText("People and time");
    const clickToReply = dialog.queryByRole<HTMLInputElement>("checkbox", {
      name: "Open threads by clicking a message",
    });
    expect(clickToReply?.checked).toBe(isMobile ? undefined : true);
    expect(Boolean(dialog.queryByRole("button", { name: /^Images / }))).toBe(
      !isMobile,
    );

    expect(
      Boolean(
        dialog.queryByRole("checkbox", { name: "Recent reactions on hover" }),
      ),
    ).toBe(!isMobile && linkPreviewsEnabled);
    expect(
      Boolean(dialog.queryByRole("checkbox", { name: "Link previews" })),
    ).toBe(linkPreviewsEnabled);
  },
);

test("the saved click-to-reply preference applies to the desktop message gesture", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account } = publishedConversation("Click settings message");
  const settings = await account.readWorkspaceSettings();
  const set = (clickToReply: boolean) =>
    account.readWorkspaceSettings.mockResolvedValue({
      ...settings,
      preferences: {
        ...settings.preferences,
        display: { ...settings.preferences.display, clickToReply },
      },
    });
  const write = vi.fn(async (setting: { value: boolean }) => {
    set(setting.value);
    return true;
  });
  Object.assign(account, { updateAccountDisplaySetting: write });
  if (isMobile) set(false);
  await openSyntheticDesign();
  const message = () => screen.getByText("Click settings message");
  await screen.findByText("Click settings message");
  const open = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    fireEvent.click(
      dialog.queryByRole("tab", { name: "Display" }) ??
        dialog.getByRole("button", { name: "Display" }),
    );
    return dialog;
  };
  const name = "Open threads by clicking a message";
  const closeThread = () =>
    screen.queryByRole("button", { name: "Close thread" });
  async function tap(target: HTMLElement) {
    const hit = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
    Object.defineProperty(document, "elementFromPoint", {
      value: () => target,
      configurable: true,
    });
    try {
      await userEvent.setup().pointer({ keys: "[TouchA]", target });
    } finally {
      if (hit) Object.defineProperty(document, "elementFromPoint", hit);
      else Reflect.deleteProperty(document, "elementFromPoint");
    }
  }
  const dialog = await open();
  if (isMobile) {
    expect(dialog.queryByRole("checkbox", { name })).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    await tap(message());
    await screen.findByRole("button", { name: "Close thread" });
    expect(write).not.toHaveBeenCalled();
    return;
  }
  const toggle = dialog.getByRole<HTMLInputElement>("checkbox", { name });
  expect(toggle.checked).toBe(true);
  fireEvent.click(toggle);
  await dialog.findByText(`Saved “${name}”.`);
  expect(write).toHaveBeenLastCalledWith(
    { kind: "clickToReply", value: false },
    expect.any(AbortSignal),
  );
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  fireEvent.click(message(), { detail: 1 });
  expect(closeThread()).toBeNull();
  await tap(message());
  expect(closeThread()).toBeNull();
  const row = message().closest("article");
  if (!row) throw Error("Missing message row");
  const replyButton = within(row).getByRole("button", { name: /Open thread/ });
  replyButton.focus();
  await userEvent.setup().keyboard("{Enter}");
  fireEvent.click(await screen.findByRole("button", { name: "Close thread" }));

  const reopened = await open();
  const saved = reopened.getByRole<HTMLInputElement>("checkbox", { name });
  expect(saved.checked).toBe(false);
  fireEvent.click(saved);
  await reopened.findByText(`Saved “${name}”.`);
  expect(write).toHaveBeenLastCalledWith(
    { kind: "clickToReply", value: true },
    expect.any(AbortSignal),
  );
  fireEvent.click(reopened.getByRole("button", { name: "Close" }));
  fireEvent.click(message(), { detail: 1 });
  await screen.findByRole("button", { name: "Close thread" });
});

test.each([
  [
    "restored team",
    "false",
    "Asia/Vladivostok",
    "UTC",
    "9:45 AM",
    "Thursday, July 2",
    "Vladivostok",
  ],
  [
    "chosen team",
    "false",
    "Asia/Vladivostok",
    "UTC",
    "9:45 AM",
    "Thursday, July 2",
    "Vladivostok",
  ],
  [
    "unavailable manual zone",
    "false",
    "Mars/Olympus",
    "Asia/Vladivostok",
    "11:45 PM",
    "Wednesday, July 1",
    "Select a time zone",
  ],
  [
    "automatic profile",
    "true",
    "UTC",
    "Asia/Vladivostok",
    "9:45 AM",
    "Thursday, July 2",
    "Automatic · Vladivostok",
  ],
] as const)(
  "cold offline history and Display use the prepared own profile for %s",
  async (entry, useAutomaticTimezone, manualTimezone, deviceZone, clock, day, selection) => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    vi.spyOn(profileTimezone, "deviceTimezone").mockReturnValue(deviceZone);
    const { account } = boot({
      initialTeam: entry === "chosen team" ? null : winter,
    });
    const pending = deferred();
    const profile = channelProfile({
      id: user,
      username: "reader",
      timezone: {
        useAutomaticTimezone,
        automaticTimezone: "UTC",
        manualTimezone,
      },
    });
    account.readSavedProfiles.mockImplementation(async ({ ids }) => {
      if (!ids.includes(user)) return { profiles: {}, usernames: {} };
      await pending.promise;
      return { profiles: { [user]: profile }, usernames: { reader: user } };
    });
    const midnight = {
      ...root,
      channelId: home,
      createAt: Date.UTC(2026, 6, 1, 23, 45),
      message: "First offline midnight post",
    };
    account.readChannelWindow.mockResolvedValue({
      posts: [midnight],
      newer: { kind: "end" },
      older: { kind: "end" },
      firstInaccessiblePostTime: 0,
    });
    if (entry === "chosen team")
      fireEvent.click(await screen.findByRole("button", { name: "Winter" }));
    await waitFor(() =>
      expect(account.readSavedProfiles).toHaveBeenCalledWith({
        ids: [user],
        usernames: [],
      }),
    );
    expect(screen.queryByText(midnight.message)).toBeNull();
    await act(async () => pending.resolve());
    const row = (await screen.findByText(midnight.message)).closest("article");
    expect(row?.querySelector("time")?.textContent).toBe(clock);
    expect(screen.getByText(day)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    fireEvent.click(
      dialog.queryByRole("tab", { name: "Display" }) ??
        dialog.getByRole("button", { name: "Display" }),
    );
    const picker = dialog.getByRole("button", {
      name: `Time zone ${selection}`,
    });
    expect(picker.getAttribute("aria-disabled")).toBe("true");
  },
);

test.each([
  ["channel", "message"],
  ["channel", "link"],
  ["channel", "timestamp"],
  ["channel", "quote"],
  ["channel", "reply count"],
  ["channel", "editor"],
  ["thread", "message"],
  ["thread", "link"],
  ["thread", "timestamp"],
  ["thread", "quote"],
  ["thread", "editor"],
] as const)(
  "a foreground time zone refresh keeps focus in a regrouped %s %s",
  async (surface, target) => {
    const { account } = boot();
    let timeZone = "UTC";
    const refresh = vi.fn(async () => ({
      selection: timeZone,
      manualZone: timeZone,
      timeZone,
    }));
    Object.assign(account, { refreshAccountDisplayTimezone: refresh });
    const label = "Focused midnight message";
    let midnight: LocalPost = {
      ...(surface === "channel" ? root : reply),
      message:
        target === "link" ? `[${label}](https://example.test/guide)` : label,
      createAt: Date.UTC(2026, 6, 1, 23, 45),
    };
    if (target === "reply count")
      midnight.threadSummary = {
        replyCount: 1,
        lastReplyAt: midnight.createAt,
        participantIds: [],
      };
    if (target === "editor") {
      const settings = await account.readWorkspaceSettings();
      account.readWorkspaceSettings.mockResolvedValue({
        ...settings,
        server: { ...settings.server, postEditLimitSeconds: "-1" },
      });
      account.readSavedTeamRoles.mockResolvedValue({
        systemRoles: "",
        definitions: [
          {
            name: "writer",
            permissions: ["create_post", "read_channel_content", "edit_post"],
          },
        ],
      });
      account.readPostAnchor.mockResolvedValue({
        postId: midnight.id,
        channelId: midnight.channelId,
        rootId: midnight.rootId,
        post: midnight,
      });
    }
    if (target === "quote") {
      const source = {
        ...root,
        id: "q".repeat(26),
        createAt: midnight.createAt,
      };
      const author = channelProfile({ id: user, username: "reader" });
      midnight = {
        ...midnight,
        cards: [
          {
            fields: [],
            linkPreview: {
              kind: "permalink",
              postId: source.id,
              channelId: design,
              team: "winter",
              channelName: "design",
              channelType: "O",
            },
          },
        ],
      };
      Object.assign(account, {
        prepareOpeningPosts: (
          rows: LocalPost[],
          _signal: AbortSignal,
          isCurrent?: () => boolean,
        ) =>
          preparePermalinkQuotes(
            rows,
            async () => [source],
            async () => () => author,
            () => ({ guard: () => () => true, finish: () => {} }),
            isCurrent,
          ),
        readPermalinkPost: vi.fn().mockResolvedValue(source),
      });
      account.readSavedProfiles.mockResolvedValue({
        profiles: { [user]: author },
        usernames: { reader: user },
      });
    }
    account.readChannelWindow.mockImplementation(async ({ channelId }) => ({
      posts:
        channelId === design ? [surface === "channel" ? midnight : root] : [],
      newer: { kind: "end" },
      older: { kind: "end" },
      firstInaccessiblePostTime: 0,
    }));
    account.readThreadPage.mockResolvedValue({
      kind: "page",
      root: { ...root, messageSource: undefined, rootId: "", deleteAt: 0 },
      replies: [
        { ...midnight, messageSource: undefined, rootId: root.id, deleteAt: 0 },
      ],
      next: null,
    });
    await openSyntheticDesign();
    if (surface === "thread")
      fireEvent.click(
        await screen.findByRole("button", { name: "Open thread" }),
      );
    const row = (await screen.findByText(label)).closest("article");
    const pane = row?.closest<HTMLElement>(".thread-feed, .timeline-scroll");
    if (!row || !pane) throw Error("Missing message timeline");
    vi.spyOn(pane, "clientHeight", "get").mockReturnValue(500);
    const history = within(pane);
    expect(history.getByText("Wednesday, July 1")).toBeTruthy();
    const draft = "Keep the edited selection";
    if (target === "editor") {
      fireEvent.click(
        await within(row).findByRole("button", { name: /Message actions/ }),
      );
      const menu = within(
        await screen.findByRole("dialog", { name: "Message actions" }),
      );
      fireEvent.click(await menu.findByRole("button", { name: "Edit" }));
      const editor = await history.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Edit message",
      });
      fireEvent.change(editor, { target: { value: draft } });
      editor.setSelectionRange(2, 9, "backward");
    }
    function focusedTarget(article: HTMLElement) {
      if (target === "link")
        return within(article).getByRole("link", { name: label });
      if (target === "timestamp")
        return article.querySelector<HTMLElement>(
          "time .message-metadata-link",
        );
      if (target === "quote")
        return article.querySelector<HTMLElement>(".message-quote a");
      if (target === "reply count")
        return within(article).getByRole("button", {
          name: /Open thread, 1 reply/,
        });
      if (target === "editor")
        return within(article).getByRole<HTMLTextAreaElement>("textbox", {
          name: "Edit message",
        });
      return article;
    }
    const first = await waitFor(() => {
      const element = focusedTarget(row);
      if (!element) throw Error("Missing focus target");
      return element;
    });
    first.focus();
    expect(document.activeElement).toBe(first);
    timeZone = "Asia/Vladivostok";
    await act(async () => window.dispatchEvent(new Event("focus")));
    await history.findByText("Thursday, July 2");
    const currentRow = pane.querySelector<HTMLElement>(
      `article[data-post-id="${midnight.id}"]`,
    );
    if (!currentRow) throw Error("Missing regrouped message");
    const current = focusedTarget(currentRow);
    expect(current).toBeTruthy();
    expect(document.activeElement).toBe(current);
    if (current instanceof HTMLTextAreaElement) {
      expect(current.value).toBe(draft);
      expect([
        current.selectionStart,
        current.selectionEnd,
        current.selectionDirection,
      ]).toEqual([2, 9, "backward"]);
    } else {
      expect(currentRow.querySelector("time")?.textContent).toBe("9:45 AM");
    }
  },
);

test("date suggestions use the signed search zone while the display profile is loading", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-07-01T23:45:00Z"));
    vi.spyOn(profileTimezone, "deviceTimezone").mockReturnValue("UTC");
    const { account } = boot();
    const display = vi.fn(() => new Promise<never>(() => {}));
    Object.assign(account, { refreshAccountDisplayTimezone: display });
    account.readSearchTimezone.mockResolvedValue("Asia/Vladivostok");
    fireEvent.click(await screen.findByRole("button", { name: "Search" }));
    const form = within(await screen.findByRole("dialog"));
    const field = form.getByRole<HTMLInputElement>("combobox");
    fireEvent.change(field, { target: { value: "on:" } });
    const first = (await form.findAllByRole("option"))[0];
    expect(first.textContent).toContain("2026-07-02");
    expect(display).toHaveBeenCalledOnce();
    fireEvent.click(first);
    fireEvent.click(form.getByRole("button", { name: "Search" }));
    await waitFor(() =>
      expect(account.readPostSearchPage).toHaveBeenCalledWith(
        expect.objectContaining({
          terms: "on:2026-07-02",
          timeZoneOffsetSeconds: 36000,
        }),
        expect.any(AbortSignal),
      ),
    );
  } finally {
    vi.useRealTimers();
  }
});

test.each(["missing display block", "failed settings read"] as const)(
  "Display can save a signed time zone with %s",
  async (unavailable) => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const { account } = boot();
    if (unavailable === "failed settings read") {
      account.readWorkspaceSettings.mockRejectedValue(
        new TypeError("storage unavailable"),
      );
    } else {
      const settings = await account.readWorkspaceSettings();
      account.readWorkspaceSettings.mockResolvedValue({
        ...settings,
        preferences: { ...settings.preferences, display: undefined },
      });
    }
    let timeZone = "Asia/Vladivostok";
    const refresh = vi.fn(async () => ({
      selection: timeZone,
      manualZone: timeZone,
      timeZone,
    }));
    const write = vi.fn(async (selection: string) => {
      timeZone = selection;
    });
    Object.assign(account, {
      refreshAccountDisplayTimezone: refresh,
      updateAccountDisplayTimezone: write,
    });
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    fireEvent.click(
      dialog.queryByRole("tab", { name: "Display" }) ??
        dialog.getByRole("button", { name: "Display" }),
    );
    await dialog.findByText("Some account settings haven’t loaded yet.");
    const picker = await dialog.findByRole("button", {
      name: "Time zone Vladivostok",
    });
    expect(picker.hasAttribute("aria-disabled")).toBe(false);
    fireEvent.click(picker);
    const list = within(
      await screen.findByRole("listbox", { name: "Time zone" }),
    );
    fireEvent.click(list.getByRole("option", { name: "Berlin" }));
    expect(
      await dialog.findByRole("button", { name: "Time zone Berlin" }),
    ).toBe(picker);
    expect(write).toHaveBeenCalledWith(
      "Europe/Berlin",
      expect.any(AbortSignal),
    );
  },
);

test("Display offers a retry when the pending time zone read fails", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account } = publishedConversation("Time zone example");
  let refuseRead!: () => void;
  const pending = new Promise<never>((_, reject) => {
    refuseRead = () =>
      reject(new ResponseError(new Response(null, { status: 503 })));
  });
  const refresh = vi.fn().mockReturnValueOnce(pending).mockResolvedValue({
    selection: "Asia/Vladivostok",
    manualZone: "Asia/Vladivostok",
    timeZone: "Asia/Vladivostok",
  });
  Object.assign(account, { refreshAccountDisplayTimezone: refresh });
  await openSyntheticDesign();
  expect(refresh).toHaveBeenCalledOnce();
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Settings" }),
  );
  fireEvent.click(
    dialog.queryByRole("tab", { name: "Display" }) ??
      dialog.getByRole("button", { name: "Display" }),
  );
  expect(
    dialog
      .getByRole("button", { name: "Time zone —" })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  const pendingAnnouncements = dialog.getAllByRole("status");
  expect(dialog.queryByRole("button", { name: "Retry" })).toBeNull();
  await act(async () => refuseRead());
  const failure = await dialog.findByText("Couldn’t load the time zone.");
  expect(pendingAnnouncements).toContain(failure);
  expect(failure.getAttribute("aria-live")).toBe("polite");
  const retry = dialog.getByRole("button", { name: "Retry" });
  retry.focus();
  expect(document.activeElement).toBe(retry);
  await userEvent.setup().keyboard("{Enter}");
  const picker = await dialog.findByRole("button", {
    name: "Time zone Vladivostok",
  });
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(picker.hasAttribute("aria-disabled")).toBe(false);
});

test("the time zone list retries separately, searches server choices and keeps an absent saved zone", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account } = publishedConversation("Time zone list");
  let timeZone = "Europe/Madrid";
  const write = vi.fn(async (zone: string) => {
    timeZone = zone;
  });
  const catalog = deferred();
  const read = vi
    .fn()
    .mockImplementationOnce(async () => {
      await catalog.promise;
      throw new Error("network");
    })
    .mockResolvedValue([
      "Asia/Kathmandu",
      "America/New_York",
      "Mars/Olympus",
      "Asia/Kathmandu",
      "+03:00",
    ]);
  Object.assign(account, {
    readSupportedTimezones: read,
    refreshAccountDisplayTimezone: async () => ({
      selection: timeZone,
      manualZone: timeZone,
      timeZone,
    }),
    updateAccountDisplayTimezone: write,
  });
  await openSyntheticDesign();
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Settings" }),
  );
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(
    dialog.queryByRole("tab", { name: "Display" }) ??
      dialog.getByRole("button", { name: "Display" }),
  );
  const announcements = dialog.getAllByRole("status");
  const picker = await dialog.findByRole("button", {
    name: "Time zone Madrid",
  });
  const loading = await dialog.findByText("Loading time zones…");
  expect(picker.getAttribute("aria-disabled")).toBe("true");
  expect(picker.getAttribute("aria-describedby")).toBe(loading.id);
  catalog.resolve();
  const error = await dialog.findByText(
    "Couldn’t load the list of time zones.",
  );
  expect(announcements).toContain(error);
  expect(error).toBe(loading);
  expect(error.getAttribute("aria-live")).toBe("polite");
  expect(picker.getAttribute("aria-describedby")).toBe(error.id);
  expect(picker.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(dialog.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(picker.hasAttribute("aria-disabled")).toBe(false));
  expect(picker.hasAttribute("aria-describedby")).toBe(false);
  expect(loading.textContent).toBe("");
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-03-08T06:30:00Z"));
    fireEvent.click(picker);
    const search = screen.getByRole("combobox", {
      name: "City, time zone or UTC",
    });
    const list = within(screen.getByRole("listbox", { name: "Time zone" }));
    expect(list.getAllByRole("option")).toHaveLength(3);
    expect(list.queryByRole("option", { name: "Madrid" })).toBeNull();
    const filter = (value: string) =>
      fireEvent.change(search, { target: { value } });
    fireEvent.keyDown(search, { key: "Enter", repeat: true });
    expect(write).not.toHaveBeenCalled();
    filter("UTC-5");
    list.getByRole("option", { name: "New York" });
    filter("UTC+5:45");
    expect(
      list.getByRole("option", { name: "Kathmandu" }).textContent,
    ).toContain("Asia/Kathmandu");
    filter("unknown");
    screen.getByText("No results");
    fireEvent.keyDown(search, { key: "Enter" });
    expect(write).not.toHaveBeenCalled();
    filter("AMERICA/NEW_YORK");
    fireEvent.keyDown(search, { key: "Escape" });
    expect(document.activeElement).toBe(picker);
    expect(write).not.toHaveBeenCalled();
    vi.setSystemTime(new Date("2026-03-08T07:30:00Z"));
    fireEvent.click(picker);
    expect((search as HTMLInputElement).value).toBe("");
    filter("UTC-4");
    list.getByRole("option", { name: "New York" });
    filter("new york");
    fireEvent.keyDown(search, { key: "Enter" });
  } finally {
    vi.useRealTimers();
  }
  await dialog.findByRole("button", { name: "Time zone New York" });
  expect(write).toHaveBeenCalledWith(
    "America/New_York",
    expect.any(AbortSignal),
  );
  expect(read).toHaveBeenCalledTimes(2);
});

test("the timezone picker keeps the old message clock until a signed read confirms the change", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account } = publishedConversation("Time zone example");
  let timeZone = "Asia/Kathmandu";
  const readback = deferred();
  const refresh = vi.fn(async () => {
    if (timeZone === "Asia/Vladivostok") await readback.promise;
    return { selection: timeZone, manualZone: timeZone, timeZone };
  });
  const write = vi
    .fn(async (value: string) => {
      timeZone = value;
    })
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
  Object.assign(account, {
    refreshAccountDisplayTimezone: refresh,
    updateAccountDisplayTimezone: write,
  });
  await openSyntheticDesign();
  const message = await screen.findByText("Time zone example");
  const clock = () =>
    message.closest("article")?.querySelector("time")?.textContent;
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Design…",
  });
  fireEvent.input(draft, { target: { value: "Keep my draft" } });
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Settings" }),
  );
  fireEvent.click(
    dialog.queryByRole("tab", { name: "Display" }) ??
      dialog.getByRole("button", { name: "Display" }),
  );
  const zone = await dialog.findByRole("button", {
    name: "Time zone Kathmandu",
  });
  const before = clock();
  expect(before).toBeTruthy();
  async function choose() {
    fireEvent.click(zone);
    const list = within(
      await screen.findByRole("listbox", { name: "Time zone" }),
    );
    fireEvent.click(list.getByRole("option", { name: "Vladivostok" }));
  }
  await choose();
  await dialog.findByText("Couldn’t save “Time zone”.");
  expect(clock()).toBe(before);
  await choose();
  await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
  expect(clock()).toBe(before);
  expect(zone.getAttribute("aria-disabled")).toBe("true");
  await act(async () => readback.resolve());
  await dialog.findByText("Saved “Time zone”.");
  expect(dialog.getByRole("button", { name: "Time zone Vladivostok" })).toBe(
    zone,
  );
  expect(document.activeElement).toBe(zone);
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  expect(await screen.findByText("Time zone example")).toBe(message);
  expect(clock()).not.toBe(before);
  expect(draft.value).toBe("Keep my draft");
});

test("the unsupported account display language uses English until the user explicitly saves a language", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account, view } = publishedConversation("Release ready");
  let locale = "es";
  const refresh = vi.fn(async () => locale);
  const write = vi.fn(async (value: string) => {
    locale = value;
    return locale;
  });
  write.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  Object.assign(account, {
    readCachedAccountDisplayLanguage: vi.fn(async () => locale),
    refreshAccountDisplayLanguage: refresh,
    updateAccountDisplayLanguage: write,
  });
  view.rerender(<App language="ru" />);
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  await waitFor(() => expect(document.documentElement.lang).toBe("en"));
  await openSyntheticDesign();
  const draft = "Keep the current draft";
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Design…",
  });
  fireEvent.input(field, {
    target: { value: draft },
  });
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const settingsDialog = within(
    await screen.findByRole("dialog", { name: "Settings" }),
  );
  const displayTab = settingsDialog.queryByRole("tab", { name: "Display" });
  fireEvent.click(
    displayTab ?? settingsDialog.getByRole("button", { name: "Display" }),
  );
  const unsupported = "Language Español (not supported)";
  const explanation = /using English for the interface and dates/u;
  expect(settingsDialog.getByText(explanation)).toBeTruthy();
  expect(write).not.toHaveBeenCalled();

  async function select(current: string, value: string) {
    const trigger = settingsDialog.getByRole("button", {
      name: current,
    });
    await waitFor(() =>
      expect(trigger.getAttribute("aria-disabled")).toBeNull(),
    );
    fireEvent.click(trigger);
    const list = within(
      await screen.findByRole("listbox", { name: "Language" }),
    );
    fireEvent.click(list.getByRole("option", { name: value }));
  }
  await select(unsupported, "English");
  await settingsDialog.findByText("Couldn’t save “Language”.");
  expect(
    settingsDialog.getByRole("button", { name: unsupported }),
  ).toBeTruthy();
  expect(locale).toBe("es");
  await select(unsupported, "English");
  const savedNotice = await settingsDialog.findByText("Saved “Language”.");
  expect(savedNotice.getAttribute("role")).toBe("status");
  expect(savedNotice.classList.contains("settings-result")).toBe(true);
  expect(settingsDialog.queryByText(explanation)).toBeNull();
  expect(write).toHaveBeenLastCalledWith("en", expect.any(AbortSignal));
  expect(document.documentElement.lang).toBe("en");

  await select("Language English", "Русский");
  await waitFor(() => expect(document.documentElement.lang).toBe("ru"));
  const russian = within(
    await screen.findByRole("dialog", {
      name: /^(Настройки|Отображение)$/u,
    }),
  );
  expect(russian.getByRole("button", { name: "Язык Русский" })).toBeTruthy();
  fireEvent.click(russian.getByRole("button", { name: "Закрыть" }));
  expect(field.isConnected).toBe(true);
  expect(field.value).toBe(draft);
});

test.each(["en", "es"])(
  "limits the display language to the server list %s",
  async (available) => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const { account, view } = publishedConversation("Release ready");
    const settings = await account.readWorkspaceSettings();
    account.readWorkspaceSettings.mockResolvedValue({
      ...settings,
      server: workspaceServerPolicy({ AvailableLocales: available }, {}),
    });
    account.refreshAccountDisplayLanguage.mockResolvedValue("ru");
    const write = vi.fn(async () => "en");
    Object.assign(account, { updateAccountDisplayLanguage: write });
    view.rerender(<App language="ru" />);
    await openSyntheticDesign();
    await waitFor(() => expect(document.documentElement.lang).toBe("en"));
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    fireEvent.click(
      dialog.queryByRole("tab", { name: "Display" }) ??
        dialog.getByRole("button", { name: "Display" }),
    );
    const restricted = "Русский (unavailable on this server)";
    const trigger = dialog.getByRole("button", {
      name: `Language ${restricted}`,
    });
    expect(
      dialog.getByText(/account language isn’t available on this server/u),
    ).toBeTruthy();
    expect(write).not.toHaveBeenCalled();
    if (available === "es") {
      expect(trigger.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(trigger);
      expect(dialog.getByText(/No languages supported by Ummka/u)).toBeTruthy();
      expect(screen.queryByRole("listbox", { name: "Language" })).toBeNull();
      return;
    }
    await waitFor(() =>
      expect(trigger.getAttribute("aria-disabled")).toBeNull(),
    );
    fireEvent.click(trigger);
    const list = within(
      await screen.findByRole("listbox", { name: "Language" }),
    );
    expect(
      list
        .getByRole("option", { name: /^Русский/u })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(list.getAllByRole("option")).toHaveLength(2);
    fireEvent.click(list.getByRole("option", { name: "English" }));
    await dialog.findByRole("button", { name: "Language English" });
    expect(write).toHaveBeenCalledExactlyOnceWith(
      "en",
      expect.any(AbortSignal),
    );
  },
);

test("the language selector waits for a signed server policy after loading older account settings", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account } = publishedConversation("Release ready");
  const previous = await account.readWorkspaceSettings();
  let confirmPolicy!: () => void;
  const confirmation = new Promise<void>((resolve) => {
    confirmPolicy = resolve;
  });
  account.refreshWorkspaceServerPolicy.mockImplementation(async () => {
    await confirmation;
    account.readWorkspaceSettings.mockResolvedValue({
      ...previous,
      server: workspaceServerPolicy({ AvailableLocales: "en" }, {}),
    });
    return true;
  });
  const write = vi.fn(async () => "ru");
  Object.assign(account, { updateAccountDisplayLanguage: write });
  await openSyntheticDesign();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Settings" }),
  );
  fireEvent.click(
    dialog.queryByRole("tab", { name: "Display" }) ??
      dialog.getByRole("button", { name: "Display" }),
  );
  const trigger = await dialog.findByRole("button", {
    name: "Language English",
  });
  expect(trigger.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(trigger);
  expect(screen.queryByRole("listbox", { name: "Language" })).toBeNull();
  expect(write).not.toHaveBeenCalled();

  await act(async () => confirmPolicy());
  await waitFor(() => expect(trigger.getAttribute("aria-disabled")).toBeNull());
  fireEvent.click(trigger);
  const list = within(await screen.findByRole("listbox", { name: "Language" }));
  expect(list.getAllByRole("option")).toHaveLength(1);
  expect(list.getByRole("option", { name: "English" })).toBeTruthy();
});

test("a language save can be checked and acknowledged in the active team", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account } = publishedConversation("Release ready", true);
  let finishWrite!: () => void;
  const heldWrite = new Promise<void>((resolve) => {
    finishWrite = resolve;
  });
  const write = vi.fn(async () => {
    await heldWrite;
    account.refreshAccountDisplayLanguage
      .mockRejectedValueOnce(Error("Temporary read failure"))
      .mockResolvedValue("ru");
    throw Error("Write reply lost");
  });
  Object.assign(account, { updateAccountDisplayLanguage: write });
  async function displaySettings() {
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    fireEvent.click(
      dialog.queryByRole("tab", { name: "Display" }) ??
        dialog.getByRole("button", { name: "Display" }),
    );
    return dialog;
  }
  await screen.findByRole("button", { name: "Team menu, Winter" });
  const winterSettings = await displaySettings();
  const trigger = await winterSettings.findByRole("button", {
    name: "Language English",
  });
  await waitFor(() => expect(trigger.getAttribute("aria-disabled")).toBeNull());
  fireEvent.click(trigger);
  const list = within(await screen.findByRole("listbox", { name: "Language" }));
  fireEvent.click(list.getByRole("option", { name: "Русский" }));
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  fireEvent.click(winterSettings.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Team menu, Winter" }));
  fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
  fireEvent.click(await screen.findByRole("button", { name: "Summer" }));
  await screen.findByRole("button", { name: "Team menu, Summer" });
  const summerSettings = await displaySettings();
  await summerSettings.findByText("Saving…");
  await act(async () => finishWrite());
  const check = await summerSettings.findByRole("button", {
    name: "Check “Language”",
  });
  expect(
    summerSettings
      .getByRole("button", { name: "Language English" })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  expect(write).toHaveBeenCalledOnce();
  fireEvent.click(check);
  await summerSettings.findByText("Сохранена настройка «Язык».");
  expect(document.documentElement.lang).toBe("ru");
  expect(write).toHaveBeenCalledOnce();
  fireEvent.click(summerSettings.getByRole("button", { name: "Закрыть" }));
  expect(screen.queryByText("Сохранена настройка «Язык».")).toBeNull();
});

test("the language save result waits while another settings picker is open", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account } = publishedConversation("Release ready");
  let refuseWrite!: () => void;
  const pendingWrite = new Promise<string>((_, reject) => {
    refuseWrite = () =>
      reject(new ResponseError(new Response(null, { status: 403 })));
  });
  const write = vi.fn(() => pendingWrite);
  Object.assign(account, { updateAccountDisplayLanguage: write });
  await openSyntheticDesign();
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Settings" }),
  );
  fireEvent.click(
    dialog.queryByRole("tab", { name: "Display" }) ??
      dialog.getByRole("button", { name: "Display" }),
  );
  const locale = await dialog.findByRole("button", {
    name: "Language English",
  });
  await waitFor(() => expect(locale.getAttribute("aria-disabled")).toBeNull());
  fireEvent.click(locale);
  const language = within(
    await screen.findByRole("listbox", { name: "Language" }),
  );
  fireEvent.click(language.getByRole("option", { name: "Русский" }));
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  fireEvent.click(
    dialog.getByRole("button", { name: /^Time (?:24|12)-hour/u }),
  );
  const time = within(await screen.findByRole("listbox", { name: "Time" }));
  await act(async () => refuseWrite());
  await act(async () => {
    await new Promise<void>((resolve) =>
      window.setTimeout(resolve, workspaceFeedbackDuration + 1),
    );
  });
  expect(dialog.queryByText("Couldn’t save “Language”.")).toBeNull();
  fireEvent.click(time.getByRole("option", { selected: true }));
  await dialog.findByText("Couldn’t save “Language”.");
}, 8000);

test.skipIf(!isAndroid)(
  "keeps the team icon check with the signed-in account across saved-server switches",
  async () => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const { account } = boot();
    account.readSavedTeamRoles.mockResolvedValue({
      systemRoles: "",
      definitions: [{ name: "writer", permissions: ["manage_team"] }],
    });
    const original = new AbortController();
    const choose = vi.fn().mockResolvedValue({ kind: "unconfirmed" });
    const readIcon = vi.fn().mockResolvedValue(0);
    const first = {
      ...account,
      readTeamProfile: vi.fn().mockResolvedValue({
        displayName: "Winter",
        description: "",
      }),
      chooseTeamIcon: choose,
      readTeamIconVersion: readIcon,
      lifetime: original.signal,
      close: vi.fn(async () => original.abort()),
    };
    const returning = {
      ...first,
      rid: 14,
      lifetime: new AbortController().signal,
    };
    const other = { ...returning, rid: 15 };
    type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
    vi.mocked(openAccountRestConnection).mockImplementation(
      async (url) =>
        (url === nested
          ? other
          : original.signal.aborted
            ? returning
            : first) as unknown as Connection,
    );

    async function teamSettings() {
      fireEvent.click(
        await screen.findByRole("button", { name: "Team menu, Winter" }),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Team settings" }),
      );
      const dialog = within(
        await screen.findByRole("dialog", { name: "Team settings" }),
      );
      await dialog.findByRole("button", { name: "Save" });
      return dialog;
    }

    async function switchSaved(url: string) {
      const picker = vi.mocked(useSystemPermalink).mock.results.at(-1)?.value;
      if (!picker) throw Error("Missing saved server selection");
      await act(async () => picker.selectSaved(url));
      await screen.findByRole("button", { name: "Settings" });
    }

    const initial = await teamSettings();
    fireEvent.click(initial.getByRole("button", { name: "Choose image" }));
    await initial.findByRole("button", { name: "Check" });
    fireEvent.click(initial.getByRole("button", { name: "Close" }));
    await switchSaved(nested);
    expect(first.close).toHaveBeenCalledOnce();
    const different = await teamSettings();
    expect(
      different.getByRole("button", { name: "Choose image" }),
    ).toBeTruthy();
    fireEvent.click(different.getByRole("button", { name: "Close" }));
    await switchSaved(base);
    const resumed = await teamSettings();
    fireEvent.click(await resumed.findByRole("button", { name: "Check" }));
    await resumed.findByText("This team has no icon.");
    expect(choose).toHaveBeenCalledOnce();
    expect(readIcon).toHaveBeenCalledOnce();
  },
);

test.skipIf(!isAndroid)(
  "an Android saved server resumes language confirmation on a new connection",
  async () => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const { account } = boot();
    const original = new AbortController();
    const returning = new AbortController();
    let storedLocale = "en";
    const write = vi.fn().mockRejectedValue(Error("Write reply lost"));
    const read = vi.fn(async () => storedLocale);
    const first = {
      ...account,
      lifetime: original.signal,
      close: vi.fn(async () => original.abort()),
      updateAccountDisplayLanguage: write,
      refreshAccountDisplayLanguage: read,
    };
    const next = {
      ...first,
      rid: 14,
      lifetime: returning.signal,
      close: vi.fn(async () => returning.abort()),
    };
    const other = {
      ...account,
      rid: 15,
      lifetime: new AbortController().signal,
    };
    type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
    vi.mocked(openAccountRestConnection).mockImplementation(
      async (url) =>
        (url === nested
          ? other
          : original.signal.aborted
            ? next
            : first) as unknown as Connection,
    );

    async function displaySettings() {
      fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
      const dialog = within(
        await screen.findByRole("dialog", { name: "Settings" }),
      );
      fireEvent.click(
        dialog.queryByRole("tab", { name: "Display" }) ??
          dialog.getByRole("button", { name: "Display" }),
      );
      return dialog;
    }
    async function switchSaved(url: string) {
      const picker = vi.mocked(useSystemPermalink).mock.results.at(-1)?.value;
      if (!picker) throw Error("Missing saved server selection");
      await act(async () => picker.selectSaved(url));
      await screen.findByRole("button", { name: "Settings" });
    }

    const initial = await displaySettings();
    const language = await initial.findByRole("button", {
      name: "Language English",
    });
    await waitFor(() =>
      expect(language.getAttribute("aria-disabled")).toBeNull(),
    );
    fireEvent.click(language);
    const list = within(
      await screen.findByRole("listbox", { name: "Language" }),
    );
    fireEvent.click(list.getByRole("option", { name: "Русский" }));
    await initial.findByRole("button", { name: "Check “Language”" });
    expect(write).toHaveBeenCalledOnce();
    await switchSaved(nested);
    expect(first.close).toHaveBeenCalledOnce();
    await switchSaved(base);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    const resumed = await displaySettings();
    const check = await resumed.findByRole("button", {
      name: "Check “Language”",
    });
    expect(
      resumed
        .getByRole("button", { name: "Language English" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    storedLocale = "ru";
    fireEvent.click(check);
    const confirmation = await resumed.findByText(
      "Сохранена настройка «Язык».",
    );
    expect(confirmation.classList.contains("settings-result")).toBe(true);
    expect(document.documentElement.lang).toBe("ru");
    expect(write).toHaveBeenCalledOnce();
  },
);

test("the account emoticon checkbox changes rendered posts while preserving the draft source", async () => {
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), {
      matches: query.includes("pointer: coarse"),
    }),
  );
  const message = "Release ready :) :D `:)` :tada:";
  const { account } = publishedConversation(message);
  const settings = await account.readWorkspaceSettings();
  const write = vi.fn(async ({ value }: { value: boolean }) => {
    account.readWorkspaceSettings.mockResolvedValue({
      ...settings,
      preferences: {
        ...settings.preferences,
        display: { ...settings.preferences.display, renderEmoticons: value },
      },
    });
    return true;
  });
  write.mockResolvedValueOnce(false);
  Object.assign(account, { updateAccountDisplaySetting: write });
  await openSyntheticDesign();
  const published = () => screen.getByText(/^Release ready/u);
  async function checkActions(expected: string) {
    const row = published().closest("article");
    if (!row) throw Error("Published message article missing");
    fireEvent.click(
      within(row).getByRole("button", {
        name: /Message actions/,
      }),
    );
    const actions = within(
      await screen.findByRole("dialog", { name: "Message actions" }),
    );
    expect(actions.getByText(/^Release ready/u).textContent).toBe(expected);
    fireEvent.click(actions.getByRole("button", { name: "Close" }));
  }
  await waitFor(() =>
    expect(published().textContent).toBe("Release ready 🙂 😄 :) 🎉"),
  );
  await checkActions("Release ready 🙂 😄 :) 🎉");

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Settings" }),
  );
  fireEvent.click(
    dialog.queryByRole("tab", { name: "Display" }) ??
      dialog.getByRole("button", { name: "Display" }),
  );
  const name = "Render emoticons as emojis";
  const checkbox = dialog.getByRole<HTMLInputElement>("checkbox", { name });
  expect(checkbox.checked).toBe(true);
  fireEvent.click(checkbox);
  await dialog.findByText(`Couldn’t save “${name}”.`);
  expect(checkbox.checked).toBe(true);
  expect(published().textContent).toBe("Release ready 🙂 😄 :) 🎉");
  fireEvent.click(checkbox);
  await dialog.findByText(`Saved “${name}”.`);
  expect(write).toHaveBeenLastCalledWith(
    { kind: "renderEmoticons", value: false },
    expect.any(AbortSignal),
  );
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  await waitFor(() =>
    expect(published().textContent).toBe("Release ready :) :D :) 🎉"),
  );
  await checkActions("Release ready :) :D :) 🎉");

  const field = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Design…",
  });
  const draft = "Draft :) `:)` :tada:";
  fireEvent.input(field, { target: { value: draft } });
  fireEvent.click(await screen.findByRole("button", { name: "Preview" }));
  const preview = await screen.findByRole("region", {
    name: "Message preview",
  });
  expect(preview.textContent).toBe("Draft :) :) 🎉");
  expect(field.value).toBe(draft);
});

test.each([
  "refusal",
  "readback",
  "queued read",
  "mismatch",
  "lost write",
] as const)(
  "settings keep parallel writes actionable after a %s",
  async (failure) => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const { account } = publishedConversation("Pending settings");
    const pending = new Map<string, (result: boolean) => void>();
    let loseResponse: (error: Error) => void = () => {};
    const write = vi.fn(
      (setting: { kind: string }) =>
        new Promise<boolean>((resolve, reject) => {
          if (setting.kind === "linkPreviews") loseResponse = reject;
          pending.set(setting.kind, resolve);
        }),
    );
    Object.assign(account, {
      updateAccountDisplaySetting: write,
      readOwnNotificationSettings: vi
        .fn()
        .mockResolvedValue({ desktop: "mention" }),
    });
    const settings = await account.readWorkspaceSettings();
    account.readWorkspaceSettings.mockResolvedValue({
      ...settings,
      server: { ...settings.server, linkPreviewsEnabled: true },
    });
    await openSyntheticDesign();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    fireEvent.click(
      dialog.queryByRole("tab", { name: "Display" }) ??
        dialog.getByRole("button", { name: "Display" }),
    );
    const previews = await dialog.findByRole<HTMLInputElement>("checkbox", {
      name: "Link previews",
    });
    const before = previews.checked;
    act(() => previews.focus());
    fireEvent.click(previews);
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(previews.getAttribute("aria-disabled")).toBe("true");
    expect(previews.checked).toBe(!before);
    expect(document.activeElement).toBe(previews);
    fireEvent.click(previews);
    expect(write).toHaveBeenCalledTimes(1);
    expect(previews.checked).toBe(!before);
    if (failure === "mismatch" || failure === "lost write") {
      await act(async () => {
        if (failure === "mismatch") pending.get("linkPreviews")?.(true);
        else loseResponse(new TypeError("Connection lost"));
      });
      await dialog.findByText("Couldn’t save “Link previews”.");
      expect(dialog.queryByText("Saved “Link previews”.")).toBeNull();
      expect(previews.checked).toBe(before);
      expect(previews.hasAttribute("aria-disabled")).toBe(false);
      return;
    }
    const clock = dialog.getByRole("button", { name: /^Time (?:24|12)-hour/u });
    fireEvent.click(clock);
    const useMilitaryTime = !clock.textContent?.includes("24-hour");
    const next = useMilitaryTime ? /24-hour/ : /12-hour/;
    fireEvent.click(await screen.findByRole("option", { name: next }));
    await waitFor(() => expect(pending.has("clock")).toBe(true));
    if (failure !== "refusal") {
      account.readWorkspaceSettings.mockResolvedValue({
        ...settings,
        server: { ...settings.server, linkPreviewsEnabled: true },
        preferences: {
          ...settings.preferences,
          display: {
            ...settings.preferences.display,
            useMilitaryTime,
            linkPreviews: failure === "queued read" ? !before : before,
          },
        },
      });
    }
    if (failure === "queued read") {
      const queue = createDirectoryReadQueue("concurrent");
      let finishRead: () => void = () => {};
      const hold = new Promise<void>((resolve) => {
        finishRead = resolve;
      });
      const reads = vi
        .fn<() => Promise<boolean>>()
        .mockImplementationOnce(async () => {
          await hold;
          return true;
        })
        .mockResolvedValue(true);
      const refresh = (
        signal?: AbortSignal,
        priority: "action" | "passive" = "action",
      ) => {
        if (!signal) throw Error("Missing signed read signal");
        return queue[priority](signal, reads);
      };
      account.refreshJoinedTeams.mockClear().mockImplementation(refresh);
      await act(async () => pending.get("linkPreviews")?.(true));
      await act(async () => pending.get("clock")?.(true));
      expect(account.refreshJoinedTeams).toHaveBeenCalledTimes(2);
      expect(reads).toHaveBeenCalledTimes(1);
      await act(async () => finishRead());
      expect(reads).toHaveBeenCalledTimes(2);
      expect(dialog.getByText("Saved “Time”.")).toBeTruthy();
      expect(dialog.getByText("Saved “Link previews”.")).toBeTruthy();
      expect(previews.hasAttribute("aria-disabled")).toBe(false);
      expect(dialog.queryByRole("button", { name: /^Check “/ })).toBeNull();
      return;
    }
    if (failure === "readback") {
      account.refreshJoinedTeams.mockResolvedValueOnce(false);
      await act(async () => pending.get("clock")?.(true));
      const check = await dialog.findByRole("button", { name: "Check “Time”" });
      expect(dialog.getByText("Saving…")).toBeTruthy();
      account.refreshJoinedTeams.mockResolvedValueOnce(true);
      fireEvent.click(check);
      await waitFor(() =>
        expect(
          dialog.queryByRole("button", { name: "Check “Time”" }),
        ).toBeNull(),
      );
      expect(document.activeElement?.className).toBe(
        "workspace-settings__panel",
      );
      await dialog.findByText("Saved “Time”.");
      expect(dialog.getByText("Saving…")).toBeTruthy();
      expect(previews.getAttribute("aria-disabled")).toBe("true");
      await act(async () => pending.get("linkPreviews")?.(false));
      return;
    }
    await act(async () => pending.get("linkPreviews")?.(false));
    expect(dialog.getByText("Couldn’t save “Link previews”.")).toBeTruthy();
    expect(dialog.getByText("Saving…")).toBeTruthy();
    await act(async () => pending.get("clock")?.(false));
    expect(dialog.getByText("Couldn’t save “Time”.")).toBeTruthy();
    expect(dialog.getByText("Couldn’t save “Link previews”.")).toBeTruthy();
    expect(previews.checked).toBe(before);
    expect(previews.hasAttribute("aria-disabled")).toBe(false);
  },
);
test.each([25, 40])(
  "Sidebar reports the signed limit %s after changing a custom limit",
  async (confirmedLimit) => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const { account } = publishedConversation("Signed sidebar limit");
    const baseline = await account.readWorkspaceSettings();
    const snapshot = (limit: number) => ({
      ...baseline,
      preferences: { ...baseline.preferences, limit },
    });
    account.readWorkspaceSettings.mockResolvedValue(snapshot(25));
    const write = vi.fn(async () => {
      account.readWorkspaceSettings.mockResolvedValue(snapshot(confirmedLimit));
      return true;
    });
    Object.assign(account, {
      updateSidebarDisplaySetting: write,
      readOwnNotificationSettings: vi
        .fn()
        .mockResolvedValue({ desktop: "mention" }),
    });
    await openSyntheticDesign();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    fireEvent.click(
      dialog.queryByRole("tab", { name: "Sidebar" }) ??
        dialog.getByRole("button", { name: "Sidebar" }),
    );
    fireEvent.click(
      await dialog.findByRole("button", { name: /Direct messages to show 25/ }),
    );
    fireEvent.click(await screen.findByRole("option", { name: "40" }));
    expect(
      await dialog.findByText(
        confirmedLimit === 40
          ? "Saved “Direct messages to show”."
          : "Couldn’t save “Direct messages to show”.",
      ),
    ).toBeTruthy();
    expect(
      dialog
        .getByRole("button", {
          name: new RegExp("Direct messages to show " + confirmedLimit),
        })
        .getAttribute("aria-disabled"),
    ).toBeNull();
    expect(write).toHaveBeenCalledOnce();
  },
);
test("the Settings gear reopens a confirmed notification choice while offline", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const { account } = publishedConversation("Account notification cache");
  const read = vi.fn().mockResolvedValue({ desktopNotificationSound: "Bing" });
  let finish!: () => void;
  const write = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ desktopNotificationSound: "Ripple" });
      }),
  );
  Object.assign(account, {
    readOwnNotificationSettings: read,
    updateOwnNotification: write,
  });
  await openSyntheticDesign();
  async function open() {
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    const notifications =
      dialog.queryByRole("tab", { name: "Notifications" }) ??
      dialog.getByRole("button", { name: "Notifications" });
    fireEvent.click(notifications);
    return dialog;
  }
  const first = await open();
  const audio = stubPlayback();
  fireEvent.click(await first.findByRole("button", { name: "Sound Bing" }));
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  expect(write).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(audio.play).toHaveBeenCalledOnce());
  fireEvent.click(first.getByRole("button", { name: "Close" }));
  expect(audio.pause).toHaveBeenCalledOnce();
  await act(async () => finish());
  online.mockReturnValue(false);
  act(() => window.dispatchEvent(new Event("offline")));
  const reopened = await open();
  expect(
    (
      await reopened.findByRole("button", { name: "Sound Ripple" })
    ).getAttribute("aria-disabled"),
  ).toBe("true");
  expect(read).toHaveBeenCalledOnce();
  expect(audio.urls).toEqual(["/sounds/notifications/ripple.mp3"]);
});

test.each(["Notifications", "Sign-in and security"] as const)(
  "returning to %s keeps signed details during verification and clears them after denial",
  async (name) => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const { account } = publishedConversation("Account settings");
    const notifications = vi.fn().mockResolvedValue({
      desktop: "mention",
      mentionKeys: "confirmed-keyword",
    });
    const security = vi
      .fn()
      .mockResolvedValue({ signIn: "email", accessTokens: true });
    Object.assign(account, {
      readOwnNotificationSettings: notifications,
      readOwnAccountSecurity: security,
    });
    await openSyntheticDesign();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    const details =
      name === "Notifications" ? "confirmed-keyword" : "Personal access tokens";
    function select(name: string) {
      const row =
        dialog.queryByRole("tab", { name }) ??
        dialog.queryByRole("button", { name });
      if (!row) throw Error("Missing settings section " + name);
      fireEvent.click(row);
    }
    select(name);
    await dialog.findByText(details);
    const back = () => {
      const button = dialog.queryByRole("button", { name: "Back" });
      if (button) fireEvent.click(button);
    };
    back();
    select("Display");
    let deny!: (error: Error) => void;
    const read = name === "Notifications" ? notifications : security;
    read.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          deny = reject;
        }),
    );
    back();
    select(name);
    expect(dialog.getByText(details)).toBeTruthy();
    await waitFor(() => expect(deny).toBeTypeOf("function"));
    await act(async () =>
      deny(new ResponseError(new Response(null, { status: 403 }))),
    );
    expect(dialog.queryByText(details)).toBeNull();
    expect(dialog.getByRole("button", { name: "Retry" })).toBeTruthy();
  },
);
test("the Settings shortcut returns focus to the composer and keeps the draft", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account } = publishedConversation("Keyboard settings");
  Object.assign(account, {
    readOwnNotificationSettings: vi
      .fn()
      .mockResolvedValue({ desktop: "mention" }),
  });
  await openSyntheticDesign();
  const editor = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Design…",
  });
  fireEvent.change(editor, { target: { value: "Continue editing" } });
  act(() => editor.focus());
  fireEvent.keyDown(editor, {
    key: "ö",
    code: "Comma",
    ctrlKey: !usesMacOSOverlay,
    metaKey: usesMacOSOverlay,
  });
  expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
  fireEvent.keyDown(editor, {
    key: ",",
    code: "KeyM",
    ctrlKey: !usesMacOSOverlay,
    metaKey: usesMacOSOverlay,
  });
  const dialog = within(
    await screen.findByRole("dialog", { name: "Settings" }),
  );
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  expect(document.activeElement).toBe(editor);
  expect(editor.value).toBe("Continue editing");
});

test.skipIf(isMobile)(
  "the Settings spelling preference reaches the live composer and survives reopening the window",
  async () => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const { account } = publishedConversation("Spelling settings");
    Object.assign(account, {
      readOwnNotificationSettings: vi
        .fn()
        .mockResolvedValue({ desktop: "mention" }),
    });
    await openSyntheticDesign();
    const opener = screen.getByRole("button", { name: "Settings" });
    async function spelling() {
      fireEvent.click(opener);
      const dialog = within(
        await screen.findByRole("dialog", { name: "Settings" }),
      );
      fireEvent.click(
        dialog.queryByRole("tab", { name: "Application" }) ??
          dialog.getByRole("button", { name: "Application" }),
      );
      return dialog.getByRole<HTMLInputElement>("checkbox", {
        name: "Check spelling",
      });
    }
    const initial = await spelling();
    const previous = initial.checked;
    try {
      fireEvent.click(initial);
      const frame = document.querySelector(".channels-frame");
      expect(frame?.getAttribute("spellcheck")).toBe(String(!previous));
      fireEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Close",
        }),
      );
      expect(document.activeElement).toBe(opener);
      expect((await spelling()).checked).toBe(!previous);
    } finally {
      localStorage.removeItem("ummka.spellcheck");
    }
  },
);
