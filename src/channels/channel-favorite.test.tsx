import { pendingResult, resizeWorkspace } from "./navigation.test-utils.ts";

// Install the native mocks before importing the application.

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, onTestFinished, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { isAndroid } from "../build-platform.ts";
import {
  fixture,
  home,
  root,
  summer,
  winter,
} from "./navigation-app.test-utils.tsx";
import {
  allowClipboard,
  fixtureClipboard,
} from "./workspace-dom.test-utils.ts";

const add = "Add to favorites";
const remove = "Remove from favorites";
const managed = "Channels in managed categories cannot be added to favorites";
const updated = "Channel added to favorites";

function start(width = 1180, archivedHome = false) {
  resizeWorkspace(width);
  const { account } = fixture({ archivedHome });
  let remote = false;
  let saved = false;
  const base = account.readTeamSidebar.getMockImplementation();
  const originalRefresh = account.refreshTeamSidebar.getMockImplementation();
  account.readTeamSidebar.mockImplementation(async (team) => {
    const snapshot = await base?.(team);
    if (!snapshot) return null;
    return {
      ...snapshot,
      data: {
        ...snapshot.data,
        categories: [
          {
            id: `favorites-${team}`,
            kind: "favorites",
            displayName: "Personal stars",
            sorting: "manual",
            collapsed: false,
            muted: false,
            channelIds: saved && team === winter ? [home] : [],
          },
          ...snapshot.data.categories.map((item) => ({
            ...item,
            channelIds: item.channelIds.filter(
              (channel) => team !== winter || !saved || channel !== home,
            ),
          })),
        ],
      },
    };
  });
  account.refreshTeamSidebar.mockImplementation(async (...args) => {
    saved = remote;
    return originalRefresh?.(...args);
  });
  account.moveSidebarChannels.mockImplementation(async (_team, destination) => {
    remote = destination.startsWith("favorites-");
  });
  return {
    account,
    setRemote(value: boolean) {
      remote = value;
    },
  };
}

const star = () =>
  document.querySelector<HTMLButtonElement>(".channel-favorite-star");
const inFavorites = () =>
  within(screen.getByRole("region", { name: "Favorites" })).getByRole(
    "button",
    { name: "Home" },
  );

test("the header and sidebar wait for the catalog, preserve the editor and keep focus on the chosen surface", async () => {
  const { account } = start();
  const user = userEvent.setup();
  await waitFor(() => expect(star()?.dataset.tooltip).toBe(add));
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Home…",
  });
  const feed = screen.getByRole("region", { name: "Channel messages" });
  fireEvent.change(field, { target: { value: "Unsent text" } });
  feed.scrollTop = 137;
  account.refreshTeamSidebar.mockClear();
  const write = pendingResult<void>();
  const submit = account.moveSidebarChannels.getMockImplementation();
  account.moveSidebarChannels.mockImplementationOnce(async (...args) => {
    await write.promise;
    await submit?.(...args);
  });

  star()?.focus();
  await user.keyboard("{Enter}{Enter}");
  expect(document.activeElement).toBe(star());
  expect(star()?.getAttribute("aria-pressed")).toBe("false");
  expect(star()?.getAttribute("aria-busy")).toBe("true");
  expect(account.moveSidebarChannels).toHaveBeenCalledExactlyOnceWith(
    winter,
    `favorites-${winter}`,
    [home],
    "menu",
    expect.any(AbortSignal),
  );
  expect(screen.queryByRole("region", { name: "Favorites" })).toBeNull();
  expect(account.refreshTeamSidebar).not.toHaveBeenCalled();

  const opener = () => screen.getByRole("button", { name: "Actions for Home" });
  fireEvent.click(opener());
  const pending = within(
    screen.getByRole("dialog", { name: "Home" }),
  ).getByRole("button", { name: "Adding to favorites…" });
  expect(pending.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(pending);
  expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
  await act(async () => write.resolve());
  await screen.findByText(updated);
  expect(inFavorites()).toBeTruthy();
  expect(star()?.getAttribute("aria-pressed")).toBe("true");
  expect(
    within(screen.getByRole("dialog")).getByRole("button", { name: remove }),
  ).toBe(pending);
  expect(document.activeElement).toBe(pending);
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(document.activeElement).toBe(opener());
  expect(account.refreshTeamSidebar).toHaveBeenCalledExactlyOnceWith(
    winter,
    expect.any(AbortSignal),
  );
  expect(field.isConnected && field.value).toBe("Unsent text");
  expect(feed.isConnected && feed.scrollTop).toBe(137);

  fireEvent.click(opener());
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: remove }),
  );
  await screen.findByText("Channel removed from favorites");
  expect(account.moveSidebarChannels).toHaveBeenLastCalledWith(
    winter,
    "channels",
    [home],
    "menu",
    expect.any(AbortSignal),
  );
  expect(document.activeElement).toBe(opener());
  expect(account.readManagedChannelCategories).toHaveBeenCalledOnce();
});

