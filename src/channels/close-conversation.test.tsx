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
import { isAndroid } from "../build-platform.ts";
import {
  listInstallations,
  readInstallationSelection,
} from "../mattermost/installation-registry.ts";
import { getCurrentAccountId } from "../mattermost/native-rest.ts";
import { ConversationVisibilityError } from "../mattermost/stored-conversation-visibility.ts";
import { watchSystemChannelsLinks } from "../mattermost/system-channels-links.ts";
import type {
  SidebarSelection,
  SidebarSelectionDestination,
} from "../mattermost/team-sidebar.ts";
import { sidebarPreferences } from "../mattermost/workspace-preferences.ts";
import {
  user as accountId,
  design,
  fixture,
  home,
  other,
  root,
  summer,
  winter,
} from "./navigation-app.test-utils.tsx";

vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async () => ({ unregister: vi.fn() })),
}));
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
    async (_navigate, _failure, _signal, observers) => {
      observers?.onEmpty?.();
      return { retry: vi.fn(), dismiss: vi.fn() };
    },
  ),
}));

const close = "Close conversation";
const closeGroup = "Close group conversation";
const checking = "Checking whether the conversation closed…";
const pending = "Closing conversation…";
const check = "Check whether the conversation closed";
const busy = "Another window is changing the visibility of this conversation.";
const retryOpen = "Retry opening the conversation";
const checkOpen = "Check visibility";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function start(width = 1180, last = false) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: () => void) {}
      observe(node: HTMLElement) {
        if (
          !node.classList.contains("workspace-window") &&
          !node.classList.contains("channels-frame")
        )
          return;
        Object.defineProperty(node, "clientWidth", {
          configurable: true,
          get: () => width,
        });
        this.callback();
      }
      unobserve() {}
      disconnect() {}
    },
  );
  const { account, view } = fixture({
    homeKind: "G",
    homeName: "g".repeat(40),
    preferences: sidebarPreferences(accountId, [
      {
        userId: accountId,
        category: "group_channel_show",
        name: home,
        value: "true",
      },
    ]),
  });
  let selection: SidebarSelection = {
    kind: "channel",
    channelId: home,
    version: "v0",
  };
  let sequence = 0;
  let visibility = "true";
  const readSettings = account.readWorkspaceSettings.getMockImplementation();
  account.readWorkspaceSettings.mockImplementation(async () => {
    const snapshot = await readSettings?.();
    return {
      ...snapshot,
      preferences: sidebarPreferences(accountId, [
        {
          userId: accountId,
          category: "group_channel_show",
          name: home,
          value: visibility,
        },
      ]),
    };
  });
  const selectionVersion = () => `v${++sequence}`;
  const readSidebar = account.readTeamSidebar.getMockImplementation();
  account.readTeamSidebar.mockImplementation(async (team) => {
    const fresh = await readSidebar?.(team);
    if (!fresh) return null;
    if (team !== winter) return fresh;
    return {
      ...fresh,
      data: last
        ? {
            ...fresh.data,
            channels: fresh.data.channels.filter(({ id }) => id === home),
          }
        : fresh.data,
      selection,
      selectedChannel:
        selection.kind === "channel" ? selection.channelId : null,
    };
  });
  account.selectSidebarChannel.mockImplementation(async (_team, id) => {
    const { version: _version, ...previous } = selection;
    selection = { kind: "channel", channelId: id, version: selectionVersion() };
    return { previous, version: selection.version };
  });
  const operations = {
    firstReadableChannel: vi
      .fn<
        (
          channels: string[],
          collapsedThreads: boolean,
        ) => Promise<string | null>
      >()
      .mockResolvedValue(null),
    closeKnownConversation: vi.fn(
      async (
        _team: string,
        _id: string,
        _signal?: AbortSignal,
      ): Promise<"confirmed"> => "confirmed",
    ),
    reopenKnownConversation: vi.fn(
      async (
        _team: string,
        _id: string,
        _signal?: AbortSignal,
      ): Promise<"confirmed" | "alreadyShown"> => "confirmed",
    ),
    readKnownConversationVisibility: vi.fn(
      async (
        _team: string,
        _id: string,
        _signal?: AbortSignal,
      ): Promise<"open" | "closed"> => "closed",
    ),
    replaceSidebarSelection: vi.fn(
      async (
        _team: string,
        version: string,
        dest: SidebarSelectionDestination,
      ) => {
        if (selection.version !== version) return false;
        selection = { ...dest, version: selectionVersion() };
        return true;
      },
    ),
  };
  Object.assign(account, {
    ...operations,
    async closeKnownConversation(
      team: string,
      id: string,
      signal?: AbortSignal,
    ) {
      const result = await operations.closeKnownConversation(team, id, signal);
      signal?.throwIfAborted();
      visibility = "false";
      return result;
    },
    async reopenKnownConversation(
      team: string,
      id: string,
      signal?: AbortSignal,
    ) {
      const result = await operations.reopenKnownConversation(team, id, signal);
      signal?.throwIfAborted();
      visibility = "true";
      return result;
    },
    async readKnownConversationVisibility(
      team: string,
      id: string,
      signal?: AbortSignal,
    ) {
      const result = await operations.readKnownConversationVisibility(
        team,
        id,
        signal,
      );
      signal?.throwIfAborted();
      visibility = result === "open" ? "true" : "false";
      return result;
    },
  });
  return {
    ...operations,
    account,
    view,
    selected: () => selection,
    selectElsewhere(id: string) {
      selection = {
        kind: "channel",
        channelId: id,
        version: selectionVersion(),
      };
    },
  };
}

