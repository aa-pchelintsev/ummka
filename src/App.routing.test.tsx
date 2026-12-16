import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ResponseError } from "../vendor/mattermost/index.js";
import { App } from "./App";
import * as platform from "./build-platform";
import { isAndroid, isMobile, targetPlatform } from "./build-platform";
import { emptyNavigationDrafts } from "./channels/navigation-drafts.test-utils.ts";
import * as privateSystem from "./channels/PrivateSystemMessages.tsx";
import type { WorkspaceConnection } from "./channels/use-workspace-read.ts";
import { workspaceCommandModifier } from "./channels/workspace-dom.test-utils.ts";
import { tooltipText } from "./controls/tooltip-text.test-utils.ts";
import { ServerSignIn } from "./entry/ServerSignIn";
import type { PendingPost } from "./mattermost/account-delivery.ts";
import { signInWithBrowser } from "./mattermost/browser-sign-in";
import { channelProfile } from "./mattermost/channel-profiles.ts";
import { getDeviceLaunchContext } from "./mattermost/device-launch";
import { resolveHistoryReset } from "./mattermost/history-reset";
import { inspectInstallation } from "./mattermost/inspect-installation";
import {
  connectInstallation,
  listInstallations,
  readInstallationSelection,
  selectInstallation,
} from "./mattermost/installation-registry";
import {
  getCurrentAccountId,
  openAccountRestConnection,
  type SavedProfiles,
} from "./mattermost/native-rest";
import { outgoingRowState } from "./mattermost/outgoing-row-state.ts";
import { presentPasswordSignIn } from "./mattermost/password-sign-in";
import { watchSystemChannelsLinks } from "./mattermost/system-channels-links";
import type { SidebarSelectionReceipt } from "./mattermost/team-sidebar.ts";
import * as updates from "./updates/client";

vi.mock("./mattermost/desktop-notifications.ts", () => ({
  desktopNotifications: () => ({
    listener: { opened: vi.fn(), notice: vi.fn(), closed: vi.fn() },
    reconcileRecipients: async () => {},
    windowFocused: vi.fn(),
    registerReading: () => () => {},
  }),
}));
vi.mock("./mattermost/device-launch", () => ({
  getDeviceLaunchContext: vi.fn(),
}));
vi.mock("./mattermost/system-channels-links", () => ({
  watchSystemChannelsLinks: vi.fn(),
}));
vi.mock("./mattermost/installation-registry", () => ({
  connectInstallation: vi.fn(),
  readInstallationSelection: vi.fn(),
  selectInstallation: vi.fn(),
  listInstallations: vi.fn(),
}));
vi.mock("./mattermost/native-rest", () => ({
  openAccountRestConnection: vi.fn(),
  getCurrentAccountId: vi.fn(),
}));
vi.mock("./mattermost/password-sign-in", () => ({
  presentPasswordSignIn: vi.fn(),
  dismissPasswordSignIn: vi.fn(),
}));
vi.mock("./mattermost/history-reset", () => ({ resolveHistoryReset: vi.fn() }));
vi.mock("./mattermost/browser-sign-in", () => ({
  signInWithBrowser: vi.fn(),
  cancelBrowserSignIn: vi.fn(),
}));
vi.mock("./mattermost/inspect-installation", async (original) => ({
  ...(await original<typeof import("./mattermost/inspect-installation")>()),
  inspectInstallation: vi.fn(),
}));
const launch = vi.mocked(getDeviceLaunchContext),
  inspect = vi.mocked(inspectInstallation);
const origin = "https://chat.example.test/Work",
  user = "a".repeat(26);
const profile = {
  serverUrl: origin,
  siteName: "Winter",
  version: "10.10.1",
  passwordIdentifiers: [],
  ssoProviders: ["gitlab" as const],
  guestMagicLink: false,
};
let nativeBack: (() => void) | undefined;
vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async (handler: () => void) => {
    nativeBack = handler;
    return {
      unregister: () => {
        if (nativeBack === handler) nativeBack = undefined;
      },
    };
  }),
}));
beforeEach(() => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.resetAllMocks();
  vi.mocked(getCurrentAccountId).mockResolvedValue(null);
  vi.mocked(watchSystemChannelsLinks).mockImplementation(
    async (_navigate, _failure, _signal, observers) => {
      observers?.onEmpty?.();
      return { retry: vi.fn(), dismiss: vi.fn() };
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
test.skipIf(targetPlatform === "linux")(
  "Continue uses the checked account even if the device selection changes after that read",
  async () => {
    const other = "https://other.example.test";
    launch
      .mockResolvedValueOnce({
        status: "sign_in_required",
        serverUrl: origin,
        installations: [origin, other],
      })
      .mockResolvedValueOnce({
        status: "ready",
        serverUrl: origin,
        userId: user,
        installations: [origin, other],
      })
      .mockResolvedValue({
        status: "ready",
        serverUrl: other,
        userId: "b".repeat(26),
        installations: [origin, other],
      });
    inspect.mockResolvedValue(profile);
    vi.mocked(signInWithBrowser).mockRejectedValueOnce({
      kind: "reset_required",
      prompt: { rid: 12, username: "anna" },
    });
    vi.mocked(resolveHistoryReset).mockResolvedValueOnce({
      status: "superseded",
      user_id: user,
      username: "anna",
      revocation_confirmed: true,
    });
    const open = vi
      .mocked(openAccountRestConnection)
      .mockRejectedValueOnce(new Error("offline fixture"));
    render(<App language="en" />);
    fireEvent.click(await screen.findByRole("button", { name: /GitLab/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete and sign in" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(open).toHaveBeenCalledExactlyOnceWith(origin, user),
    );
    expect(launch).toHaveBeenCalledTimes(2);
  },
);
test.each([true, false])(
  "only carries a known installation name into the verified signed route (%s)",
  async (sameAccount) => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    const current = sameAccount ? user : "x".repeat(26);
    launch
      .mockResolvedValueOnce({
        status: "sign_in_required",
        serverUrl: origin,
        installations: [origin],
      })
      .mockResolvedValue({
        status: "ready",
        serverUrl: origin,
        userId: current,
        installations: [origin],
      });
    inspect.mockResolvedValue({ ...profile, passwordIdentifiers: ["email"] });
    vi.mocked(presentPasswordSignIn).mockResolvedValue({
      status: "signed_in",
      user_id: user,
      keyboard_navigation: false,
    });
    const signed = vi.mocked(signInWithBrowser).mockResolvedValue(user);
    const open = vi.mocked(openAccountRestConnection);
    open.mockResolvedValue({
      subscribeToDepartures: () => () => {},
      observeChannelEvents: async () => {},
      readJoinedTeams: async () => ({ teams: [], selectedTeam: null }),
      refreshJoinedTeams: async () => true,
      subscribeToWorkspacePreferences: () => () => {},
      lifetime: new AbortController().signal,
      readSavedComposerPreferences: async () => ({
        formattingBarHidden: { post: null, comment: null, edit: null },
      }),
      readSavedProfiles: async () => ({ profiles: {}, usernames: {} }),
      readWorkspaceSettings: async () => ({ preferences: null, server: null }),
      refreshWorkspaceServerPolicy: async () => false,
      close: async () => {},
    } as unknown as Awaited<ReturnType<typeof openAccountRestConnection>>);
    render(<App language="en" />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: targetPlatform === "linux" ? "Email" : /GitLab/,
      }),
    );
    await screen.findByRole("heading", { name: "No teams yet" });
    if (targetPlatform === "linux")
      expect(presentPasswordSignIn).toHaveBeenCalledOnce();
    else
      expect(signed).toHaveBeenCalledExactlyOnceWith(
        origin,
        "gitlab",
        expect.any(Function),
        "en",
      );
    expect(open).toHaveBeenCalledExactlyOnceWith(origin, current);
    expect(screen.getByText(tooltipText(origin)).textContent).toBe(
      "chat.example.test/Work",
    );
    expect(Boolean(screen.queryByText("Winter"))).toBe(sameAccount);
    expect(screen.getByText("You’re signed in.")).toBeTruthy();
    expect(inspect).toHaveBeenCalledOnce();
  },
);

test("the empty first choice returns from saved servers to the same account and focus", async () => {
  const next = `${origin}/Lab`;
  const installations = [origin, next];
  const own = {
    status: "ready",
    serverUrl: origin,
    userId: user,
    installations,
  } as const;
  launch.mockResolvedValue(own);
  vi.mocked(readInstallationSelection).mockResolvedValue({
    selected: origin,
    installations,
  });
  const open = vi.mocked(openAccountRestConnection);
  open.mockResolvedValue({
    subscribeToDepartures: () => () => {},
    observeChannelEvents: async () => {},
    readJoinedTeams: async () => ({ teams: [], selectedTeam: null }),
    refreshJoinedTeams: async () => true,
    subscribeToWorkspacePreferences: () => () => {},
    lifetime: new AbortController().signal,
    readSavedComposerPreferences: async () => ({
      formattingBarHidden: { post: null, comment: null, edit: null },
    }),
    readSavedProfiles: async () => ({ profiles: {}, usernames: {} }),
    readWorkspaceSettings: async () => ({ preferences: null, server: null }),
    refreshWorkspaceServerPolicy: async () => false,
    close: async () => {},
  } as unknown as Awaited<ReturnType<typeof openAccountRestConnection>>);
  render(<App language="en" />);
  const openPicker = async () => {
    await screen.findByRole("heading", { name: "No teams yet" });
    const button = screen.getByRole("button", { name: "Another server" });
    fireEvent.click(button);
    expect(
      await screen.findByRole("heading", { name: "Servers on this device" }),
    ).toBeTruthy();
  };
  await openPicker();
  fireEvent.click(screen.getByRole("button", { name: "Back to team choice" }));
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Another server" }),
  );
  await openPicker();
  if (process.env.TAURI_ENV_PLATFORM === "android") {
    expect(nativeBack).toBeTypeOf("function");
    act(() => nativeBack?.());
  } else {
    fireEvent.keyDown(document.body, { key: "Escape" });
  }
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Another server" }),
  );
  await openPicker();
  fireEvent.click(
    screen.getByRole("button", { name: /Selected.*chat\.example\.test.*Work/ }),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Another server" }),
  );
  expect(open).toHaveBeenCalledExactlyOnceWith(origin, user);
  expect(selectInstallation).not.toHaveBeenCalled();
  expect(inspect).not.toHaveBeenCalled();
  await openPicker();
  fireEvent.click(screen.getByRole("button", { name: "Add server" }));
  await screen.findByRole("textbox", { name: "Server address" });
  fireEvent.keyDown(document.body, { key: "Escape" });
  const add = await screen.findByRole("button", { name: "Add server" });
  expect(document.activeElement).toBe(add);

  const nextUser = "x".repeat(26);
  vi.mocked(selectInstallation).mockImplementationOnce(async () => {
    launch.mockResolvedValue({ ...own, serverUrl: next, userId: nextUser });
  });
  fireEvent.click(add);
  const input = await screen.findByRole("textbox", { name: "Server address" });
  fireEvent.change(input, { target: { value: "chat.example.test/Work/Lab/" } });
  fireEvent.submit(input.closest("form") as HTMLFormElement);
  await screen.findByRole("heading", { name: "No teams yet" });
  expect(screen.getByText(tooltipText(next))).toBeTruthy();
  expect(selectInstallation).toHaveBeenCalledExactlyOnceWith(next);
  expect(open.mock.calls).toEqual([
    [origin, user],
    [next, nextUser],
  ]);
  expect(inspect).not.toHaveBeenCalled();
  expect(signInWithBrowser).not.toHaveBeenCalled();
});

