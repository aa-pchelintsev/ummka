import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { targetPlatform } from "../build-platform.ts";
import { getDeviceLaunchContext } from "../mattermost/device-launch.ts";
import { inspectInstallation } from "../mattermost/inspect-installation.ts";
import {
  readInstallationSelection,
  selectInstallation,
} from "../mattermost/installation-registry.ts";
import { openAccountRestConnection } from "../mattermost/native-rest.ts";
import { watchSystemChannelsLinks } from "../mattermost/system-channels-links.ts";
import {
  design,
  fixture,
  root,
  summer,
  user,
  winter,
} from "./navigation-app.test-utils.tsx";

vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async () => ({ unregister: vi.fn() })),
}));
vi.mock("../mattermost/device-launch.ts", () => ({
  getDeviceLaunchContext: vi.fn(),
}));
vi.mock("../mattermost/native-rest.ts", () => ({
  openAccountRestConnection: vi.fn(),
  getCurrentAccountId: vi.fn(),
}));
vi.mock("../mattermost/installation-registry.ts", () => ({
  readInstallationSelection: vi.fn(),
  selectInstallation: vi.fn(),
}));
vi.mock("../mattermost/system-channels-links.ts", () => ({
  watchSystemChannelsLinks: vi.fn(),
}));
vi.mock("../mattermost/inspect-installation.ts", async (original) => ({
  ...(await original<typeof import("../mattermost/inspect-installation.ts")>()),
  inspectInstallation: vi.fn(),
}));

const serverUrl = "https://example.test";
const secondUrl = "https://elsewhere.example.test";
const secondUser = "v".repeat(26);
const identity = {
  serverUrl,
  userId: user,
  installations: [serverUrl, secondUrl],
};
type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
type Receipt = Awaited<ReturnType<Connection["createTeamChannel"]>>;

function deferred<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function signedIn(channelPermissions = ["create_public_channel"]) {
  let deliver!: Parameters<typeof watchSystemChannelsLinks>[0];
  let retired = false;
  let installation = serverUrl;
  vi.mocked(watchSystemChannelsLinks).mockImplementation(
    async (receive, _error, _signal, observers) => {
      deliver = receive;
      observers?.onEmpty?.();
      return { retry: vi.fn(), dismiss: vi.fn() };
    },
  );
  vi.mocked(readInstallationSelection).mockImplementation(async () => ({
    selected: installation,
    installations: [serverUrl, secondUrl],
  }));
  vi.mocked(selectInstallation).mockImplementation(async (url) => {
    installation = url;
  });
  vi.mocked(inspectInstallation).mockResolvedValue({
    serverUrl,
    siteName: "Fixture",
    version: "10.10.1",
    passwordIdentifiers: [],
    ssoProviders: ["gitlab"],
    guestMagicLink: false,
  });
  const { account, view } = fixture({
    launch: async () =>
      retired
        ? { status: "sign_in_required", ...identity }
        : installation === serverUrl
          ? { status: "ready", ...identity }
          : {
              status: "ready",
              ...identity,
              serverUrl: secondUrl,
              userId: secondUser,
            },
  });
  const write = vi.fn<Connection["createTeamChannel"]>().mockResolvedValue({
    kind: "applied",
    channelId: design,
  });
  account.signOutOnDevice.mockImplementation(async () => {
    retired = true;
    return "removed";
  });
  account.readSavedTeamRoles.mockResolvedValue({
    systemRoles: "",
    definitions: [
      {
        name: "writer",
        permissions: [
          "create_post",
          "read_channel_content",
          ...channelPermissions,
        ],
      },
    ],
  });
  const primary = Object.assign(account, { createTeamChannel: write });
  const alternate = {
    ...primary,
    rid: primary.rid + 1,
    close: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(openAccountRestConnection).mockImplementation(
    async (url) =>
      (url === secondUrl ? alternate : primary) as unknown as Connection,
  );
  return {
    account: primary,
    view,
    write,
    expire() {
      retired = true;
    },
    switchAccount() {
      const href = `${secondUrl}/winter/pl/${root.id}`;
      return deliver(
        {
          id: "second-installation",
          href,
          resolveRoute: async () => ({
            status: "ready",
            userId: secondUser,
            target: {
              kind: "permalink",
              serverUrl: secondUrl,
              team: "winter",
              postId: root.id,
            },
          }),
        },
        new AbortController().signal,
      );
    },
  };
}

async function openForm() {
  fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
  fireEvent.click(screen.getByRole("button", { name: "Channel directory" }));
  const route = within(await screen.findByRole("main", { name: "Directory" }));
  fireEvent.click(await route.findByRole("button", { name: "Create channel" }));
  const form = await screen.findByRole<HTMLDialogElement>("dialog", {
    name: "Create channel",
  });
  const title = within(form).getByRole<HTMLInputElement>("textbox", {
    name: "Channel name",
  });
  const submit = within(form).getByRole("button", { name: "Create channel" });
  expect(document.activeElement).toBe(title);
  return { form, title, submit };
}

test("the team menu opens Directory to check an unconfirmed channel creation", async () => {
  const { write, account } = signedIn(["create_public_channel"]);
  write.mockRejectedValueOnce(new TypeError("Connection lost"));
  fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Create channel" }),
  );
  const form = within(
    await screen.findByRole("dialog", { name: "Create channel" }),
  );
  fireEvent.change(form.getByRole("textbox", { name: "Channel name" }), {
    target: { value: "Release room" },
  });
  fireEvent.click(form.getByRole("button", { name: "Create channel" }));
  const back = await form.findByRole("button", { name: "Back to directory" });
  account.refreshTeamSidebar.mockClear();
  fireEvent.click(back);
  await screen.findByRole("main", { name: "Directory" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(write).toHaveBeenCalledOnce();
  await waitFor(() =>
    expect(account.refreshTeamSidebar).toHaveBeenCalledOnce(),
  );
});

test.each(["conversation", "directory"])(
  "losing channel creation permission from %s focuses Directory and explains the change",
  async (start) => {
    const { account, write } = signedIn(["create_public_channel"]);
    if (start === "directory") {
      fireEvent.click(
        await screen.findByRole("button", { name: /^Team menu,/ }),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Channel directory" }),
      );
      await screen.findByRole("main", { name: "Directory" });
    }
    fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Create channel",
      }),
    );
    await screen.findByRole("dialog", { name: "Create channel" });
    account.readSavedTeamRoles.mockResolvedValue({
      systemRoles: "",
      definitions: [
        {
          name: "writer",
          permissions: ["create_post", "read_channel_content"],
        },
      ],
    });
    const reachability = vi
      .spyOn(navigator, "onLine", "get")
      .mockReturnValue(false);
    fireEvent(window, new Event("offline"));
    reachability.mockRestore();
    fireEvent(window, new Event("online"));
    await screen.findByRole("main", { name: "Directory" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      await screen.findByText(
        "Your permission to create channels has changed.",
      ),
    ).toBeTruthy();
    expect(document.activeElement?.classList.contains("directory-filter")).toBe(
      true,
    );
    expect(write).not.toHaveBeenCalled();
  },
);