const rowMenu = () => screen.findByRole("button", { name: "Actions for Home" });
const quick = () =>
  screen.findByRole("button", { name: "Conversation actions" });
const item = (text: string) =>
  within(screen.getByRole("dialog")).getByRole("button", {
    name: text,
  });
const room = async (name: string) =>
  within(
    await screen.findByRole("navigation", { name: "Channels" }),
  ).findByRole("button", { name });

async function closeFromRow() {
  fireEvent.click(await rowMenu());
  fireEvent.click(item(close));
}

async function findHome() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Find a channel" }),
  );
  const dialog = within(screen.getByRole("dialog", { name: "Find a channel" }));
  fireEvent.change(dialog.getByRole("combobox"), { target: { value: "Home" } });
  fireEvent.click(await dialog.findByRole("option", { name: /Home/ }));
  return screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: /Message.*Home/,
  });
}

async function hideHome() {
  await closeFromRow();
  await screen.findByText("Conversation closed");
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Actions for Home" }),
    ).toBeNull(),
  );
}

test("slow desktop refusal preserves the conversation, draft, and focused action across duplicate presses", async () => {
  const account = start();
  const held = deferred<"confirmed">();
  account.closeKnownConversation.mockReturnValueOnce(held.promise);
  const user = userEvent.setup();
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: /Message.*Home/,
  });
  fireEvent.change(field, { target: { value: "An unsent group draft" } });
  const opener = await rowMenu();
  opener.focus();
  await user.keyboard("{Enter}");
  item(close).focus();
  await user.keyboard("{Enter}");
  await waitFor(() =>
    expect(account.closeKnownConversation).toHaveBeenCalledOnce(),
  );
  fireEvent.click(opener);
  const waiting = item(pending);
  expect(waiting.getAttribute("aria-busy")).toBe("true");
  expect(waiting.getAttribute("aria-disabled")).toBe("true");
  waiting.focus();
  await user.keyboard("{Enter}{Enter}");
  fireEvent.click(waiting);
  expect(account.closeKnownConversation).toHaveBeenCalledExactlyOnceWith(
    winter,
    home,
    expect.any(AbortSignal),
  );
  expect(field.value).toBe("An unsent group draft");
  await act(async () =>
    held.reject(
      new ResponseError(
        new Response(
          JSON.stringify({
            id: "api.context.permissions.app_error",
            status_code: 403,
          }),
          { status: 403 },
        ),
      ),
    ),
  );
  await screen.findByText(
    "The server rejected the request. The conversation is still open.",
  );
  expect(item(close)).toBe(waiting);
  expect(document.activeElement).toBe(waiting);
  expect(account.readKnownConversationVisibility).not.toHaveBeenCalled();
  expect(account.replaceSidebarSelection).not.toHaveBeenCalled();
  expect(field.value).toBe("An unsent group draft");
});

test("an unknown outcome automatically reads once and a manual check only repeats the read", async () => {
  const account = start();
  const held = deferred<"open" | "closed">();
  account.closeKnownConversation.mockRejectedValueOnce(
    new TypeError("Interrupted response"),
  );
  account.readKnownConversationVisibility.mockReturnValueOnce(held.promise);
  await closeFromRow();
  await waitFor(() =>
    expect(account.readKnownConversationVisibility).toHaveBeenCalledOnce(),
  );
  fireEvent.click(await rowMenu());
  expect(item(checking).getAttribute("aria-busy")).toBe("true");
  await act(async () =>
    held.reject(new ResponseError(new Response(null, { status: 400 }))),
  );
  await screen.findByText("Could not confirm whether the conversation closed");
  fireEvent.click(item(check));
  await screen.findByText("Conversation closed");
  await waitFor(() =>
    expect(account.selected()).toMatchObject({ kind: "channel" }),
  );
  expect(account.closeKnownConversation).toHaveBeenCalledOnce();
  expect(account.readKnownConversationVisibility).toHaveBeenCalledTimes(2);
  expect(account.replaceSidebarSelection).toHaveBeenCalledExactlyOnceWith(
    winter,
    "v0",
    expect.objectContaining({ kind: "channel" }),
  );
  expect(account.replaceSidebarSelection.mock.calls[0][2]).not.toEqual({
    kind: "channel",
    channelId: home,
  });
});

test("signed open after a lost response restores the close control and leaves selection untouched", async () => {
  const account = start();
  account.closeKnownConversation.mockRejectedValueOnce(
    new TypeError("Interrupted response"),
  );
  account.readKnownConversationVisibility.mockResolvedValueOnce("open");
  await closeFromRow();
  await screen.findByText("The conversation is still open");
  fireEvent.click(await rowMenu());
  expect(item(close).getAttribute("aria-disabled")).toBeNull();
  expect(account.replaceSidebarSelection).not.toHaveBeenCalled();
});

