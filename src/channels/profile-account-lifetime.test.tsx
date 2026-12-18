import { invoke } from "@tauri-apps/api/core";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Configuration, UsersApi } from "../../vendor/mattermost/index.js";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { openAccountRestConnection } from "../mattermost/native-rest.ts";
import {
  sidebarPreferences,
  workspaceServerPolicy,
} from "../mattermost/workspace-preferences.ts";
import { fixture, home, root, user } from "./navigation-app.test-utils.tsx";
import { observeVisiblePerson } from "./visible-person-observation.ts";

vi.mock("../mattermost/device-launch.ts", () => ({
  getDeviceLaunchContext: vi.fn(),
}));
vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async () => ({ unregister: () => {} })),
}));
vi.mock("../mattermost/native-rest.ts", async (actual) => ({
  ...(await actual<typeof import("../mattermost/native-rest.ts")>()),
  openAccountRestConnection: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", async (actual) => ({
  ...(await actual<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

const peer = "p".repeat(26);
const cached = channelProfile({
  id: peer,
  username: "peer",
  firstName: "Cached",
  lastName: "Name",
  updateAt: 10,
});
const post = { ...root, channelId: home, userId: peer };
const url = "https://example.test";
afterEach(() => vi.restoreAllMocks());

test.each(["close", "sign-out cleanup"] as const)(
  "%s clears the exact name from the live channel, while closing only the source keeps it",
  async (mode) => {
    const originals = await vi.importActual<
      typeof import("../mattermost/native-rest.ts")
    >("../mattermost/native-rest.ts");
    let output = "no logout";
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "open_rest_connection") return 9;
      if (command === "close_rest_connection") {
        output = "native handle closed";
        return;
      }
      if (command === "read_saved_profiles")
        return { profiles: { [peer]: cached }, usernames: {} };
      if (command === "begin_channel_profile_load") return 10;
      if (command === "store_channel_profiles") {
        expect(args).toMatchObject({ rid: 9, load: 10 });
        const { profiles } = args as { profiles: Array<{ id: string }> };
        return {
          observation: "10",
          profiles: profiles.map((profile) => ({
            ...profile,
            nameObservation: "10",
          })),
          visibility: Object.fromEntries(
            profiles.map(({ id }) => [
              id,
              { grantedThrough: "10", deniedThrough: "0" },
            ]),
          ),
        };
      }
      if (command === "sign_out_account") {
        expect(args).toEqual({ rid: 9 });
        output = "server acknowledged logout, cleanup failed";
        return {
          status: "server_confirmed_local_removal_failed",
          cause: "credential_storage_unavailable",
        };
      }
      if (command === "pending_channels_link") return null;
      if (command === "list_installations") return [url];
      if (command === "read_installation_selection")
        return { selected: url, installations: [url] };
      throw Error("Unexpected native call " + command);
    });
    const real = await originals.openAccountRestConnection(url, user);
    const users = new UsersApi(
      new Configuration({
        basePath: url,
        fetchApi: async () =>
          Response.json({
            id: peer,
            username: "peer",
            first_name: "Exact",
            last_name: "Name",
            update_at: 10,
          }),
      }),
    );
    const getUserRaw = users.getUserRaw.bind(users);
    const read = vi
      .spyOn(UsersApi.prototype, "getUserRaw")
      .mockImplementation(getUserRaw);
    const { account, profileReads } = fixture();
    account.readChannelWindow.mockResolvedValue({
      posts: [post],
      newer: { kind: "end" },
      older: { kind: "end" },
      firstInaccessiblePostTime: 0,
    });
    account.readWorkspaceSettings.mockResolvedValue({
      server: workspaceServerPolicy(
        { TeammateNameDisplay: "full_name", CollapsedThreads: "always_off" },
        {},
      ),
      preferences: sidebarPreferences(user, []),
    });
    profileReads.mockResolvedValue([cached]);
    const excluded = new Set([
      "rid",
      "lifetime",
      "close",
      "signOut",
      "signOutOnDevice",
      "readSavedProfiles",
      "readConversationRecipient",
    ]);
    for (const [key, value] of Object.entries(account))
      if (!excluded.has(key)) Object.assign(real, { [key]: value });
    vi.mocked(openAccountRestConnection).mockResolvedValue(real);
    const row = () =>
      document.querySelector(`article[data-post-id="${post.id}"]`);
    await waitFor(() => expect(row()?.textContent).toContain("Cached Name"));
    const source = new AbortController();
    const viewer = observeVisiblePerson(real, peer, source.signal, true);
    await waitFor(() => expect(viewer.getSnapshot().status).toBe("ready"));
    expect(
      read.mock.calls.filter(([request]) => request.userId !== "me"),
    ).toEqual([[{ userId: peer }, expect.anything()]]);
    await waitFor(() => expect(row()?.textContent).toContain("Exact Name"));
    const another = observeVisiblePerson(
      real,
      peer,
      new AbortController().signal,
      false,
    );
    act(() => source.abort("source closed"));
    expect(viewer.getSnapshot()).toEqual({ status: "closed", value: null });
    expect(real.lifetime.aborted).toBe(false);
    expect(row()?.textContent).toContain("Exact Name");
    expect(another.getSnapshot().value?.firstName).toBe("Exact");

    if (mode === "close") {
      await act(async () => {
        const closed = real.close();
        expect(real.lifetime.aborted).toBe(true);
        expect(another.getSnapshot()).toEqual({
          status: "closed",
          value: null,
        });
        await closed;
      });
      expect(output).toBe("native handle closed");
    } else {
      fireEvent.click(screen.getByRole("button", { name: "Account" }));
      fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
      fireEvent.click(
        within(
          screen.getByRole("dialog", { name: "Sign out of this account?" }),
        ).getByRole("button", { name: "Sign out" }),
      );
      const modal = await screen.findByRole("dialog", {
        name: "Account data is still on this device",
      });
      expect(real.lifetime.aborted).toBe(true);
      expect(another.getSnapshot()).toEqual({ status: "closed", value: null });
      expect(output).toBe("server acknowledged logout, cleanup failed");
      fireEvent.click(within(modal).getByRole("button", { name: "Later" }));
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    expect(row()?.textContent).toContain("Unknown user");
    expect(row()?.textContent).not.toContain("Exact Name");
  },
);

test.each([403, 503])(
  "keeps a committed mention and exact omission when the next signed username batch returns %i",
  async (status) => {
    const originals = await vi.importActual<
      typeof import("../mattermost/native-rest.ts")
    >("../mattermost/native-rest.ts");
    const amber = channelProfile({
      id: "a".repeat(26),
      username: "amber",
      firstName: "Amber Signed",
    });
    const stale = channelProfile({ id: "z".repeat(26), username: "zulu" });
    const names = [
      "amber",
      "beta",
      ...Array.from({ length: 98 }, (_, i) => `peer${i}`),
      "zulu",
    ];
    const sent: string[][] = [];
    const committed = new Map<string, ReturnType<typeof channelProfile>>();
    const loads = new Map<number, string[]>();
    let nextLoad = 100;
    let exchange = 200;
    const bodies = new Map<number, ArrayBuffer>();
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      switch (command) {
        case "open_rest_connection":
          expect(args).toMatchObject({ userId: user });
          return 9;
        case "close_rest_connection":
        case "cancel_rest_request":
          return;
        case "begin_channel_profile_load": {
          expect(args).toMatchObject({ rid: 9 });
          loads.set(++nextLoad, (args as { ids: string[] }).ids);
          return nextLoad;
        }
        case "store_channel_profiles": {
          const { rid, load, profiles } = args as {
            rid: number;
            load: number;
            profiles: ReturnType<typeof channelProfile>[];
          };
          expect(rid).toBe(9);
          expect(loads.delete(load)).toBe(true);
          for (const profile of profiles)
            committed.set(profile.username, profile);
          return {
            observation: String(load),
            profiles,
            visibility: Object.fromEntries(
              profiles.map(({ id }) => [
                id,
                { grantedThrough: String(load), deniedThrough: "0" },
              ]),
            ),
          };
        }
        case "cancel_channel_profile_load":
          expect(loads.delete((args as { load: number }).load)).toBe(true);
          return;
        case "read_saved_profiles": {
          expect(args).toMatchObject({ rid: 9 });
          const { query } = args as { query: { usernames: string[] } };
          const profiles = query.usernames.flatMap((name) => {
            const value =
              committed.get(name) ?? (name === "zulu" ? stale : undefined);
            return value ? [value] : [];
          });
          return {
            profiles: Object.fromEntries(
              profiles.map((profile) => [profile.id, profile]),
            ),
            usernames: Object.fromEntries(
              profiles.map((profile) => [profile.username, profile.id]),
            ),
          };
        }
        case "prepare_rest_request":
          expect(args).toEqual({ connection: 9 });
          return ++exchange;
        case "send_rest_request": {
          const request = args as {
            connection: number;
            method: string;
            url: string;
            body: string;
            exchange: number;
          };
          expect(request.connection).toBe(9);
          expect(request.method).toBe("POST");
          function respond(rows: unknown[]) {
            bodies.set(
              request.exchange,
              Uint8Array.from(new TextEncoder().encode(JSON.stringify(rows)))
                .buffer,
            );
            return { status: 200, hasBody: true };
          }
          if (new URL(request.url).pathname.endsWith("/users/ids"))
            return respond([]);
          expect(request.url).toBe(`${url}/api/v4/users/usernames`);
          sent.push(JSON.parse(request.body));
          if (sent.length === 1)
            return respond([
              { id: amber.id, username: "amber", first_name: amber.firstName },
            ]);
          await held;
          return { status, hasBody: false };
        }
        case "read_rest_body": {
          const { exchange } = args as { exchange: number };
          const body = bodies.get(exchange);
          bodies.delete(exchange);
          return body ?? new ArrayBuffer(0);
        }
        default:
          throw Error(`Unexpected native call ${command}`);
      }
    });
    const real = await originals.openAccountRestConnection(url, user);
    const { account } = fixture();
    account.readChannelWindow.mockResolvedValue({
      posts: [{ ...post, message: names.map((name) => `@${name}`).join(" ") }],
      newer: { kind: "end" },
      older: { kind: "end" },
      firstInaccessiblePostTime: 0,
    });
    account.readWorkspaceSettings.mockResolvedValue({
      server: workspaceServerPolicy(
        {
          TeammateNameDisplay: "full_name",
          CollapsedThreads: "always_off",
          EnableCustomGroups: "true",
          MaxNotificationsPerChannel: "1000",
          EnableConfirmNotificationsToChannel: "false",
        },
        { IsLicensed: "false" },
      ),
      preferences: sidebarPreferences(user, []),
    });
    account.readSavedTeamRoles.mockResolvedValue({
      systemRoles: "",
      definitions: [
        {
          name: "writer",
          permissions: [
            "create_post",
            "read_channel_content",
            "use_group_mentions",
          ],
        },
      ],
    });
    const groups = vi
      .spyOn(real, "searchMentionGroups")
      .mockImplementation(async (term) =>
        ["beta", "zulu"]
          .filter((name) => name.includes(term))
          .map((name, index) => ({
            id: (index ? "j" : "k").repeat(26),
            name,
            deleteAt: 0,
            allowReference: true,
            source: "custom",
            remoteId: null,
          })),
      );
    const excluded = new Set([
      "rid",
      "lifetime",
      "close",
      "readSavedProfiles",
      "refreshSavedProfiles",
    ]);
    for (const [key, value] of Object.entries(account))
      if (!excluded.has(key)) Object.assign(real, { [key]: value });
    vi.mocked(openAccountRestConnection).mockResolvedValue(real);
    try {
      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[0]).toHaveLength(100);
      expect(sent[0]).toEqual(expect.arrayContaining(["amber", "beta"]));
      expect(sent[1]).toEqual(["zulu"]);
      expect(committed.get("amber")).toMatchObject(amber);
      expect(groups).not.toHaveBeenCalled();
      await act(async () => release());
      await waitFor(() => expect(loads.size).toBe(0));
      expect(
        await screen.findByRole("button", { name: "@Amber Signed" }),
      ).toBeTruthy();
      await waitFor(() =>
        expect(groups).toHaveBeenCalledWith("", expect.any(AbortSignal)),
      );
      expect((await screen.findByText("@beta")).dataset.kind).toBe("group");
      expect(groups).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("@zulu")?.dataset.kind).not.toBe("group");
      expect(screen.queryByRole("button", { name: "@zulu" })).toBeNull();
      expect(sent).toHaveLength(2);
    } finally {
      await act(async () => release());
      await act(async () => real.close());
    }
  },
);