test.each([true, false])(
  "returning after adding a third server uses the current registry (%s)",
  async (originalRegistered) => {
    const lab = `${origin}/Lab`;
    const third = "https://third.example.test";
    const otherUser = "z".repeat(26);
    let selected = origin;
    let installations = [origin, lab];
    let authenticatedThird = false;
    launch.mockImplementation(async () =>
      selected === third && !authenticatedThird
        ? { status: "sign_in_required", serverUrl: third, installations }
        : {
            status: "ready",
            serverUrl: selected,
            userId: selected === origin ? user : otherUser,
            installations,
          },
    );
    vi.mocked(readInstallationSelection).mockImplementation(async () => ({
      installations,
      selected,
    }));
    vi.mocked(connectInstallation).mockImplementation(async (url) => {
      installations = originalRegistered ? [origin, lab, url] : [lab, url];
      selected = url;
    });
    vi.mocked(selectInstallation).mockImplementation(async (url) => {
      if (!installations.includes(url)) throw "not_registered";
      selected = url;
    });
    inspect.mockResolvedValue({
      ...profile,
      serverUrl: third,
      siteName: "Third",
    });
    const open = vi.mocked(openAccountRestConnection);
    open.mockResolvedValue({
      subscribeToDepartures: () => () => {},
      observeChannelEvents: async () => {},
      readJoinedTeams: async () => ({ teams: [], selectedTeam: null }),
      refreshJoinedTeams: async () => true,
      subscribeToWorkspacePreferences: () => () => {},
      lifetime: new AbortController().signal,
      readSavedComposerPreferences: async () => ({
        formattingBarHidden: { post: null, comment: null, edit: null },
      }),
      readSavedProfiles: async () => ({ profiles: {}, usernames: {} }),
      readWorkspaceSettings: async () => ({ preferences: null, server: null }),
      refreshWorkspaceServerPolicy: async () => false,
      close: async () => {},
    } as unknown as Awaited<ReturnType<typeof openAccountRestConnection>>);
    render(<App language="en" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Another server" }),
    );
    async function add() {
      fireEvent.click(screen.getByRole("button", { name: "Add server" }));
      const input = await screen.findByRole("textbox", {
        name: "Server address",
      });
      fireEvent.change(input, { target: { value: third } });
      fireEvent.submit(input.closest("form") as HTMLFormElement);
    }
    await add();
    await screen.findByText("Third");
    fireEvent.click(
      screen.getByRole("button", { name: "Change server address" }),
    );
    await screen.findByRole("textbox", { name: "Server address" });
    fireEvent.keyDown(document.body, { key: "Escape" });
    if (originalRegistered) {
      const restored = await screen.findByRole("button", {
        name: "Add server",
      });
      expect(document.activeElement).toBe(restored);
      expect(screen.getByText(tooltipText(third))).toBeTruthy();
      expect(selected).toBe(origin);
      expect(open).toHaveBeenCalledExactlyOnceWith(origin, user);
      authenticatedThird = true;
      await add();
      await screen.findByRole("heading", { name: "No teams yet" });
      expect(screen.getByText(tooltipText(third))).toBeTruthy();
      expect(open.mock.calls).toEqual([
        [origin, user],
        [third, otherUser],
      ]);
      expect(selected).toBe(third);
    } else {
      await screen.findByRole("alert");
      expect(selected).toBe(third);
      expect(installations).toEqual([lab, third]);
      expect(open).toHaveBeenCalledExactlyOnceWith(origin, user);
    }
    expect(connectInstallation).toHaveBeenCalledExactlyOnceWith(third);
    expect(vi.mocked(selectInstallation).mock.calls).toEqual(
      originalRegistered ? [[origin], [third]] : [[origin]],
    );
    expect(inspect).toHaveBeenCalledOnce();
    expect(signInWithBrowser).not.toHaveBeenCalled();
  },
);
test.skipIf(targetPlatform !== "linux")(
  "Linux retries a saved server after unlocking the keyring",
  async () => {
    launch
      .mockImplementationOnce(async (selected) => {
        selected?.(origin, [origin]);
        throw "credential_storage_unavailable";
      })
      .mockResolvedValue({
        status: "sign_in_required",
        serverUrl: origin,
        installations: [origin],
      });
    inspect.mockResolvedValue(profile);
    render(<App language="en" />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "keyring is running and unlocked",
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Not yet available in Ummka for Linux");
    expect(screen.getByText("GitLab")).toBeTruthy();
    expect(launch).toHaveBeenCalledTimes(2);
  },
);

test("first launch offers Restart when the AppImage finishes installing during sign-in", async () => {
  vi.spyOn(platform, "targetPlatform", "get").mockReturnValue("linux");
  vi.spyOn(platform, "usesMacOSOverlay", "get").mockReturnValue(false);
  vi.spyOn(platform, "isAndroid", "get").mockReturnValue(false);
  vi.spyOn(platform, "updatesFromGitHub", "get").mockReturnValue(true);
  launch.mockResolvedValue({ status: "first_launch" });
  vi.spyOn(updates, "installedUpdate").mockResolvedValue(null);
  vi.spyOn(updates, "checkUpdate").mockResolvedValue({
    version: "1.2.0",
    downloaded: false,
    appImage: true,
  });
  vi.spyOn(updates, "downloadUpdate").mockResolvedValue(undefined);
  let finish!: () => void;
  const installation = new Promise<"installer">((resolve) => {
    finish = () => resolve("installer");
  });
  const install = vi
    .spyOn(updates, "installUpdate")
    .mockReturnValue(installation);
  const restart = vi
    .spyOn(updates, "restartUpdate")
    .mockRejectedValueOnce(new Error("AppImage moved"))
    .mockReturnValue(new Promise<void>(() => {}));
  render(<App language="en" />);
  const field = await screen.findByRole("textbox", { name: "Server address" });
  field.focus();
  fireEvent.change(field, { target: { value: "chat.example.org" } });
  await waitFor(() => expect(install).toHaveBeenCalledWith("1.2.0"));
  expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
  const liveRegion = screen.getByRole("status");
  expect(liveRegion.textContent).toBe("");
  finish();
  const button = await screen.findByRole("button", { name: "Restart" });
  expect(screen.getByText("Ummka 1.2.0 installed")).toBe(liveRegion);
  expect(document.activeElement).toBe(field);
  expect(screen.getByDisplayValue("chat.example.org")).toBe(field);
  button.focus();
  fireEvent.click(button);
  await waitFor(() => expect(restart).toHaveBeenCalledExactlyOnceWith("1.2.0"));
  await screen.findByText("Couldn’t restart Ummka");
  expect(field.closest("[inert]")).toBeNull();
  const retry = screen.getByRole("button", { name: "Retry restart" });
  expect(document.activeElement).toBe(retry);
  fireEvent.click(retry);
  await waitFor(() => expect(restart).toHaveBeenCalledTimes(2));
  expect(restart).toHaveBeenLastCalledWith("1.2.0");
  expect(updates.downloadUpdate).toHaveBeenCalledOnce();
  expect(install).toHaveBeenCalledOnce();
  const status = screen.getByText("Restarting Ummka…");
  expect(field.closest("[inert]")).not.toBeNull();
  expect(status.closest('[role="status"]')).not.toBeNull();
  expect(status.closest("[inert]")).toBeNull();
  expect(button.closest("[inert]")).toBeNull();
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(button);
});

test("retries a failed protected-store read before offering an empty address", async () => {
  launch
    .mockRejectedValueOnce("credential_storage_unavailable")
    .mockResolvedValue({ status: "first_launch" });
  const view = render(<App language="en" />);
  await screen.findByRole("alert");
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("textbox", { name: "Server address" });
  expect(inspect).not.toHaveBeenCalled();
  view.unmount();
});

function holdStartupInbox() {
  let empty!: () => void;
  vi.mocked(watchSystemChannelsLinks).mockImplementationOnce(
    async (_navigate, _failure, _signal, observers) => {
      empty = () => observers?.onEmpty?.();
      return { retry: vi.fn(), dismiss: vi.fn() };
    },
  );
  return () => act(async () => empty());
}

test("waits for the startup route on an empty installation without opening an account", async () => {
  launch.mockResolvedValue({ status: "first_launch" });
  const emptyInbox = holdStartupInbox();
  render(<App language="en" />);
  await act(async () => {});
  expect(launch).toHaveBeenCalledOnce();
  expect(screen.queryByRole("textbox", { name: "Server address" })).toBeNull();
  await emptyInbox();
  await screen.findByRole("textbox", { name: "Server address" });
  expect(openAccountRestConnection).not.toHaveBeenCalled();
});

test("uses the usual account error and retries only on request when preparation fails", async () => {
  const { connection } = offlineWorkspace();
  const emptyInbox = holdStartupInbox();
  vi.mocked(openAccountRestConnection).mockRejectedValueOnce(
    "credential_storage_unavailable",
  );
  render(<App language="en" />);
  await act(async () => {});
  expect(openAccountRestConnection).toHaveBeenCalledExactlyOnceWith(
    origin,
    user,
  );
  expect(screen.queryByRole("alert")).toBeNull();
  await emptyInbox();
  await screen.findByText("Couldn’t read the account data on this device.");
  expect(connection.readJoinedTeams).not.toHaveBeenCalled();
  expect(openAccountRestConnection).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("Saved in General");
  expect(openAccountRestConnection).toHaveBeenCalledTimes(2);
  expect(openAccountRestConnection).toHaveBeenLastCalledWith(origin, user);
  expect(connection.readJoinedTeams).toHaveBeenCalledOnce();
});
test("restored sign-in opens the saved list with one server and returns focus", async () => {
  launch.mockResolvedValue({
    status: "sign_in_required",
    serverUrl: origin,
    installations: [origin],
  });
  inspect.mockResolvedValue(profile);
  render(<App language="en" />);
  await screen.findByRole("heading", { name: "Sign in again" });
  expect(inspect.mock.calls[0][0]).toBe(origin);
  expect(connectInstallation).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("button", { name: "Change server address" }),
  ).toBeNull();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Another server" }));
  expect(
    screen.getByRole("heading", { name: "Servers on this device" }),
  ).toBeTruthy();
  expect(screen.queryByText("Message link is waiting for sign-in")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add server" }));
  expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe("");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Add server" }),
  );
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Another server" }),
  );
  expect(selectInstallation).not.toHaveBeenCalled();
  expect(inspect).toHaveBeenCalledOnce();
});
test("keeps the saved list open on a failed switch and reads the new installation after retry", async () => {
  const next = "https://chat.example.test/Other";
  const installations = [origin, next];
  launch
    .mockResolvedValueOnce({
      status: "sign_in_required",
      serverUrl: origin,
      installations,
    })
    .mockResolvedValue({
      status: "sign_in_required",
      serverUrl: next,
      installations,
    });
  inspect.mockImplementation(async (url) => ({ ...profile, serverUrl: url }));
  vi.mocked(selectInstallation)
    .mockRejectedValueOnce("fixture failure")
    .mockResolvedValueOnce();
  render(<App language="en" />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Another server" }),
  );
  const destination = screen.getByRole("button", {
    name: /chat.example.test.*Other/,
  });
  fireEvent.click(destination);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Couldn’t switch servers.",
  );
  expect(inspect).toHaveBeenCalledOnce();
  fireEvent.click(destination);
  await screen.findByRole("heading", { name: "Sign in again" });
  expect(screen.getByText(tooltipText(next))).toBeTruthy();
  expect(inspect.mock.calls.map(([url]) => url)).toEqual([origin, next]);
  expect(connectInstallation).not.toHaveBeenCalled();
});
function BackOnFirstFrame() {
  useLayoutEffect(() => {
    screen.getByRole("button", { name: "Change server address" }).click();
  }, []);
  return null;
}

test("Back cancels a saved server even in the first visible frame", async () => {
  inspect.mockResolvedValue(profile);
  await act(async () => {
    render(
      <>
        <ServerSignIn
          connect={connectInstallation}
          savedServer={origin}
          language="en"
          onAccountChanged={vi.fn()}
        />
        <BackOnFirstFrame />
      </>,
    );
  });
  expect(inspect).toHaveBeenCalledOnce();
  expect(inspect.mock.calls[0][1]?.aborted).toBe(true);
  const field = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Server address",
  });
  expect(field.value).toBe(origin);
  expect(field.readOnly).toBe(false);
  expect(document.activeElement).toBe(field);
  expect(
    screen.queryByRole("button", { name: "Sign in with GitLab" }),
  ).toBeNull();
});