test("a server receipt that could not be stored automatically checks once without repeating its PUT", async () => {
  const account = start();
  account.closeKnownConversation.mockRejectedValueOnce(
    new ConversationVisibilityError("notStored", false, "closed"),
  );
  const recheck = deferred<"closed">();
  account.readKnownConversationVisibility.mockReturnValueOnce(recheck.promise);
  await closeFromRow();
  await screen.findByText(checking);
  expect(screen.queryByText(/The response was lost/)).toBeNull();
  await act(async () => recheck.resolve("closed"));
  await screen.findByText("Conversation closed");
  expect(account.closeKnownConversation).toHaveBeenCalledOnce();
  expect(account.readKnownConversationVisibility).toHaveBeenCalledOnce();
});

test("a busy close preserves the current editor and requires an explicit new write", async () => {
  const account = start();
  const original = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: /Message.*Home/,
  });
  account.closeKnownConversation.mockRejectedValueOnce(
    new ConversationVisibilityError("busy", false),
  );
  await closeFromRow();
  await screen.findByText(busy);
  expect(account.readKnownConversationVisibility).not.toHaveBeenCalled();
  expect(account.replaceSidebarSelection).not.toHaveBeenCalled();
  expect(original.isConnected).toBe(true);
  fireEvent.click(await rowMenu());
  const retry = item("Retry closing the conversation");
  retry.focus();
  await userEvent.setup().keyboard("{Enter}");
  await screen.findByText("Conversation closed");
  expect(account.closeKnownConversation).toHaveBeenCalledTimes(2);
  expect(account.readKnownConversationVisibility).not.toHaveBeenCalled();
});

test("quick switch opens a busy conversation locally and writes again only on the explicit retry", async () => {
  const account = start();
  await hideHome();
  account.account.refreshJoinedTeams.mockClear();
  account.reopenKnownConversation.mockRejectedValueOnce(
    new ConversationVisibilityError("busy", false),
  );
  const original = await findHome();
  await screen.findByText(busy);
  expect(document.activeElement).toBe(original);
  expect(account.readKnownConversationVisibility).not.toHaveBeenCalled();
  expect(account.account.refreshJoinedTeams).not.toHaveBeenCalled();
  fireEvent.click(await room("Third channel"));
  await screen.findByRole("textbox", { name: /Message.*Third channel/ });
  const returned = await findHome();
  expect(account.reopenKnownConversation).toHaveBeenCalledOnce();
  const retry = await screen.findByRole("button", { name: retryOpen });
  retry.focus();
  await userEvent.setup().keyboard("{Enter}");
  await waitFor(() => expect(retry.isConnected).toBe(false));
  expect(document.activeElement).toBe(returned);
  expect(account.reopenKnownConversation).toHaveBeenCalledTimes(2);
  expect(account.readKnownConversationVisibility).not.toHaveBeenCalled();
  expect(account.account.refreshJoinedTeams).not.toHaveBeenCalled();
});

test.each([
  new ConversationVisibilityError("notStored", false, "open"),
  new TypeError("Response lost"),
])(
  "opening with an ambiguous result repeats only its exact read (%s)",
  async (error) => {
    const account = start();
    await hideHome();
    account.account.refreshJoinedTeams.mockClear();
    account.reopenKnownConversation.mockRejectedValueOnce(error);
    account.readKnownConversationVisibility.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 400 })),
    );
    const read = deferred<"open">();
    account.readKnownConversationVisibility.mockReturnValueOnce(read.promise);
    const editor = await findHome();
    const retry = await screen.findByRole("button", { name: checkOpen });
    expect(document.activeElement).toBe(editor);
    expect(editor.value).toBe("Original unfinished draft");
    expect(
      account.readKnownConversationVisibility,
    ).toHaveBeenCalledExactlyOnceWith(winter, home, expect.any(AbortSignal));
    retry.focus();
    const user = userEvent.setup();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: checkOpen })).toBe(retry);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    await user.keyboard("{Enter}");
    expect(account.readKnownConversationVisibility).toHaveBeenCalledTimes(2);
    await act(async () => read.resolve("open"));
    await waitFor(() => expect(retry.isConnected).toBe(false));
    expect(document.activeElement).toBe(editor);
    expect(editor.value).toBe("Original unfinished draft");
    expect(account.reopenKnownConversation).toHaveBeenCalledOnce();
    expect(account.account.refreshJoinedTeams).not.toHaveBeenCalled();
    fireEvent.click(await room("Third channel"));
    await screen.findByRole("textbox", { name: /Message.*Third channel/ });
    expect(await rowMenu()).toBeTruthy();
  },
);

test("a late successful reopen refreshes visibility without moving the next editor or reading the whole catalog", async () => {
  const account = start();
  await hideHome();
  account.account.refreshJoinedTeams.mockClear();
  const held = deferred<"confirmed">();
  account.reopenKnownConversation.mockReturnValueOnce(held.promise);
  await findHome();
  await screen.findByText("Returning the conversation to the list…");
  fireEvent.click(await room("Third channel"));
  const next = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: /Message.*Third channel/,
  });
  next.focus();
  fireEvent.change(next, { target: { value: "My current draft" } });
  await act(async () => held.resolve("confirmed"));
  await rowMenu();
  expect(document.activeElement).toBe(next);
  expect(next.isConnected && next.value).toBe("My current draft");
  expect(account.reopenKnownConversation).toHaveBeenCalledOnce();
  expect(account.readKnownConversationVisibility).not.toHaveBeenCalled();
  expect(account.account.refreshJoinedTeams).not.toHaveBeenCalled();
});

