import { deferred, mount } from "./workspace-thread-mount.test-utils.tsx";

// Install the native mocks before importing Tauri.

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import * as buildPlatform from "../build-platform";
import { isAndroid, isMobile, usesMacOSOverlay } from "../build-platform.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import * as updateClient from "../updates/client";
import type { NotificationReadingAddress } from "./use-account-post-observer.ts";
import { workspaceCommandModifier } from "./workspace-dom.test-utils.ts";
import {
  design,
  general,
  root,
  secondRoot,
  team,
  userId,
} from "./workspace-thread.test-utils.ts";
import {
  enterSearch,
  liveWorkspace,
} from "./workspace-thread-actions.test-utils.tsx";

test.skipIf(isMobile).each([true, false])(
  "only the visible conversation in the focused desktop window suppresses a post notice (collapsed %s)",
  async (collapsed) => {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("visible");
    const { account, openThread, target } = liveWorkspace(collapsed);
    await screen.findByText(root.message);
    const feed = document.querySelector<HTMLElement>(
      ".channels-conversation .timeline-scroll",
    );
    if (!feed) throw Error("Missing mounted channel");
    const box = new DOMRect(40, 50, 350, 600);
    const bounds = vi.spyOn(feed, "getBoundingClientRect").mockReturnValue(box);
    const address = {
      account: account.accountConnection,
      teamId: team.id,
      channelId: general,
      rootId: null,
    };
    const reading = (patch: Partial<NotificationReadingAddress> = {}) =>
      target().suppressDesktopNotification({ ...address, ...patch });

    // A parked timeline can precede the currently visible timeline.
    const parked = feed.cloneNode(false) as HTMLElement;
    parked.hidden = true;
    feed.before(parked);
    expect(reading()).toBe(true);
    for (const surface of [
      "pdf-reader media-viewer",
      "private-channel-access",
    ]) {
      const dialog = document.createElement("dialog");
      dialog.className = surface;
      document.body.append(dialog);
      dialog.showModal();
      expect(reading()).toBe(false);
      dialog.close();
      dialog.remove();
      expect(reading()).toBe(true);
    }
    expect(reading({ rootId: root.id })).toBe(!collapsed);
    expect(reading({ channelId: design })).toBe(false);
    expect(reading({ teamId: "z".repeat(26) })).toBe(false);
    expect(reading({ account: { ...address.account } })).toBe(false);
    expect(reading({ force: true })).toBe(false);
    focus.mockReturnValue(false);
    expect(reading()).toBe(false);
    focus.mockReturnValue(true);
    visibility.mockReturnValue("hidden");
    expect(reading()).toBe(false);
    visibility.mockReturnValue("visible");
    bounds.mockReturnValue(new DOMRect());
    expect(reading()).toBe(false);
    bounds.mockReturnValue(box);

    if (collapsed) {
      const pane = await openThread();
      const replies = within(pane).getByRole("region", { name: "Replies" });
      vi.spyOn(replies, "getBoundingClientRect").mockReturnValue(
        new DOMRect(420, 50, 350, 600),
      );
      expect(reading()).toBe(true);
      expect(reading({ rootId: root.id })).toBe(true);
      expect(reading({ rootId: secondRoot.id })).toBe(false);
      fireEvent.click(
        within(pane).getByRole("button", { name: "Close thread" }),
      );
      await waitFor(() => expect(reading({ rootId: root.id })).toBe(false));
    }

    const selected = target();
    account.unmount();
    expect(selected.signal.aborted).toBe(true);
    expect(selected.suppressDesktopNotification(address)).toBe(false);
    if (collapsed) {
      const another = liveWorkspace(collapsed);
      await screen.findByText(root.message);
      expect(another.account.rid).toBe(account.rid);
      expect(another.target().suppressDesktopNotification(address)).toBe(false);
    }
  },
);