test.each(
  isAndroid ? ["button", "Escape", "system Back"] : ["button", "Escape"],
)(
  "%s cancels a slow saved server and ignores its delayed profile",
  async (action) => {
    launch.mockResolvedValue({
      status: "sign_in_required",
      serverUrl: origin,
      installations: [origin],
    });
    let finish!: (value: typeof profile) => void;
    inspect.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(<App language="en" />);
    const back = await screen.findByRole("button", {
      name: "Change server address",
    });
    if (action === "button") fireEvent.click(back);
    else if (action === "Escape")
      expect(fireEvent.keyDown(window, { key: "Escape" })).toBe(false);
    else {
      expect(nativeBack).toBeTypeOf("function");
      act(() => nativeBack?.());
    }
    expect(inspect.mock.calls[0][1]?.aborted).toBe(true);
    await act(async () => finish(profile));
    const address = screen.getByRole<HTMLInputElement>("textbox");
    expect(address.value).toBe(origin);
    expect(address.readOnly).toBe(false);
    expect(document.activeElement).toBe(address);
    expect(screen.queryByRole("heading", { name: "Sign in again" })).toBeNull();
  },
);
function offlineWorkspace() {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  launch.mockResolvedValue({
    status: "ready",
    serverUrl: origin,
    userId: user,
    installations: [origin],
  });
  const team = {
    id: "b".repeat(26),
    name: "winter",
    displayName: "Winter HQ",
    roles: "",
    preferenceRank: null,
  };
  const channelId = "c".repeat(26),
    otherId = "d".repeat(26);
  const channel = (id: string, name: string) => ({
    id,
    kind: "O",
    roles: id === channelId ? "writer" : "reader",
    name,
    displayName: name,
    header: "",
    purpose: "",
    createAt: 1,
    deleteAt: 0,
    muted: false,
    lastPostAt: 20,
    lastRootPostAt: null,
    lastViewedAt: 20,
    totalMsgCount: 1,
    totalMsgCountRoot: null,
    msgCount: 1,
    msgCountRoot: null,
    mentionCount: 0,
    mentionCountRoot: 0,
    urgentMentionCount: 0,
  });
  const rooms = [channel(channelId, "General"), channel(otherId, "Design")];
  const directIds: string[] = [];
  let selected = channelId;
  const connection = {
    subscribeToDepartures: () => () => {},
    observeChannelEvents: vi.fn(async () => {}),
    readWorkspaceSettings: vi.fn().mockResolvedValue({
      preferences: {
        nameFormat: null,
        collapsedThreads: null,
        separateUnreads: null,
        limit: null,
        directShown: {},
        groupShown: {},
        viewTimes: {},
      },
      server: {
        collapsedThreads: "disabled",
        nameFormat: "username",
        lockNameFormat: false,
        separateUnreads: false,
      },
    }),
    refreshWorkspaceServerPolicy: vi.fn().mockResolvedValue(true),
    readManagedChannelCategories: vi.fn(async (teamId: string) => ({
      kind: "unavailable",
      teamId,
    })),
    readTeamSidebar: vi.fn(async () => ({
      selectedChannel: selected,
      data: {
        channels: rooms,
        categories: [
          {
            id: "main",
            kind: "channels",
            displayName: "Channels",
            collapsed: false,
            muted: false,
            sorting: "manual",
            channelIds: [channelId, otherId],
          },
          {
            id: "direct-category",
            kind: "direct_messages",
            displayName: "Direct messages",
            collapsed: false,
            muted: false,
            sorting: "recent",
            channelIds: directIds,
          },
        ],
      },
    })),
    readConversationRecipients:
      vi.fn<
        Awaited<
          ReturnType<typeof openAccountRestConnection>
        >["readConversationRecipients"]
      >(),
    openRecipientConversation:
      vi.fn<
        Awaited<
          ReturnType<typeof openAccountRestConnection>
        >["openRecipientConversation"]
      >(),
    selectSidebarChannel: vi.fn(
      async (
        _team: string,
        id: string,
      ): Promise<SidebarSelectionReceipt | null> => {
        const previous = selected;
        selected = id;
        return {
          version: crypto.randomUUID().replaceAll("-", ""),
          previous: previous
            ? { kind: "channel", channelId: previous }
            : { kind: "initial" },
        };
      },
    ),
    recordChannelVisit: vi.fn().mockResolvedValue(null),
    refreshTeamSidebar: vi.fn(),
    readSavedTeamRoles: vi.fn().mockResolvedValue({
      systemRoles: "",
      definitions: [
        { name: "writer", permissions: ["create_post"] },
        { name: "reader", permissions: [] },
      ],
    }),
    refreshTeamRoles: vi.fn(),
    readDraft: vi.fn(async () => ({
      message: "Text saved on this device",
      revision: "saved",
    })),
    saveDraft: vi.fn(),
    submitDraft: vi.fn(),
    readPendingPosts: vi.fn(async ({ channelId: id }) =>
      id === channelId
        ? [
            {
              channelId: id,
              rootId: null,
              pendingId: "local-fixture",
              sequence: 1,
              createdAt: 8,
              message: "Offline outgoing in General",
              attempt: 1,
              refusal: null,
              confirmedPostId: null,
              files: [],
              previousLogin: false,
            },
          ]
        : [],
    ),
    subscribeToPostActivity: vi.fn(() => () => {}),
    subscribeToChannelHistory: vi.fn(() => () => {}),
    subscribeToSavedPostState: vi.fn(() => () => {}),
    getSavedPostPresentation: () => "loading",
    retireDeliveredPosts: vi.fn().mockResolvedValue(0),
    getOutgoingPostState: (post: PendingPost) =>
      outgoingRowState(post, undefined, false),
    readChannelWindow: vi.fn(async ({ channelId: id }) => ({
      posts: [
        {
          id,
          channelId: id,
          userId: user,
          createAt: 5,
          editAt: 0,
          isPinned: false,
          type: "",
          message: id === channelId ? "Saved in General" : "Saved in Design",
        },
      ],
      older: { kind: "end" },
      newer: { kind: "end" },
      firstInaccessiblePostTime: 0,
    })),
    refreshChannelHistory: vi.fn(),
    ...emptyNavigationDrafts(),
    lifetime: new AbortController().signal,
    readSavedProfiles: vi.fn(
      async (_query: { ids: readonly string[] }): Promise<SavedProfiles> => ({
        profiles: {},
        usernames: {},
      }),
    ),
    refreshSavedProfiles: vi.fn(),
    readJoinedTeams: vi
      .fn()
      .mockResolvedValue({ teams: [team], selectedTeam: team.id }),
    reopenKnownConversation:
      vi.fn<
        (
          teamId: string,
          id: string,
          signal?: AbortSignal,
        ) => Promise<"confirmed" | "alreadyShown">
      >(),
    readKnownConversationVisibility:
      vi.fn<
        Awaited<
          ReturnType<typeof openAccountRestConnection>
        >["readKnownConversationVisibility"]
      >(),
    selectJoinedTeam: vi.fn().mockResolvedValue(true),
    refreshCommandCatalog: vi.fn().mockResolvedValue(true),
    readStoredCommandCatalog: vi.fn().mockResolvedValue(null),
    refreshJoinedTeams: vi.fn().mockRejectedValue("network"),
    subscribeToWorkspacePreferences: vi.fn((_changed: () => void) => () => {}),
    readSavedComposerPreferences: async () => ({
      formattingBarHidden: { post: null, comment: null, edit: null },
    }),
    close: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(openAccountRestConnection).mockResolvedValue(
    connection as unknown as Awaited<
      ReturnType<typeof openAccountRestConnection>
    >,
  );
  return {
    team,
    channelId,
    otherId,
    connection,
    rooms,
    directIds,
    channel,
    get selected() {
      return selected;
    },
    set selected(id: string) {
      selected = id;
    },
  };
}

test("restores saved and outgoing posts within seven seconds with the measured Android startup delays", async () => {
  vi.useFakeTimers();
  try {
    const { connection, team, channelId } = offlineWorkspace();
    const open = vi.mocked(openAccountRestConnection);
    const identity = await launch();
    const owner = await open(origin, user);
    const sidebar = await connection.readTeamSidebar();
    const policy = await connection.readWorkspaceSettings();
    const history = await connection.readChannelWindow({ channelId });
    function replyAfter<T>(value: T, ms: number) {
      return new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
    }
    vi.mocked(watchSystemChannelsLinks).mockImplementation(
      async (_navigate, _failure, _signal, observers) => {
        await replyAfter(null, 2632);
        observers?.onEmpty?.();
        return { retry: vi.fn(), dismiss: vi.fn() };
      },
    );
    launch.mockClear().mockImplementation(() => replyAfter(identity, 15));
    open.mockClear().mockImplementation(() => replyAfter(owner, 3300));
    connection.readJoinedTeams.mockImplementation(() =>
      replyAfter({ teams: [team], selectedTeam: team.id }, 233),
    );
    connection.readTeamSidebar
      .mockClear()
      .mockImplementation(() => replyAfter(sidebar, 432));
    connection.readWorkspaceSettings.mockImplementation(() =>
      replyAfter(policy, 1511),
    );
    connection.readChannelWindow
      .mockClear()
      .mockImplementation(() => replyAfter(history, 31));
    render(<App language="en" />);
    for (let elapsed = 0; elapsed < 7000; elapsed += 50)
      await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(screen.getByText("Saved in General")).toBeTruthy();
    expect(screen.getByText("Offline outgoing in General")).toBeTruthy();
    expect(launch).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledExactlyOnceWith(origin, user);
    expect(connection.readChannelWindow).toHaveBeenCalledOnce();
    expect(connection.refreshChannelHistory).not.toHaveBeenCalled();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test("opens a hidden known conversation offline and returns to its draft selection through the quick switcher", async () => {
  const { team, channelId, channel, rooms, connection } = offlineWorkspace();
  const peer = "e".repeat(26),
    hiddenId = "f".repeat(26);
  rooms.push({
    ...channel(hiddenId, `${user}__${peer}`),
    kind: "D",
    displayName: "",
    lastViewedAt: 0,
  });
  const person = channelProfile({
    id: peer,
    username: "winter-owl",
    nickname: "Полярная сова",
  });
  connection.readSavedProfiles.mockImplementation(async ({ ids }) =>
    ids.includes(peer)
      ? { profiles: { [peer]: person }, usernames: {} }
      : { profiles: {}, usernames: {} },
  );
  render(<App language="en" />);
  const generalDraft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  generalDraft.focus();
  generalDraft.setSelectionRange(2, 2);
  const shortcut = { code: "KeyK", key: "л", ...workspaceCommandModifier() };
  fireEvent.keyDown(generalDraft, shortcut);
  const firstField = await screen.findByRole("combobox");
  fireEvent.keyDown(firstField, {
    ...shortcut,
    repeat: true,
  });
  expect(document.activeElement).toBe(firstField);
  fireEvent.keyDown(firstField, shortcut);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(generalDraft);
  generalDraft.setSelectionRange(2, 6, "backward");
  fireEvent.click(screen.getByRole("button", { name: "Find a channel" }));
  const swift = within(
    await screen.findByRole("dialog", { name: "Find a channel" }),
  );
  const query = swift.getByRole("combobox");
  expect(document.activeElement).toBe(query);
  const initial = swift.getAllByRole("option");
  expect(initial[0].getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(query, { key: "ArrowUp" });
  expect(initial.at(-1)?.getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(query, { key: "ArrowDown" });
  expect(initial[0].getAttribute("aria-selected")).toBe("true");
  fireEvent.change(query, { target: { value: "@полярная" } });
  const hidden = await swift.findByRole("option", { name: /winter-owl/ });
  expect(query.getAttribute("aria-activedescendant")).toBe(hidden.id);
  const reads = connection.readSavedProfiles.mock.calls.length;
  fireEvent.change(query, { target: { value: "@winter" } });
  fireEvent.keyDown(query, { key: "Enter", isComposing: true });
  expect(connection.selectSidebarChannel).not.toHaveBeenCalled();
  expect(connection.readSavedProfiles).toHaveBeenCalledTimes(reads);
  fireEvent.keyDown(query, { key: "Enter" });
  await waitFor(() =>
    expect(connection.selectSidebarChannel).toHaveBeenLastCalledWith(
      team.id,
      hiddenId,
    ),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  await screen.findByRole("heading", { name: "winter-owl" });
  fireEvent.click(screen.getByRole("button", { name: "Find a channel" }));
  const again = within(
    await screen.findByRole("dialog", { name: "Find a channel" }),
  );
  fireEvent.change(again.getByRole("combobox"), {
    target: { value: "#general" },
  });
  const general = again.getByRole("option", { name: "General" });
  expect(general.querySelector("mark")?.textContent).toBe("General");
  fireEvent.click(general);
  const reopened = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  expect(reopened.value).toBe("Text saved on this device");
  expect([
    reopened.selectionStart,
    reopened.selectionEnd,
    reopened.selectionDirection,
  ]).toEqual([2, 6, "backward"]);
  expect(connection.selectSidebarChannel).toHaveBeenLastCalledWith(
    team.id,
    channelId,
  );
  const trigger = screen.getByRole("button", { name: "Find a channel" });
  trigger.focus();
  fireEvent.click(trigger);
  const popup = await screen.findByRole("dialog");
  const input = within(popup).getByRole("combobox");
  fireEvent.change(input, { target: { value: "definitely-no-such-room" } });
  expect(await within(popup).findByText("No conversations found")).toBeTruthy();
  expect(input.getAttribute("aria-expanded")).toBe("false");
  expect(input.hasAttribute("aria-activedescendant")).toBe(false);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(document.activeElement).toBe(input);
  fireEvent.keyDown(input, { key: "Escape" });
  expect(document.activeElement).toBe(trigger);
  expect(connection.refreshSavedProfiles).not.toHaveBeenCalled();
  expect(connection.refreshTeamSidebar).not.toHaveBeenCalled();
  expect(connection.reopenKnownConversation).not.toHaveBeenCalled();
});

async function openHiddenFromFinder(kind: "D" | "G") {
  const { team, channelId, rooms, directIds, channel, connection } =
    offlineWorkspace();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const id = "f".repeat(26),
    peer = "e".repeat(26);
  const rowTitle = kind === "D" ? "winter-owl" : "winter-owl, cloud";
  rooms.push({
    ...channel(id, kind === "D" ? `${user}__${peer}` : "group-key"),
    displayName: kind === "D" ? "" : rowTitle,
    kind,
    roles: "writer",
  });
  directIds.push(id);
  const saved = await connection.readWorkspaceSettings();
  const person = channelProfile({
    id: peer,
    username: "winter-owl",
    deleteAt: 0,
  });
  connection.readSavedProfiles.mockResolvedValue({
    profiles: { [peer]: person },
    usernames: { "winter-owl": peer },
  });
  const storeVisibility = (shown: boolean) => {
    connection.readWorkspaceSettings.mockResolvedValue({
      ...saved,
      preferences: {
        ...saved.preferences,
        directShown: kind === "D" ? { [peer]: shown } : {},
        groupShown: kind === "G" ? { [id]: shown } : {},
      },
    });
  };
  connection.refreshJoinedTeams.mockResolvedValue(true);
  const view = render(<App language="en" />);
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  await waitFor(() => expect(connection.refreshJoinedTeams).toHaveBeenCalled());
  connection.refreshJoinedTeams.mockClear();
  const pressChoice = async (term: string, title: string) => {
    fireEvent.click(screen.getByRole("button", { name: "Find a channel" }));
    const popup = within(await screen.findByRole("dialog"));
    fireEvent.change(popup.getByRole("combobox"), { target: { value: term } });
    fireEvent.click(await popup.findByRole("option", { name: title }));
  };
  const pick = async (term: string, title: string) => {
    await pressChoice(term, title);
    await screen.findByRole("heading", { name: title });
  };
  return {
    team,
    channelId,
    id,
    rowTitle,
    storeVisibility,
    field,
    connection,
    pick,
    pressChoice,
    unmount: view.unmount,
  };
}

test.each(["D", "G"] as const)(
  "returns hidden %s to the personal sidebar after choosing a different channel",
  async (kind) => {
    const { team, id, rowTitle, storeVisibility, field, connection, pick } =
      await openHiddenFromFinder(kind);
    let confirm!: () => void;
    connection.reopenKnownConversation.mockImplementation(
      () =>
        new Promise((resolve) => {
          confirm = () => {
            storeVisibility(true);
            resolve("confirmed");
          };
        }),
    );
    field.setSelectionRange(2, 5, "backward");
    expect(screen.queryByRole("button", { name: rowTitle })).toBeNull();
    await pick("winter-owl", rowTitle);
    await waitFor(() =>
      expect(connection.reopenKnownConversation).toHaveBeenCalledWith(
        team.id,
        id,
        expect.any(AbortSignal),
      ),
    );
    expect(connection.selectSidebarChannel).toHaveBeenCalledWith(team.id, id);
    await pick("#general", "General");
    expect(screen.queryByRole("button", { name: rowTitle })).toBeNull();
    await act(async () => confirm());
    await screen.findByRole("button", { name: rowTitle });
    const draft = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #General…",
    });
    expect(draft.value).toBe("Text saved on this device");
    expect([draft.selectionStart, draft.selectionEnd]).toEqual([2, 5]);
    await pick("winter-owl", rowTitle);
    await waitFor(() =>
      expect(connection.selectSidebarChannel).toHaveBeenCalledTimes(3),
    );
    expect(connection.reopenKnownConversation).toHaveBeenCalledTimes(1);
    expect(connection.refreshJoinedTeams).not.toHaveBeenCalled();
    expect(connection.saveDraft).not.toHaveBeenCalled();
  },
);

test.each(["D", "G"] as const)(
  "chooses %s again after a confirmed preference was hidden on another device",
  async (kind) => {
    const { team, id, rowTitle, storeVisibility, connection, pick, unmount } =
      await openHiddenFromFinder(kind);
    connection.reopenKnownConversation.mockImplementation(async () => {
      storeVisibility(true);
      return "confirmed";
    });
    await pick("winter-owl", rowTitle);
    await pick("#general", "General");
    await screen.findByRole("button", { name: rowTitle });
    expect(connection.reopenKnownConversation).toHaveBeenCalledTimes(1);
    expect(connection.refreshJoinedTeams).not.toHaveBeenCalled();

    unmount();
    storeVisibility(false);
    render(<App language="en" />);
    await screen.findByRole("heading", { name: "General" });
    await waitFor(() =>
      expect(connection.refreshJoinedTeams).toHaveBeenCalled(),
    );
    connection.refreshJoinedTeams.mockClear();
    expect(screen.queryByRole("button", { name: rowTitle })).toBeNull();
    await pick("winter-owl", rowTitle);
    await waitFor(() =>
      expect(connection.reopenKnownConversation).toHaveBeenCalledTimes(2),
    );
    expect(connection.reopenKnownConversation).toHaveBeenLastCalledWith(
      team.id,
      id,
      expect.any(AbortSignal),
    );
    await pick("#general", "General");
    await screen.findByRole("button", { name: rowTitle });
    await pick("winter-owl", rowTitle);
    await waitFor(() =>
      expect(connection.selectSidebarChannel).toHaveBeenCalledTimes(5),
    );
    expect(connection.reopenKnownConversation).toHaveBeenCalledTimes(2);
    expect(connection.refreshJoinedTeams).not.toHaveBeenCalled();
  },
);

test("only the exact read retries an unconfirmed write and the retired window cannot publish its result", async () => {
  const { team, id, rowTitle, connection, pick, unmount } =
    await openHiddenFromFinder("D");
  connection.reopenKnownConversation.mockRejectedValueOnce("network");
  connection.readKnownConversationVisibility.mockRejectedValueOnce("network");
  await pick("winter-owl", rowTitle);
  const writeError = await screen.findByText(
    "Couldn’t confirm that this conversation is visible on your other devices.",
  );
  expect(connection.reopenKnownConversation).toHaveBeenCalledTimes(1);
  expect(connection.refreshJoinedTeams).not.toHaveBeenCalled();
  expect(
    connection.readKnownConversationVisibility,
  ).toHaveBeenCalledExactlyOnceWith(team.id, id, expect.any(AbortSignal));
  let finish!: () => void;
  connection.readKnownConversationVisibility.mockImplementationOnce(
    () =>
      new Promise<"open">((resolve) => {
        finish = () => resolve("open");
      }),
  );
  const retryRead = within(writeError.parentElement as HTMLElement).getByRole(
    "button",
    { name: "Check visibility" },
  );
  fireEvent.click(retryRead);
  fireEvent.click(retryRead);
  await waitFor(() =>
    expect(connection.readKnownConversationVisibility).toHaveBeenCalledTimes(2),
  );
  const reads = connection.readWorkspaceSettings.mock.calls.length;
  const signal = connection.readKnownConversationVisibility.mock.lastCall?.[2];
  unmount();
  expect(signal?.aborted).toBe(true);
  const secondUser = "t".repeat(26);
  const second = offlineWorkspace().connection;
  launch.mockResolvedValue({
    status: "ready",
    serverUrl: origin,
    userId: secondUser,
    installations: [origin],
  });
  render(<App language="en" />);
  await screen.findByRole("heading", { name: "General" });
  expect(openAccountRestConnection).toHaveBeenLastCalledWith(
    origin,
    secondUser,
  );
  const secondReads = second.readWorkspaceSettings.mock.calls.length;
  await act(async () => finish());
  expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(reads);
  expect(connection.reopenKnownConversation).toHaveBeenCalledTimes(1);
  expect(connection.refreshJoinedTeams).not.toHaveBeenCalled();
  expect(second.readWorkspaceSettings).toHaveBeenCalledTimes(secondReads);
  expect(second.reopenKnownConversation).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: rowTitle })).toBeNull();
});

test("going offline while SQLite saves an explicit hidden choice does not enqueue a later PUT", async () => {
  const { rowTitle, connection, pick } = await openHiddenFromFinder("D");
  let finish!: () => void;
  connection.selectSidebarChannel.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({ version: "2".repeat(32), previous: { kind: "initial" } });
      }),
  );
  await pick("winter-owl", rowTitle);
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await act(async () => finish());
  expect(connection.reopenKnownConversation).not.toHaveBeenCalled();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  fireEvent(window, new Event("online"));
  await waitFor(() => expect(connection.refreshJoinedTeams).toHaveBeenCalled());
  expect(connection.reopenKnownConversation).not.toHaveBeenCalled();
});