test("a busy mobile close needs a new confirmation before repeating the write", async () => {
  const account = start(390);
  account.closeKnownConversation.mockRejectedValueOnce(
    new ConversationVisibilityError("busy", false),
  );
  const trigger = await quick();
  fireEvent.click(trigger);
  fireEvent.click(item(closeGroup));
  fireEvent.click(item("Close"));
  await screen.findByText(busy);
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  fireEvent.click(item("Retry closing the conversation"));
  const dialog = screen.getByRole("dialog", { name: "Close conversation?" });
  expect(account.closeKnownConversation).toHaveBeenCalledOnce();
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(document.activeElement).toBe(item("Retry closing the conversation"));
  fireEvent.click(item("Retry closing the conversation"));
  fireEvent.click(item("Close"));
  await screen.findByText("Conversation closed");
  expect(account.closeKnownConversation).toHaveBeenCalledTimes(2);
  expect(account.readKnownConversationVisibility).not.toHaveBeenCalled();
});

test("a reopen already reconciled natively asks for a manual read, then permits a write only after a confirmed closed value", async () => {
  const account = start();
  await hideHome();
  account.account.refreshJoinedTeams.mockClear();
  account.reopenKnownConversation.mockRejectedValueOnce(
    new ConversationVisibilityError("unverified", true),
  );
  await findHome();
  const read = await screen.findByRole("button", { name: checkOpen });
  expect(account.reopenKnownConversation).toHaveBeenCalledOnce();
  expect(account.readKnownConversationVisibility).not.toHaveBeenCalled();
  fireEvent.click(read);
  await screen.findByText("The conversation is still hidden in the sidebar.");
  expect(account.reopenKnownConversation).toHaveBeenCalledOnce();
  expect(
    account.readKnownConversationVisibility,
  ).toHaveBeenCalledExactlyOnceWith(winter, home, expect.any(AbortSignal));
  fireEvent.click(screen.getByRole("button", { name: retryOpen }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: retryOpen })).toBeNull(),
  );
  expect(account.reopenKnownConversation).toHaveBeenCalledTimes(2);
  expect(account.readKnownConversationVisibility).toHaveBeenCalledOnce();
  expect(account.account.refreshJoinedTeams).not.toHaveBeenCalled();
});

test("the storage layer's inconclusive reconciliation leaves one manual GET and a single PUT", async () => {
  const account = start();
  account.closeKnownConversation.mockRejectedValueOnce(
    new ConversationVisibilityError("unverified", true),
  );
  await closeFromRow();
  await screen.findByText("Could not confirm whether the conversation closed");
  expect(account.readKnownConversationVisibility).not.toHaveBeenCalled();
  fireEvent.click(await rowMenu());
  fireEvent.click(item(check));
  await screen.findByText("Conversation closed");
  expect(account.closeKnownConversation).toHaveBeenCalledOnce();
  expect(account.readKnownConversationVisibility).toHaveBeenCalledOnce();
});

test("a conflicting result already verified open does not read again or move the active room", async () => {
  const account = start();
  account.closeKnownConversation.mockRejectedValueOnce(
    new ConversationVisibilityError("changed", true, "open"),
  );
  await closeFromRow();
  await screen.findByText("The conversation is still open");
  expect(account.readKnownConversationVisibility).not.toHaveBeenCalled();
  expect(account.replaceSidebarSelection).not.toHaveBeenCalled();
  fireEvent.click(await rowMenu());
  expect(item(close).getAttribute("aria-disabled")).toBeNull();
});