test("the access list owns Escape and Tab and selects without submitting the parent form", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const f = signedIn(["create_public_channel", "create_private_channel"]);
  const { form, title, submit } = await openForm();
  const editor = within(form);
  const access = () => editor.getByRole("button", { name: /^Access / });
  fireEvent.change(title, { target: { value: "Release rehearsal" } });
  access().focus();
  fireEvent.keyDown(access(), { key: "ArrowDown" });
  let list = screen.getByRole("listbox", { name: "Access" });
  expect(document.activeElement).toBe(list);
  expect(form.contains(list)).toBe(false);
  fireEvent.keyDown(list, { key: "End" });
  expect(access().getAttribute("data-tooltip")).toBe("Public");
  // Workspace Back also dispatches cancel to the focused open dialog.
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("listbox", { name: "Access" })).toBeNull();
  expect(form.open).toBe(true);
  expect(document.activeElement).toBe(access());
  expect(title.value).toBe("Release rehearsal");
  expect(access().getAttribute("data-tooltip")).toBe("Public");

  fireEvent.click(access());
  list = screen.getByRole("listbox", { name: "Access" });
  fireEvent.keyDown(list, { key: "Tab" });
  expect(document.activeElement).toBe(access());
  expect(form.open).toBe(true);
  fireEvent.click(access());
  list = screen.getByRole("listbox", { name: "Access" });
  fireEvent.keyDown(list, { key: "End" });
  fireEvent.keyDown(list, { key: "Enter" });
  expect(screen.queryByRole("listbox", { name: "Access" })).toBeNull();
  expect(document.activeElement).toBe(access());
  expect(access().getAttribute("data-tooltip")).toBe("Private");
  expect(f.write).not.toHaveBeenCalled();
  fireEvent.click(submit);
  await waitFor(() => expect(f.write).toHaveBeenCalledOnce());
  expect(f.write.mock.calls[0][1]).toMatchObject({
    displayName: "Release rehearsal",
    name: "release-rehearsal",
    type: "P",
  });
});

test.each([
  ["create_public_channel", "Public", "public"],
  ["create_private_channel", "Private", "private"],
])(
  "an only-%s role can read its disabled access field",
  async (permission, value, reason) => {
    const f = signedIn([permission]);
    const { form } = await openForm();
    const access = within(form).getByRole("button", {
      name: `Access ${value}`,
      description: `You can only create a ${reason} channel.`,
    });
    expect(access.getAttribute("aria-disabled")).toBe("true");
    expect(access.tabIndex).toBe(0);
    access.focus();
    expect(document.activeElement).toBe(access);
    fireEvent.click(access);
    fireEvent.keyDown(access, { key: "ArrowUp" });
    expect(screen.queryByRole("listbox", { name: "Access" })).toBeNull();
    expect(f.write).not.toHaveBeenCalled();
    fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    const route = within(screen.getByRole("main", { name: "Directory" }));
    expect(document.activeElement).toBe(
      route.getByRole("button", { name: "Create channel" }),
    );
  },
);