test("local selection failure cannot write personal visibility", async () => {
  const { id, team, rowTitle, connection, pressChoice } =
    await openHiddenFromFinder("D");
  connection.selectSidebarChannel.mockResolvedValueOnce(null);
  await pressChoice("winter-owl", rowTitle);
  await screen.findByText("Couldn’t save the selected channel.");
  expect(screen.queryByRole("heading", { name: rowTitle })).toBeNull();
  expect(connection.selectSidebarChannel).toHaveBeenCalledWith(team.id, id);
  expect(connection.reopenKnownConversation).not.toHaveBeenCalled();
});
test("keeps a typed quick-switch query when saved profile lookup fails", async () => {
  const { rooms, channel, connection } = offlineWorkspace();
  const peer = "e".repeat(26);
  rooms.push({
    ...channel("f".repeat(26), `${user}__${peer}`),
    kind: "D",
    displayName: "",
  });
  render(<App language="en" />);
  await screen.findByRole("textbox", { name: "Message #General…" });
  let fail!: (reason: string) => void;
  connection.readSavedProfiles.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Find a channel" }));
  const dialog = within(await screen.findByRole("dialog"));
  const field = dialog.getByRole<HTMLInputElement>("combobox");
  fireEvent.change(field, { target: { value: "winter-owl" } });
  expect(dialog.getByRole("status").textContent).toBe(
    "Loading saved conversations…",
  );
  await act(async () => fail("history_storage_unavailable"));
  expect(dialog.getByRole("alert").textContent).toBe(
    "Couldn’t read or save the data on this device.",
  );
  expect(dialog.queryByText("No conversations found")).toBeNull();
  expect(field.value).toBe("winter-owl");
  expect(document.activeElement).toBe(field);
  fireEvent.change(field, { target: { value: "gen" } });
  expect(dialog.getByRole("option", { name: "General" })).toBeTruthy();
  expect(connection.refreshSavedProfiles).not.toHaveBeenCalled();
});

test("private responses survive a round trip through the team chooser within one signed session", async () => {
  const { team, connection, channelId } = offlineWorkspace();
  const summer = {
    ...team,
    id: "s".repeat(26),
    name: "summer",
    displayName: "Summer HQ",
  };
  const joined = { teams: [team, summer], selectedTeam: team.id };
  connection.readJoinedTeams.mockImplementation(async () => ({ ...joined }));
  connection.selectJoinedTeam.mockImplementation(async (id: string) => {
    joined.selectedTeam = id;
    return true;
  });
  const factory = vi.spyOn(privateSystem, "privateMessages");
  try {
    render(<App language="en" />);
    await screen.findByText("Saved in General");
    const store = factory.mock.results.at(-1)?.value;
    if (!store) throw Error("Missing session responses");
    act(() => store.add({ channelId }, "Images collapsed"));
    await screen.findByText("Images collapsed");
    for (const [from, to] of [
      [team, summer],
      [summer, team],
    ]) {
      fireEvent.click(
        screen.getByRole("button", { name: "Team menu, " + from.displayName }),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Teams and servers" }),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: to.displayName }),
      );
      await screen.findByRole("button", {
        name: "Team menu, " + to.displayName,
      });
    }
    await screen.findByText("Saved in General");
    expect(screen.getByText("Images collapsed")).toBeTruthy();
    expect(openAccountRestConnection).toHaveBeenCalledTimes(1);
  } finally {
    factory.mockRestore();
  }
});