test("the selected mobile group asks for confirmation and opens the explicit list", async () => {
  const account = start(390);
  const trigger = await quick();
  fireEvent.click(trigger);
  fireEvent.click(item(closeGroup));
  const dialog = screen.getByRole("dialog", { name: "Close conversation?" });
  expect(account.closeKnownConversation).not.toHaveBeenCalled();
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(document.activeElement).toBe(item(closeGroup));
  expect(account.closeKnownConversation).not.toHaveBeenCalled();
  fireEvent.click(item(closeGroup));
  fireEvent.click(item("Back"));
  expect(document.activeElement).toBe(item(closeGroup));
  fireEvent.click(item(closeGroup));
  fireEvent.click(item("Dismiss confirmation"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(account.closeKnownConversation).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  fireEvent.click(item(closeGroup));
  fireEvent.click(item("Close"));
  await screen.findByText("Conversation closed");
  expect(account.replaceSidebarSelection).toHaveBeenCalledExactlyOnceWith(
    winter,
    "v0",
    { kind: "list" },
  );
  expect(account.firstReadableChannel).not.toHaveBeenCalled();
  const list = screen.getByRole("button", { name: "Close channels" });
  expect(document.activeElement).toBe(list);
  const panes = list.closest(".channels-panes");
  expect(panes?.getAttribute("data-page")).toBe("navigation");
  if (isAndroid) {
    const bear = screen.getByRole("button", { name: "Open channels" });
    fireEvent.click(bear);
    expect(bear.getAttribute("aria-expanded")).toBe("true");
  }
  fireEvent.click(list);
  expect(panes?.getAttribute("data-page")).toBe("conversation");
  expect(
    screen.getByRole("heading", { name: "No channel selected" }),
  ).toBeTruthy();
});

test.skipIf(!isAndroid).each([true, false])(
  "the empty conversation stays visible while selecting a retained channel (accepted=%s)",
  async (accepted) => {
    const height = vi
      .spyOn(Element.prototype, "clientHeight", "get")
      .mockImplementation(function (this: Element) {
        return this.classList.contains("timeline-scroll") ? 600 : 0;
      });
    onTestFinished(() => height.mockRestore());
    const { account, selected } = start(390);
    account.readChannelWindow.mockImplementation(async ({ channelId }) => ({
      posts: [{ ...root, channelId, message: "Saved channel post" }],
      older: { kind: "end" },
      newer: { kind: "end" },
      firstInaccessiblePostTime: 0,
    }));
    for (const name of ["Design", "Home"]) {
      await screen.findByText("Saved channel post");
      fireEvent.click(
        await screen.findByRole("button", { name: "Open channels" }),
      );
      fireEvent.click(await room(name));
      await screen.findByRole("main", { name });
    }
    await screen.findByText("Saved channel post");
    fireEvent.click(await quick());
    fireEvent.click(item(closeGroup));
    fireEvent.click(item("Close"));
    await screen.findByText("Conversation closed");
    fireEvent.click(screen.getByRole("button", { name: "Close channels" }));
    const empty = await screen.findByRole("heading", {
      name: "No channel selected",
    });
    const save = account.selectSidebarChannel.getMockImplementation();
    if (!save) throw Error("Missing sidebar storage");
    const hold = deferred<boolean>();
    account.selectSidebarChannel
      .mockClear()
      .mockImplementationOnce(async (team, id) =>
        (await hold.promise) ? save(team, id) : null,
      );
    fireEvent.keyDown(document, { code: "KeyK", key: "k", ctrlKey: true });
    const picker = within(
      await screen.findByRole("dialog", { name: "Find a channel" }),
    );
    fireEvent.change(picker.getByRole("combobox"), {
      target: { value: "Design" },
    });
    fireEvent.click(await picker.findByRole("option", { name: /Design/ }));
    await waitFor(() =>
      expect(account.selectSidebarChannel).toHaveBeenCalledWith(winter, design),
    );
    expect(empty.isConnected).toBe(true);
    await act(async () => hold.resolve(accepted));
    if (accepted) {
      await screen.findByRole("main", { name: "Design" });
      expect(selected()).toMatchObject({ kind: "channel", channelId: design });
    } else {
      expect(screen.getByRole("heading", { name: "No channel selected" })).toBe(
        empty,
      );
      expect(selected()).toMatchObject({ kind: "list" });
    }
  },
);

test("a fresh offline mobile window respects the saved list and visibility", async () => {
  const account = start(390);
  await screen.findByRole("textbox", { name: /Message.*Home/ });
  fireEvent.click(await quick());
  fireEvent.click(item(closeGroup));
  fireEvent.click(item("Close"));
  await screen.findByRole("button", { name: "Close channels" });
  account.view.unmount();
  const network = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    render(<App language="en" />);
    await room("Third channel");
    expect(
      screen.queryByRole("button", { name: "Actions for Home" }),
    ).toBeNull();
    expect(
      screen.queryByRole("textbox", { name: /Message.*Third channel/ }),
    ).toBeNull();
    expect(account.closeKnownConversation).toHaveBeenCalledOnce();
    expect(account.readKnownConversationVisibility).not.toHaveBeenCalled();
  } finally {
    network.mockRestore();
  }
});

test("a system permalink retires the close confirmation before returning to the original conversation", async () => {
  const {
    account,
    selected,
    closeKnownConversation,
    reopenKnownConversation,
    readKnownConversationVisibility,
    replaceSidebarSelection,
  } = start(390);
  const serverUrl = "https://example.test";
  vi.mocked(readInstallationSelection).mockResolvedValueOnce({
    installations: [serverUrl],
    selected: serverUrl,
  });
  vi.mocked(listInstallations).mockResolvedValueOnce([serverUrl]);
  vi.mocked(getCurrentAccountId).mockResolvedValueOnce(accountId);

  const editor = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: /Message.*Home/,
  });
  expect(editor.value).toBe("Original unfinished draft");
  fireEvent.click(await quick());
  fireEvent.click(item(closeGroup));
  const confirmation = screen.getByRole("dialog", {
    name: "Close conversation?",
  });
  expect(document.activeElement).toBe(
    within(confirmation).getByRole("button", { name: "Cancel" }),
  );

  const watcher = vi.mocked(watchSystemChannelsLinks).mock.lastCall;
  if (!watcher) throw Error("Missing system permalink watcher");
  const [receive, , signal] = watcher;
  const allowDestination = deferred<void>();
  const read = account.readPostDestination.getMockImplementation();
  if (!read) throw Error("Missing signed destination fixture");
  account.readPostDestination.mockImplementationOnce(async (...args) => {
    await allowDestination.promise;
    return read(...args);
  });
  await act(async () => {
    void receive(
      {
        id: "close-confirmation-system-link",
        href: `${serverUrl}/winter/pl/${root.id}`,
        resolveRoute: async () => ({
          status: "ready",
          userId: accountId,
          target: {
            kind: "permalink",
            serverUrl,
            team: "winter",
            postId: root.id,
          },
        }),
      },
      signal,
    );
  });
  await waitFor(() =>
    expect(account.readPostDestination).toHaveBeenCalledOnce(),
  );
  expect(screen.getByRole("dialog", { name: "Close conversation?" })).toBe(
    confirmation,
  );
  await act(async () => allowDestination.resolve());
  await screen.findByRole("heading", { name: "Design", level: 1 });
  expect(await screen.findByText(root.message)).toBeTruthy();
  expect(confirmation.isConnected).toBe(false);
  expect(selected()).toMatchObject({ kind: "channel", channelId: design });

  const returned = await findHome();
  const heading = screen.getByRole("heading", { name: "Home", level: 1 });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(heading);
  expect(returned.value).toBe("Original unfinished draft");
  expect(selected()).toMatchObject({ kind: "channel", channelId: home });
  expect(account.saveDraft).not.toHaveBeenCalled();
  expect(closeKnownConversation).not.toHaveBeenCalled();
  expect(reopenKnownConversation).not.toHaveBeenCalled();
  expect(readKnownConversationVisibility).not.toHaveBeenCalled();
  expect(replaceSidebarSelection).not.toHaveBeenCalled();
});

