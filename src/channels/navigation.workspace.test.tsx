import {
  findChannelShortcut,
  nativeBack,
  resizeWorkspace,
} from "./navigation.test-utils.ts";

// Install the native mocks before importing the application.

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
import { ResponseError } from "../../vendor/mattermost/index.js";
import { App } from "../App.tsx";
import * as androidMotion from "../appearance/android-screen-motion.ts";
import { isAndroid, isMobile } from "../build-platform.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { getDeviceLaunchContext } from "../mattermost/device-launch.ts";
import { listInstallations } from "../mattermost/installation-registry.ts";
import {
  getCurrentAccountId,
  openAccountRestConnection,
} from "../mattermost/native-rest.ts";
import { compactScreenMotion } from "./android-screen-motion.test-utils.ts";
import {
  design,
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