test.skipIf(buildPlatform.targetPlatform !== "linux")(
  "Linux opens Channels with decorative desktop and compact marks before search",
  async () => {
    mount(true);
    await screen.findByRole("textbox", { name: "Message #General…" });
    const bar = document.querySelector(".channels-bar");
    const logo = bar?.querySelector(".channels-linux-lockup");
    expect(logo?.getAttribute("src")).toContain("lockup-small.svg");
    expect(logo?.getAttribute("alt")).toBe("");
    expect(logo?.nextElementSibling?.getAttribute("src")).toContain(
      "ummka-small.svg",
    );
    expect(logo?.nextElementSibling?.getAttribute("alt")).toBe("");
    expect(logo?.closest("button, a, [tabindex]")).toBeNull();
    expect(bar?.hasAttribute("data-tauri-drag-region")).toBe(false);
  },
);

test("the desktop Find shortcut focuses the scoped query and preserves its draft", async () => {
  const command = buildPlatform.targetPlatform === "darwin";
  vi.spyOn(buildPlatform, "usesMacOSOverlay", "get").mockReturnValue(!command);
  const account = mount(true);
  const composer = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  const shortcut = {
    code: "KeyF",
    key: "а",
    metaKey: command,
    ctrlKey: !command,
  };
  composer.focus();
  for (const modifiers of [
    { altKey: true },
    { metaKey: true, ctrlKey: true },
    { metaKey: !command, ctrlKey: command },
    { isComposing: true },
  ]) {
    expect(fireEvent.keyDown(composer, { ...shortcut, ...modifiers })).toBe(
      true,
    );
  }
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(fireEvent.keyDown(composer, shortcut)).toBe(!buildPlatform.isDesktop);
  if (!buildPlatform.isDesktop) {
    expect(screen.queryByRole("dialog")).toBeNull();
    return;
  }
  const field = await screen.findByRole<HTMLInputElement>("combobox", {
    name: "Search messages",
  });
  expect(field.value).toBe("in:General ");
  fireEvent.change(field, { target: { value: "in:General shipped" } });
  const submit = within(screen.getByRole("dialog")).getByRole("button", {
    name: "Search",
  });
  submit.focus();
  fireEvent.keyDown(submit, { ...shortcut, repeat: true });
  expect(document.activeElement).toBe(submit);
  fireEvent.keyDown(submit, shortcut);
  expect(document.activeElement).toBe(field);
  expect(field.value).toBe("in:General shipped");
  fireEvent.keyDown(field, { key: "Escape" });
  expect(document.activeElement).toBe(composer);
  expect(account.readPostSearchPage).not.toHaveBeenCalled();
});