function allowTeamSettings(
  connection: ReturnType<typeof offlineWorkspace>["connection"],
  team: ReturnType<typeof offlineWorkspace>["team"],
) {
  connection.readJoinedTeams.mockResolvedValue({
    teams: [{ ...team, roles: "team_user" }],
    selectedTeam: team.id,
  });
  connection.readSavedTeamRoles.mockResolvedValue({
    systemRoles: "",
    definitions: [
      { name: "team_user", permissions: ["manage_team", "invite_user"] },
    ],
  });
  Object.assign(connection, {
    readTeamProfile: async () => ({
      displayName: team.displayName,
      description: "",
    }),
  });
}

function openTeamAccess(settings: ReturnType<typeof within>) {
  fireEvent.click(
    settings.queryByRole("tab", { name: "Access" }) ??
      settings.getByRole("button", { name: "Access" }),
  );
}

test("keeps an invalidated link out of Invite people after replacement readback", async () => {
  const { team, connection } = offlineWorkspace();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  allowTeamSettings(connection, team);
  const before = `${origin}/signup_user_complete/?id=${"a".repeat(26)}`;
  const after = `${origin}/signup_user_complete/?id=${"b".repeat(26)}`;
  const readTeamInviteLink = vi
    .fn<WorkspaceConnection["readTeamInviteLink"]>()
    .mockResolvedValueOnce(before)
    .mockResolvedValueOnce(before)
    .mockResolvedValueOnce(after);
  const regenerateTeamInviteLink = vi
    .fn<WorkspaceConnection["regenerateTeamInviteLink"]>()
    .mockResolvedValue({ kind: "applied", url: after });
  Object.assign(connection, { readTeamInviteLink, regenerateTeamInviteLink });
  render(<App language="en" />);
  const menu = await screen.findByRole("button", {
    name: `Team menu, ${team.displayName}`,
  });
  fireEvent.click(menu);
  fireEvent.click(await screen.findByRole("button", { name: "Team settings" }));
  const settings = within(
    await screen.findByRole("dialog", { name: "Team settings" }),
  );
  openTeamAccess(settings);
  await settings.findByText(before);
  fireEvent.click(settings.getByRole("button", { name: "Regenerate link" }));
  fireEvent.click(
    within(
      screen.getByRole("dialog", { name: "Regenerate the invitation link?" }),
    ).getByRole("button", { name: "Regenerate" }),
  );
  await settings.findByText(after);
  expect(readTeamInviteLink).toHaveBeenCalledOnce();
  fireEvent.click(settings.getByRole("button", { name: "Close" }));
  fireEvent.click(menu);
  fireEvent.click(await screen.findByRole("button", { name: "Invite people" }));
  const invite = within(
    await screen.findByRole("dialog", { name: "Invite people" }),
  );
  const retry = await invite.findByRole("button", { name: "Retry" });
  expect(invite.queryByText(before)).toBeNull();
  expect(invite.queryByRole("button", { name: /^Copy(?: link)?$/ })).toBeNull();
  fireEvent.click(retry);
  await invite.findByText(after);
  expect(regenerateTeamInviteLink).toHaveBeenCalledOnce();
  expect(readTeamInviteLink).toHaveBeenCalledTimes(3);
});

test("keeps invitation verification when a system permalink switches servers during the write", async () => {
  const { team, connection } = offlineWorkspace();
  const other = offlineWorkspace();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const next = "https://summer.example.test";
  const otherUser = "z".repeat(26);
  const installations = [origin, next];
  let selected = origin;
  launch.mockImplementation(async () => ({
    status: "ready",
    serverUrl: selected,
    userId: selected === origin ? user : otherUser,
    installations,
  }));
  vi.mocked(readInstallationSelection).mockImplementation(async () => ({
    installations,
    selected,
  }));
  vi.mocked(selectInstallation).mockImplementation(async (serverUrl) => {
    selected = serverUrl;
  });
  vi.mocked(getCurrentAccountId).mockImplementation(async (serverUrl) =>
    serverUrl === origin ? user : otherUser,
  );
  const summer = { ...other.team, displayName: "Summer HQ" };
  other.connection.readJoinedTeams.mockResolvedValue({
    teams: [summer],
    selectedTeam: summer.id,
  });
  vi.mocked(openAccountRestConnection).mockImplementation(
    async (serverUrl) =>
      (serverUrl === origin
        ? connection
        : other.connection) as unknown as Awaited<
        ReturnType<typeof openAccountRestConnection>
      >,
  );
  allowTeamSettings(connection, team);
  const before = `${origin}/signup_user_complete/?id=${"a".repeat(26)}`;
  const after = `${origin}/signup_user_complete/?id=${"b".repeat(26)}`;
  const readTeamInviteLink = vi
    .fn<WorkspaceConnection["readTeamInviteLink"]>()
    .mockResolvedValueOnce(before)
    .mockResolvedValue(after);
  const regenerateTeamInviteLink = vi
    .fn<WorkspaceConnection["regenerateTeamInviteLink"]>()
    .mockImplementation(async (_teamId, signal) => {
      await new Promise<void>((resolve) =>
        signal?.addEventListener("abort", () => resolve(), { once: true }),
      );
      signal?.throwIfAborted();
      return { kind: "applied", url: after };
    });
  Object.assign(connection, {
    readTeamInviteLink,
    regenerateTeamInviteLink,
  });
  let receive!: Parameters<typeof watchSystemChannelsLinks>[0];
  vi.mocked(watchSystemChannelsLinks).mockImplementation(
    async (navigate, _error, _signal, observers) => {
      receive = navigate;
      observers?.onEmpty?.();
      return { retry: vi.fn(), dismiss: vi.fn() };
    },
  );
  async function settings() {
    fireEvent.click(
      await screen.findByRole("button", {
        name: `Team menu, ${team.displayName}`,
      }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Team settings" }),
    );
    const dialog = within(
      await screen.findByRole("dialog", { name: "Team settings" }),
    );
    openTeamAccess(dialog);
    return within(
      await dialog.findByRole("region", { name: "Invitation link" }),
    );
  }
  async function openServer(serverUrl: string, userId: string) {
    const postId = "p".repeat(26);
    await act(async () => {
      void receive(
        {
          id: serverUrl,
          href: `${serverUrl}/winter/pl/${postId}`,
          resolveRoute: async () => ({
            status: "ready",
            target: { kind: "permalink", serverUrl, team: "winter", postId },
            userId,
          }),
        },
        new AbortController().signal,
      );
    });
  }
  render(<App language="en" />);
  const there = await settings();
  await there.findByText(before);
  fireEvent.click(there.getByRole("button", { name: "Regenerate link" }));
  fireEvent.click(
    within(
      screen.getByRole("dialog", { name: "Regenerate the invitation link?" }),
    ).getByRole("button", { name: "Regenerate" }),
  );
  expect(regenerateTeamInviteLink).toHaveBeenCalledOnce();
  expect(there.queryByText(before)).toBeNull();

  await openServer(next, otherUser);
  await screen.findByRole("button", {
    name: `Team menu, ${summer.displayName}`,
  });
  expect(regenerateTeamInviteLink.mock.calls[0][1]?.aborted).toBe(true);
  fireEvent.click(
    await screen.findByRole("button", { name: "Don’t open this link" }),
  );
  await openServer(origin, user);
  fireEvent.click(
    await screen.findByRole("button", { name: "Don’t open this link" }),
  );
  const back = await settings();
  expect(readTeamInviteLink).toHaveBeenCalledOnce();
  expect(back.queryByText(before)).toBeNull();
  fireEvent.click(back.getByRole("button", { name: "Check" }));
  await back.findByText(after);
  expect(readTeamInviteLink).toHaveBeenCalledTimes(2);
  expect(regenerateTeamInviteLink).toHaveBeenCalledOnce();
});

test("an unresolved team member removal survives a team switch within the same account", async () => {
  const { team, connection } = offlineWorkspace();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const winter = { ...team, roles: "team_user" };
  const summer = {
    ...winter,
    id: "s".repeat(26),
    name: "summer",
    displayName: "Summer HQ",
  };
  const joined = { teams: [winter, summer], selectedTeam: winter.id };
  const vera = channelProfile({ id: "v".repeat(26), username: "vera" });
  connection.readJoinedTeams.mockImplementation(async () => ({ ...joined }));
  connection.selectJoinedTeam.mockImplementation(async (id: string) => {
    joined.selectedTeam = id;
    return true;
  });
  connection.readSavedTeamRoles.mockResolvedValue({
    systemRoles: "",
    definitions: [
      { name: "team_user", permissions: ["remove_user_from_team"] },
    ],
  });
  const changeTeamMember = vi
    .fn<WorkspaceConnection["changeTeamMember"]>()
    .mockResolvedValue({ kind: "unconfirmed" });
  const readTeamMemberState = vi
    .fn<WorkspaceConnection["readTeamMemberState"]>()
    .mockResolvedValueOnce({ kind: "hidden" })
    .mockResolvedValueOnce({ kind: "absent" });
  Object.assign(connection, {
    changeTeamMember,
    readTeamMemberState,
    readTeamMemberDirectory: vi
      .fn<WorkspaceConnection["readTeamMemberDirectory"]>()
      .mockResolvedValue({
        members: [{ profile: vera, role: { kind: "hidden" } }],
        nextPage: null,
      }),
  });

  function teamMenu(name: string) {
    return screen.findByRole("button", { name: `Team menu, ${name}` });
  }
  async function roster(name: string) {
    fireEvent.click(await teamMenu(name));
    fireEvent.click(
      await screen.findByRole("button", { name: "Team members" }),
    );
    const list = within(
      await screen.findByRole("dialog", { name: "Team members" }),
    );
    const actions = await list.findByRole("button", {
      name: "Actions for vera",
    });
    fireEvent.click(actions);
    return list;
  }
  async function switchTeam(from: string, to: string) {
    fireEvent.click(await teamMenu(from));
    fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
    fireEvent.click(await screen.findByRole("button", { name: to }));
    await teamMenu(to);
  }

  render(<App language="en" />);
  const first = await roster(winter.displayName);
  fireEvent.click(
    await screen.findByRole("button", { name: "Remove from team" }),
  );
  const alert = within(
    await screen.findByRole("dialog", { name: "Remove from team?" }),
  );
  fireEvent.click(alert.getByRole("button", { name: "Remove" }));
  fireEvent.click(await alert.findByRole("button", { name: "Check" }));
  await first.findByText("Mattermost did not confirm the result.");
  fireEvent.click(first.getByRole("button", { name: "Close" }));

  await switchTeam(winter.displayName, summer.displayName);
  const other = await roster(summer.displayName);
  const freshActions = within(
    await screen.findByRole("dialog", { name: "vera" }),
  );
  expect(
    freshActions.getByRole("button", { name: "Remove from team" }),
  ).toBeTruthy();
  fireEvent.click(freshActions.getByRole("button", { name: "Cancel" }));
  fireEvent.click(other.getByRole("button", { name: "Close" }));

  await switchTeam(summer.displayName, winter.displayName);
  const restored = await roster(winter.displayName);
  const checking = within(
    await screen.findByRole("dialog", { name: "Remove from team?" }),
  );
  expect(checking.queryByRole("button", { name: "Remove" })).toBeNull();
  fireEvent.click(checking.getByRole("button", { name: "Check" }));
  await restored.findByText("Member removed from the team.");
  expect(changeTeamMember).toHaveBeenCalledExactlyOnceWith(
    { teamId: winter.id, userId: vera.id },
    { kind: "remove" },
    expect.any(AbortSignal),
  );
  expect(readTeamMemberState.mock.calls.map(([address]) => address)).toEqual([
    { teamId: winter.id, userId: vera.id },
    { teamId: winter.id, userId: vera.id },
  ]);
  expect(openAccountRestConnection).toHaveBeenCalledTimes(1);
});

test("a late profile read from the previous team does not replace the current quick-switch group", async () => {
  const { team, rooms, channel, connection } = offlineWorkspace();
  const peer = "e".repeat(26),
    hiddenId = "f".repeat(26);
  rooms.push({
    ...channel(hiddenId, `${user}__${peer}`),
    kind: "D",
    displayName: "",
    lastViewedAt: 0,
  });
  const otherTeam = {
    ...team,
    id: "s".repeat(26),
    name: "summer",
    displayName: "Summer HQ",
  };
  const joined = {
    teams: [team, otherTeam],
    selectedTeam: team.id,
  };
  connection.readJoinedTeams.mockImplementation(async () => ({ ...joined }));
  connection.selectJoinedTeam.mockImplementation(async (id: string) => {
    joined.selectedTeam = id;
    return true;
  });
  const pending: ((value: SavedProfiles) => void)[] = [];
  connection.readSavedProfiles.mockImplementation(async ({ ids }) =>
    ids.includes(peer)
      ? new Promise((resolve) => pending.push(resolve))
      : { profiles: {}, usernames: {} },
  );
  render(<App language="en" />);
  await screen.findByText("Saved in General");
  fireEvent.click(screen.getByRole("button", { name: "Find a channel" }));
  const first = within(await screen.findByRole("dialog"));
  await waitFor(() => expect(pending).toHaveLength(1));
  fireEvent.click(first.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Team menu, Winter HQ" }));
  fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Summer HQ",
    }),
  );
  await screen.findByRole("button", { name: "Team menu, Summer HQ" });
  await screen.findByText("Saved in General");
  fireEvent.click(screen.getByRole("button", { name: "Find a channel" }));
  const second = within(await screen.findByRole("dialog"));
  const input = second.getByRole<HTMLInputElement>("combobox");
  fireEvent.change(input, { target: { value: "owl" } });
  await waitFor(() => expect(pending).toHaveLength(2));
  expect(second.getByRole("status").textContent).toBe(
    "Loading saved conversations…",
  );
  const result = (username: string) => ({
    profiles: { [peer]: channelProfile({ id: peer, username }) },
    usernames: {},
  });
  await act(async () => pending[1](result("summer-owl")));
  await second.findByRole("option", { name: "summer-owl" });
  await act(async () => pending[0](result("winter-owl")));
  expect(
    second.getAllByRole("option").map((row) => row.getAttribute("aria-label")),
  ).toEqual(["summer-owl"]);
  expect(input.value).toBe("owl");
  expect(connection.selectSidebarChannel).not.toHaveBeenCalled();
});