test("closing a personal notes conversation focuses the next available channel heading", async () => {
  const account = start();
  const read = account.account.readTeamSidebar.getMockImplementation();
  account.account.readTeamSidebar.mockImplementation(async (team) => {
    const sidebar = await read?.(team);
    if (!sidebar) return null;
    return {
      ...sidebar,
      data: {
        ...sidebar.data,
        channels: sidebar.data.channels.map((row) =>
          row.id === home
            ? { ...row, kind: "D" as const, name: `${accountId}__${accountId}` }
            : row.id === other
              ? { ...row, name: "town-square" }
              : row,
        ),
      },
    };
  });
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Actions for Direct message",
    }),
  );
  fireEvent.click(item(close));
  await screen.findByText("Conversation closed");
  expect(account.firstReadableChannel).not.toHaveBeenCalled();
  const nextHeading = await screen.findByRole("heading", {
    name: /^#?\s*Third channel$/,
    level: 1,
  });
  expect(document.activeElement).toBe(nextHeading);
  expect(account.closeKnownConversation).toHaveBeenCalledExactlyOnceWith(
    winter,
    home,
    expect.any(AbortSignal),
  );
});

test("returning to A through ordinary row choices invalidates the original selection version", async () => {
  const account = start();
  const held = deferred<"confirmed">();
  account.closeKnownConversation.mockReturnValueOnce(held.promise);
  await closeFromRow();
  await waitFor(() =>
    expect(account.closeKnownConversation).toHaveBeenCalledOnce(),
  );
  fireEvent.click(await room("Third channel"));
  await screen.findByRole("textbox", { name: /Message.*Third channel/ });
  fireEvent.click(await room("Home"));
  const editor = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: /Message.*Home/,
  });
  editor.focus();
  await act(async () => held.resolve("confirmed"));
  await screen.findByText("Conversation closed");
  expect(account.replaceSidebarSelection).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(editor);
  expect(account.selected()).toMatchObject({ channelId: home, version: "v2" });
});

test("another window can advance the version while the same conversation remains open here", async () => {
  const account = start();
  const held = deferred<"confirmed">();
  account.closeKnownConversation.mockReturnValueOnce(held.promise);
  await closeFromRow();
  await waitFor(() =>
    expect(account.closeKnownConversation).toHaveBeenCalledOnce(),
  );
  account.selectElsewhere(home);
  const editor = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: /Message.*Home/,
  });
  editor.focus();
  await act(async () => held.resolve("confirmed"));
  await screen.findByText("Conversation closed");
  expect(account.replaceSidebarSelection).toHaveBeenCalledExactlyOnceWith(
    winter,
    "v0",
    expect.objectContaining({ kind: "channel" }),
  );
  expect(account.selected()).toMatchObject({ channelId: home, version: "v1" });
  expect(document.activeElement).toBe(editor);
  expect(screen.queryByText(/Couldn’t save the selected channel/)).toBeNull();
});

test.each(["read", "write"] as const)(
  "a failed local selection %s distinguishes confirmed close from the persisted destination",
  async (step) => {
    const account = start();
    const editor = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: /Message.*Home/,
    });
    fireEvent.change(editor, {
      target: { value: "Retain this original draft" },
    });
    const opener = await rowMenu();
    if (step === "read")
      account.account.readTeamSidebar.mockRejectedValueOnce(
        "history_storage_unavailable",
      );
    else
      account.replaceSidebarSelection.mockRejectedValueOnce(
        "history_storage_unavailable",
      );
    await closeFromRow();
    await screen.findByText(/Couldn’t save the selected channel/);
    if (step === "read") {
      expect(screen.queryByText(/Conversation closed/)).toBeNull();
      expect(account.closeKnownConversation).not.toHaveBeenCalled();
      expect(account.replaceSidebarSelection).not.toHaveBeenCalled();
    } else {
      expect(screen.getByText(/Conversation closed/)).toBeTruthy();
      expect(account.closeKnownConversation).toHaveBeenCalledOnce();
    }
    expect(account.readKnownConversationVisibility).not.toHaveBeenCalled();
    expect(account.selected()).toMatchObject({
      channelId: home,
      version: "v0",
    });
    expect(document.activeElement).toBe(opener);
    expect(editor.isConnected && editor.value).toBe(
      "Retain this original draft",
    );
    fireEvent.click(await room("Third channel"));
    await screen.findByRole("textbox", { name: /Message.*Third channel/ });
    expect(account.closeKnownConversation).toHaveBeenCalledTimes(
      step === "read" ? 0 : 1,
    );
  },
);