test("the conversation shortcut leaves Quick Switch in control", async () => {
  const command = buildPlatform.targetPlatform === "darwin";
  vi.spyOn(buildPlatform, "usesMacOSOverlay", "get").mockReturnValue(!command);
  mount(true, true);
  const trigger = await screen.findByRole("button", { name: "Find a channel" });
  expect(trigger.getAttribute("aria-keyshortcuts")).toBe(
    command ? "Meta+K" : "Control+K",
  );
  expect(trigger.querySelector("kbd")?.textContent).toBe(
    command ? "⌘K" : "Ctrl+K",
  );
  fireEvent.keyDown(trigger, {
    code: "KeyK",
    metaKey: !command,
    ctrlKey: command,
  });
  expect(screen.queryByRole("dialog", { name: "Find a channel" })).toBeNull();
  fireEvent.keyDown(trigger, {
    code: "KeyK",
    metaKey: command,
    ctrlKey: !command,
  });
  const chooser = await screen.findByRole("dialog", { name: "Find a channel" });
  const field = within(chooser).getByRole("combobox");
  fireEvent.keyDown(field, {
    code: "KeyF",
    key: "F",
    shiftKey: true,
    ...workspaceCommandModifier(),
  });
  expect(screen.getAllByRole("dialog")).toEqual([chooser]);
  expect(document.activeElement).toBe(field);
});
test.each([
  ["public", {}, "General"],
  ["private", { privateChannel: true }, "General"],
  ["direct", { direct: "D" as const }, general],
  ["group", { direct: "G" as const }, general],
] as const)(
  "the %s conversation opens the same scoped editor from its header and keyboard",
  async (_kind, options, value) => {
    const account = mount(true, true, options);
    const opener = await screen.findByRole("button", {
      name: "Search in this conversation",
    });
    const composer = await screen.findByRole<HTMLTextAreaElement>("textbox");
    fireEvent.change(composer, { target: { value: "local message draft" } });
    opener.focus();
    fireEvent.click(opener);
    const terms = await screen.findByRole<HTMLInputElement>("combobox", {
      name: "Search messages",
    });
    expect(terms.value).toBe(`in:${value} `);
    expect(document.activeElement).toBe(terms);
    fireEvent.keyDown(terms, { key: "Escape" });
    expect(document.activeElement).toBe(opener);
    composer.focus();
    const shortcut = {
      code: "KeyF",
      key: "F",
      shiftKey: true,
      metaKey: usesMacOSOverlay,
      ctrlKey: !usesMacOSOverlay,
    };
    fireEvent.keyDown(composer, { ...shortcut, isComposing: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(composer, shortcut);
    const keyboard = await screen.findByRole<HTMLInputElement>("combobox", {
      name: "Search messages",
    });
    expect(keyboard.value).toBe(`in:${value} `);
    fireEvent.change(keyboard, { target: { value: "on:2024-02-2" } });
    await screen.findByRole("listbox");
    fireEvent.keyDown(keyboard, shortcut);
    expect(document.activeElement).toBe(keyboard);
    expect(keyboard.value).toBe("on:2024-02-2");
    fireEvent.keyDown(keyboard, { key: "Escape" });
    fireEvent.keyDown(keyboard, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(composer);
    expect(composer.value).toBe("local message draft");
    expect(account.readPostSearchPage).not.toHaveBeenCalled();
  },
);

test.each([
  ["automatic", "true", undefined, "11:45 PM", "Wednesday, July 1"],
  ["manual", "false", undefined, "9:45 AM", "Thursday, July 2"],
  [
    "manual without display preferences",
    "false",
    null,
    "9:45 AM",
    "Thursday, July 2",
  ],
] as const)(
  "cold offline startup applies the time zone at midnight (%s)",
  async (_, useAutomaticTimezone, quickReactions, expectedClock, expectedDay) => {
    const at = Date.UTC(2026, 6, 1, 23, 45);
    const text = "Cached midnight timestamp";
    mount(true, false, {
      quickReactions,
      displayTimezone: {
        value: null,
        deviceZone: "UTC",
        refresh: vi.fn(),
        readFailed: false,
        retryRead: vi.fn(),
      },
      additionalProfiles: [
        channelProfile({
          id: userId,
          username: "reader",
          timezone: {
            useAutomaticTimezone,
            automaticTimezone: "Asia/Vladivostok",
            manualTimezone: "Asia/Vladivostok",
          },
        }),
      ],
      additionalPosts: [
        {
          ...root,
          id: "z".repeat(26),
          createAt: at,
          updateAt: at,
          message: text,
          messageSource: null,
          rootId: null,
        },
      ],
    });
    const post = (await screen.findByText(text)).closest("article");
    expect(post?.querySelector("time")?.textContent).toBe(expectedClock);
    expect(screen.getByText(expectedDay)).toBeTruthy();
  },
);

test("macOS update menu keeps the workspace draft", async ({ skip }) => {
  if (!buildPlatform.usesMacOSOverlay) skip();
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("innerHeight", 800);
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const support = vi
    .spyOn(buildPlatform, "updatesFromGitHub", "get")
    .mockReturnValue(true);
  const menu = vi
    .spyOn(updateClient, "nativeUpdateMenu")
    .mockReturnValue(() => {});
  const check = vi.spyOn(updateClient, "checkUpdate").mockResolvedValue(null);
  onTestFinished(() => {
    support.mockRestore();
    menu.mockRestore();
    check.mockRestore();
  });
  mount(true, true, { updateReady: true });
  await screen.findByRole("button", { name: "Settings" });
  await waitFor(() => expect(menu.mock.calls.length).toBeGreaterThan(0));
  const open = menu.mock.calls.at(-1)?.[1];
  if (!open) throw Error("Missing native menu");
  const composer = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: /Message #General/,
  });
  fireEvent.change(composer, { target: { value: "Keep this draft" } });
  composer.focus();
  await act(async () => open());
  const card = within(
    await screen.findByRole("region", { name: "Ummka updates" }),
  );
  await card.findByText(/up to date/);
  expect(screen.queryByRole("dialog")).toBeNull();
  const checked = check.mock.calls.length;
  await act(async () => open());
  expect(check).toHaveBeenCalledTimes(checked + 1);
  fireEvent.click(
    card.getByRole("button", { name: "Hide until the next check" }),
  );
  expect(document.activeElement).toBe(composer);
  expect(composer.value).toBe("Keep this draft");
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const settings = await screen.findByRole("dialog");
  const closeSettings = within(settings).getByRole("button", { name: "Close" });
  closeSettings.focus();
  closeSettings.blur();
  expect(document.activeElement).toBe(document.body);
  await act(async () => open());
  const nested = await within(settings).findByRole("region", {
    name: "Ummka updates",
  });
  expect(
    within(settings).queryByRole("heading", { name: "Version and updates" }),
  ).toBeNull();
  const form = within(settings);
  fireEvent.click(
    form.queryByRole("tab", { name: "Sidebar" }) ??
      form.getByRole("button", { name: "Sidebar" }),
  );
  const trigger = form.getByRole("button", { name: /Direct messages to show/ });
  const incoming = deferred<updateClient.Offer>();
  check.mockReturnValueOnce(incoming.promise);
  await act(async () => {
    void open();
  });
  fireEvent.click(trigger);
  const list = await screen.findByRole("listbox", {
    name: "Direct messages to show",
  });
  await act(async () =>
    incoming.resolve({ version: "0.1.8", downloaded: false }),
  );
  const picker = list.closest("dialog");
  if (!picker) throw Error("Missing picker dialog");
  await within(picker).findByRole("button", { name: "Download" });
  fireEvent.keyDown(list, { key: "Tab" });
  const download = await form.findByRole("button", { name: "Download" });
  expect(document.activeElement).toBe(trigger);
  download.focus();
  expect(document.activeElement).toBe(download);
  fireEvent.click(within(settings).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(nested.isConnected).toBe(false));
  expect(
    await screen.findByRole("region", { name: "Ummka updates" }),
  ).toBeTruthy();
});
test("Settings keeps inline install progress reachable until the native installer settles", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const support = vi
    .spyOn(buildPlatform, "updatesFromGitHub", "get")
    .mockReturnValue(true);
  const mac = vi
    .spyOn(buildPlatform, "usesMacOSOverlay", "get")
    .mockReturnValue(!isAndroid);
  const menu = vi
    .spyOn(updateClient, "nativeUpdateMenu")
    .mockReturnValue(() => {});
  const check = vi
    .spyOn(updateClient, "checkUpdate")
    .mockResolvedValue({ version: "0.1.6", downloaded: true });
  const handoff = deferred<"installer">();
  const install = vi
    .spyOn(updateClient, "installUpdate")
    .mockReturnValue(handoff.promise);
  onTestFinished(() => {
    support.mockRestore();
    mac.mockRestore();
    menu.mockRestore();
    check.mockRestore();
    install.mockRestore();
  });
  mount(true, true, { updateReady: true });
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  const form = await screen.findByRole("dialog");
  const dialog = within(form);
  fireEvent.click(
    dialog.queryByRole("tab", { name: "Application" }) ??
      dialog.getByRole("button", { name: "Application" }),
  );
  fireEvent.click(
    await dialog.findByRole("button", {
      name: isAndroid ? "Install" : "Restart",
    }),
  );
  await dialog.findByText("Installing update…");
  const close = dialog.getByRole<HTMLButtonElement>("button", {
    name: "Close",
  });
  expect(close.disabled).toBe(true);
  fireEvent.click(close);
  fireEvent(form, new Event("cancel", { cancelable: true }));
  expect(form.isConnected).toBe(true);
  expect(screen.queryByRole("region", { name: "Ummka updates" })).toBeNull();
  await act(async () => handoff.resolve("installer"));
  expect(close.disabled).toBe(false);
  fireEvent.click(close);
  expect(form.isConnected).toBe(false);
});