test("restores the selected team, channel, messages and account actions when the directory is unreachable", async () => {
  const fixture = offlineWorkspace();
  const { team, channelId, otherId, rooms, connection } = fixture;
  const view = render(<App language="en" />);
  await screen.findByText("Saved in General");
  const outgoing = (
    await screen.findByText("Offline outgoing in General")
  ).closest("article");
  expect(outgoing?.textContent).toContain("Delivery unconfirmed");
  expect(openAccountRestConnection).toHaveBeenCalledWith(origin, user);
  expect(screen.queryByRole("note")).toBeNull();
  expect(
    (
      await screen.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Message #General…",
      })
    ).value,
  ).toBe("Text saved on this device");
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await screen.findByText("Saved in Design");
  expect(screen.queryByText("Offline outgoing in General")).toBeNull();
  expect((await screen.findByRole("note")).textContent).toContain(
    "This channel is read-only.",
  );
  expect(connection.selectSidebarChannel).toHaveBeenCalledWith(
    team.id,
    otherId,
  );
  fireEvent.click(screen.getByRole("button", { name: "Account" }));
  await screen.findByRole("dialog");
  expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close account menu" }));
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Account" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Team menu, Winter HQ" }));
  fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
  expect(
    screen.getByRole("button", {
      name: "Winter HQ",
      current: true,
    }),
  ).toBe(document.activeElement);
  fireEvent.click(screen.getByRole("button", { name: "Winter HQ" }));
  await screen.findByText("Saved in Design");
  expect(connection.selectJoinedTeam).not.toHaveBeenCalled();
  expect(connection.refreshTeamSidebar).not.toHaveBeenCalled();
  expect(connection.readSavedTeamRoles).toHaveBeenCalledWith(team.id);
  expect(connection.refreshTeamRoles).not.toHaveBeenCalled();
  expect(connection.refreshChannelHistory).not.toHaveBeenCalled();
  expect(connection.refreshSavedProfiles).not.toHaveBeenCalled();
  expect(connection.refreshWorkspaceServerPolicy).not.toHaveBeenCalled();
  rooms[1].deleteAt = 100;
  fireEvent.click(screen.getByRole("button", { name: "Team menu, Winter HQ" }));
  fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
  fireEvent.click(screen.getByRole("button", { name: "Winter HQ" }));
  fireEvent.click(await screen.findByRole("button", { name: "Close channel" }));
  await screen.findByText("Saved in General");
  expect(screen.queryByRole("button", { name: "Design" })).toBeNull();
  expect(connection.selectSidebarChannel).toHaveBeenLastCalledWith(
    team.id,
    channelId,
  );
  // A joined direct conversation is not this team's default destination.
  rooms[0].kind = "D";
  fixture.selected = otherId;
  view.rerender(<App language="en" key="reopened" />);
  fireEvent.click(await screen.findByRole("button", { name: "Close channel" }));
  expect(
    await screen.findByRole("button", {
      name: "Winter HQ",
    }),
  ).toBeTruthy();
  expect(fixture.selected).toBe(otherId);
  view.unmount();
  expect(connection.close).toHaveBeenCalledTimes(2);
  expect(connection.refreshJoinedTeams).toHaveBeenCalledTimes(2);
  expect(inspect).not.toHaveBeenCalled();
});
test("a failed explicit selection keeps the typed address available for retry", async () => {
  launch.mockResolvedValue({ status: "first_launch" });
  inspect.mockResolvedValue(profile);
  vi.mocked(connectInstallation).mockRejectedValue("registry_error");
  render(<App language="en" />);
  const input = await screen.findByRole<HTMLInputElement>("textbox", {
    name: "Server address",
  });
  fireEvent.change(input, { target: { value: origin } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "device’s account data",
  );
  expect(input.value).toBe(origin);
  expect(
    screen.queryByRole("button", { name: "Sign in with GitLab" }),
  ).toBeNull();
});

test("an explicit device selection completes before another address can be submitted", async () => {
  const next = "https://other.example.test/path";
  launch
    .mockResolvedValueOnce({
      status: "sign_in_required",
      serverUrl: origin,
      installations: [origin],
    })
    .mockResolvedValue({
      status: "sign_in_required",
      serverUrl: next,
      installations: [origin, next],
    });
  inspect
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce({ ...profile, serverUrl: next, siteName: "Other" });
  let finish!: () => void;
  vi.mocked(connectInstallation).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(<App language="en" />);
  await screen.findByRole("heading", { name: "Sign in again" });
  fireEvent.click(screen.getByRole("button", { name: "Another server" }));
  fireEvent.click(screen.getByRole("button", { name: "Add server" }));
  const field = screen.getByRole<HTMLInputElement>("textbox");
  fireEvent.change(field, { target: { value: next } });
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Continue" })),
  );
  expect(vi.mocked(connectInstallation).mock.calls).toEqual([[next]]);
  expect(
    screen.queryByRole("button", { name: "Back to saved servers" }),
  ).toBeNull();
  expect(field.readOnly).toBe(true);
  const form = field.form;
  if (!form) throw Error("Missing connection form");
  fireEvent.submit(form);
  expect(connectInstallation).toHaveBeenCalledOnce();
  await act(async () => finish());
  expect(document.activeElement).toBe(
    isMobile || targetPlatform === "linux"
      ? screen.getByRole("heading", { name: "How would you like to sign in?" })
      : screen.getByRole("button", { name: "Sign in with GitLab" }),
  );
  expect(screen.getByText("Other")).toBeTruthy();
  expect(screen.getByText(tooltipText(next))).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe(next);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(
    screen
      .getByRole("button", { name: /Other.*Selected/ })
      .getAttribute("aria-current"),
  ).toBe("true");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.getByRole("heading", { name: "Sign in again" })).toBeTruthy();
  expect(screen.getByText(tooltipText(next))).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Another server" }),
  );
  expect(selectInstallation).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Another server" }));
  expect(
    screen
      .getByRole("button", { name: /Other.*Selected/ })
      .getAttribute("aria-current"),
  ).toBe("true");
});

test("pasted addresses distinguish exact saved channel names from IDs, online-only posts, neighboring teams and nested installations", async () => {
  const { rooms, channel, connection, channelId } = offlineWorkspace();
  const slug = "q".repeat(26),
    target = "w".repeat(26);
  const unsupported = origin + "/winter/messages/@somebody";
  rooms.push(
    { ...channel(target, slug), displayName: "Quiet room" },
    channel(slug, "other-slug"),
    { ...channel("z".repeat(26), "literal-address"), displayName: unsupported },
  );
  vi.mocked(listInstallations).mockResolvedValue([origin]);
  vi.mocked(getCurrentAccountId).mockResolvedValue(user);
  render(<App language="en" />);
  await screen.findByRole("heading", { name: "General" });
  const trigger = await screen.findByRole("button", { name: "Find a channel" });
  fireEvent.click(trigger);
  const dialog = within(
    await screen.findByRole("dialog", { name: "Find a channel" }),
  );
  const field = dialog.getByRole<HTMLInputElement>("combobox");
  const change = (address: string) =>
    fireEvent.change(field, { target: { value: address } });
  const enter = () => fireEvent.keyDown(field, { key: "Enter" });
  change(unsupported);
  enter();
  expect(dialog.queryByRole("option")).toBeNull();
  expect(connection.selectSidebarChannel).not.toHaveBeenCalled();
  change(origin + "/summer/channels/" + slug);
  expect(dialog.queryByRole("option")).toBeNull();
  change("https://another.example.test/winter/pl/" + target);
  expect(dialog.queryByRole("option")).toBeNull();
  expect(listInstallations).not.toHaveBeenCalled();
  const message = origin + "/winter/pl/" + target;
  change(message);
  enter();
  await dialog.findByText("Connect to the server to open this message.");
  expect(field.value).toBe(message);
  change(origin + "/winter/channels/unknown");
  enter();
  await dialog.findByText("This conversation isn’t saved in this team.");
  expect(connection.selectSidebarChannel).not.toHaveBeenCalled();
  vi.mocked(listInstallations).mockResolvedValueOnce([
    origin,
    origin + "/winter",
  ]);
  change(origin + "/winter/channels/" + slug);
  enter();
  await dialog.findByText("This address doesn’t belong to the current server.");
  expect(connection.selectSidebarChannel).not.toHaveBeenCalled();
  enter();
  await screen.findByRole("heading", { name: "Quiet room" });
  expect(connection.selectSidebarChannel).toHaveBeenCalledExactlyOnceWith(
    "b".repeat(26),
    target,
  );
  expect(connection.selectSidebarChannel).not.toHaveBeenCalledWith(
    "b".repeat(26),
    channelId,
  );
  expect(connection.refreshChannelHistory).not.toHaveBeenCalled();
});
test.each(["edit", "dismiss", "unmount"])(
  "a delayed pasted address cannot navigate after %s",
  async (action) => {
    const { connection } = offlineWorkspace();
    let complete!: (installs: string[]) => void;
    vi.mocked(listInstallations).mockReturnValue(
      new Promise((resolve) => {
        complete = resolve;
      }),
    );
    vi.mocked(getCurrentAccountId).mockResolvedValue(user);
    const view = render(<App language="en" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Find a channel" }),
    );
    const field = screen.getByRole("combobox");
    fireEvent.change(field, {
      target: { value: origin + "/winter/channels/Design" },
    });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(listInstallations).toHaveBeenCalledTimes(1);
    if (action === "edit")
      fireEvent.change(field, { target: { value: "General" } });
    if (action === "dismiss") fireEvent.keyDown(field, { key: "Escape" });
    if (action === "unmount") view.unmount();
    await act(async () => complete([origin]));
    expect(connection.selectSidebarChannel).not.toHaveBeenCalled();
  },
);