test("a late outcome from the previous team cannot publish a toast or change the new selection", async () => {
  const account = start();
  const held = deferred<"confirmed">();
  account.closeKnownConversation.mockReturnValueOnce(held.promise);
  await closeFromRow();
  await waitFor(() =>
    expect(account.closeKnownConversation).toHaveBeenCalledOnce(),
  );
  const signal = account.closeKnownConversation.mock.calls[0][2];
  fireEvent.click(screen.getByRole("button", { name: "Team menu, Winter" }));
  fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
  fireEvent.click(item("Summer"));
  const heading = await screen.findByRole("heading", {
    name: /Other/,
    level: 1,
  });
  const editor = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: /Message.*Other/,
  });
  editor.focus();
  expect(signal?.aborted).toBe(true);
  expect(account.account.selectJoinedTeam).toHaveBeenCalledWith(summer);
  await act(async () => held.resolve("confirmed"));
  expect(heading.isConnected).toBe(true);
  expect(document.activeElement).toBe(editor);
  expect(account.replaceSidebarSelection).not.toHaveBeenCalled();
  expect(account.readKnownConversationVisibility).not.toHaveBeenCalled();
  expect(screen.queryByText("Conversation closed")).toBeNull();
});

test("closing a neighboring group does not move the current conversation or its scroll and draft", async () => {
  const account = start();
  account.account.readChannelWindow.mockImplementation(
    async ({ channelId }) => ({
      posts:
        channelId === design
          ? [
              {
                ...root,
                threadSummary: {
                  replyCount: 1,
                  participantIds: [accountId],
                  lastReplyAt: 345,
                },
              },
            ]
          : [],
      older: { kind: "end" },
      newer: { kind: "end" },
      firstInaccessiblePostTime: 0,
    }),
  );
  const selectedRow = await room("Design");
  fireEvent.click(selectedRow);
  const editor = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: /Message.*Design/,
  });
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const thread = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const reply = await thread.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  const feed = screen.getByRole("region", { name: "Channel messages" });
  fireEvent.change(editor, { target: { value: "This other draft" } });
  feed.scrollTop = 143;
  fireEvent.change(reply, { target: { value: "Keep this reply draft too" } });
  const opener = await rowMenu();
  const refreshStarted = deferred<void>();
  const allowRefresh = deferred<void>();
  const readSettings =
    account.account.readWorkspaceSettings.getMockImplementation();
  if (!readSettings) throw Error("Missing saved workspace settings fixture");
  account.account.readWorkspaceSettings.mockImplementation(async () => {
    const snapshot = await readSettings();
    if (!snapshot.preferences?.groupShown[home]) {
      refreshStarted.resolve();
      await allowRefresh.promise;
    }
    return snapshot;
  });
  function expectConversationPreserved() {
    expect(account.selected()).toMatchObject({
      kind: "channel",
      channelId: design,
    });
    expect(account.replaceSidebarSelection).not.toHaveBeenCalled();
    expect(editor.isConnected && editor.value).toBe("This other draft");
    expect(reply.isConnected && reply.value).toBe("Keep this reply draft too");
    expect(feed.isConnected && feed.scrollTop).toBe(143);
  }

  const confirmation = deferred<"confirmed">();
  account.closeKnownConversation.mockReturnValueOnce(confirmation.promise);
  await closeFromRow();
  await waitFor(() =>
    expect(account.closeKnownConversation).toHaveBeenCalledOnce(),
  );
  expect(screen.queryByText("Conversation closed")).toBeNull();
  expect(opener.isConnected).toBe(true);
  expectConversationPreserved();

  await act(async () => confirmation.resolve("confirmed"));
  await screen.findByText("Conversation closed");
  await refreshStarted.promise;
  expect(opener.isConnected).toBe(true);
  expect(document.activeElement).toBe(opener);
  expectConversationPreserved();

  await act(async () => allowRefresh.resolve());
  await waitFor(() => expect(opener.isConnected).toBe(false));
  expect(screen.queryByRole("button", { name: "Actions for Home" })).toBeNull();
  expect(document.activeElement).toBe(selectedRow);
  expectConversationPreserved();
  expect(account.closeKnownConversation).toHaveBeenCalledExactlyOnceWith(
    winter,
    home,
    expect.any(AbortSignal),
  );
});