test.each([
  ["team", "write"],
  ["team", "read"],
  ["account", "write"],
  ["account", "read"],
] as const)(
  "a new %s replaces the form during its old %s",
  async (scope, phase) => {
    const f = signedIn();
    const previous = await openForm();
    const write = deferred<Receipt>();
    const read = deferred<boolean>();
    let readSignal: AbortSignal | undefined;
    if (phase === "write") f.write.mockReturnValueOnce(write.promise);
    else
      f.account.refreshTeamSidebar.mockImplementationOnce(
        (_teamId: string, signal: AbortSignal) => {
          readSignal = signal;
          return read.promise;
        },
      );
    fireEvent.change(previous.title, { target: { value: "Former channel" } });
    expect(document.activeElement).toBe(previous.title);
    expect(openAccountRestConnection).toHaveBeenCalledExactlyOnceWith(
      serverUrl,
      user,
    );
    fireEvent.click(previous.submit);
    await waitFor(() => expect(f.write).toHaveBeenCalledOnce());
    if (phase === "read") await waitFor(() => expect(readSignal).toBeDefined());
    const oldSignal = phase === "read" ? readSignal : f.write.mock.calls[0][2];

    if (scope === "team") {
      const joined = await f.account.readJoinedTeams();
      if (!joined) throw Error("The fixture must have a joined team directory");
      f.account.readJoinedTeams.mockResolvedValue({
        teams: joined.teams,
        selectedTeam: summer,
      });
      fireEvent(window, new Event("online"));
      await screen.findByRole("button", { name: "Team menu, Summer" });
      expect(openAccountRestConnection).toHaveBeenCalledOnce();
    } else {
      await act(async () => {
        void f.switchAccount();
      });
      await waitFor(() =>
        expect(openAccountRestConnection).toHaveBeenLastCalledWith(
          secondUrl,
          secondUser,
        ),
      );
      // Desktop notifications retain the previous account after a switch.
      if (targetPlatform === "darwin" || targetPlatform === "linux")
        expect(f.account.close).not.toHaveBeenCalled();
      else await waitFor(() => expect(f.account.close).toHaveBeenCalledOnce());
      expect(openAccountRestConnection).toHaveBeenCalledTimes(2);
    }
    expect(previous.form.isConnected).toBe(false);
    expect(oldSignal?.aborted).toBe(true);

    await act(async () => {
      write.resolve({ kind: "applied", channelId: design });
      read.resolve(true);
    });
    expect(f.write).toHaveBeenCalledExactlyOnceWith(
      winter,
      {
        displayName: "Former channel",
        name: "former-channel",
        type: "O",
        header: "",
        purpose: "",
      },
      expect.any(AbortSignal),
    );
    expect(f.account.selectSidebarChannel).not.toHaveBeenCalledWith(
      winter,
      design,
    );
    const replacement = await openForm();
    expect(replacement.title.value).toBe("");
    expect(replacement.title.readOnly).toBe(false);
    expect(replacement.form).not.toBe(previous.form);
    f.view.unmount();
    await waitFor(() => expect(f.account.close).toHaveBeenCalledOnce());
  },
);

test.each([
  ["session", "write"],
  ["session", "read"],
  ["unauthorized", "write"],
  ["unauthorized", "read"],
] as const)(
  "the real account owner receives %s during %s",
  async (issue, phase) => {
    const f = signedIn();
    const previous = await openForm();
    const fail = async () => {
      if (issue === "unauthorized")
        throw new ResponseError(new Response(null, { status: 401 }));
      f.expire();
      throw "session_unavailable";
    };
    if (phase === "write") {
      if (issue === "unauthorized")
        f.write.mockResolvedValueOnce({ kind: "unauthorized" });
      else f.write.mockImplementationOnce(fail);
    } else f.account.refreshTeamSidebar.mockImplementationOnce(fail);

    fireEvent.change(previous.title, { target: { value: "Former channel" } });
    fireEvent.click(previous.submit);
    await waitFor(() => expect(f.account.close).toHaveBeenCalledOnce());
    await waitFor(() => expect(inspectInstallation).toHaveBeenCalledOnce());
    expect(getDeviceLaunchContext).toHaveBeenCalledTimes(2);
    expect(previous.form.isConnected).toBe(false);
    expect(f.write).toHaveBeenCalledOnce();
    expect(f.account.signOutOnDevice).toHaveBeenCalledTimes(
      issue === "unauthorized" ? 1 : 0,
    );
  },
);