test("the full-screen drawer covers update actions and a running install locks the drawer", async () => {
  const support = vi
    .spyOn(buildPlatform, "updatesFromGitHub", "get")
    .mockReturnValue(true);
  const overlay = vi
    .spyOn(buildPlatform, "usesMacOSOverlay", "get")
    .mockReturnValue(!isAndroid);
  const menu = vi
    .spyOn(updateClient, "nativeUpdateMenu")
    .mockReturnValue(() => {});
  const check = vi
    .spyOn(updateClient, "checkUpdate")
    .mockResolvedValue({ version: "0.1.6", downloaded: true });
  const handoff = deferred<"installer" | "restarting">();
  const install = vi
    .spyOn(updateClient, "installUpdate")
    .mockReturnValue(handoff.promise);
  onTestFinished(() => {
    support.mockRestore();
    overlay.mockRestore();
    menu.mockRestore();
    check.mockRestore();
    install.mockRestore();
  });
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("innerHeight", 840);
  const account = mount(true, true, { updateReady: true });
  await screen.findByText(root.message);
  const action = await screen.findByRole("button", {
    name: isAndroid ? "Install" : "Restart",
  });
  const notice = action.closest("section");
  const { panel } = await enterSearch();
  const row = await within(panel).findByRole("button", {
    name: "Found in search",
  });
  expect(notice?.hasAttribute("inert")).toBe(true);
  expect(
    screen.queryByRole("button", { name: isAndroid ? "Install" : "Restart" }),
  ).toBeNull();
  if (!isAndroid) {
    const native = menu.mock.calls.at(-1)?.[1];
    if (!native) throw Error("Missing native menu");
    row.focus();
    await act(async () => native());
    const restart = screen.getByRole("button", { name: "Restart" });
    expect(notice?.hasAttribute("inert")).toBe(false);
    expect(notice?.hasAttribute("data-foreground-overlay")).toBe(true);
    restart.focus();
    expect(document.activeElement).toBe(restart);
    expect(row.isConnected).toBe(true);
  }
  vi.stubGlobal("innerWidth", 1300);
  vi.stubGlobal("innerHeight", 900);
  fireEvent.resize(window);
  expect(notice?.hasAttribute("inert")).toBe(false);
  fireEvent.click(action);
  await waitFor(() => expect(install).toHaveBeenCalledOnce());
  expect(
    row.closest<HTMLElement>(".search-drawer-layer")?.hasAttribute("inert"),
  ).toBe(true);
  expect(fireEvent.click(row)).toBe(false);
  expect(account.readPostDestination).not.toHaveBeenCalled();
  vi.stubGlobal("innerWidth", 390);
  fireEvent.resize(window);
  expect(notice?.hasAttribute("inert")).toBe(false);
  expect(row.closest<HTMLElement>(".search-drawer-layer")?.hidden).toBe(true);
  await act(async () =>
    handoff.resolve(isAndroid ? "installer" : "restarting"),
  );
});