test("opens a new direct conversation from the empty direct category and returns to the original draft", async () => {
  const { channelId, channel, rooms, directIds, team, connection } =
    offlineWorkspace();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const id = "h".repeat(26),
    peer = "m".repeat(26);
  const person = channelProfile({
    id: peer,
    username: "river-owl",
    deleteAt: 0,
  });
  connection.readSavedProfiles.mockResolvedValue({
    profiles: { [peer]: person },
    usernames: {},
  });
  connection.readConversationRecipients.mockResolvedValue({
    profiles: [person],
    nextPage: null,
  });
  connection.reopenKnownConversation.mockResolvedValue("alreadyShown");
  const settings = await connection.readWorkspaceSettings();
  connection.readWorkspaceSettings.mockResolvedValue({
    ...settings,
    preferences: { ...settings.preferences, directShown: { [peer]: true } },
  });
  let created = false;
  connection.openRecipientConversation.mockImplementation(async () => {
    created = true;
    return { kind: "applied", channelId: id, channelKind: "D" };
  });
  connection.refreshTeamSidebar.mockImplementation(async () => {
    if (created && !directIds.includes(id)) {
      rooms.push({
        ...channel(id, `${user}__${peer}`),
        kind: "D",
        displayName: "",
      });
      directIds.push(id);
    }
  });
  render(<App language="en" />);
  await screen.findByDisplayValue("Text saved on this device");
  const trigger = screen.getByLabelText("Direct message actions");
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("button", { name: "Write a message" }));
  const first = within(
    await screen.findByRole("dialog", { name: "New direct message" }),
  );
  expect(document.activeElement).toBe(first.getByRole("searchbox"));
  fireEvent.keyDown(first.getByRole("searchbox"), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("button", { name: "Write a message" }));
  const picker = within(
    await screen.findByRole("dialog", { name: "New direct message" }),
  );
  fireEvent.change(picker.getByRole("searchbox"), {
    target: { value: "@river" },
  });
  fireEvent.click(await picker.findByRole("checkbox", { name: "river-owl" }));
  fireEvent.click(picker.getByRole("button", { name: "Open conversation" }));
  await screen.findByRole("heading", { name: "river-owl" });
  expect(connection.openRecipientConversation).toHaveBeenCalledExactlyOnceWith(
    [peer],
    expect.any(AbortSignal),
  );
  expect(connection.selectSidebarChannel).toHaveBeenCalledWith(team.id, id);
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  const prior = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  await waitFor(() => expect(prior.value).toBe("Text saved on this device"));
  expect(connection.selectSidebarChannel).toHaveBeenLastCalledWith(
    team.id,
    channelId,
  );
  expect(connection.saveDraft).not.toHaveBeenCalled();
});

test.each([
  ["the first snapshot", [0]],
  ["the second snapshot", [1]],
  ["a concurrent change to both settings", [0, 1]],
] as const)(
  "restores offline flat history with %s",
  async (_case, sequence) => {
    const { connection, channelId } = offlineWorkspace();
    const saved = await connection.readWorkspaceSettings();
    const snapshots = [
      {
        ...saved,
        server: { ...saved.server, collapsedThreads: "default_off" },
        preferences: { ...saved.preferences, collapsedThreads: false },
      },
      {
        ...saved,
        server: { ...saved.server, collapsedThreads: "disabled" },
        preferences: { ...saved.preferences, collapsedThreads: true },
      },
    ];
    let read = 0;
    connection.readWorkspaceSettings
      .mockClear()
      .mockImplementation(
        async () => snapshots[sequence[Math.min(read++, sequence.length - 1)]],
      );
    const localHistory = connection.readChannelWindow.getMockImplementation();
    if (!localHistory) throw Error("Missing the saved timeline fixture");
    connection.readChannelWindow.mockImplementation(async (query) => {
      const page = await localHistory(query);
      return "collapsedThreads" in query && query.collapsedThreads === false
        ? page
        : { ...page, posts: [] };
    });
    render(<App language="en" />);
    await waitFor(() =>
      expect(connection.readChannelWindow).toHaveBeenCalledExactlyOnceWith(
        {
          channelId,
          collapsedThreads: false,
          kind: "latest",
          limit: 60,
        },
        { signal: expect.any(AbortSignal) },
      ),
    );
    await screen.findByText("Saved in General");
    expect(connection.readWorkspaceSettings).toHaveBeenCalledOnce();
    expect(connection.refreshWorkspaceServerPolicy).not.toHaveBeenCalled();
  },
);

test("offline startup still opens cached history when a concurrent preference read fails", async () => {
  const { connection, channelId } = offlineWorkspace();
  const saved = await connection.readWorkspaceSettings();
  let release!: (value: typeof saved) => void;
  const initial = new Promise<typeof saved>((complete) => {
    release = complete;
  });
  connection.readWorkspaceSettings
    .mockClear()
    .mockReturnValueOnce(initial)
    .mockRejectedValueOnce("history_storage_unavailable");
  render(<App language="en" />);
  await waitFor(() =>
    expect(connection.readWorkspaceSettings).toHaveBeenCalledOnce(),
  );
  await act(async () => {
    for (const [changed] of connection.subscribeToWorkspacePreferences.mock
      .calls)
      changed();
  });
  expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(2);
  expect(connection.readChannelWindow).not.toHaveBeenCalled();
  await act(async () => release(saved));

  await screen.findByText("Saved in General");
  expect(connection.readChannelWindow).toHaveBeenCalledExactlyOnceWith(
    {
      channelId,
      collapsedThreads: false,
      kind: "latest",
      limit: 60,
    },
    { signal: expect.any(AbortSignal) },
  );
  expect(connection.refreshWorkspaceServerPolicy).not.toHaveBeenCalled();
});

test("an online policy retry keeps the cached channel open after a reconnect read fails", async () => {
  const { connection } = offlineWorkspace();
  render(<App language="en" />);
  const message = await screen.findByText("Saved in General");
  expect(connection.readWorkspaceSettings).toHaveBeenCalledOnce();

  connection.readWorkspaceSettings.mockRejectedValueOnce(
    "history_storage_unavailable",
  );
  let confirm!: (stored: boolean) => void;
  connection.refreshWorkspaceServerPolicy.mockReturnValueOnce(
    new Promise<boolean>((resolve) => {
      confirm = resolve;
    }),
  );
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  fireEvent(window, new Event("online"));
  await waitFor(() =>
    expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(2),
  );
  expect(connection.refreshWorkspaceServerPolicy).not.toHaveBeenCalled();
  expect(screen.getByText("Saved in General")).toBe(message);

  const retry = await screen.findByRole("button", {
    name: "Try again",
  });
  fireEvent.click(retry);
  await waitFor(() =>
    expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce(),
  );
  expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(3);
  expect(screen.getByText("Saved in General")).toBe(message);

  await act(async () => confirm(true));
  await waitFor(() =>
    expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(4),
  );
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.getByText("Saved in General")).toBe(message);
  expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
});

test("an offline policy retry keeps the cached channel open after a local reread fails", async () => {
  const { connection } = offlineWorkspace();
  const saved = await connection.readWorkspaceSettings();
  connection.readWorkspaceSettings.mockClear();
  connection.refreshWorkspaceServerPolicy.mockResolvedValue(true);
  render(<App language="en" />);
  const message = await screen.findByText("Saved in General");
  expect(connection.readWorkspaceSettings).toHaveBeenCalledOnce();

  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  fireEvent(window, new Event("online"));
  await waitFor(() =>
    expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(3),
  );
  expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();

  connection.readWorkspaceSettings.mockRejectedValueOnce(
    "history_storage_unavailable",
  );
  online.mockReturnValue(false);
  fireEvent(window, new Event("offline"));
  await waitFor(() =>
    expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(4),
  );
  expect(screen.getByText("Saved in General")).toBe(message);
  expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();

  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(retry.closest('[role="alert"]')?.textContent).toContain(
    "Couldn’t read or save the data on this device.",
  );
  let recover!: (value: typeof saved) => void;
  connection.readWorkspaceSettings.mockReturnValueOnce(
    new Promise<typeof saved>((resolve) => {
      recover = resolve;
    }),
  );
  fireEvent.click(retry);
  await waitFor(() =>
    expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(5),
  );
  expect(screen.getByText("Saved in General")).toBe(message);
  expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();

  await act(async () => recover(saved));
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.getByText("Saved in General")).toBe(message);
  expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
});

test("one sidebar retry rechecks the failed directory and signed policy without moving the open channel", async () => {
  const { connection } = offlineWorkspace();
  render(<App language="en" />);
  const message = await screen.findByText("Saved in General");
  const draft = await screen.findByDisplayValue("Text saved on this device");
  connection.refreshTeamSidebar.mockRejectedValueOnce(new TypeError("network"));
  connection.refreshWorkspaceServerPolicy
    .mockRejectedValueOnce(new TypeError("network"))
    .mockRejectedValueOnce(new TypeError("network"));
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  fireEvent(window, new Event("online"));
  await waitFor(() => {
    expect(connection.refreshTeamSidebar).toHaveBeenCalledOnce();
    expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
  });
  const explanation = "Couldn’t update from Mattermost.";
  await screen.findByText(explanation);
  expect(screen.getAllByText(explanation)).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => {
    expect(connection.refreshTeamSidebar).toHaveBeenCalledTimes(2);
    expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledTimes(2);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await waitFor(() => {
    expect(connection.refreshTeamSidebar).toHaveBeenCalledTimes(2);
    expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
  expect(screen.getByText("Saved in General")).toBe(message);
  expect(screen.getByDisplayValue("Text saved on this device")).toBe(draft);
});

test.each(["network", "unconfirmed", "forbidden"] as const)(
  "shows the current local read failure without losing the signed %s outcome",
  async (signed) => {
    const { connection } = offlineWorkspace();
    render(<App language="en" />);
    const message = await screen.findByText("Saved in General");
    const draft = await screen.findByDisplayValue("Text saved on this device");
    if (signed === "unconfirmed")
      connection.refreshWorkspaceServerPolicy.mockResolvedValueOnce(false);
    else
      connection.refreshWorkspaceServerPolicy.mockRejectedValueOnce(
        signed === "forbidden"
          ? new ResponseError(new Response(null, { status: 403 }))
          : new TypeError("network"),
      );
    const online = vi.spyOn(navigator, "onLine", "get");
    online.mockReturnValue(true);
    fireEvent(window, new Event("online"));
    const denial = "This content is no longer available to your account.";
    const server = "Couldn’t update from Mattermost.";
    const device = "Couldn’t read or save the data on this device.";
    await screen.findByText(signed === "forbidden" ? denial : server);
    const changed =
      connection.subscribeToWorkspacePreferences.mock.calls.at(-1)?.[0];
    if (!changed) throw Error("No current preference observer");
    connection.readWorkspaceSettings.mockRejectedValueOnce(
      "history_storage_unavailable",
    );
    await act(async () => changed());

    if (signed === "forbidden") {
      expect(screen.getByText(denial)).toBeTruthy();
      expect(screen.queryByText(device)).toBeNull();
      return;
    }
    expect(screen.getByRole("alert").textContent).toContain(device);
    expect(screen.queryByText(server)).toBeNull();
    expect(screen.getByText("Saved in General")).toBe(message);
    expect(screen.getByDisplayValue("Text saved on this device")).toBe(draft);
    await act(async () => changed());
    expect(screen.getByRole("alert").textContent).toContain(server);
    expect(screen.queryByText(device)).toBeNull();
    expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Try again" })),
    );
    expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Saved in General")).toBe(message);
    expect(screen.getByDisplayValue("Text saved on this device")).toBe(draft);
  },
);

test.each(["cold", "reconnect"] as const)(
  "a local recovery keeps the signed policy retry available at %s",
  async (start) => {
    const { connection } = offlineWorkspace();
    const online = vi
      .spyOn(navigator, "onLine", "get")
      .mockReturnValue(start === "cold");
    if (start === "cold")
      connection.readWorkspaceSettings.mockRejectedValueOnce(
        "history_storage_unavailable",
      );
    render(<App language="en" />);
    const retained =
      start === "reconnect"
        ? await screen.findByText("Saved in General")
        : null;
    if (start === "reconnect") {
      connection.readWorkspaceSettings.mockRejectedValueOnce(
        "history_storage_unavailable",
      );
      online.mockReturnValue(true);
      fireEvent(window, new Event("online"));
    }

    const initialError = await screen.findByRole("button", {
      name: "Try again",
    });
    expect(initialError.closest('[role="alert"]')?.textContent).toContain(
      "Couldn’t read or save the data on this device.",
    );
    await act(async () => {
      const changed =
        connection.subscribeToWorkspacePreferences.mock.calls.at(-1)?.[0];
      if (!changed) throw Error("No current preference observer");
      changed();
    });
    const message = await screen.findByText("Saved in General");
    const draft = await screen.findByDisplayValue("Text saved on this device");
    if (retained) expect(message).toBe(retained);
    expect(connection.refreshWorkspaceServerPolicy).not.toHaveBeenCalled();
    expect(
      screen.queryByText("Couldn’t read or save the data on this device."),
    ).toBeNull();
    let retry = screen.getByRole("button", { name: "Try again" });
    expect(retry.closest('[role="alert"]')?.textContent).toContain(
      "Couldn’t update from Mattermost.",
    );

    if (start === "cold") {
      connection.refreshWorkspaceServerPolicy.mockRejectedValueOnce(
        new TypeError("network"),
      );
      await act(async () => fireEvent.click(retry));
      expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
      retry = screen.getByRole("button", { name: "Try again" });
      expect(retry.closest('[role="alert"]')?.textContent).toContain(
        "Couldn’t update from Mattermost.",
      );
      expect(screen.getByText("Saved in General")).toBe(message);
      expect(screen.getByDisplayValue("Text saved on this device")).toBe(draft);
    }

    let confirm!: (value: boolean) => void;
    connection.refreshWorkspaceServerPolicy.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        confirm = resolve;
      }),
    );
    fireEvent.click(retry);
    await waitFor(() =>
      expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledTimes(
        start === "cold" ? 2 : 1,
      ),
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByText("Saved in General")).toBe(message);
    expect(screen.getByDisplayValue("Text saved on this device")).toBe(draft);
    await act(async () => confirm(true));
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByText("Saved in General")).toBe(message);
    expect(screen.getByDisplayValue("Text saved on this device")).toBe(draft);
    expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(5);
    expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledTimes(
      start === "cold" ? 2 : 1,
    );
  },
);