test.each([
  { muted: false, mentionCountRoot: 0, visible: true },
  { muted: true, mentionCountRoot: 0, visible: false },
  { muted: true, mentionCountRoot: 1, visible: true },
])(
  "confirmed close preserves a favorite according to unread and mute $muted / $mentionCountRoot",
  async ({ muted, mentionCountRoot, visible }) => {
    const account = start();
    const read = account.account.readTeamSidebar.getMockImplementation();
    account.account.readTeamSidebar.mockImplementation(async (team) => {
      const sidebar = await read?.(team);
      if (!sidebar) return null;
      return {
        ...sidebar,
        data: {
          channels: sidebar.data.channels.map((row) =>
            row.id === home
              ? {
                  ...row,
                  muted,
                  mentionCountRoot,
                  msgCountRoot: 0,
                  totalMsgCountRoot: 5,
                }
              : row,
          ),
          categories: [
            {
              id: "favorites",
              kind: "favorites",
              displayName: "Favorites",
              sorting: "manual",
              muted: false,
              collapsed: false,
              channelIds: [home],
            },
            ...sidebar.data.categories.map((category) => ({
              ...category,
              channelIds: category.channelIds.filter((id) => id !== home),
            })),
          ],
        },
      };
    });
    fireEvent.click(await room("Third channel"));
    await screen.findByRole("textbox", { name: /Message.*Third channel/ });
    const opener = await rowMenu();
    const reads = account.account.readWorkspaceSettings.mock.calls.length;
    await closeFromRow();
    await screen.findByText("Conversation closed");
    await waitFor(() =>
      expect(
        account.account.readWorkspaceSettings.mock.calls.length,
      ).toBeGreaterThan(reads),
    );
    if (visible) {
      const favorites = within(
        screen.getByRole("region", { name: "Favorites" }),
      );
      const kept = favorites.getByRole("button", { name: /^Home\b/ });
      expect(kept.dataset.unread).toBe("true");
      expect(document.activeElement).toBe(opener);
    } else {
      await waitFor(() => expect(opener.isConnected).toBe(false));
      expect(document.activeElement).toBe(await room("Third channel"));
    }
    expect(account.account.moveSidebarChannels).not.toHaveBeenCalled();
  },
);

test("desktop without a replacement channel opens the existing quick switch from the deliberate empty state", async () => {
  const account = start(1180, true);
  await closeFromRow();
  expect(
    await screen.findByRole("heading", { name: "No channel selected" }),
  ).toBe(document.activeElement);
  expect(account.replaceSidebarSelection).toHaveBeenCalledExactlyOnceWith(
    winter,
    "v0",
    { kind: "list" },
  );
  fireEvent.click(
    within(screen.getByRole("main")).getByRole("button", {
      name: "Find a channel",
    }),
  );
  expect(screen.getByRole("dialog")).toBeTruthy();
});

function startWithPersonalDestinations() {
  const peer = "z".repeat(26);
  const account = start();
  const read = account.account.readTeamSidebar.getMockImplementation();
  account.account.readTeamSidebar.mockImplementation(async (team) => {
    const sidebar = await read?.(team);
    if (!sidebar) return null;
    return {
      ...sidebar,
      data: {
        ...sidebar.data,
        channels: sidebar.data.channels.map((row) =>
          row.id === design
            ? {
                ...row,
                kind: "D",
                name: `${accountId}__${peer}`,
                displayName: "",
              }
            : row.id === other
              ? {
                  ...row,
                  kind: "G",
                  name: "other-group",
                  displayName: "Next group",
                }
              : row,
        ),
      },
    };
  });
  const settings =
    account.account.readWorkspaceSettings.getMockImplementation();
  account.closeKnownConversation.mockImplementationOnce(async () => {
    const saved = await settings?.();
    account.account.readWorkspaceSettings.mockResolvedValue({
      ...saved,
      preferences: null,
      conversationVisibility: {
        directShown: { [peer]: true },
        groupShown: { [home]: false, [other]: true },
        viewTimes: {},
      },
    });
    return "confirmed";
  });
  return account;
}

test("a proven open conversation and a stored empty feed can be the desktop destination without whole-account preferences", async () => {
  const account = startWithPersonalDestinations();
  account.firstReadableChannel.mockResolvedValue(other);
  await closeFromRow();
  await screen.findByText("Conversation closed");
  expect(account.replaceSidebarSelection).toHaveBeenCalledExactlyOnceWith(
    winter,
    "v0",
    { kind: "channel", channelId: other },
  );
  expect(account.firstReadableChannel).toHaveBeenCalledExactlyOnceWith(
    [other, design],
    true,
  );
  expect(account.account.readChannelWindow).not.toHaveBeenCalledWith(
    expect.objectContaining({ kind: "latest", channelId: other, limit: 1 }),
  );
  await screen.findByRole("heading", { name: "Next group", level: 1 });
});

test("a late close destination cannot replace a newly opened collection", async () => {
  const account = startWithPersonalDestinations();
  const lookup = deferred<string | null>();
  account.firstReadableChannel.mockReturnValueOnce(lookup.promise);
  await closeFromRow();
  await waitFor(() =>
    expect(account.firstReadableChannel).toHaveBeenCalledOnce(),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Saved messages" }),
  );
  const saved = await screen.findByRole("heading", { name: "Saved messages" });
  await act(async () => lookup.resolve(other));
  await screen.findByText("Conversation closed");
  expect(account.replaceSidebarSelection).not.toHaveBeenCalled();
  expect(saved.isConnected).toBe(true);
});