test("a confirmed sidebar action replaces the message confirmation on its own deadline", async () => {
  const readAllowed = allowClipboard();
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  const writeText = fixtureClipboard();
  const { account } = start();
  const lifetime = new AbortController();
  account.lifetime = lifetime.signal;
  const cached = account.readChannelWindow.getMockImplementation();
  account.readChannelWindow.mockImplementation(async (request) => ({
    ...(await cached?.(request)),
    posts: [{ ...root, channelId: home }],
    firstInaccessiblePostTime: 0,
    newer: { kind: "end" },
    older: { kind: "end" },
  }));
  await waitFor(() => expect(star()?.dataset.tooltip).toBe(add));
  const opener = await screen.findByRole("button", {
    name: /^Message actions/,
  });
  vi.useFakeTimers();
  try {
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    await act(async () => {});
    expect(screen.getByText("Message link copied.")).toBeTruthy();
    expect(writeText).toHaveBeenCalledOnce();
    if (isAndroid) expect(readAllowed).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(opener);

    await act(() => vi.advanceTimersByTimeAsync(2200));
    const favorite = star();
    if (!favorite) throw Error("No favorite control");
    favorite.focus();
    fireEvent.click(favorite);
    await act(async () => {});
    expect(screen.queryByText("Message link copied.")).toBeNull();
    const feedback = screen.getByText(updated).closest(".workspace-feedback");
    expect(feedback?.getAttribute("data-shown")).toBe("true");
    expect(
      feedback?.closest('[role="status"]')?.getAttribute("aria-atomic"),
    ).toBe("true");
    expect(
      document.querySelectorAll(".workspace-feedback[data-shown='true']"),
    ).toHaveLength(1);
    expect(document.activeElement).toBe(star());

    await act(() => vi.advanceTimersByTimeAsync(1400));
    expect(feedback?.getAttribute("data-shown")).toBe("true");
    await act(() => vi.advanceTimersByTimeAsync(1200));
    expect(feedback?.getAttribute("data-shown")).toBe("false");
    expect(feedback?.getAttribute("aria-hidden")).toBe("true");
    expect(account.moveSidebarChannels).toHaveBeenCalledOnce();

    const lateClipboard = pendingResult<void>();
    writeText.mockReturnValueOnce(lateClipboard.promise);
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    if (isAndroid) {
      await act(async () => {});
      expect(readAllowed).toHaveBeenCalledTimes(2);
    }
    expect(writeText).toHaveBeenCalledTimes(2);
    await act(async () => lifetime.abort());
    await act(async () => lateClipboard.resolve());
    expect(opener.isConnected).toBe(true);
    expect(screen.queryByText("Message link copied.")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("mobile verification after a lost response reads only, waits for confirmation and returns to the conversation menu", async () => {
  const { account, setRemote } = start(390);
  const quick = await screen.findByRole("button", { name: "Channel actions" });
  await waitFor(() =>
    expect(account.readManagedChannelCategories).toHaveBeenCalledOnce(),
  );
  const opener = screen.getByRole("button", { name: "Channel menu, Home" });
  expect(star()).toBeNull();
  account.refreshTeamSidebar.mockClear();
  account.moveSidebarChannels.mockImplementationOnce(async () => {
    setRemote(true);
    throw new TypeError("Network", { cause: "network" });
  });
  account.refreshTeamSidebar.mockRejectedValueOnce(
    new TypeError("Network", { cause: "network" }),
  );
  fireEvent.click(quick);
  const dialog = () => within(screen.getByRole("dialog", { name: "Home" }));
  fireEvent.click(await dialog().findByRole("button", { name: add }));
  await screen.findByText("It is unclear whether this channel is in favorites");
  expect(document.activeElement).toBe(opener);
  expect(screen.queryByRole("region", { name: "Favorites" })).toBeNull();

  fireEvent.click(quick);
  const check = dialog().getByRole("button", { name: "Check favorites" });
  expect(check.getAttribute("aria-pressed")).toBe("mixed");
  fireEvent.click(check);
  await screen.findByText(updated);
  expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
  expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(opener);
  expect(inFavorites()).toBeTruthy();
});

test("opening the same menu retries failed assignments and keeps its focus; 403 confirms an assignment only by reading it", async () => {
  const { account } = start();
  const ready = pendingResult<void>();
  account.readManagedChannelCategories.mockRejectedValueOnce(
    new TypeError("Network", { cause: "network" }),
  );
  account.readManagedChannelCategories.mockImplementationOnce(
    async (teamId) => {
      await ready.promise;
      return { kind: "available", teamId, assignments: new Map() };
    },
  );
  await waitFor(() =>
    expect(star()?.dataset.tooltip).toBe(
      "Could not load categories: no connection",
    ),
  );
  const opener = screen.getByRole("button", { name: "Actions for Home" });
  fireEvent.click(opener);
  const dialog = within(screen.getByRole("dialog", { name: "Home" }));
  const item = dialog.getByRole("button", {
    name: "Could not load categories: no connection",
  });
  expect(document.activeElement).toBe(item);
  expect(item.getAttribute("aria-disabled")).toBe("true");
  await act(async () => ready.resolve());
  expect(dialog.getByRole("button", { name: add })).toBe(item);
  expect(document.activeElement).toBe(item);
  expect(dialog.getByRole("status").textContent).toBe(add);
  expect(account.moveSidebarChannels).not.toHaveBeenCalled();

  account.moveSidebarChannels.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  account.readManagedChannelCategories.mockImplementationOnce(
    async (teamId) => ({
      kind: "available",
      teamId,
      assignments: new Map([[home, "Owners"]]),
    }),
  );
  fireEvent.click(item);
  await screen.findByText(managed);
  expect(star()?.dataset.tooltip).toBe(managed);
  expect(star()?.getAttribute("aria-disabled")).toBe("true");
  expect(account.readManagedChannelCategories).toHaveBeenCalledTimes(3);
  expect(document.activeElement).toBe(opener);
});

test("the archive omits the favorite action on the header, row and phone", async () => {
  start(390, true);
  const quick = await screen.findByRole("button", { name: "Channel actions" });
  fireEvent.click(quick);
  const sheet = screen.getByRole("dialog", { name: "Home" });
  expect(sheet.querySelector("[data-favorite-action]")).toBeNull();
  expect(star()).toBeNull();
  expect(screen.queryByRole("button", { name: "Actions for Home" })).toBeNull();
});

test("a successful late response from a previous team cannot publish a catalog or toast", async () => {
  const { account } = start();
  await waitFor(() => expect(star()?.dataset.tooltip).toBe(add));
  const write = pendingResult<void>();
  account.moveSidebarChannels.mockReturnValueOnce(write.promise);
  fireEvent.click(screen.getByRole("button", { name: add }));
  const signal = account.moveSidebarChannels.mock.calls[0]?.at(-1);
  fireEvent.click(screen.getByRole("button", { name: "Team menu, Winter" }));
  fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Summer" }),
  );
  await screen.findByRole("heading", { name: "Other", level: 1 });
  await waitFor(() =>
    expect(account.readManagedChannelCategories).toHaveBeenLastCalledWith(
      summer,
      expect.any(AbortSignal),
    ),
  );
  expect(signal).toBeInstanceOf(AbortSignal);
  expect((signal as AbortSignal).aborted).toBe(true);
  const readCount = account.refreshTeamSidebar.mock.calls.length;
  await act(async () => write.resolve());
  expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(readCount);
  expect(screen.queryByText(updated)).toBeNull();
});

test("the normal catalog read on reconnection resolves a changed favorite without any repeat write", async () => {
  let online = true;
  const network = vi
    .spyOn(navigator, "onLine", "get")
    .mockImplementation(() => online);
  try {
    const { account, setRemote } = start();
    await waitFor(() => expect(star()?.dataset.tooltip).toBe(add));
    account.moveSidebarChannels.mockImplementationOnce(async () => {
      setRemote(true);
      throw new TypeError("Network", { cause: "network" });
    });
    account.refreshTeamSidebar.mockRejectedValueOnce(
      new TypeError("Network", { cause: "network" }),
    );
    fireEvent.click(screen.getByRole("button", { name: add }));
    await waitFor(() =>
      expect(star()?.getAttribute("aria-pressed")).toBe("mixed"),
    );
    online = false;
    act(() => window.dispatchEvent(new Event("offline")));
    online = true;
    act(() => window.dispatchEvent(new Event("online")));
    await waitFor(() =>
      expect(star()?.getAttribute("aria-pressed")).toBe("true"),
    );
    expect(screen.getByText(updated)).toBeTruthy();
    expect(inFavorites()).toBeTruthy();
    expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
    expect(account.readManagedChannelCategories).toHaveBeenCalledOnce();
  } finally {
    network.mockRestore();
  }
});

test("refusal or an unconfirmed write that did not apply keeps the previous favorite and waits for a new click", async () => {
  const { account } = start();
  await waitFor(() => expect(star()?.dataset.tooltip).toBe(add));
  const button = screen.getByRole("button", { name: add });
  account.refreshTeamSidebar.mockClear();
  account.moveSidebarChannels.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  fireEvent.click(button);
  await screen.findByText(
    "Could not add to favorites: the server declined the request",
  );
  expect(button.getAttribute("aria-pressed")).toBe("false");
  expect(account.refreshTeamSidebar).not.toHaveBeenCalled();
  expect(account.readManagedChannelCategories).toHaveBeenCalledOnce();

  account.moveSidebarChannels.mockRejectedValueOnce(
    new TypeError("Response lost", { cause: "network" }),
  );
  fireEvent.click(button);
  await screen.findByText("Channel was not added to favorites");
  expect(button.getAttribute("aria-pressed")).toBe("false");
  expect(button.hasAttribute("aria-disabled")).toBe(false);
  expect(account.moveSidebarChannels).toHaveBeenCalledTimes(2);
  expect(account.refreshTeamSidebar).toHaveBeenCalledOnce();
  fireEvent.click(button);
  await screen.findByText(updated);
  expect(account.moveSidebarChannels).toHaveBeenCalledTimes(3);
});