test.each(["online", "offline"] as const)(
  "a failed preference notification reread offers retry after the workspace is ready %s",
  async (connectivity) => {
    const { connection } = offlineWorkspace();
    const saved = await connection.readWorkspaceSettings();
    connection.readWorkspaceSettings.mockClear();
    connection.refreshWorkspaceServerPolicy.mockResolvedValue(true);
    render(<App language="en" />);
    const message = await screen.findByText("Saved in General");
    const draft = await screen.findByDisplayValue("Text saved on this device");

    const online = connectivity === "online";
    if (online) {
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
      fireEvent(window, new Event("online"));
    }
    const readyReads = online ? 3 : 1;
    const readyRefreshes = online ? 1 : 0;
    await waitFor(() =>
      expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(
        readyReads,
      ),
    );
    expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledTimes(
      readyRefreshes,
    );

    connection.readWorkspaceSettings.mockRejectedValueOnce(
      "history_storage_unavailable",
    );
    await act(async () => {
      const changed =
        connection.subscribeToWorkspacePreferences.mock.calls.at(-1)?.[0];
      if (!changed) throw Error("No current preference observer");
      changed();
    });
    expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(
      readyReads + 1,
    );
    expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledTimes(
      readyRefreshes,
    );
    expect(screen.getByText("Saved in General")).toBe(message);
    expect(screen.getByDisplayValue("Text saved on this device")).toBe(draft);

    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(retry.closest('[role="alert"]')?.textContent).toContain(
      "Couldn’t read or save the data on this device.",
    );
    let recover!: (value: typeof saved) => void;
    connection.readWorkspaceSettings.mockReturnValueOnce(
      new Promise<typeof saved>((resolve) => {
        recover = resolve;
      }),
    );
    fireEvent.click(retry);
    await waitFor(() =>
      expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(
        readyReads + 2,
      ),
    );
    expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledTimes(
      readyRefreshes,
    );
    expect(screen.getByText("Saved in General")).toBe(message);
    expect(screen.getByDisplayValue("Text saved on this device")).toBe(draft);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

    await act(async () => recover(saved));
    expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(
      readyReads + (online ? 3 : 2),
    );
    expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledTimes(
      online ? 2 : 0,
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByText("Saved in General")).toBe(message);
    expect(screen.getByDisplayValue("Text saved on this device")).toBe(draft);
  },
);

const settingsLoading = "Loading workspace preferences…";
const settingsEmpty =
  "There are no saved workspace preferences on this device.";

test("a preference reread error is shown while the signed refresh is held", async () => {
  const { connection } = offlineWorkspace();
  render(<App language="en" />);
  const message = await screen.findByText("Saved in General");
  const draft = await screen.findByDisplayValue("Text saved on this device");
  let confirm!: (stored: boolean) => void;
  connection.refreshWorkspaceServerPolicy.mockReturnValueOnce(
    new Promise<boolean>((resolve) => {
      confirm = resolve;
    }),
  );
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  fireEvent(window, new Event("online"));
  await waitFor(() =>
    expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce(),
  );
  expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(settingsLoading)).toBeNull();
  expect(screen.queryByText(settingsEmpty)).toBeNull();

  connection.readWorkspaceSettings.mockRejectedValueOnce(
    "history_storage_unavailable",
  );
  await act(async () => {
    const changed =
      connection.subscribeToWorkspacePreferences.mock.calls.at(-1)?.[0];
    if (!changed) throw Error("No current preference observer");
    changed();
  });
  expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(3);
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(retry.closest('[role="alert"]')?.textContent).toContain(
    "Couldn’t read or save the data on this device.",
  );
  expect(screen.getByText("Saved in General")).toBe(message);
  expect(screen.getByDisplayValue("Text saved on this device")).toBe(draft);

  await act(async () => confirm(true));
  expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(4);
  expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.getByText("Saved in General")).toBe(message);
  expect(screen.getByDisplayValue("Text saved on this device")).toBe(draft);
});

test.each([false, true])(
  "a preference notification retires the prior Retry while the new read is held, online %s",
  async (online) => {
    const { connection } = offlineWorkspace();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
    connection.refreshWorkspaceServerPolicy.mockResolvedValue(true);
    const saved = await connection.readWorkspaceSettings();
    connection.readWorkspaceSettings.mockClear();
    render(<App language="en" />);
    const message = await screen.findByText("Saved in General");
    const draft = await screen.findByDisplayValue("Text saved on this device");
    const savedReads = online ? 2 : 1;
    await waitFor(() =>
      expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(
        savedReads,
      ),
    );
    const changed =
      connection.subscribeToWorkspacePreferences.mock.calls.at(-1)?.[0];
    if (!changed) throw Error("No current preference observer");
    const label = { name: "Try again" };

    connection.readWorkspaceSettings.mockRejectedValueOnce(
      "history_storage_unavailable",
    );
    await act(async () => changed());
    await screen.findByRole("button", label);

    let recover!: (settings: typeof saved) => void;
    connection.readWorkspaceSettings.mockReturnValueOnce(
      new Promise<typeof saved>((resolve) => {
        recover = resolve;
      }),
    );
    await act(async () => changed());
    expect(screen.queryByRole("button", label)).toBeNull();
    expect(screen.queryByText(settingsLoading)).toBeNull();
    expect(screen.getByText("Saved in General")).toBe(message);
    expect(screen.getByDisplayValue("Text saved on this device")).toBe(draft);
    await act(async () => recover(saved));

    expect(screen.queryByRole("button", label)).toBeNull();
    expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(
      savedReads + 2,
    );
    expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledTimes(
      online ? 1 : 0,
    );
    expect(screen.getByText("Saved in General")).toBe(message);
    expect(screen.getByDisplayValue("Text saved on this device")).toBe(draft);
  },
);

test("a cold offline settings retry hides the stale error while its first usable snapshot is held", async () => {
  const { connection } = offlineWorkspace();
  const saved = await connection.readWorkspaceSettings();
  let recover!: (settings: typeof saved) => void;
  connection.readWorkspaceSettings
    .mockClear()
    .mockRejectedValueOnce("history_storage_unavailable")
    .mockReturnValueOnce(
      new Promise<typeof saved>((resolve) => {
        recover = resolve;
      }),
    );
  render(<App language="en" />);
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(retry.closest('[role="alert"]')?.textContent).toContain(
    "Couldn’t read or save the data on this device.",
  );
  expect(connection.readWorkspaceSettings).toHaveBeenCalledOnce();
  expect(connection.readChannelWindow).not.toHaveBeenCalled();

  fireEvent.click(retry);
  await waitFor(() =>
    expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(2),
  );
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.queryByText(settingsEmpty)).toBeNull();
  await screen.findByText(settingsLoading);
  expect(connection.refreshWorkspaceServerPolicy).not.toHaveBeenCalled();

  await act(async () => recover(saved));
  await screen.findByText("Saved in General");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(2);
  expect(connection.refreshWorkspaceServerPolicy).not.toHaveBeenCalled();
});

test.each(["offline", "online"] as const)(
  "distinguishes changing settings from a confirmed empty snapshot %s",
  async (connectivity) => {
    const { connection } = offlineWorkspace();
    const online = connectivity === "online";
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
    const empty = { preferences: null, server: null };
    let finish!: (settings: typeof empty) => void;
    connection.readWorkspaceSettings
      .mockReturnValueOnce(
        new Promise<typeof empty>((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValue(empty);
    connection.refreshWorkspaceServerPolicy.mockResolvedValue(true);
    render(<App language="en" />);

    await screen.findByText(settingsLoading);
    expect(screen.queryByText(settingsEmpty)).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(connection.readWorkspaceSettings).toHaveBeenCalledOnce();
    expect(connection.refreshWorkspaceServerPolicy).not.toHaveBeenCalled();
    expect(connection.readChannelWindow).not.toHaveBeenCalled();

    await act(async () => finish(empty));
    await screen.findByText(settingsEmpty);
    expect(screen.queryByText(settingsLoading)).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(
      online ? 2 : 1,
    );
    expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledTimes(
      online ? 1 : 0,
    );
    expect(connection.readChannelWindow).not.toHaveBeenCalled();
  },
);

test.each([
  { reconnect: false, state: "offline", refusal: "session_unavailable" },
  {
    reconnect: true,
    state: "during reconnect",
    refusal: "session_unavailable",
  },
  {
    reconnect: true,
    state: "during reconnect with an unknown connection",
    refusal: "unknown_connection",
  },
])(
  "an already open account returns to sign-in when a preference reread loses its session $state",
  async ({ reconnect, refusal }) => {
    const { connection } = offlineWorkspace();
    render(<App language="en" />);
    await screen.findByText("Saved in General");
    expect(connection.readWorkspaceSettings).toHaveBeenCalledOnce();
    let refuseRefresh: (() => void) | undefined;
    if (reconnect) {
      const response = new Promise<boolean>((_, reject) => {
        refuseRefresh = () =>
          reject(new ResponseError(new Response(null, { status: 403 })));
      });
      connection.refreshWorkspaceServerPolicy.mockReturnValueOnce(response);
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
      fireEvent(window, new Event("online"));
      await waitFor(() =>
        expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledOnce(),
      );
    }
    launch.mockResolvedValue({
      status: "sign_in_required",
      serverUrl: origin,
      installations: [origin],
    });
    inspect.mockResolvedValue(profile);
    connection.readWorkspaceSettings.mockRejectedValueOnce(refusal);
    await act(async () => {
      const changed =
        connection.subscribeToWorkspacePreferences.mock.calls.at(-1)?.[0];
      if (!changed) throw Error("No current preference observer");
      changed();
      await Promise.resolve();
      refuseRefresh?.();
    });

    await screen.findByRole("heading", { name: "Sign in again" });
    expect(screen.queryByText("Saved in General")).toBeNull();
    expect(connection.close).toHaveBeenCalledOnce();
    expect(openAccountRestConnection).toHaveBeenCalledExactlyOnceWith(
      origin,
      user,
    );
    expect(connection.readWorkspaceSettings).toHaveBeenCalledTimes(
      reconnect ? 3 : 2,
    );
    expect(connection.refreshWorkspaceServerPolicy).toHaveBeenCalledTimes(
      reconnect ? 1 : 0,
    );
  },
);