test("shows one live custom status in the message, DM header and sidebar", async () => {
  const { account, profileReads } = fixture({
    homeKind: "D",
    homeName: [user, peer].join("__"),
  });
  const readSidebar = account.readTeamSidebar.getMockImplementation();
  if (!readSidebar) throw Error("Missing sidebar fixture");
  account.readTeamSidebar.mockImplementation(async (...args) => {
    const sidebar = await readSidebar(...args);
    if (!sidebar) return null;
    return {
      ...sidebar,
      data: {
        ...sidebar.data,
        channels: sidebar.data.channels.map((row) =>
          row.id !== home
            ? row
            : {
                ...row,
                totalMsgCount: 4,
                totalMsgCountRoot: 4,
                msgCount: 0,
                msgCountRoot: 0,
              },
        ),
      },
    };
  });
  account.readWorkspaceSettings.mockResolvedValue({
    server: workspaceServerPolicy(
      {
        TeammateNameDisplay: "full_name",
        EnableCustomUserStatuses: "true",
        CollapsedThreads: "always_off",
      },
      {},
    ),
    preferences: sidebarPreferences(user, []),
  });
  account.readChannelWindow.mockResolvedValue({
    posts: [post],
    newer: { kind: "end" },
    older: { kind: "end" },
    firstInaccessiblePostTime: 0,
  });
  profileReads.mockResolvedValue([
    {
      ...cached,
      customStatus: {
        updateAt: 10,
        status: { emoji: "eye", text: "On duty", expiresAt: null },
      },
    },
  ]);
  const marks = () => [
    ...document.querySelectorAll(".custom-user-status-mark"),
  ];
  await waitFor(() => expect(marks()).toHaveLength(3));
  const author = document.querySelector(".timeline-author-profile");
  const postStatus = document.querySelector(
    ".timeline-post-body .custom-user-status-mark",
  );
  expect(author?.nextElementSibling).toBe(postStatus);
  expect(postStatus?.closest("button")).toBeNull();
  expect(
    postStatus?.closest("header")?.hasAttribute("data-custom-status"),
  ).toBe(true);
  expect(
    marks().every((mark) => mark.getAttribute("data-tooltip") === "On duty"),
  ).toBe(true);
  expect(
    document.querySelector(".conversation-heading-description")?.textContent,
  ).toBe("On duty");
  const observe = account.observeChannelEvents.mock.lastCall;
  expect(observe).toBeDefined();
  if (!observe) throw Error("No account event subscription");
  const [dispatch, signal] = observe;
  await act(() =>
    dispatch(
      {
        kind: "profileChanged",
        userId: peer,
        updateAt: 11,
        customStatus: JSON.stringify({
          emoji: "house",
          text: "Working remotely",
        }),
      },
      signal,
    ),
  );
  expect(
    marks().every(
      (mark) => mark.getAttribute("data-tooltip") === "Working remotely",
    ),
  ).toBe(true);
  await act(() =>
    dispatch(
      { kind: "profileChanged", userId: peer, updateAt: 12, customStatus: "" },
      signal,
    ),
  );
  expect(marks()).toHaveLength(0);
  await act(() =>
    dispatch(
      {
        kind: "profileChanged",
        userId: peer,
        updateAt: 13,
        customStatus: JSON.stringify({ emoji: "eye", text: "On duty" }),
      },
      signal,
    ),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Find a channel" }),
  );
  expect(
    await screen.findByRole("option", {
      name: "Cached Name",
      description: /Unread messages.*Channels.*On duty/u,
    }),
  ).toBeTruthy();
});
