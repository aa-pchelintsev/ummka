import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, expectTypeOf, test, vi } from "vitest";
import {
  type ApiResponse,
  BookmarksApi,
  type ChannelBookmarkWithFileInfo,
  ChannelsApi,
  JSONApiResponse,
  type PostInfo,
  PostsApi,
  PreferencesApi,
  type Reaction,
  ReactionsApi,
  ResponseError,
  ScheduledPostApi,
  StatusApi,
  SystemApi,
  TeamFromJSON,
  TeamsApi,
  type User,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import { isAndroid } from "../build-platform.ts";
import { channelUploadCapability } from "../channels/channel-upload-policy.ts";
import {
  readSavedThread,
  savedThreadSeed,
} from "../channels/read-saved-thread.ts";
import {
  createAccountRosterCheck,
  createReadStateChecks,
} from "../channels/read-state-checks.ts";
import { openThreadReplyWindow } from "../channels/thread-reply-window.ts";
import { createTimelineReader } from "../channels/timeline-reader.ts";
import { readCommittedTimeline } from "../channels/timeline-reprojection.ts";
import { prepareChannelWindow } from "../channels/timeline-window-span.ts";
import { readTimelineEdge } from "../channels/workspace-data.ts";
import { installAbortSignalMethods } from "../device/abort-signal.ts";
import * as eventBridge from "./account-channel-events.ts";
import * as emoji from "./account-custom-emoji.ts";
import * as history from "./account-history-sync.ts";
import * as pictures from "./account-profile-image.ts";
import { accountProfilesFor } from "./account-profile-observations.ts";
import * as roles from "./channel-permissions.ts";
import { channelProfile } from "./channel-profiles.ts";
import { disclosureScope, imageDisclosure } from "./image-disclosure.ts";
import {
  forgetLocalAccount,
  getCurrentAccountId,
  listAccountIds,
  openAccountRestConnection,
  openNativeRestConnection,
  type ReadStateCheck,
} from "./native-rest.ts";
import * as directory from "./navigation-data.ts";
import * as ownMembership from "./own-channel-membership.ts";
import * as membership from "./own-membership.ts";
import { pictureFormats, standardPictureFormats } from "./picture-formats.ts";
import * as recipient from "./recipient-conversation.ts";
import { ComposerPreferenceBusyError } from "./saved-composer-preferences.ts";
import { quoteForOpening } from "./saved-permalink-quotes.ts";
import * as searchClock from "./search-timezone.ts";
import { refreshNavigationSidebar } from "./sidebar-read-queue.ts";
import { channelUnreadCounts } from "./sidebar-rows.ts";
import { projectTeamSidebar } from "./team-sidebar.ts";
import * as profiles from "./visible-profiles.ts";
import * as workspace from "./workspace-server.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const checkScope: ReadStateCheck = async (_scope, read, signal) => {
  await read(signal);
};
beforeEach(() => {
  ipc.mockReset();
});

test("a lost signed team removal response leaves an explicit read as the only follow-up", async () => {
  const teamId = "t".repeat(26);
  const userId = "p".repeat(26);
  const base = "https://chat.example.test/team";
  const url = `${base}/api/v4/teams/${teamId}/members/${userId}`;
  const requests: [unknown, unknown][] = [];
  let exchange = 26;
  let dropResponse!: (reason: unknown) => void;
  const removalResponse = new Promise((_, reject) => {
    dropResponse = reject;
  });
  const bytes = new TextEncoder().encode(
    JSON.stringify({
      id: "app.team.get_member.missing.app_error",
      status_code: 404,
    }),
  );
  const body = new ArrayBuffer(bytes.length);
  new Uint8Array(body).set(bytes);
  const chunks = [body, new ArrayBuffer(0)];
  ipc.mockImplementation(async (command, input) => {
    const args = input as Record<string, unknown> | undefined;
    switch (command) {
      case "open_rest_connection":
        return 9;
      case "prepare_rest_request":
        return ++exchange;
      case "send_rest_request":
        expect(args?.connection).toBe(9);
        requests.push([args?.method, args?.url]);
        if (args?.method === "DELETE") return removalResponse;
        expect(args?.method).toBe("GET");
        return { status: 404, headers: [], hasBody: true };
      case "read_rest_body":
        expect(args?.exchange).toBe(28);
        return chunks.shift();
      case "cancel_rest_request":
      case "close_rest_connection":
        return;
      default:
        throw Error(command);
    }
  });
  const account = await openAccountRestConnection(base, "a".repeat(26));
  try {
    const address = { teamId, userId };
    const removal = account.changeTeamMember(address, { kind: "remove" });
    await vi.waitFor(() => expect(requests).toEqual([["DELETE", url]]));
    dropResponse("network");
    await expect(removal).resolves.toEqual({ kind: "unconfirmed" });
    expect(requests).toEqual([["DELETE", url]]);
    await expect(account.readTeamMemberState(address)).resolves.toEqual({
      kind: "absent",
    });
    expect(requests).toEqual([
      ["DELETE", url],
      ["GET", url],
    ]);
  } finally {
    await account.close();
  }
});

test("releases a denied signed channel membership read before returning its status", async () => {
  const accountId = "a".repeat(26);
  const channelId = "c".repeat(26);
  const userId = "b".repeat(26);
  const base = "https://chat.example.test/team";
  ipc.mockImplementation(async (command, args) => {
    switch (command) {
      case "open_rest_connection":
        return 9;
      case "prepare_rest_request":
        return 27;
      case "send_rest_request":
        expect(args).toMatchObject({
          method: "GET",
          url: `${base}/api/v4/channels/${channelId}/members/${userId}`,
        });
        return { status: 403, headers: [], hasBody: true };
      case "cancel_rest_request":
        return;
      default:
        throw Error(command);
    }
  });
  const account = await openAccountRestConnection(base, accountId);
  await expect(
    account.readChannelMemberState({ channelId, userId }),
  ).rejects.toMatchObject({ response: { status: 403 } });
  expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
    connection: 9,
    exchange: 27,
  });
});

test.each(["membership", "invite link"] as const)(
  "cancelling an in-flight %s read keeps the caller's response body available",
  async (kind) => {
    const channelId = "c".repeat(26);
    const userId = "b".repeat(26);
    const teamId = "t".repeat(26);
    let finish!: (chunk: ArrayBuffer) => void;
    const bodyRead = new Promise<ArrayBuffer>((resolve) => {
      finish = resolve;
    });
    ipc.mockImplementation(async (command) => {
      switch (command) {
        case "open_rest_connection":
          return 9;
        case "prepare_rest_request":
          return 27;
        case "send_rest_request":
          return { status: 200, headers: [], hasBody: true };
        case "read_rest_body":
          return bodyRead;
        case "cancel_rest_request":
        case "close_rest_connection":
          return;
        default:
          throw Error(command);
      }
    });
    const account = await openAccountRestConnection(
      "https://chat.example.test/team",
      "a".repeat(26),
    );
    const caller = new AbortController();
    const reason = new ResponseError(
      new Response("caller response", { status: 403 }),
    );
    const read =
      kind === "membership"
        ? account.readChannelMemberState({ channelId, userId }, caller.signal)
        : account.readTeamInviteLink(teamId, caller.signal);
    const pending = read.catch((error: unknown) => error);
    try {
      await vi.waitFor(() =>
        expect(ipc).toHaveBeenCalledWith(
          "read_rest_body",
          expect.objectContaining({ connection: 9, exchange: 27 }),
        ),
      );
      caller.abort(reason);
      expect(await pending).toBe(reason);
      expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
        connection: 9,
        exchange: 27,
      });
      await expect(reason.response.text()).resolves.toBe("caller response");
    } finally {
      finish(new ArrayBuffer(0));
      await pending;
      await account.close();
    }
  },
);

test("settled membership requests and guest channel reads release their abort listeners on older WebViews", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any");
  Reflect.deleteProperty(AbortSignal, "any");
  installAbortSignalMethods();
  const channelId = "c".repeat(26);
  const teamId = "t".repeat(26);
  const userId = "b".repeat(26);
  const address = { channelId, userId };
  const lookup = vi
    .spyOn(ChannelsApi.prototype, "getChannelMemberRaw")
    .mockResolvedValue({
      raw: Response.json({}),
      value: async () => ({ ...address, schemeAdmin: false }),
    });
  const removeMember = vi
    .spyOn(ChannelsApi.prototype, "removeUserFromChannelRaw")
    .mockResolvedValue({
      raw: Response.json({ status: "OK" }),
      value: async () => ({ status: "OK" }),
    });
  const guestPolicies = vi
    .spyOn(ChannelsApi.prototype, "getChannelsForTeamForUser")
    .mockResolvedValue([]);
  const guestSearch = vi
    .spyOn(ChannelsApi.prototype, "searchChannels")
    .mockResolvedValue([]);
  const guestEligibility = vi
    .spyOn(ChannelsApi.prototype, "getChannelRaw")
    .mockResolvedValue({
      raw: new Response(),
      value: async () => ({
        id: channelId,
        teamId,
        name: "general",
        displayName: "General",
        type: "O",
        deleteAt: 0,
      }),
    });
  ipc.mockResolvedValueOnce(9);
  const account = await openAccountRestConnection(
    "https://chat.example.test/team",
    "a".repeat(26),
  );
  try {
    const caller = new AbortController();
    const accountAdd = vi.spyOn(account.lifetime, "addEventListener");
    const accountRemove = vi.spyOn(account.lifetime, "removeEventListener");
    const callerAdd = vi.spyOn(caller.signal, "addEventListener");
    const callerRemove = vi.spyOn(caller.signal, "removeEventListener");
    for (let attempt = 0; attempt < 4; attempt++) {
      await expect(
        account.readChannelMemberState(address, caller.signal),
      ).resolves.toEqual({ kind: "member", admin: false });
      await expect(
        account.changeChannelMember(address, { kind: "remove" }, caller.signal),
      ).resolves.toEqual({ kind: "applied" });
      await expect(
        account.readGuestInviteChannelPolicies(teamId, caller.signal),
      ).resolves.toEqual(new Map());
      await expect(
        account.searchGuestInviteChannels(teamId, "General", caller.signal),
      ).resolves.toEqual([]);
      await expect(
        account.readGuestInvitePublicChannelEligibility(
          teamId,
          channelId,
          caller.signal,
        ),
      ).resolves.toBe(true);
    }
    expect(accountAdd.mock.calls.length).toBeGreaterThan(0);
    expect(accountRemove.mock.calls).toEqual(accountAdd.mock.calls);
    expect(callerRemove.mock.calls).toEqual(callerAdd.mock.calls);
    caller.abort("caller closed");
    await expect(
      account.readChannelMemberState(address, caller.signal),
    ).rejects.toBe("caller closed");
    await expect(
      account.readGuestInviteChannelPolicies(teamId, caller.signal),
    ).rejects.toBe("caller closed");
    await expect(
      account.searchGuestInviteChannels(teamId, "General", caller.signal),
    ).rejects.toBe("caller closed");
    await expect(
      account.readGuestInvitePublicChannelEligibility(
        teamId,
        channelId,
        caller.signal,
      ),
    ).rejects.toBe("caller closed");
    expect(guestEligibility).toHaveBeenCalledTimes(4);
    expect(guestPolicies).toHaveBeenCalledTimes(4);
    expect(guestSearch).toHaveBeenCalledTimes(4);
    expect(lookup).toHaveBeenCalledTimes(4);
    expect(removeMember).toHaveBeenCalledTimes(4);
  } finally {
    lookup.mockRestore();
    removeMember.mockRestore();
    guestPolicies.mockRestore();
    guestSearch.mockRestore();
    guestEligibility.mockRestore();
    if (descriptor) Object.defineProperty(AbortSignal, "any", descriptor);
    else Reflect.deleteProperty(AbortSignal, "any");
    ipc.mockResolvedValueOnce(undefined);
    await account.close();
  }
});

test.each(["policies", "search", "eligibility"] as const)(
  "releases the native guest channel %s response after a refusal",
  async (kind) => {
    const teamId = "t".repeat(26);
    ipc.mockImplementation(async (command) => {
      switch (command) {
        case "open_rest_connection":
          return 9;
        case "prepare_rest_request":
          return 27;
        case "send_rest_request":
          return { status: 403, headers: [], hasBody: true };
        case "cancel_rest_request":
        case "close_rest_connection":
          return;
        default:
          throw new Error(command);
      }
    });
    const account = await openAccountRestConnection(
      "https://chat.example.test/team",
      "a".repeat(26),
    );
    try {
      const { signal } = new AbortController();
      if (kind === "eligibility") {
        await expect(
          account.readGuestInvitePublicChannelEligibility(
            teamId,
            "c".repeat(26),
            signal,
          ),
        ).resolves.toBe(false);
      } else {
        const read =
          kind === "policies"
            ? account.readGuestInviteChannelPolicies(teamId, signal)
            : account.searchGuestInviteChannels(teamId, "General", signal);
        await expect(read).rejects.toMatchObject({ response: { status: 403 } });
      }
      expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
        connection: 9,
        exchange: 27,
      });
    } finally {
      await account.close();
    }
  },
);

test.each(["scope", "page", "search"] as const)(
  "releases the native candidate response after a denied %s request",
  async (stage) => {
    const channelId = "c".repeat(26);
    const teamId = "t".repeat(26);
    let exchange = 26;
    let sentIdentity = false;
    ipc.mockImplementation(async (command, args) => {
      switch (command) {
        case "open_rest_connection":
          return 9;
        case "prepare_rest_request":
          return ++exchange;
        case "send_rest_request":
          if (
            (args as { exchange: number }).exchange === 27 &&
            stage !== "scope"
          )
            return { status: 200, headers: [], hasBody: true };
          return { status: 403, headers: [], hasBody: true };
        case "read_rest_body": {
          if (sentIdentity) return new ArrayBuffer(0);
          sentIdentity = true;
          return Response.json({
            id: channelId,
            team_id: teamId,
            type: "O",
            delete_at: 0,
          }).arrayBuffer();
        }
        case "cancel_rest_request":
          return;
        default:
          throw Error(command);
      }
    });
    const account = await openAccountRestConnection(
      "https://chat.example.test/team",
      "a".repeat(26),
    );
    const query =
      stage === "search"
        ? ({ kind: "search", term: "person" } as const)
        : ({ kind: "page", page: 0 } as const);
    await expect(
      account.readChannelMemberCandidates(teamId, channelId, query),
    ).rejects.toMatchObject({ response: { status: 403 } });
    expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
      connection: 9,
      exchange: stage === "scope" ? 27 : 28,
    });
  },
);

test.each(["profiles", "membership"] as const)(
  "releases the native roster exchange after a failed %s response",
  async (stage) => {
    const userId = "a".repeat(26);
    const channelId = "c".repeat(26);
    const failed = stage === "profiles" ? 27 : 28;
    const any = Object.getOwnPropertyDescriptor(AbortSignal, "any");
    Reflect.deleteProperty(AbortSignal, "any");
    installAbortSignalMethods();
    let exchange = 26;
    let profileSent = false;
    ipc.mockImplementation(async (command, args) => {
      switch (command) {
        case "open_rest_connection":
          return 9;
        case "prepare_rest_request":
          return ++exchange;
        case "send_rest_request":
          return {
            status:
              (args as { exchange: number }).exchange === failed ? 500 : 200,
            headers: [],
            hasBody: true,
          };
        case "read_rest_body": {
          expect(args).toMatchObject({ exchange: 27 });
          if (profileSent) return new ArrayBuffer(0);
          profileSent = true;
          return Response.json([
            { id: userId, username: "vera" },
          ]).arrayBuffer();
        }
        case "cancel_rest_request":
        case "close_rest_connection":
          return;
        default:
          throw Error(command);
      }
    });
    const account = await openAccountRestConnection(
      "https://chat.example.test/team",
      userId,
    );
    const caller = new AbortController();
    try {
      await expect(
        account.readChannelMemberDirectory(
          channelId,
          { kind: "page", page: 0 },
          caller.signal,
        ),
      ).rejects.toMatchObject({ response: { status: 500 } });
      expect(caller.signal.aborted).toBe(false);
      expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
        connection: 9,
        exchange: failed,
      });
    } finally {
      caller.abort();
      if (any) Object.defineProperty(AbortSignal, "any", any);
      else Reflect.deleteProperty(AbortSignal, "any");
      await account.close();
    }
  },
);

test("reconciling a candidate status releases all scoped listeners on older WebViews", async () => {
  const id = "a".repeat(26);
  const teamId = "t".repeat(26);
  const channelId = "c".repeat(26);
  const status = { emoji: "eye", text: "Reviewing" };
  const row = {
    id,
    username: "vera",
    deleteAt: 0,
    updateAt: 10,
    props: { customStatus: JSON.stringify(status) },
  };
  const any = Object.getOwnPropertyDescriptor(AbortSignal, "any");
  Reflect.deleteProperty(AbortSignal, "any");
  installAbortSignalMethods();
  const getChannel = vi
    .spyOn(ChannelsApi.prototype, "getChannelRaw")
    .mockResolvedValue({
      raw: new Response(),
      value: async () => ({ id: channelId, teamId, type: "O", deleteAt: 0 }),
    });
  const getUsers = vi
    .spyOn(UsersApi.prototype, "getUsers")
    .mockResolvedValue([row]);
  const getUser = vi.spyOn(UsersApi.prototype, "getUserRaw").mockResolvedValue({
    raw: new Response(),
    value: async () => row,
  });
  ipc.mockResolvedValueOnce(9);
  const account = await openAccountRestConnection(
    "https://chat.example.test/team",
    "u".repeat(26),
  );
  try {
    const authors = accountProfilesFor(account.lifetime);
    const prior = authors.begin([id]);
    prior.observeVisibility({
      [id]: { grantedThrough: "0", deniedThrough: "12" },
    });
    prior.publish([id], () => undefined, "exact");
    prior.stop();
    expect(authors.refused(id)).toBe(true);
    expect(authors.statusFor({ id })).toBeNull();
    const caller = new AbortController();
    const ownerAdd = vi.spyOn(account.lifetime, "addEventListener");
    const ownerRemove = vi.spyOn(account.lifetime, "removeEventListener");
    const callerAdd = vi.spyOn(caller.signal, "addEventListener");
    const callerRemove = vi.spyOn(caller.signal, "removeEventListener");
    ipc.mockResolvedValueOnce(13).mockResolvedValueOnce({
      observation: "13",
      profiles: [{ ...channelProfile(row), nameObservation: "13" }],
      visibility: { [id]: { grantedThrough: "13", deniedThrough: "12" } },
    });
    await expect(
      account.readChannelMemberCandidates(
        teamId,
        channelId,
        { kind: "page", page: 0 },
        caller.signal,
      ),
    ).resolves.toMatchObject({ profiles: [{ id }] });
    expect(getUser).toHaveBeenCalledExactlyOnceWith(
      { userId: id },
      { signal: expect.any(AbortSignal) },
    );
    expect(authors.statusFor({ id })).toMatchObject(status);
    expect(ownerAdd.mock.calls.length).toBeGreaterThan(0);
    expect(ownerRemove).toHaveBeenCalledTimes(ownerAdd.mock.calls.length);
    for (const added of ownerAdd.mock.calls)
      expect(ownerRemove).toHaveBeenCalledWith(...added);
    expect(callerRemove).toHaveBeenCalledTimes(callerAdd.mock.calls.length);
    for (const added of callerAdd.mock.calls)
      expect(callerRemove).toHaveBeenCalledWith(...added);
  } finally {
    getChannel.mockRestore();
    getUsers.mockRestore();
    getUser.mockRestore();
    if (any) Object.defineProperty(AbortSignal, "any", any);
    else Reflect.deleteProperty(AbortSignal, "any");
    ipc.mockResolvedValueOnce(undefined);
    await account.close();
  }
});

test.each(["scope", "candidates", "roster"] as const)(
  "retiring the account cancels a held %s exchange with a caller still open",
  async (stage) => {
    const channelId = "c".repeat(26);
    const teamId = "t".repeat(26);
    const caller = new AbortController();
    const result = {
      status: "server_confirmed_local_removal_failed",
      cause: "storage",
    };
    let deliver!: (head: unknown) => void;
    const held = new Promise((resolve) => {
      deliver = resolve;
    });
    const heldExchange = stage === "candidates" ? 28 : 27;
    let exchange = 26;
    let sentIdentity = false;
    ipc.mockImplementation(async (command, args) => {
      switch (command) {
        case "open_rest_connection":
          return 9;
        case "prepare_rest_request":
          return ++exchange;
        case "send_rest_request":
          if ((args as { exchange: number }).exchange === heldExchange)
            return held;
          return { status: 200, headers: [], hasBody: true };
        case "read_rest_body": {
          if (sentIdentity) return new ArrayBuffer(0);
          sentIdentity = true;
          return Response.json({
            id: channelId,
            team_id: teamId,
            type: "O",
            delete_at: 0,
          }).arrayBuffer();
        }
        case "sign_out_account":
          return result;
        case "cancel_rest_request":
          return;
        default:
          throw Error(command);
      }
    });
    const account = await openAccountRestConnection(
      "https://chat.example.test/team",
      "a".repeat(26),
    );
    const query = { kind: "page", page: 0 } as const;
    const pending = (
      stage === "roster"
        ? account.readChannelMemberDirectory(channelId, query, caller.signal)
        : account.readChannelMemberCandidates(
            teamId,
            channelId,
            query,
            caller.signal,
          )
    ).catch((error: unknown) => error);
    try {
      await vi.waitFor(() =>
        expect(ipc).toHaveBeenCalledWith(
          "send_rest_request",
          expect.objectContaining({ exchange: heldExchange }),
        ),
      );
      await expect(account.signOut()).resolves.toEqual(result);
      expect(account.lifetime.aborted).toBe(true);
      expect(caller.signal.aborted).toBe(false);
      await vi.waitFor(() =>
        expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
          connection: 9,
          exchange: heldExchange,
        }),
      );
      await expect(pending).resolves.toBe("cancelled");
    } finally {
      deliver({ status: 200, headers: [], hasBody: false });
      await pending;
    }
  },
);

const localQuery = {
  kind: "latest",
  channelId: "c".repeat(26),
  collapsedThreads: true,
  limit: 20,
} as const;

test("a replaced account discards a managed category map returned by its old connection", async () => {
  const base = "https://chat.example.test/mm";
  const oldUser = "a".repeat(26);
  const nextUser = "b".repeat(26);
  const team = "t".repeat(26);
  const channel = "c".repeat(26);
  ipc.mockResolvedValueOnce(27);
  const old = await openAccountRestConnection(base, oldUser);
  const config = vi
    .spyOn(SystemApi.prototype, "getClientConfigRaw")
    .mockImplementation(async () => ({
      raw: Response.json({ FeatureFlagManagedChannelCategories: "true" }),
      value: async () => {},
    }));
  const read = vi.spyOn(ChannelsApi.prototype, "getManagedCategoriesRaw");
  let publish!: () => void;
  const held = new Promise<void>((resolve) => {
    publish = resolve;
  });
  const response = (label: string) => ({
    raw: new Response(null),
    value: async () => ({ [channel]: label }),
  });
  read
    .mockImplementationOnce(async () => {
      await held;
      return response("Old team");
    })
    .mockResolvedValueOnce(response("Current team"));
  try {
    const pending = old.readManagedChannelCategories(team);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    await old.close();
    ipc.mockResolvedValueOnce(42);
    const next = await openAccountRestConnection(base, nextUser);
    await expect(next.readManagedChannelCategories(team)).resolves.toEqual({
      kind: "available",
      teamId: team,
      assignments: new Map([[channel, "Current team"]]),
    });
    publish();
    await expect(pending).rejects.toBe("cancelled");
    await expect(old.readManagedChannelCategories(team)).rejects.toBe(
      "unknown_connection",
    );
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[0]?.[1]).toMatchObject({
      signal: { aborted: true },
    });
  } finally {
    config.mockRestore();
    read.mockRestore();
  }
});

test("removing a retained file preserves the thumbnail source of a failed device upload", async () => {
  const file = { id: "local", name: "local.png", state: "failed" };
  ipc
    .mockResolvedValueOnce(27)
    .mockResolvedValueOnce(42)
    .mockResolvedValueOnce({ files: [file] })
    .mockResolvedValueOnce({ kind: "updated", draft: {}, files: [file] });
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  try {
    const workspace = await account.openDraftFileWorkspace();
    const draft = { channelId: "c".repeat(26) };
    const snapshot = await workspace.read(draft);
    const removed = await workspace.removeRetainedWorkingDraftFile(
      "t".repeat(26),
      draft,
      null,
      [],
      "r".repeat(26),
    );
    expect(snapshot.files).toEqual([{ ...file, workspace: 42 }]);
    expect(removed.kind === "updated" && removed.files).toEqual(snapshot.files);
  } finally {
    await account.close();
  }
});

test("connections to the same account share commits and release their own listeners", async () => {
  ipc.mockResolvedValueOnce(27).mockResolvedValueOnce(28);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  const other = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  const first = vi.fn();
  const second = vi.fn();
  const stop = account.subscribeToChannelHistory(localQuery.channelId, first);
  other.subscribeToChannelHistory(localQuery.channelId, second);
  account.notifyChannelHistoryChanged(localQuery.channelId);
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(1);
  stop();
  account.notifyChannelHistoryChanged(localQuery.channelId);
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(2);
  const active = vi.fn();
  account.subscribeToChannelHistory(localQuery.channelId, active);
  await other.close();
  other.notifyChannelHistoryChanged(localQuery.channelId);
  expect(second).toHaveBeenCalledTimes(2);
  expect(active).not.toHaveBeenCalled();
  await account.close();
});

test.each(["restored", "added", "cleared"] as const)(
  "a committed channel page updates an open thread reply's mentions (%s)",
  async (scenario) => {
    const { channelId, collapsedThreads } = localQuery;
    const rootId = "r".repeat(26);
    const replyId = "p".repeat(26);
    const userId = "u".repeat(26);
    const row = {
      id: replyId,
      channelId,
      rootId,
      userId,
      createAt: 100,
      updateAt: 100,
      editAt: 0,
      deleteAt: 0,
      type: "",
      message: "Ask in ~general.",
      hashtags: "",
      isPinned: false,
    };
    const channelMentions = {
      general: { displayName: "General", teamName: "workspace" },
    };
    const initialMentions = scenario === "added" ? {} : channelMentions;
    const committed = {
      channelMentions: scenario === "cleared" ? {} : channelMentions,
      channelMentionsObservation: "21",
    };
    ipc
      .mockResolvedValueOnce(27)
      .mockResolvedValueOnce(18)
      .mockResolvedValueOnce({
        kind: "applied",
        confirmed: [replyId],
        channelMentionSnapshots: { [replyId]: committed },
      });
    const getPosts = vi
      .spyOn(PostsApi.prototype, "getPostsForChannel")
      .mockResolvedValue({
        order: [replyId],
        posts: {
          [replyId]: {
            ...row,
            props: {
              channel_mentions: {
                general: {
                  display_name: "Earlier label",
                  team_name: "workspace",
                },
              },
            },
          },
        },
      });
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      userId,
    );
    const reader = openThreadReplyWindow(
      {
        lifetime: account.lifetime,
        prepareOpeningPosts: vi.fn(),
        readSavedProfiles: async () => ({ profiles: {}, usernames: {} }),
        readThreadPage: async () => ({
          kind: "page",
          root: { ...row, id: rootId, rootId: "", message: "Root" },
          replies: [
            {
              ...row,
              channelMentions: initialMentions,
              channelMentionsObservation: "19",
            },
          ],
          next: null,
        }),
      },
      { channelId, rootId, collapsedThreads },
    );
    const unsubscribe = account.subscribeToChannelHistory(
      channelId,
      (_signal, changes) => {
        if (changes) reader.confirmBodies(changes);
      },
    );
    try {
      await reader.open();
      expect(reader.getSnapshot().replies[0]).toHaveProperty(
        "channelMentions",
        initialMentions,
      );
      if (scenario === "restored") {
        reader.restrictHistory({ kind: "body", postId: replyId });
        expect(reader.getSnapshot().replies).toHaveLength(0);
      }
      await account.refreshChannelHistory({
        kind: "latest",
        channelId,
        collapsedThreads,
      });
      expect(reader.getSnapshot().replies).toHaveLength(1);
      const saved = reader.getSnapshot().replies[0];
      expect(saved.channelMentions).toEqual(committed.channelMentions);
      expect(saved.channelMentionsObservation).toBe(
        committed.channelMentionsObservation,
      );
    } finally {
      unsubscribe();
      reader.close();
      getPosts.mockRestore();
      await account.close();
    }
  },
);

test("an account history listener receives the order from a focused channel tail", async () => {
  const { channelId, collapsedThreads } = localQuery;
  const author = "u".repeat(26);
  const base = "https://chat.example.test";
  const root = "r".repeat(26);
  const peer = "p".repeat(26);
  const post = (id: string, createAt: number) => ({
    id,
    channelId,
    userId: author,
    rootId: "",
    createAt,
    updateAt: createAt,
    editAt: 0,
    deleteAt: 0,
    type: "",
    message: id,
    hashtags: "",
    isPinned: false,
  });
  const neighbors = vi.spyOn(PostsApi.prototype, "getPostsForChannel");
  const thread = vi.spyOn(PostsApi.prototype, "getPostThread");
  neighbors.mockImplementation(async ({ after }) =>
    after
      ? {
          order: [peer],
          posts: { [peer]: post(peer, 20) },
          nextPostId: "",
          prevPostId: root,
        }
      : { order: [], posts: {}, nextPostId: root, prevPostId: "" },
  );
  thread.mockResolvedValue({
    order: [root],
    posts: { [root]: post(root, 10) },
  });
  ipc
    .mockResolvedValueOnce(27)
    .mockResolvedValueOnce(18)
    .mockResolvedValueOnce({ kind: "applied", confirmed: [peer, root] });
  const account = await openAccountRestConnection(base, author);
  const committed = vi.fn();
  account.subscribeToChannelHistory(channelId, committed);
  const { signal } = new AbortController();
  try {
    await expect(
      account.refreshChannelHistory(
        {
          kind: "focused",
          postId: root,
          perPage: 1,
          channelId,
          collapsedThreads,
        },
        signal,
      ),
    ).resolves.toEqual({ kind: "applied" });
    expect(committed).toHaveBeenCalledExactlyOnceWith(
      signal,
      expect.arrayContaining([
        expect.objectContaining({ kind: "save", id: peer }),
      ]),
      [peer, root],
      expect.any(Number),
    );
  } finally {
    neighbors.mockRestore();
    thread.mockRestore();
    await account.close();
  }
});

test.each([false, true])(
  "a signed channel refresh publishes only accepted reaction lists (cancelled during commit: %s)",
  async (cancelled) => {
    const { channelId, collapsedThreads } = localQuery;
    const userId = "u".repeat(26);
    const postId = "p".repeat(26);
    const newer = "n".repeat(26);
    const reaction: Reaction = {
      userId,
      postId,
      channelId,
      emojiName: "wave",
      createAt: 10,
      updateAt: 20,
      deleteAt: 0,
      remoteId: "",
    };
    const post = {
      userId,
      channelId,
      rootId: "",
      createAt: 10,
      updateAt: 20,
      editAt: 0,
      deleteAt: 0,
      type: "",
      message: "Channel post",
      hashtags: "",
      isPinned: false,
    };
    const get = vi
      .spyOn(PostsApi.prototype, "getPostsForChannel")
      .mockResolvedValue({
        order: [newer, postId],
        posts: {
          [postId]: {
            ...post,
            id: postId,
            hasReactions: true,
            metadata: { reactions: [reaction] },
          },
          [newer]: { ...post, id: newer },
        },
      });
    const controller = new AbortController();
    ipc
      .mockResolvedValueOnce(27)
      .mockResolvedValueOnce(18)
      .mockImplementationOnce(async () => {
        if (cancelled) controller.abort("left channel");
        return {
          kind: "applied",
          confirmed: [postId, newer],
          reactionUpdates: { postIds: [postId], observation: "51" },
        };
      });
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      userId,
    );
    const notice = vi.fn();
    account.subscribeToChannelHistory(channelId, notice);
    try {
      await expect(
        account.refreshChannelHistory(
          { kind: "latest", channelId, collapsedThreads },
          controller.signal,
        ),
      ).resolves.toEqual({ kind: "applied" });
      expect(notice.mock.calls.filter((call) => call[4])).toEqual([
        [
          account.lifetime,
          undefined,
          undefined,
          expect.any(Number),
          { channelId, postId, reactions: [reaction], observation: "51" },
        ],
      ]);
    } finally {
      get.mockRestore();
      await account.close();
    }
  },
);

test.each(["close", "restrict", "quote", "restore"])(
  "local paging prepares only new replies and cancels discarded quote and author reads on %s",
  async (action) => {
    ipc.mockResolvedValueOnce(27);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "a".repeat(26),
    );
    const { channelId, collapsedThreads } = localQuery;
    const address = {
      channelId,
      collapsedThreads,
      rootId: "r".repeat(26),
      teamId: "t".repeat(26),
    };
    const root = {
      id: address.rootId,
      channelId,
      rootId: null,
      userId: "u".repeat(26),
      createAt: 1,
      updateAt: 1,
      editAt: 0,
      type: "",
      message: "Root",
      messageSource: null,
      hashtags: "",
      isPinned: false,
    };
    const reply = {
      ...root,
      id: "p".repeat(26),
      rootId: root.id,
      createAt: 10,
      updateAt: 10,
    };
    const snapshot = {
      kind: "ready" as const,
      root,
      replies: [reply],
      up: { kind: "local" as const, cursor: { id: reply.id, createAt: 10 } },
      down: { kind: "end" as const },
    };
    const reader = openThreadReplyWindow(
      {
        lifetime: account.lifetime,
        prepareOpeningPosts: account.prepareOpeningPosts,
        readSavedProfiles: async () => ({ profiles: {}, usernames: {} }),
        readThreadPage: vi.fn(),
      },
      address,
      undefined,
      root,
      savedThreadSeed(account, address, snapshot),
    );
    try {
      const cards = [
        {
          linkPreview: {
            kind: "permalink",
            channelId,
            postId: reply.id,
            channelType: "D",
          },
        },
      ];
      const earlier = { ...reply, id: "e".repeat(26), createAt: 8 };
      const part = {
        ...snapshot,
        root: { ...root, cards },
        replies: [earlier],
        up: { kind: "local", cursor: { id: earlier.id, createAt: 8 } },
      };
      const mounted = reader.getSnapshot().root;
      ipc.mockClear().mockResolvedValueOnce(part);
      await reader.more("up");
      expect(reader.getSnapshot().root).toBe(mounted);
      expect(reader.getSnapshot().replies[0].id).toBe(earlier.id);
      expect(ipc.mock.calls.map(([command]) => command)).toEqual([
        "read_thread_window",
      ]);
      const previous = {
        ...reply,
        id: "d".repeat(26),
        createAt: 6,
        cards: [
          { linkPreview: { ...cards[0].linkPreview, postId: earlier.id } },
        ],
      };
      ipc
        .mockClear()
        .mockResolvedValueOnce({
          ...part,
          replies: [previous],
          up: { kind: "local", cursor: { id: previous.id, createAt: 6 } },
        })
        .mockResolvedValueOnce([earlier])
        .mockResolvedValueOnce({ profiles: {}, usernames: {} });
      await reader.more("up");
      expect(ipc.mock.calls[1]).toEqual([
        "read_saved_quotes",
        { rid: 27, references: [{ channelId, postId: earlier.id }] },
      ]);
      const preview = reader.getSnapshot().replies[0].cards?.[0].linkPreview;
      if (preview?.kind !== "permalink") throw Error("missing reply quote");
      expect(quoteForOpening(preview)?.post).toEqual(earlier);
      expect(reader.getSnapshot().root).toBe(mounted);
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const closest = { ...earlier, id: "c".repeat(26), createAt: 4, cards };
      const middle = { ...earlier, id: "b".repeat(26), createAt: 3 };
      const oldest = {
        ...earlier,
        id: "a".repeat(26),
        createAt: 2,
        cards: previous.cards,
      };
      const incoming = {
        ...part,
        up: { kind: "end" },
        replies: action === "restore" ? [oldest, middle, closest] : [closest],
      };
      ipc.mockClear();
      if (action === "quote" || action === "restore") {
        ipc
          .mockImplementationOnce(async () => {
            if (action === "restore")
              reader.restrictHistory({
                kind: "unavailable",
                postId: middle.id,
              });
            return incoming;
          })
          .mockImplementationOnce(async () => {
            await held;
            return [reply];
          });
        if (action === "restore")
          ipc
            .mockResolvedValueOnce({ profiles: {}, usernames: {} })
            .mockResolvedValueOnce([earlier])
            .mockResolvedValueOnce({ profiles: {}, usernames: {} });
      } else
        ipc.mockImplementationOnce(async () => {
          await held;
          return incoming;
        });
      const pending = reader.more("up");
      await vi.waitFor(() =>
        expect(ipc).toHaveBeenCalledTimes(
          action === "quote" || action === "restore" ? 2 : 1,
        ),
      );
      if (action === "close") reader.close();
      else if (action === "restore")
        reader.confirmBodies([{ ...middle, kind: "save" }]);
      else reader.restrictHistory({ kind: "unavailable", postId: previous.id });
      release();
      await pending;
      if (action === "restore") {
        expect(reader.getSnapshot().up.status).toBe("end");
        expect(
          reader
            .getSnapshot()
            .replies.slice(0, 3)
            .map((row) => row.id),
        ).toEqual([oldest.id, middle.id, closest.id]);
        const refs = ipc.mock.calls
          .filter(([cmd]) => cmd === "read_saved_quotes")
          .map(([, args]) => args);
        expect(refs).toEqual(
          [reply, earlier].map((post) => ({
            rid: 27,
            references: [{ channelId, postId: post.id }],
          })),
        );
        const link = reader.getSnapshot().replies[0].cards?.[0].linkPreview;
        if (link?.kind !== "permalink") throw Error("missing restored quote");
        expect(quoteForOpening(link)?.post).toEqual(earlier);
      } else {
        if (action !== "close")
          expect(reader.getSnapshot().up.status).toBe("restricted");
        expect(ipc.mock.calls.map(([command]) => command)).toEqual([
          "read_thread_window",
          ...(action === "quote" ? ["read_saved_quotes"] : []),
        ]);
      }
    } finally {
      reader.close();
      await account.close();
    }
  },
);

test.each(["unread", "latest", "surviving"])(
  "the %s jump only requests quote authors for a live destination",
  async (kind) => {
    ipc.mockResolvedValueOnce(27);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "a".repeat(26),
    );
    const { channelId } = localQuery;
    const reader = createTimelineReader(
      account,
      "t".repeat(26),
      channelId,
      true,
    );
    try {
      const original = {
        id: "r".repeat(26),
        channelId,
        rootId: null,
        userId: "u".repeat(26),
        createAt: 1,
        updateAt: 1,
        type: "",
        message: "original",
      };
      const page = {
        posts: [original],
        older: { kind: "end" },
        newer: { kind: "end" },
        firstInaccessiblePostTime: 0,
      };
      ipc.mockResolvedValueOnce(page);
      reader.setOnline(false);
      await vi.waitFor(() =>
        expect(reader.getSnapshot().page?.posts[0].id).toBe(original.id),
      );
      const candidate = {
        ...original,
        id: "p".repeat(26),
        createAt: 3,
        cards: [
          {
            fields: [],
            linkPreview: {
              kind: "permalink",
              postId: original.id,
              channelId,
              channelType: "D",
            },
          },
        ],
      };
      const other = { ...candidate, id: "q".repeat(26), createAt: 2 };
      ipc
        .mockClear()
        .mockResolvedValueOnce({
          ...page,
          posts: kind === "latest" ? [candidate] : [candidate, other],
        })
        .mockImplementationOnce(async () => {
          reader.restrictHistory({ kind: "unavailable", postId: candidate.id });
          return [original];
        });
      if (kind === "surviving")
        ipc.mockResolvedValueOnce({ profiles: {}, usernames: {} });
      const result =
        kind === "latest"
          ? await reader.loadLatest(new AbortController().signal)
          : await reader.loadUnread(
              kind === "surviving" ? [candidate.id, other.id] : [candidate.id],
            );
      expect(result).toBe(kind === "latest" ? null : kind === "surviving");
      expect(reader.getSnapshot().page?.posts[0].id).toBe(
        kind === "surviving" ? other.id : original.id,
      );
      expect(ipc.mock.calls.map(([command]) => command)).toEqual([
        "read_channel_window",
        "read_saved_quotes",
        ...(kind === "surviving" ? ["read_saved_profiles"] : []),
      ]);
    } finally {
      reader.stop();
      await account.close();
    }
  },
);

test("edge checks skip permalink projection and visible windows prepare the saved quote", async () => {
  ipc.mockResolvedValueOnce(27);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "a".repeat(26),
  );
  const source = {
    type: "",
    id: "p".repeat(26),
    channelId: localQuery.channelId,
    userId: "u".repeat(26),
  };
  const root = {
    id: "r".repeat(26),
    channelId: source.channelId,
    type: "",
    cards: [
      {
        linkPreview: {
          kind: "permalink",
          postId: source.id,
          channelId: source.channelId,
          channelType: "D",
        },
      },
    ],
  };
  const query = {
    channelId: source.channelId,
    teamId: "t".repeat(26),
    rootId: "r".repeat(26),
    collapsedThreads: true,
    position: { kind: "latest" },
    limit: 1,
  } as const;
  const thread = { kind: "ready", root, replies: [] };
  const channel = {
    posts: [root],
    older: { kind: "more", postId: source.id },
    newer: { kind: "end" },
    firstInaccessiblePostTime: 0,
  };
  try {
    ipc
      .mockClear()
      .mockResolvedValueOnce(channel)
      .mockResolvedValueOnce(thread);
    await account.readChannelWindow(localQuery);
    await account.readThreadWindow(query);
    expect(ipc.mock.calls).toEqual([
      ["read_channel_window", { rid: 27, query: localQuery }],
      ["read_thread_window", { rid: 27, query }],
    ]);
    ipc
      .mockResolvedValueOnce(thread)
      .mockResolvedValueOnce([source])
      .mockResolvedValueOnce({ profiles: {}, usernames: {} });
    const { snapshot: result } = await readSavedThread(
      account,
      query,
      undefined,
      undefined,
      undefined,
      new AbortController().signal,
    );
    const ref =
      result.kind === "ready" ? result.root.cards?.[0].linkPreview : undefined;
    if (ref?.kind !== "permalink") throw Error("missing quote");
    expect(quoteForOpening(ref)?.post).toEqual(source);
    for (const stage of ["window", "quote"]) {
      const removed = new Set<string>();
      const target = { id: "x".repeat(26), createAt: 40 };
      ipc.mockClear().mockImplementationOnce(async () => {
        if (stage === "window") removed.add(target.id);
        return {
          ...thread,
          replies: [{ ...root, ...target, rootId: root.id }],
        };
      });
      if (stage === "quote")
        ipc.mockImplementationOnce(async () => {
          removed.add(target.id);
          return [source];
        });
      ipc
        .mockResolvedValueOnce(thread)
        .mockResolvedValueOnce([source])
        .mockResolvedValueOnce({ profiles: {}, usernames: {} });
      const { snapshot: replacement } = await readSavedThread(
        account,
        query,
        undefined,
        target,
        undefined,
        new AbortController().signal,
        "open",
        true,
        removed,
      );
      expect(ipc.mock.calls.map(([command]) => command)).toEqual([
        "read_thread_window",
        ...(stage === "quote" ? ["read_saved_quotes"] : []),
        "read_thread_window",
        "read_saved_quotes",
        "read_saved_profiles",
      ]);
      const selectedLink =
        replacement.kind === "ready"
          ? replacement.root.cards?.[0].linkPreview
          : undefined;
      if (selectedLink?.kind !== "permalink")
        throw Error("missing replacement quote");
      expect(quoteForOpening(selectedLink)?.post).toEqual(source);
    }
    ipc.mockResolvedValueOnce(channel);
    const current = await account.readChannelWindow(localQuery);
    if (!current) throw Error("missing timeline");
    const signal = new AbortController().signal;
    const edge = () =>
      readTimelineEdge(
        account,
        source.channelId,
        true,
        current,
        "older",
        source.id,
        false,
        signal,
      );
    ipc.mockClear().mockResolvedValueOnce(channel);
    await expect(edge()).resolves.toEqual({ status: "offline" });
    expect(ipc.mock.calls.map(([command]) => command)).toEqual([
      "read_channel_window",
    ]);
    const stored = { profiles: {}, usernames: {} };
    ipc
      .mockClear()
      .mockResolvedValueOnce({ ...channel, posts: [root, source] })
      .mockResolvedValueOnce([source])
      .mockResolvedValueOnce(stored);
    const advanced = await edge();
    if (advanced.status !== "ready") throw Error("expected saved progress");
    const link = (await prepareChannelWindow(account, advanced.page, signal))
      .posts[0].cards?.[0].linkPreview;
    if (link?.kind !== "permalink") throw Error("missing edge link");
    expect(quoteForOpening(link)?.post).toEqual(source);
    ipc
      .mockClear()
      .mockResolvedValueOnce(channel)
      .mockResolvedValueOnce(channel)
      .mockResolvedValueOnce([source])
      .mockResolvedValueOnce(stored);
    const span = await readCommittedTimeline(
      account,
      localQuery,
      "latest",
      signal,
      { ...current, gapsBefore: [root.id] },
    );
    const selected =
      span.page &&
      (await prepareChannelWindow(account, span.page, signal)).posts[0]
        ?.cards?.[0].linkPreview;
    if (selected?.kind !== "permalink") throw Error("missing span link");
    expect(quoteForOpening(selected)?.post).toEqual(source);
    expect(ipc.mock.calls.map(([command]) => command)).toEqual([
      "read_channel_window",
      "read_channel_window",
      "read_saved_quotes",
      "read_saved_profiles",
    ]);
    const display = async (signal: AbortSignal) => {
      const { page } = await readCommittedTimeline(
        account,
        localQuery,
        "latest",
        signal,
      );
      return {
        page: page && (await prepareChannelWindow(account, page, signal)),
      };
    };
    ipc
      .mockResolvedValueOnce(channel)
      .mockRejectedValueOnce("history_storage_unavailable");
    await expect(display(new AbortController().signal)).resolves.toMatchObject({
      page: channel,
    });
    const stages = [
      ["read_channel_window", channel],
      ["read_saved_quotes", [source]],
      ["read_saved_profiles", { profiles: {}, usernames: {} }],
    ] as const;
    for (const [cancelAt] of stages) {
      const controller = new AbortController();
      ipc.mockClear();
      const expected = [];
      for (const [command, response] of stages) {
        expected.push(command);
        ipc.mockImplementationOnce(async () => {
          if (cancelAt === command) controller.abort();
          return response;
        });
        if (cancelAt === command) break;
      }
      await expect(display(controller.signal)).rejects.toMatchObject({
        name: "AbortError",
      });
      expect(ipc.mock.calls.map(([command]) => command)).toEqual(expected);
    }
  } finally {
    await account.close();
  }
});

test("a local read uses only this account's native resource and keeps an unknown window distinct", async () => {
  ipc.mockResolvedValueOnce(27);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "a".repeat(26),
  );
  const channels = ["x".repeat(26), localQuery.channelId];
  ipc.mockResolvedValueOnce(localQuery.channelId);
  await expect(account.firstReadableChannel(channels, true)).resolves.toBe(
    localQuery.channelId,
  );
  expect(ipc).toHaveBeenLastCalledWith("first_readable_channel", {
    rid: 27,
    channels,
    collapsedThreads: true,
  });
  ipc.mockResolvedValueOnce(null);
  await expect(account.readChannelWindow(localQuery)).resolves.toBeNull();
  expect(ipc).toHaveBeenLastCalledWith("read_channel_window", {
    rid: 27,
    query: localQuery,
  });
  ipc.mockRejectedValueOnce("history_storage_unavailable");
  await expect(account.readChannelWindow(localQuery)).rejects.toBe(
    "history_storage_unavailable",
  );
  ipc.mockResolvedValueOnce({ status: "unconfirmed" });
  await account.signOut();
  const empty = {
    posts: [],
    newer: { kind: "end" },
    older: { kind: "end" },
    firstInaccessiblePostTime: 0,
  };
  ipc.mockResolvedValueOnce(empty);
  await expect(account.readChannelWindow(localQuery)).resolves.toEqual(empty);
});

test.each([undefined, 42])(
  "reads the draft collection through the signed owner and discards a late reply (workspace %s)",
  async (workspace) => {
    ipc.mockResolvedValueOnce(27);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "a".repeat(26),
    );
    if (workspace !== undefined) ipc.mockResolvedValueOnce(workspace);
    const source =
      workspace === undefined
        ? account
        : await account.openDraftFileWorkspace();
    const teamId = "t".repeat(26);
    const rows = [
      {
        channelId: localQuery.channelId,
        rootId: null,
        message: "draft",
        files: [],
        editedAt: null,
      },
    ];
    ipc.mockResolvedValueOnce(rows);
    await expect(source.readDraftCollection(teamId)).resolves.toEqual(rows);
    expect(ipc).toHaveBeenLastCalledWith("read_draft_collection", {
      rid: 27,
      teamId,
      workspace,
    });

    let finish!: (reply: typeof rows) => void;
    ipc.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const late = source.readDraftCollection(teamId);
    await account.close();
    finish(rows);
    await expect(late).rejects.toBe("cancelled");
    await expect(source.readDraftCollection(teamId)).rejects.toBe(
      "unknown_connection",
    );
  },
);

test("a working draft publishes once after each confirmed local change", async () => {
  ipc.mockResolvedValueOnce(27).mockResolvedValueOnce(42);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "a".repeat(26),
  );
  const workspace = await account.openDraftFileWorkspace();
  const observed = vi.fn();
  const stop = account.subscribeToDraftChanges(observed);
  const teamId = "t".repeat(26);
  const draft = { channelId: localQuery.channelId };
  const adopt = () =>
    workspace.adoptWorkingServerDraft(teamId, draft, "local", "server", []);
  const discard = () =>
    workspace.clearWorkingDraft(teamId, draft, "adopted", []);
  try {
    ipc.mockResolvedValueOnce({ kind: "unsupported" }).mockResolvedValueOnce({
      kind: "conflict",
    });
    await expect(adopt()).resolves.toEqual({ kind: "unsupported" });
    await expect(discard()).resolves.toEqual({ kind: "conflict" });
    expect(observed).not.toHaveBeenCalled();

    let committed!: () => void;
    ipc.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          committed = () =>
            resolve({
              kind: "adopted",
              draft: { message: "Server text", revision: "adopted" },
            });
        }),
    );
    const applied = adopt();
    expect(observed).not.toHaveBeenCalled();
    committed();
    await expect(applied).resolves.toMatchObject({ kind: "adopted" });
    expect(observed).toHaveBeenCalledTimes(1);
    expect(ipc).toHaveBeenLastCalledWith("change_working_draft", {
      rid: 27,
      workspace: 42,
      request: {
        teamId,
        address: { channelId: draft.channelId, rootId: null },
        expectedLocalRevision: "local",
        selected: [],
        change: { kind: "adoptServer", serverVersion: "server" },
      },
    });

    ipc.mockResolvedValueOnce({
      kind: "cleared",
      draft: { message: "", revision: "cleared" },
    });
    await expect(discard()).resolves.toMatchObject({ kind: "cleared" });
    expect(observed).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    await account.close();
  }
});

test("removing a retained file notifies only after the signed workspace returns an updated draft", async () => {
  ipc.mockResolvedValueOnce(27).mockResolvedValueOnce(42);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "a".repeat(26),
  );
  const workspace = await account.openDraftFileWorkspace();
  const observed = vi.fn();
  const stop = account.subscribeToDraftChanges(observed);
  const teamId = "t".repeat(26);
  const draft = { channelId: localQuery.channelId, rootId: "r".repeat(26) };
  const selected = ["dce8465a-00fa-48e5-a34b-ee4e0b02f674"];
  const fileId = "f".repeat(26);
  const remove = () =>
    workspace.removeRetainedWorkingDraftFile(
      teamId,
      draft,
      "local",
      selected,
      fileId,
    );
  try {
    ipc.mockResolvedValueOnce({ kind: "conflict" });
    await expect(remove()).resolves.toEqual({ kind: "conflict" });
    ipc.mockRejectedValueOnce("history_unavailable");
    await expect(remove()).rejects.toBe("history_unavailable");
    expect(observed).not.toHaveBeenCalled();

    const result = {
      kind: "updated",
      draft: { message: "", revision: "new" },
      files: [],
    };
    let confirm!: () => void;
    ipc.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          confirm = () => resolve(result);
        }),
    );
    const pending = remove();
    expect(observed).not.toHaveBeenCalled();
    expect(ipc).toHaveBeenLastCalledWith("change_working_draft", {
      rid: 27,
      workspace: 42,
      request: {
        teamId,
        address: draft,
        expectedLocalRevision: "local",
        selected,
        change: { kind: "removeRetainedFile", fileId },
      },
    });
    confirm();
    await expect(pending).resolves.toEqual(result);
    expect(observed).toHaveBeenCalledOnce();
  } finally {
    stop();
    await account.close();
  }
});

test.each(["adopt", "discard"] as const)(
  "a late working draft %s cannot publish after the account changes",
  async (operation) => {
    const server = "https://chat.example.test";
    ipc.mockResolvedValueOnce(27).mockResolvedValueOnce(42);
    const old = await openAccountRestConnection(server, "a".repeat(26));
    const workspace = await old.openDraftFileWorkspace();
    const previous = vi.fn();
    old.subscribeToDraftChanges(previous);
    let finish!: () => void;
    ipc.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              kind: operation === "adopt" ? "adopted" : "cleared",
              draft: { message: "Committed by the old owner", revision: "old" },
            });
        }),
    );
    const teamId = "t".repeat(26);
    const draft = { channelId: localQuery.channelId };
    const pending = (
      operation === "adopt"
        ? workspace.adoptWorkingServerDraft(teamId, draft, null, "server", [])
        : workspace.clearWorkingDraft(teamId, draft, "local", [])
    ).catch((error: unknown) => error);
    await old.close();
    ipc.mockResolvedValueOnce(28).mockResolvedValueOnce(43);
    const next = await openAccountRestConnection(server, "b".repeat(26));
    const nextWorkspace = await next.openDraftFileWorkspace();
    const active = vi.fn();
    next.subscribeToDraftChanges(active);
    try {
      finish();
      expect(await pending).toBe("cancelled");
      expect(previous).not.toHaveBeenCalled();
      expect(active).not.toHaveBeenCalled();
      ipc.mockResolvedValueOnce({
        kind: "cleared",
        draft: { message: "", revision: "new" },
      });
      await expect(
        nextWorkspace.clearWorkingDraft(teamId, draft, "active", []),
      ).resolves.toMatchObject({
        kind: "cleared",
      });
      expect(active).toHaveBeenCalledOnce();
    } finally {
      await next.close();
    }
  },
);

test.each([undefined, 42])(
  "reads one working copy through the signed owner (workspace %s)",
  async (workspace) => {
    ipc.mockResolvedValueOnce(27);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "a".repeat(26),
    );
    if (workspace !== undefined) ipc.mockResolvedValueOnce(workspace);
    const source =
      workspace === undefined
        ? account
        : await account.openDraftFileWorkspace();
    const teamId = "t".repeat(26);
    const address = { channelId: localQuery.channelId, rootId: "r".repeat(26) };
    const list = { kind: "list", server: { kind: "unloaded" }, drafts: [] };
    const detail = {
      kind: "address",
      server: { kind: "unloaded" },
      draft: null,
      files: [],
    };
    ipc.mockResolvedValueOnce(list).mockResolvedValueOnce(detail);
    await expect(source.readWorkingDrafts(teamId)).resolves.toEqual(list);
    await expect(source.readWorkingDraft(teamId, address)).resolves.toEqual(
      detail,
    );
    expect(ipc.mock.calls.slice(-2)).toEqual([
      ["read_working_drafts", { rid: 27, teamId, workspace }],
      ["read_working_drafts", { rid: 27, teamId, workspace, address }],
    ]);
    await account.close();
    await expect(source.readWorkingDraft(teamId, address)).rejects.toBe(
      "unknown_connection",
    );
  },
);

test.each(["edit", "delete"])(
  "closing the account drops a late %s confirmation",
  async (action) => {
    ipc
      .mockResolvedValue(undefined)
      .mockResolvedValueOnce(41)
      .mockResolvedValueOnce(7);
    const userId = "a".repeat(26);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      userId,
    );
    const target = {
      id: "p".repeat(26),
      channelId: "c".repeat(26),
      userId,
      rootId: null,
    };
    const response =
      action === "edit"
        ? {
            id: target.id,
            userId,
            channelId: target.channelId,
            rootId: "",
            createAt: 1,
            updateAt: 2,
            editAt: 2,
            deleteAt: 0,
            type: "",
            hashtags: "",
            isPinned: false,
            message: "server",
          }
        : { status: "OK" };
    let finish!: () => void;
    let sent!: () => void;
    const started = new Promise<void>((resolve) => {
      sent = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const request = vi
      .spyOn(
        PostsApi.prototype,
        action === "edit" ? "patchPostRaw" : "deletePostRaw",
      )
      .mockImplementationOnce(async () => {
        sent();
        await pending;
        return { raw: Response.json(response), value: async () => response };
      });
    const run = () =>
      action === "edit"
        ? account.editPublishedPostMessage(target, {
            message: "changed",
            fileIds: ["f".repeat(26)],
          })
        : account.deletePublishedPost(target);
    try {
      const operation = run();
      await started;
      expect(request).toHaveBeenCalledOnce();
      await account.close();
      finish();
      await expect(operation).rejects.toBe("cancelled");
      await expect(run()).rejects.toBe("unknown_connection");
      expect(request).toHaveBeenCalledTimes(1);
      expect(ipc.mock.calls.map(([command]) => command)).not.toContain(
        "store_published_post_history_change",
      );
    } finally {
      request.mockRestore();
    }
  },
);

test("closing the signed account discards historical revisions already in flight", async () => {
  ipc.mockResolvedValueOnce(41);
  const userId = "a".repeat(26);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    userId,
  );
  const target = {
    id: "p".repeat(26),
    channelId: "c".repeat(26),
    userId,
    rootId: null,
  };
  let finish!: () => void;
  const fetched = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const request = vi
    .spyOn(PostsApi.prototype, "getEditHistoryForPost")
    .mockImplementationOnce(async () => {
      await fetched;
      return [];
    });
  try {
    const read = account.readPostEditHistory(target);
    expect(request).toHaveBeenCalledOnce();
    await account.close();
    finish();
    await expect(read).rejects.toBe("cancelled");
    await expect(account.readPostEditHistory(target)).rejects.toBe(
      "unknown_connection",
    );
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    request.mockRestore();
  }
});

test("closing the account discards a directory page already in flight", async () => {
  ipc.mockResolvedValueOnce(41);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "a".repeat(26),
  );
  const read = vi.spyOn(ChannelsApi.prototype, "getPublicChannelsForTeam");
  let finish!: (rows: []) => void;
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  try {
    const query = { teamId: "t".repeat(26), kind: "public", page: 0 } as const;
    const pending = account.readChannelDirectoryPage(query);
    await account.close();
    finish([]);
    await expect(pending).rejects.toBe("cancelled");
    await expect(account.readChannelDirectoryPage(query)).rejects.toBe(
      "unknown_connection",
    );
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    read.mockRestore();
  }
});

test.each(["close", "signOut", "signOutOnDevice"] as const)(
  "%s discards native results that were already in transit to the renderer",
  async (operation) => {
    ipc.mockResolvedValueOnce(41);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "a".repeat(26),
    );
    let finish!: (value: unknown) => void;
    ipc.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const read = account.readChannelWindow(localQuery);
    ipc.mockResolvedValueOnce(
      operation === "signOut" ? { status: "signed_out" } : "removed",
    );
    await account[operation]();
    finish({ posts: [] });
    await expect(read).rejects.toBe("cancelled");
    await expect(account.readChannelWindow(localQuery)).rejects.toBe(
      operation === "close" ? "unknown_connection" : "cancelled",
    );
    expect(ipc).toHaveBeenCalledTimes(3);
  },
);

test.each(["close", "abort"])(
  "discards a late own channel membership list after %s",
  async (action) => {
    const userId = "u".repeat(26),
      teamId = "t".repeat(26),
      channelId = "c".repeat(26);
    ipc.mockResolvedValueOnce(41);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      userId,
    );
    const controller = new AbortController();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read = vi
      .spyOn(ChannelsApi.prototype, "getChannelMembersForUserRaw")
      .mockImplementation(async () => {
        await gate;
        return { raw: Response.json([]), value: async () => [] };
      });
    try {
      const result = account.readOwnChannelMembership(
        teamId,
        channelId,
        controller.signal,
      );
      if (action === "close") await account.close();
      else controller.abort();
      release();
      if (action === "close") {
        await expect(result).rejects.toBe("cancelled");
        await expect(
          account.readOwnChannelMembership(teamId, channelId),
        ).rejects.toBe("unknown_connection");
      } else await expect(result).rejects.toMatchObject({ name: "AbortError" });
      expect(read).toHaveBeenCalledOnce();
    } finally {
      read.mockRestore();
    }
  },
);

test("retiring a signed named destination stops the remaining reads", async () => {
  ipc.mockResolvedValueOnce(41);
  const account = await openAccountRestConnection(
    "https://chat.example.test/prefix",
    "u".repeat(26),
  );
  const lookup = vi.spyOn(TeamsApi.prototype, "getTeamByNameRaw");
  const memberships = vi.spyOn(TeamsApi.prototype, "getTeamMembersForUserRaw");
  const row = {
    id: "t".repeat(26),
    name: "engineering",
    displayName: "Engineering",
    type: "O",
    deleteAt: 0,
  };
  let deliver!: () => void;
  lookup.mockReturnValueOnce(
    new Promise((resolve) => {
      deliver = () =>
        resolve({ raw: Response.json({}), value: async () => row });
    }),
  );
  try {
    const result = account.readNamedChannelDestination("Engineering", "Build");
    await account.close();
    deliver();
    await expect(result).rejects.toBe("cancelled");
    expect(lookup).toHaveBeenCalledExactlyOnceWith(
      { name: "engineering" },
      { signal: expect.any(AbortSignal) },
    );
    expect(memberships).not.toHaveBeenCalled();
  } finally {
    lookup.mockRestore();
    memberships.mockRestore();
  }
});

test.each(["close", "abort"])(
  "discards collection responses after %s",
  async (action) => {
    ipc.mockResolvedValueOnce(41);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "u".repeat(26),
    );
    const controller = new AbortController();
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const fetch = vi
      .spyOn(PostsApi.prototype, "getFlaggedPostsForUser")
      .mockImplementation(async () => {
        await gate;
        return { order: [], posts: {}, firstInaccessiblePostTime: 0 };
      });
    try {
      const pending = account.readSavedPosts(
        { kind: "all" },
        0,
        controller.signal,
      );
      if (action === "close") await account.close();
      else controller.abort();
      finish();
      if (action === "close") {
        await expect(pending).rejects.toBe("cancelled");
        await expect(
          account.readPinnedChannelPosts("c".repeat(26)),
        ).rejects.toBe("unknown_connection");
      } else {
        await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      }
      expect(fetch).toHaveBeenCalledOnce();
    } finally {
      fetch.mockRestore();
    }
  },
);

test.each(["abort", "close"])(
  "a pending collection change cannot confirm after %s",
  async (action) => {
    ipc.mockResolvedValueOnce(41);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "u".repeat(26),
    );
    const controller = new AbortController();
    let finish!: () => void;
    const pendingBody = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const write = vi.spyOn(PostsApi.prototype, "pinPostRaw").mockResolvedValue({
      raw: new Response(null, { status: 200 }),
      value: async () => {
        await pendingBody;
        return { status: "OK" };
      },
    });
    try {
      const pending = account.setPostPinned(
        "a".repeat(26),
        true,
        controller.signal,
      );
      if (action === "close") await account.close();
      else controller.abort();
      finish();
      if (action === "close") await expect(pending).rejects.toBe("cancelled");
      else await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      expect(write).toHaveBeenCalledOnce();
    } finally {
      write.mockRestore();
    }
  },
);

test.each(["close", "abort"])(
  "discards category creation after %s while decoding the reply",
  async (reason) => {
    ipc.mockResolvedValueOnce(51);
    const userId = "u".repeat(26),
      teamId = "t".repeat(26);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      userId,
    );
    const controller = new AbortController();
    let release!: () => void;
    const paused = new Promise<void>((done) => {
      release = done;
    });
    const raw = new Response();
    const write = vi
      .spyOn(ChannelsApi.prototype, "createSidebarCategoryForTeamForUserRaw")
      .mockResolvedValue({
        raw,
        async value() {
          await paused;
          return {
            id: "n".repeat(26),
            userId,
            teamId,
            type: "custom",
            displayName: "Winter",
            channelIds: [],
          };
        },
      });
    try {
      const pending = account.createCustomCategory(
        teamId,
        "Winter",
        [],
        controller.signal,
      );
      await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
      if (reason === "close") await account.close();
      else controller.abort();
      expect(write.mock.calls[0]?.[1]).toMatchObject({
        signal: { aborted: true },
      });
      release();
      if (reason === "close") await expect(pending).rejects.toBe("cancelled");
      else await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      write.mockRestore();
    }
  },
);

test.each(["close", "abort"])(
  "does not write a sidebar edit if the full catalog arrives after %s",
  async (reason) => {
    const userId = "u".repeat(26),
      teamId = "t".repeat(26),
      id = "k".repeat(26);
    ipc.mockResolvedValueOnce(53);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      userId,
    );
    const controller = new AbortController();
    let release!: () => void;
    const read = vi
      .spyOn(ChannelsApi.prototype, "getSidebarCategoriesForTeamForUserRaw")
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            release = () =>
              resolve({
                raw: new Response(),
                value: async () => ({
                  order: [id],
                  categories: [
                    {
                      id,
                      userId,
                      teamId,
                      type: "custom",
                      collapsed: false,
                      muted: false,
                      displayName: "Row",
                      sorting: "",
                      sortOrder: 0,
                      channelIds: [],
                    },
                  ],
                }),
              });
          }),
      );
    const write = vi.spyOn(
      ChannelsApi.prototype,
      "updateSidebarCategoryForTeamForUserRaw",
    );
    try {
      const pending = account.updateSidebarCategory(
        teamId,
        id,
        { field: "collapsed", value: true },
        controller.signal,
      );
      await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
      if (reason === "close") await account.close();
      else controller.abort();
      expect(read.mock.calls[0]?.[1]).toMatchObject({
        signal: { aborted: true },
      });
      release();
      if (reason === "close") await expect(pending).rejects.toBe("cancelled");
      else await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      expect(write).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
      write.mockRestore();
    }
  },
);

test("does not deliver an already received profile batch to a replaced connection", async () => {
  ipc.mockResolvedValueOnce(41);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  let complete!: () => void;
  const fetch = vi.spyOn(profiles, "loadVisibleProfiles").mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = () => resolve([]);
      }),
  );
  try {
    const query = { ids: ["p".repeat(26)], usernames: [] };
    const pending = account.readVisibleProfiles(query);
    ipc.mockResolvedValueOnce(undefined);
    await account.close();
    complete();
    await expect(pending).rejects.toBe("cancelled");
    await expect(account.readVisibleProfiles(query)).rejects.toBe(
      "unknown_connection",
    );
    expect(fetch).toHaveBeenCalledOnce();
  } finally {
    fetch.mockRestore();
  }
});

test("reads only the saved profile query, preserving native storage errors", async () => {
  ipc.mockResolvedValueOnce(9);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  const query = { ids: ["a".repeat(26)], usernames: ["ann"] };
  const saved = { profiles: {}, usernames: {} };
  ipc.mockResolvedValueOnce(saved);
  expect(await account.readSavedProfiles(query)).toEqual(saved);
  expect(ipc).toHaveBeenLastCalledWith("read_saved_profiles", {
    rid: 9,
    query,
  });
  ipc.mockRejectedValueOnce("history_storage_unavailable");
  await expect(account.readSavedProfiles(query)).rejects.toBe(
    "history_storage_unavailable",
  );
});

test.each(["failure", "abort", "close"] as const)(
  "does not publish a late or incomplete profile read after %s",
  async (outcome) => {
    ipc.mockResolvedValueOnce(9);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "u".repeat(26),
    );
    const controller = new AbortController();
    const reason = new Error("read stopped");
    ipc.mockResolvedValueOnce(10);
    let done!: () => void;
    const id = "a".repeat(26);
    const load = vi
      .spyOn(UsersApi.prototype, "getUsersByIdsRaw")
      .mockImplementation(async () => ({
        raw: new Response(),
        value: () =>
          new Promise((resolve, reject) => {
            done = () =>
              outcome === "failure"
                ? reject(reason)
                : resolve([{ id, username: "ann" }]);
          }),
      }));
    try {
      const refresh = account.refreshSavedProfiles(
        { ids: [id], usernames: [] },
        controller.signal,
      );
      await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
      if (outcome === "abort") controller.abort(reason);
      if (outcome === "close") {
        ipc.mockResolvedValueOnce(undefined);
        await account.close();
      }
      done();
      await expect(refresh).rejects.toBe(
        outcome === "close" ? "cancelled" : reason,
      );
      expect(
        ipc.mock.calls.some(([name]) => name === "store_channel_profiles"),
      ).toBe(false);
      expect(ipc).toHaveBeenLastCalledWith("cancel_channel_profile_load", {
        rid: 9,
        load: 10,
      });
    } finally {
      load.mockRestore();
    }
  },
);

test.each([
  { revision: 11, deniedThrough: "0", expected: null },
  { revision: 9, deniedThrough: "0", expected: "On duty" },
  { revision: 11, deniedThrough: "12", expected: "On duty" },
])(
  "orders signed status revision $revision across overlapping reads (denial $deniedThrough)",
  async ({ revision, deniedThrough, expected }) => {
    const id = "a".repeat(26);
    const query = { ids: [id], usernames: [] };
    const onDuty = JSON.stringify({ emoji: "eye", text: "On duty" });
    const firstBody = { id, username: "earlier", updateAt: revision };
    const secondBody = { id, username: "confirmed", updateAt: 10 };
    const stored = { ...channelProfile(secondBody), nameObservation: "13" };
    const committed = {
      profiles: [stored],
      visibility: { [id]: { grantedThrough: "13", deniedThrough } },
    };
    let finishFirst!: (users: User[]) => void;
    const held = new Promise<User[]>((resolve) => {
      finishFirst = resolve;
    });
    const getUsers = vi
      .spyOn(UsersApi.prototype, "getUsersByIdsRaw")
      .mockResolvedValueOnce({ raw: new Response(), value: () => held })
      .mockResolvedValueOnce({
        raw: new Response(),
        value: async () => [{ ...secondBody, props: { customStatus: onDuty } }],
      });
    ipc.mockResolvedValueOnce(9).mockResolvedValueOnce(11);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "u".repeat(26),
    );
    const authors = accountProfilesFor(account.lifetime);
    try {
      const earlier = account.refreshSavedProfiles(query);
      await vi.waitFor(() => expect(getUsers).toHaveBeenCalledOnce());
      ipc.mockResolvedValueOnce(13).mockResolvedValueOnce({
        observation: "13",
        ...committed,
      });
      await account.refreshSavedProfiles(query);
      expect(authors.statusFor({ id })?.text).toBe("On duty");

      ipc.mockResolvedValueOnce({ observation: "11", ...committed });
      finishFirst([{ ...firstBody, props: { customStatus: "" } }]);
      await earlier;
      expect(authors.confirmed(id)?.username).toBe("confirmed");
      expect(authors.statusFor({ id })?.text ?? null).toBe(expected);
    } finally {
      getUsers.mockRestore();
    }
  },
);

test.each([true, false])(
  "a signed status clear survives an exact profile grant with a prior denial in memory (%s)",
  async (knownDenial) => {
    const id = "a".repeat(26);
    const earlier = { id, username: "vera", updateAt: 10 };
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const getUser = vi
      .spyOn(UsersApi.prototype, "getUserRaw")
      .mockResolvedValue({
        raw: new Response(),
        value: async () => {
          await held;
          return {
            ...earlier,
            props: {
              customStatus: JSON.stringify({ emoji: "eye", text: "On duty" }),
            },
          };
        },
      });
    ipc.mockResolvedValueOnce(9);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "u".repeat(26),
    );
    const authors = accountProfilesFor(account.lifetime);
    if (knownDenial) {
      const refused = authors.begin([id]);
      refused.observeVisibility({
        [id]: { grantedThrough: "0", deniedThrough: "12" },
      });
      refused.publish([id], () => undefined, "exact");
      refused.stop();
    }
    try {
      ipc.mockResolvedValueOnce(13);
      const request = account.readConversationRecipient({
        kind: "user-id",
        id,
      });
      await vi.waitFor(() => expect(getUser).toHaveBeenCalledOnce());
      authors.observeStatus(id, 11, null);
      expect(authors.statusFor({ id })).toBeNull();
      ipc.mockResolvedValueOnce({
        observation: "13",
        profiles: [{ ...channelProfile(earlier), nameObservation: "13" }],
        visibility: { [id]: { grantedThrough: "13", deniedThrough: "12" } },
      });
      release();
      await expect(request).resolves.toMatchObject({ id });
      expect(authors.refused(id)).toBe(false);
      expect(authors.statusFor({ id })).toBeNull();
    } finally {
      release();
      getUser.mockRestore();
    }
  },
);

test("a late peer timezone from a retired account cannot reach another account's profile store", async () => {
  const firstUser = "a".repeat(26);
  const secondUser = "b".repeat(26);
  const peer = "p".repeat(26);
  const base = "https://chat.example.test";
  const calendarProfile = (manualTimezone: string) => ({
    id: peer,
    username: "peer",
    updateAt: 1,
    timezone: { useAutomaticTimezone: "false", manualTimezone },
  });
  let publish!: (users: User[]) => void;
  const held = new Promise<User[]>((resolve) => {
    publish = resolve;
  });
  const read = vi
    .spyOn(UsersApi.prototype, "getUsersByIdsRaw")
    .mockResolvedValueOnce({ raw: new Response(), value: () => held })
    .mockResolvedValueOnce({
      raw: new Response(),
      value: async () => [calendarProfile("UTC")],
    });
  ipc.mockResolvedValueOnce(41).mockResolvedValueOnce(51);
  const first = await openAccountRestConnection(base, firstUser);
  const query = { ids: [peer], usernames: [] };
  const old = first.refreshSavedProfiles(query);
  try {
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    ipc.mockResolvedValueOnce(undefined);
    await first.close();
    expect(read.mock.calls[0][1]).toMatchObject({ signal: { aborted: true } });
    const saved = {
      ...channelProfile(calendarProfile("UTC")),
      nameObservation: "52",
    };
    ipc
      .mockResolvedValueOnce(42)
      .mockResolvedValueOnce(52)
      .mockResolvedValueOnce({
        observation: "52",
        ownershipRevision: "52",
        nameClaims: { [saved.username]: saved.id },
        profiles: [saved],
        visibility: {
          [saved.id]: { grantedThrough: "52", deniedThrough: "0" },
        },
      });
    const next = await openAccountRestConnection(base, secondUser);
    await expect(next.refreshSavedProfiles(query)).resolves.toEqual([saved]);
    expect(saved.timeZone).toBe("UTC");
    publish([calendarProfile("Asia/Tokyo")]);
    await expect(old).rejects.toBe("cancelled");
    expect(
      ipc.mock.calls.filter(
        ([command]) => command === "store_channel_profiles",
      ),
    ).toEqual([
      [
        "store_channel_profiles",
        {
          rid: 42,
          load: 52,
          profiles: [channelProfile(calendarProfile("UTC"))],
        },
      ],
    ]);
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    read.mockRestore();
  }
});

test.each([true, false])(
  "a rename receipt publishes the cold surviving mention when ambiguity arrives first: %s",
  async (ambiguityFirst) => {
    ipc.mockResolvedValueOnce(9);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "u".repeat(26),
    );
    const authors = accountProfilesFor(account.lifetime);
    const names = new Set(["ops"]);
    authors.pinMentionNames({}, names);
    const select = authors.selectMentionOwners(names);
    let finishSaved!: () => void;
    ipc.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSaved = () =>
            resolve({
              profiles: {},
              usernames: {},
              ambiguousUsernames: ["ops"],
              ownershipRevision: "2",
            });
        }),
    );
    const saved = account.readSavedProfiles({ ids: [], usernames: ["ops"] });
    if (ambiguityFirst) {
      finishSaved();
      await saved;
      expect(select().get("ops")?.blocksGroup).toBe(true);
    }
    const winner = {
      ...channelProfile({ id: "a".repeat(26), username: "ops", updateAt: 2 }),
      nameObservation: "2",
    };
    const renamed = {
      ...channelProfile({
        id: "b".repeat(26),
        username: "renamed",
        updateAt: 3,
      }),
      nameObservation: "3",
    };
    const getUsers = vi
      .spyOn(UsersApi.prototype, "getUsersByIdsRaw")
      .mockResolvedValue({
        raw: new Response(),
        value: async () => [
          { id: renamed.id, username: renamed.username, updateAt: 3 },
        ],
      });
    try {
      ipc.mockResolvedValueOnce(10).mockResolvedValueOnce({
        observation: "3",
        ownershipRevision: "3",
        nameClaims: { ops: winner.id, renamed: renamed.id },
        survivingProfiles: { [winner.id]: winner },
        profiles: [renamed],
        visibility: {
          [renamed.id]: { grantedThrough: "3", deniedThrough: "0" },
        },
      });
      const fetched = await account.refreshSavedProfiles({
        ids: [renamed.id],
        usernames: [],
      });
      expect(fetched.map(({ id }) => id)).toEqual([renamed.id]);
      expect(select().get("ops")?.profile).toEqual(winner);
      expect(select().get("ops")?.verified).toBe(false);
      if (!ambiguityFirst) {
        finishSaved();
        await saved;
      }
      expect(select().get("ops")?.profile).toEqual(winner);
    } finally {
      getUsers.mockRestore();
    }
  },
);

test("reports a native write failure and cancellation after a committed profile write", async () => {
  ipc.mockResolvedValueOnce(9);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  const person = { id: "a".repeat(26), username: "ann" };
  const record = channelProfile(person);
  const confirmed = { ...record, nameObservation: "12" };
  const query = { ids: [record.id], usernames: [] };
  const load = vi
    .spyOn(UsersApi.prototype, "getUsersByIdsRaw")
    .mockResolvedValue({ raw: new Response(), value: async () => [person] });
  try {
    ipc.mockResolvedValueOnce(10).mockResolvedValueOnce({
      observation: "12",
      ownershipRevision: "12",
      nameClaims: { [confirmed.username]: confirmed.id },
      profiles: [confirmed],
      visibility: {
        [record.id]: { grantedThrough: "12", deniedThrough: "0" },
      },
    });
    await expect(account.refreshSavedProfiles(query)).resolves.toEqual([
      confirmed,
    ]);
    ipc
      .mockResolvedValueOnce(11)
      .mockRejectedValueOnce("history_storage_unavailable");
    await expect(account.refreshSavedProfiles(query)).rejects.toBe(
      "history_storage_unavailable",
    );
    const controller = new AbortController();
    const reason = new Error("navigation ended");
    ipc.mockResolvedValueOnce(12).mockImplementationOnce(async () => {
      controller.abort(reason);
      return {
        observation: "12",
        ownershipRevision: "12",
        nameClaims: { [confirmed.username]: confirmed.id },
        profiles: [confirmed],
        visibility: {
          [record.id]: { grantedThrough: "12", deniedThrough: "0" },
        },
      };
    });
    await expect(
      account.refreshSavedProfiles(query, controller.signal),
    ).rejects.toBe(reason);
    expect(ipc).toHaveBeenLastCalledWith("store_channel_profiles", {
      rid: 9,
      load: 12,
      profiles: [record],
    });
  } finally {
    load.mockRestore();
  }
});

test("lists and forgets accounts for the exact canonical installation", async () => {
  const server = "https://CHAT.example.test/Team///";
  const serverUrl = "https://chat.example.test/Team";
  const userId = "Abc01234567890123456789012";
  ipc
    .mockResolvedValueOnce([userId])
    .mockRejectedValueOnce("credential_storage_unavailable");
  await expect(listAccountIds(server)).resolves.toEqual([userId]);
  await expect(forgetLocalAccount(server, userId)).rejects.toBe(
    "credential_storage_unavailable",
  );
  expect(ipc.mock.calls).toEqual([
    ["list_account_ids", { serverUrl }],
    ["forget_local_account", { serverUrl, userId }],
  ]);
});

test("observes the current user without opening a connection", async () => {
  const input = "https://CHAT.example.test/Team///";
  const serverUrl = "https://chat.example.test/Team";
  const id = "Abc01234567890123456789012";
  expectTypeOf(getCurrentAccountId).returns.toEqualTypeOf<
    Promise<string | null>
  >();
  ipc
    .mockResolvedValueOnce(id)
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce("installation_account_conflict");
  await expect(getCurrentAccountId(input)).resolves.toBe(id);
  await expect(getCurrentAccountId(input)).resolves.toBeNull();
  await expect(getCurrentAccountId(input)).rejects.toBe(
    "installation_account_conflict",
  );
  await expect(getCurrentAccountId("relative")).rejects.toThrow(TypeError);
  expect(ipc.mock.calls).toEqual(
    Array(3).fill(["get_current_account_id", { serverUrl }]),
  );
});

test("passes the canonical installation and closes the exact native handle", async () => {
  ipc.mockResolvedValueOnce(41).mockResolvedValueOnce(undefined);
  const connection = await openNativeRestConnection(
    " HTTPS://CHAT.example.test:8443/Teams/Blue%20Sky/// ",
  );
  const basePath = "https://chat.example.test:8443/Teams/Blue%20Sky";
  expect(connection.basePath).toBe(basePath);
  expect(connection.rid).toBe(41);
  expect(ipc).toHaveBeenNthCalledWith(1, "open_rest_connection", { basePath });
  expect("signOut" in connection).toBe(false);
  expect("firstReadableChannel" in connection).toBe(false);
  expect("readChannelWindow" in connection).toBe(false);
  expect("stagePost" in connection).toBe(false);
  for (const write of [
    "createChannelBookmark",
    "changeTeamChannelArchive",
    "changeTeamMember",
    "createTeamChannel",
    "patchTeamChannel",
    "updateChannelBookmark",
    "deleteChannelBookmark",
    "moveChannelBookmark",
  ])
    expect(write in connection).toBe(false);
  expect("readPostEditHistory" in connection).toBe(false);
  expect("readConversationRecipient" in connection).toBe(false);
  expect("refreshVisiblePerson" in connection).toBe(false);
  expect("editPublishedPostMessage" in connection).toBe(false);
  expect("deletePublishedPost" in connection).toBe(false);
  expect("setThreadFollowing" in connection).toBe(false);
  expect("readPostReactions" in connection).toBe(false);
  expect("markFollowedThreadRead" in connection).toBe(false);
  expect("markTeamThreadsRead" in connection).toBe(false);
  expect("markThreadUnreadFromPost" in connection).toBe(false);
  expect("readFollowedThreadState" in connection).toBe(false);
  expect("readFollowedThreads" in connection).toBe(false);
  expect("publishFollowedThreads" in connection).toBe(false);
  expect("readFollowedThreadTotals" in connection).toBe(false);
  expect("changeOwnMembership" in connection).toBe(false);
  expect("readManagedChannelCategories" in connection).toBe(false);
  expect("openRecipientConversation" in connection).toBe(false);
  expect("readConversationRecipients" in connection).toBe(false);
  expect("addOwnReaction" in connection).toBe(false);
  expect("removeOwnReaction" in connection).toBe(false);
  expect("openDraftFileWorkspace" in connection).toBe(false);
  expect("readDraftCollection" in connection).toBe(false);
  expect("readPendingPosts" in connection).toBe(false);
  expect("confirmPostDelivery" in connection).toBe(false);
  expect("retireDeliveredPosts" in connection).toBe(false);
  expect("readAccountDirectory" in connection).toBe(false);
  expect("readSavedComposerPreferences" in connection).toBe(false);
  expect("readRecentEmoji" in connection).toBe(false);
  expect("rememberRecentEmoji" in connection).toBe(false);
  expect("updateEmojiTonePreference" in connection).toBe(false);
  expect("readRecentTeamSearches" in connection).toBe(false);
  expect("rememberTeamSearch" in connection).toBe(false);
  expect("forgetTeamSearch" in connection).toBe(false);
  expect("readTeamDirectory" in connection).toBe(false);
  expect("refreshChannelHistory" in connection).toBe(false);
  await connection.close();
  expect(ipc).toHaveBeenNthCalledWith(2, "close_rest_connection", { rid: 41 });
  expect(ipc).toHaveBeenCalledTimes(2);
});

test("rejects an invalid address before invoking Tauri", async () => {
  await expect(openNativeRestConnection("relative")).rejects.toThrow(TypeError);
  expect(ipc).not.toHaveBeenCalled();
});

test("opens and reads a native draft document and releases both handles", async () => {
  ipc.mockResolvedValue(undefined).mockResolvedValueOnce(9);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "a".repeat(26),
  );
  const view = new AbortController();
  const file = "local-id";
  ipc.mockClear();
  ipc.mockResolvedValueOnce({ id: file, workspace: 42 });
  const preview = await account.openDraftPreview?.(3, file, view.signal);
  expect(preview).toEqual({ id: file, workspace: 42 });
  ipc.mockResolvedValueOnce(7).mockResolvedValueOnce("# Draft");
  await expect(
    account.readMessageDocument?.(
      null,
      file,
      false,
      view.signal,
      preview?.workspace,
    ),
  ).resolves.toBe("# Draft");
  view.abort();
  expect(ipc.mock.calls).toEqual([
    ["open_draft_preview", { rid: 9, workspace: 3, file }],
    ["prepare_message_media", { rid: 9 }],
    [
      "read_message_document",
      {
        rid: 9,
        operation: 7,
        workspace: 42,
        online: false,
        fileId: file,
        postId: null,
      },
    ],
    ["close_message_media", { rid: 9, operation: 7 }],
    ["close_message_media", { rid: 9, operation: 42 }],
  ]);
  await account.close();
});

test("Linux refreshes the signed post before reopening a rejoined team's document offline", async () => {
  vi.stubEnv("UMMKA_PLATFORM", "linux");
  const postId = "p".repeat(26);
  const channelId = "c".repeat(26);
  const fileId = "f".repeat(26);
  const sibling = "s".repeat(26);
  const userId = "u".repeat(26);
  const files = [fileId, sibling].map((id) => ({ id, name: `file-${id}.md` }));
  const get = vi.spyOn(PostsApi.prototype, "getPost").mockResolvedValue({
    id: postId,
    channelId,
    userId,
    rootId: "",
    createAt: 1,
    updateAt: 3,
    editAt: 3,
    deleteAt: 0,
    type: "",
    message: "Edited after rejoin",
    hashtags: "",
    isPinned: false,
    fileIds: [fileId, sibling],
  });
  const details = vi
    .spyOn(PostsApi.prototype, "getFileInfosForPostRaw")
    .mockResolvedValue({
      raw: Response.json([]),
      value: async () => files,
    });
  const signal = new AbortController().signal;
  ipc.mockResolvedValueOnce(9);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    userId,
  );
  get.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  let current = false;
  let archived = false;
  let nextOperation = 7;
  ipc.mockImplementation(async (command, args) => {
    switch (command) {
      case "prepare_file_export":
      case "prepare_message_media":
        return nextOperation++;
      case "read_message_document":
        if (!current) throw { refreshPost: channelId };
        return "# Cached";
      case "save_attachment":
        if (!current) throw { kind: "refresh_post", channel: channelId };
        return "saved";
      case "begin_channel_history_load":
        return 12;
      case "store_channel_history_changes":
        if (!archived) {
          expect(args).toMatchObject({ changes: [], archived: [postId] });
          archived = true;
          return {
            kind: "applied",
            confirmed: [],
            changes: [],
            archived: [postId],
          };
        }
        expect(args).toMatchObject({
          rid: 9,
          load: 12,
          archived: [],
          changes: [
            {
              kind: "save",
              id: postId,
              channelId,
              updateAt: 3,
              message: "Edited after rejoin",
              attachments: { fileIds: [fileId, sibling], files },
            },
          ],
        });
        current = true;
        return { kind: "applied", confirmed: [postId], changes: [] };
      case "cancel_file_export":
      case "close_message_media":
      case "close_rest_connection":
        return;
      default:
        throw new Error(command);
    }
  });
  try {
    await expect(
      account.readMessageDocument?.(postId, fileId, true, signal),
    ).rejects.toBe("unavailable");
    expect(archived).toBe(true);
    await expect(
      account.readMessageDocument?.(postId, fileId, true, signal),
    ).resolves.toBe("# Cached");
    await expect(
      account.readMessageDocument?.(postId, sibling, false, signal),
    ).resolves.toBe("# Cached");
    const callsFor = (command: string) =>
      ipc.mock.calls
        .filter(([name]) => name === command)
        .map(([, args]) => args);
    expect(callsFor("read_message_document")).toMatchObject([
      { operation: 7 },
      { operation: 8 },
      { operation: 8 },
      { operation: 9 },
    ]);
    expect(callsFor("close_message_media")).toEqual([
      { rid: 9, operation: 7 },
      { rid: 9, operation: 8 },
      { rid: 9, operation: 9 },
    ]);
    expect(get).toHaveBeenCalledTimes(2);
    expect(details).toHaveBeenCalledOnce();
    current = false;
    await expect(
      account.saveCachedAttachment?.(postId, fileId, "file.md", signal, true),
    ).resolves.toBe("saved");
    expect(callsFor("prepare_file_export")).toEqual([
      { rid: 9, postId, fileId },
    ]);
    expect(callsFor("save_attachment")).toMatchObject([
      { source: "cache", operation: 10, online: true },
      { source: "cache", operation: 10, online: true },
    ]);
  } finally {
    vi.unstubAllEnvs();
    get.mockRestore();
    details.mockRestore();
    await account.close();
  }
});

test("video opening shares a deadline with the signed post refresh and retains successful streams", async () => {
  vi.useFakeTimers();
  ipc.mockResolvedValueOnce(9);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  const caller = new AbortController();
  const postId = "p".repeat(26);
  const fileId = "f".repeat(26);
  const channel = "c".repeat(26);
  let refresh = true;
  let operation = 0;
  ipc.mockImplementation(async (command) => {
    if (command === "prepare_message_media") return ++operation;
    if (command === "open_message_video") {
      if (refresh) throw { refreshPost: channel };
      return { url: "http://127.0.0.1:12345/video-path", local: true };
    }
    if (command === "begin_channel_history_load") return 12;
  });
  const get = vi
    .spyOn(PostsApi.prototype, "getPost")
    .mockImplementation(async (_params, init) => {
      const signal = (init as RequestInit).signal;
      if (!signal) throw Error("missing video refresh signal");
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      });
    });
  const open = () =>
    account.openMessageVideo?.(
      postId,
      fileId,
      "video/mp4",
      true,
      caller.signal,
    );
  try {
    const stalled = expect(open()).rejects.toBeDefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(get).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(30_000);
    await stalled;
    expect(ipc).toHaveBeenCalledWith("close_message_media", {
      rid: 9,
      operation: 1,
    });
    refresh = false;
    await expect(open()).resolves.toMatchObject({
      url: "http://127.0.0.1:12345/video-path",
      local: true,
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ipc).not.toHaveBeenCalledWith("close_message_media", {
      rid: 9,
      operation: 2,
    });
    caller.abort();
    expect(ipc).toHaveBeenCalledWith("close_message_media", {
      rid: 9,
      operation: 2,
    });
  } finally {
    get.mockRestore();
    await account.close();
    vi.useRealTimers();
  }
});

test("a metadata refusal releases the signed exchange before the viewer closes", async () => {
  const postId = "p".repeat(26);
  const channelId = "c".repeat(26);
  const fileId = "f".repeat(26);
  const userId = "u".repeat(26);
  const get = vi.spyOn(PostsApi.prototype, "getPost").mockResolvedValue({
    id: postId,
    channelId,
    userId,
    rootId: "",
    createAt: 1,
    updateAt: 1,
    editAt: 0,
    deleteAt: 0,
    type: "",
    message: "Published",
    hashtags: "",
    isPinned: false,
    fileIds: [fileId],
  });
  const signal = new AbortController().signal;
  ipc.mockImplementation(async (command, args) => {
    switch (command) {
      case "open_rest_connection":
        return 9;
      case "prepare_message_media":
        return 7;
      case "read_message_document":
        throw { refreshPost: channelId };
      case "begin_channel_history_load":
        return 12;
      case "prepare_rest_request":
        return 27;
      case "send_rest_request":
        expect(args).toMatchObject({
          method: "GET",
          url: `https://chat.example.test/api/v4/posts/${postId}/files/info`,
        });
        return { status: 403, headers: [], hasBody: true };
      case "cancel_rest_request":
      case "cancel_channel_history_load":
      case "close_message_media":
      case "close_rest_connection":
        return;
      default:
        throw Error(command);
    }
  });
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    userId,
  );
  try {
    await expect(
      account.readMessageDocument?.(postId, fileId, true, signal),
    ).rejects.toMatchObject({ response: { status: 403 } });
    expect(signal.aborted).toBe(false);
    expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
      connection: 9,
      exchange: 27,
    });
    expect(ipc).toHaveBeenCalledWith("close_message_media", {
      rid: 9,
      operation: 7,
    });
    expect(ipc).not.toHaveBeenCalledWith(
      "store_channel_history_changes",
      expect.anything(),
    );
  } finally {
    get.mockRestore();
    await account.close();
  }
});

test("discarding a native document read ignores a reply that already left the host", async () => {
  ipc.mockResolvedValue(undefined).mockResolvedValueOnce(9);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "a".repeat(26),
  );
  let finish!: (value: string) => void;
  let notify!: () => void;
  const started = new Promise<void>((resolve) => {
    notify = resolve;
  });
  ipc.mockResolvedValueOnce(7).mockImplementationOnce(() => {
    notify();
    return new Promise<string>((resolve) => {
      finish = resolve;
    });
  });
  const view = new AbortController();
  const read = account.readMessageDocument?.(
    null,
    "f".repeat(26),
    true,
    view.signal,
  );
  await started;
  view.abort();
  finish("# Late document");
  await expect(read).rejects.toMatchObject({ name: "AbortError" });
  expect(ipc).toHaveBeenCalledWith("close_message_media", {
    rid: 9,
    operation: 7,
  });
  await account.close();
});

test("opens a native account by installation and user ID", async () => {
  const userId = "Abc01234567890123456789012";
  ipc.mockResolvedValueOnce(9);
  const connection = await openAccountRestConnection(
    "https://CHAT.example.test/Team///",
    userId,
  );
  expect(ipc).toHaveBeenCalledWith("open_rest_connection", {
    basePath: "https://chat.example.test/Team",
    userId,
  });
  const supportsMediaActions = ["darwin", "android"].includes(
    process.env.TAURI_ENV_PLATFORM ?? "",
  );
  expect(connection.canReadImagePreviews).toBe(
    supportsMediaActions || process.env.TAURI_ENV_PLATFORM === "linux",
  );
  expect(connection.draftImageFormats).toEqual(
    process.env.TAURI_ENV_PLATFORM === "linux"
      ? standardPictureFormats
      : supportsMediaActions
        ? pictureFormats
        : [],
  );
  expect(connection.canInferPublishedImagePreview).toBe(supportsMediaActions);
  expect(connection.canReadPdf).toBe(
    supportsMediaActions || process.env.TAURI_ENV_PLATFORM === "linux",
  );
  expect(Object.keys(connection).sort()).toEqual([
    "acquireOriginal",
    "addOwnPostAcknowledgement",
    "addOwnReaction",
    "addTeamMembers",
    "applyChannelPostEvents",
    "basePath",
    "canInferPublishedImagePreview",
    "canReadImagePreviews",
    "canReadPdf",
    "changeChannelMember",
    "changeOwnMembership",
    "changeTeamChannelArchive",
    "changeTeamMember",
    "checkChannelMember",
    "chooseTeamIcon",
    "clearWorkingServerDraft",
    "close",
    "closeKnownConversation",
    "completeThreadHistory",
    "composerTyping",
    "confirmPostDelivery",
    "createChannelBookmark",
    "createCustomCategory",
    "createScheduledPost",
    "createTeamChannel",
    "deleteChannelBookmark",
    "deletePublishedPost",
    "deleteScheduledPost",
    "deleteSyncedDraft",
    "discardChannelHistory",
    "dismissPendingPost",
    "draftImageFormats",
    "editPublishedPostMessage",
    "executeCardAction",
    "executeServerCommand",
    "fetchApi",
    "firstReadableChannel",
    "forgetTeamSearch",
    "getOutgoingPostState",
    "getSavedPostPresentation",
    "getSavedPostState",
    "getSavedPostUpperBound",
    "hasCachedOriginal",
    "imageSources",
    "incomingTyping",
    "initializeReactionActivity",
    "inviteTeamEmails",
    "inviteTeamGuests",
    "isPostSending",
    "isSavedPostPending",
    "lifetime",
    "markChannelsRead",
    "markFollowedThreadRead",
    "markPostUnread",
    "markReactionActivitySeen",
    "markTeamThreadsRead",
    "markThreadUnreadFromPost",
    "moveChannelBookmark",
    "moveSidebarCategory",
    "moveSidebarChannels",
    "needsChannelJoinCheck",
    "notifyChannelHistoryChanged",
    "observeChannelEvents",
    "observeOriginal",
    "openCachedPdf",
    "openCardImageView",
    "openDraftFileWorkspace",
    "openDraftPreview",
    "openMessageVideo",
    ...(process.env.TAURI_ENV_PLATFORM === "android"
      ? ["openOriginalInViewer"]
      : []),
    "openRecentMentions",
    "openRecipientConversation",
    "patchOwnProfileFields",
    "patchTeamAccess",
    "patchTeamChannel",
    "patchTeamProfile",
    "prepareDesktopPost",
    "prepareOpeningPosts",
    "prepareProfileImage",
    "presence",
    "publishFollowedThreads",
    "readAccountDirectory",
    "readAssociatedMentionGroups",
    "readAttachmentImage",
    "readCachedAccountDisplayLanguage",
    "readCardDirectory",
    "readChannelBookmarks",
    "readChannelDirectoryPage",
    "readChannelFile",
    "readChannelIdentity",
    "readChannelMemberCandidates",
    "readChannelMemberCount",
    "readChannelMemberDirectory",
    "readChannelMemberState",
    "readChannelNotifications",
    "readChannelTimezoneCount",
    "readChannelWindow",
    "readCommandCatalog",
    "readCommandSuggestions",
    "readConversationRecipient",
    "readConversationRecipients",
    "readCustomEmoji",
    "readCustomEmojiImage",
    "readCustomEmojiPage",
    "readDesktopThreadMode",
    "readDesktopUnread",
    "readDraft",
    "readDraftCollection",
    "readFileAnchor",
    "readFileSearchPage",
    "readFollowedThreadState",
    "readFollowedThreadTotals",
    "readFollowedThreads",
    "readGroupLinkDestination",
    "readGuestInviteChannelPolicies",
    "readGuestInvitePublicChannelEligibility",
    "readJoinedTeams",
    "readKnownConversationVisibility",
    "readLatestChannelPostId",
    "readLinkTeamDestination",
    "readManagedChannelCategories",
    "readMentionGroupCounts",
    "readMentionPeople",
    "readMessageDocument",
    "readNamedChannelDestination",
    "readOwnAccountSecurity",
    "readOwnChannelJoinRequest",
    "readOwnChannelMembership",
    "readOwnCustomStatus",
    "readOwnEmailInterval",
    "readOwnMentionGroups",
    "readOwnNotificationSettings",
    "readOwnProfileEditability",
    "readPendingPosts",
    "readPermalinkPost",
    "readPinnedChannelPosts",
    "readPostAnchor",
    "readPostDestination",
    "readPostEditHistory",
    "readPostFiles",
    "readPostReactions",
    "readPostSearchPage",
    "readPrivateConversationRoster",
    "readProfileImage",
    "readPublishedCustomEmojiId",
    "readReactionActivity",
    "readReceivedReactions",
    "readRecentCustomStatuses",
    "readRecentEmoji",
    "readRecentTeamSearches",
    "readSavedComposerPreferences",
    "readSavedPost",
    "readSavedPostPreferences",
    "readSavedPosts",
    "readSavedPostsAtOffset",
    "readSavedProfiles",
    "readSavedTeamRoles",
    "readScheduleAttempt",
    "readScheduledPosts",
    "readSearchAuthors",
    "readSearchChannels",
    "readSearchTimezone",
    "readStoredCommandCatalog",
    "readStoredScheduledPosts",
    "readStoredSyncedDrafts",
    "readSupportedTimezones",
    "readSyncedDrafts",
    "readTeamAccess",
    "readTeamDirectory",
    "readTeamIconVersion",
    "readTeamImage",
    "readTeamInviteLink",
    "readTeamInviteMemberships",
    "readTeamMemberDirectory",
    "readTeamMemberState",
    "readTeamProfile",
    "readTeamSidebar",
    "readThreadPage",
    "readThreadWindow",
    "readVisibleProfiles",
    "readWorkingDraft",
    "readWorkingDrafts",
    "readWorkspaceSettings",
    "reconcileChannelMembership",
    "recordChannelUnread",
    "recordChannelVisit",
    "recordChannelsRead",
    "recordPostRefusal",
    "refreshAccountDisplayLanguage",
    "refreshAccountDisplayTimezone",
    "refreshAcknowledgedPostReactions",
    "refreshChannelHistory",
    "refreshCommandCatalog",
    "refreshComposerPreferences",
    "refreshJoinedTeams",
    "refreshLivePostReactions",
    "refreshReadSidebars",
    "refreshReceivedReactions",
    "refreshSavedProfiles",
    "refreshStoredScheduledPosts",
    "refreshStoredSyncedDrafts",
    "refreshTeamRoles",
    "refreshTeamSidebar",
    "refreshVisiblePerson",
    "refreshWorkspaceServerPolicy",
    "regenerateTeamInviteLink",
    "rememberRecentEmoji",
    "rememberRecentManualSchedule",
    "rememberTeamSearch",
    "removeCustomCategory",
    "removeOwnPostAcknowledgement",
    "removeOwnReaction",
    "removeTeamIcon",
    "reopenKnownConversation",
    "replaceSidebarSelection",
    "resendPost",
    "resolveConversationIdentifier",
    "retireDeliveredPosts",
    "retryPendingPost",
    "rid",
    ...(["darwin", "linux"].includes(process.env.TAURI_ENV_PLATFORM ?? "")
      ? ["saveAttachment", "saveCachedAttachment"]
      : []),
    "saveDraft",
    ...(supportsMediaActions || process.env.TAURI_ENV_PLATFORM === "linux"
      ? ["saveMessageFile"]
      : []),
    "searchChannelDirectory",
    "searchCustomEmoji",
    "searchGuestInviteChannels",
    "searchMentionGroups",
    "searchTeamMemberCandidates",
    "selectJoinedTeam",
    "selectSidebarChannel",
    "setCompactActivityTab",
    "setOwnPostReminder",
    "setPostPinned",
    "setPostSaved",
    "setThreadFollowing",
    "signOut",
    "signOutOnDevice",
    "stagePost",
    "submitDraft",
    "submitDraftCommand",
    "submitOwnChannelJoinRequest",
    "subscribeDesktopReads",
    "subscribeToChannelHistory",
    "subscribeToDepartures",
    "subscribeToDraftChanges",
    "subscribeToPostActivity",
    "subscribeToReactionActivity",
    "subscribeToSavedPostState",
    "subscribeToSavedPostWrites",
    "subscribeToWorkspacePreferences",
    "threadWriteRevision",
    "transitionDraftCommand",
    "updateAccountDisplayLanguage",
    "updateAccountDisplaySetting",
    "updateAccountDisplayTimezone",
    "updateChannelBookmark",
    "updateChannelNotifications",
    "updateEmojiTonePreference",
    "updateFormattingBarPreference",
    "updateOwnEmailInterval",
    "updateOwnNotification",
    "updateScheduledPost",
    "updateSidebarCategory",
    "updateSidebarDisplaySetting",
    "upsertSyncedDraft",
    "verifySelectedPostReactions",
    "viewChannel",
    "watchChannelLeave",
    "withdrawOwnChannelJoinRequest",
    "writeOwnCustomStatus",
  ]);
  const changed = vi.fn();
  connection.presence.watch([userId], changed);
  expect(connection.lifetime.aborted).toBe(false);
  await connection.close();
  expect(connection.lifetime.aborted).toBe(true);
  expect(changed).toHaveBeenCalledOnce();
  expect(() => connection.presence.watch([userId], changed)).toThrow();
  expect(ipc).toHaveBeenNthCalledWith(2, "close_rest_connection", { rid: 9 });
  expect(ipc).toHaveBeenCalledTimes(2);
});

test("signed custom status writes and reads update the account observation", async () => {
  const id = "u".repeat(26);
  const emoji =
    "people_holding_hands_medium_light_skin_tone_medium_light_skin_tone";
  ipc.mockResolvedValueOnce(31);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    id,
  );
  const write = vi
    .spyOn(StatusApi.prototype, "updateUserCustomStatus")
    .mockResolvedValue({ status: "OK" });
  const clear = vi
    .spyOn(StatusApi.prototype, "unsetUserCustomStatus")
    .mockResolvedValue({ status: "OK" });
  const profile = vi
    .spyOn(UsersApi.prototype, "getUser")
    .mockResolvedValueOnce({
      id,
      updateAt: 12,
      props: { customStatus: JSON.stringify({ emoji, text: "" }) },
    })
    .mockResolvedValueOnce({ id, updateAt: 13, props: {} });
  try {
    await account.writeOwnCustomStatus({ emoji, text: "" });
    expect(write.mock.calls[0][0]).toEqual({
      userId: "me",
      updateUserCustomStatusRequest: { emoji, text: "" },
    });
    expect((await account.readOwnCustomStatus())?.status.emoji).toBe(emoji);
    const store = accountProfilesFor(account.lifetime);
    expect(store.statusFor({ id })?.emoji).toBe(emoji);
    await account.writeOwnCustomStatus(null);
    expect(clear.mock.calls[0][0]).toEqual({ userId: "me" });
    expect(await account.readOwnCustomStatus()).toBeNull();
    expect(store.statusFor({ id })).toBeNull();
  } finally {
    profile.mockRestore();
    clear.mockRestore();
    write.mockRestore();
    await account.close();
  }
});

test("recent emoji IPC uses the exact canonical variant and the current account handle", async () => {
  ipc.mockResolvedValueOnce(31);
  const account = await openAccountRestConnection(
    "https://chat.example.test/mm",
    "u".repeat(26),
  );
  const id = "c".repeat(26);
  const fixed =
    "man_and_woman_holding_hands_medium_light_skin_tone_medium_dark_skin_tone";
  for (const [name, canonical] of [
    ["thumbsup", "+1"],
    ["thumbsup_dark_skin_tone", "+1_dark_skin_tone"],
    [fixed, fixed],
  ]) {
    await account.rememberRecentEmoji({ kind: "standard", name });
    expect(ipc).toHaveBeenLastCalledWith("remember_recent_emoji", {
      rid: 31,
      choice: { kind: "standard", name: canonical },
    });
  }
  const custom = { kind: "custom", id, name: "custom_picture" } as const;
  await account.rememberRecentEmoji(custom);
  expect(ipc).toHaveBeenLastCalledWith("remember_recent_emoji", {
    rid: 31,
    choice: custom,
  });
  ipc.mockResolvedValueOnce([custom]);
  await expect(account.readRecentEmoji()).resolves.toEqual([custom]);
  expect(ipc).toHaveBeenLastCalledWith("read_recent_emoji", { rid: 31 });
  for (const choice of [
    { kind: "standard", name: "not-in-the-catalogue" },
    { ...custom, id: "wrong" },
    { ...custom, name: "c".repeat(65) },
  ] as const) {
    await expect(account.rememberRecentEmoji(choice)).rejects.toThrow(
      "Invalid Mattermost recent emoji",
    );
  }
  expect(ipc).toHaveBeenCalledTimes(6);
});

test("a late emoji selection cannot write through the retired account", async () => {
  ipc.mockResolvedValueOnce(31);
  const account = await openAccountRestConnection(
    "https://chat.example.test/mm",
    "u".repeat(26),
  );
  const selected = account
    .rememberRecentEmoji({ kind: "standard", name: "thumbsup" })
    .catch((error: unknown) => error);
  await account.close();
  expect(await selected).toBe("cancelled");
  await expect(account.readRecentEmoji()).rejects.toBe("unknown_connection");
  expect(ipc.mock.calls.map(([command]) => command)).toEqual([
    "open_rest_connection",
    "close_rest_connection",
  ]);
});

test("local recent search operations discard results after their account closes", async () => {
  ipc.mockResolvedValueOnce(31);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  const teamId = "t".repeat(26);
  const term = "from:ada Привет";
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  ipc.mockImplementationOnce(() => gate.then(() => [term]));
  ipc.mockImplementationOnce(() => gate.then(() => true));
  ipc.mockImplementationOnce(() => gate);
  const operations = [
    account.readRecentTeamSearches(teamId),
    account.rememberTeamSearch(teamId, term),
    account.forgetTeamSearch(teamId, term),
  ];
  expect(ipc).toHaveBeenCalledWith("read_recent_team_searches", {
    rid: 31,
    teamId,
  });
  expect(ipc).toHaveBeenCalledWith("remember_team_search", {
    rid: 31,
    teamId,
    term,
  });
  expect(ipc).toHaveBeenCalledWith("forget_team_search", {
    rid: 31,
    teamId,
    term,
  });
  await account.close();
  finish();
  for (const result of await Promise.allSettled(operations)) {
    expect(result).toEqual({ status: "rejected", reason: "cancelled" });
  }
  await expect(account.readRecentTeamSearches(teamId)).rejects.toBe(
    "unknown_connection",
  );
  await expect(account.rememberTeamSearch(teamId, term)).rejects.toBe(
    "unknown_connection",
  );
  await expect(account.forgetTeamSearch(teamId, term)).rejects.toBe(
    "unknown_connection",
  );
  expect(ipc).toHaveBeenLastCalledWith("close_rest_connection", { rid: 31 });
});

test("drafts use the account handle and discard a late read after closing it", async () => {
  ipc.mockResolvedValueOnce(19);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "a".repeat(26),
  );
  const location = { channelId: "c".repeat(26), rootId: "r".repeat(26) };
  const change = { ...location, message: "draft", expectedRevision: null };
  const current = { message: "other edit", revision: "1".repeat(32) };
  const conflict = { kind: "conflict", draft: current };
  ipc.mockResolvedValueOnce(conflict);
  expect(await account.saveDraft(change)).toEqual(conflict);
  expect(ipc).toHaveBeenLastCalledWith("save_composer_draft", {
    rid: 19,
    ...change,
  });
  let finish!: (v: typeof current) => void;
  ipc.mockImplementationOnce(
    () =>
      new Promise((done) => {
        finish = done;
      }),
  );
  const pending = account.readDraft({ channelId: location.channelId });
  expect(ipc).toHaveBeenLastCalledWith("read_composer_draft", {
    rid: 19,
    channelId: location.channelId,
    rootId: null,
  });
  await account.close();
  finish(current);
  await expect(pending).rejects.toBe("cancelled");
  await expect(account.saveDraft(change)).rejects.toBe("unknown_connection");
});

test("a closed account cannot publish a delayed stage result or read pending posts", async () => {
  ipc.mockResolvedValueOnce(37);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  const channelId = "c".repeat(26);
  const revision = "a".repeat(32);
  let finish!: () => void;
  ipc.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const stage = account.stagePost({ channelId, revision });
  expect(ipc).toHaveBeenLastCalledWith("stage_composer_post", {
    rid: 37,
    channelId,
    rootId: null,
    revision,
  });
  await account.close();
  finish();
  await expect(stage).rejects.toBe("cancelled");
  await expect(
    account.readPendingPosts({ channelId, after: 0, limit: 20 }),
  ).rejects.toBe("unknown_connection");
  expect(ipc).toHaveBeenLastCalledWith("close_rest_connection", { rid: 37 });
});

test("confirms only the identity of a live server post", async () => {
  ipc.mockResolvedValueOnce(17);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  const identity = {
    id: "p".repeat(26),
    userId: "u".repeat(26),
    channelId: "c".repeat(26),
  };
  const source = {
    kind: "response",
    requestPendingId: "id-from-request",
  } as const;
  const post = {
    ...identity,
    rootId: "",
    deleteAt: 0,
    message: "Message text stays out of the receipt",
  };
  for (const invalid of [
    { ...post, deleteAt: 1 },
    { ...post, rootId: undefined },
    { ...post, id: "" },
  ])
    await expect(account.confirmPostDelivery(source, invalid)).resolves.toBe(
      false,
    );
  expect(ipc).toHaveBeenCalledTimes(1);
  ipc.mockResolvedValueOnce(true);
  await expect(account.confirmPostDelivery(source, post)).resolves.toBe(true);
  expect(ipc).toHaveBeenLastCalledWith("confirm_post_delivery", {
    rid: 17,
    post: { ...identity, rootId: null },
    source,
    wirePendingId: null,
  });
  ipc.mockResolvedValueOnce([["id-from-request", post.id]]);
  await expect(account.retireDeliveredPosts([post.id])).resolves.toBe(1);
  expect(ipc).toHaveBeenLastCalledWith("retire_delivered_posts", {
    rid: 17,
    postIds: [post.id],
  });
});

test("retry actions use the retained attempt and cannot finish on a closed connection", async () => {
  ipc.mockResolvedValueOnce(23);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  const key = { pendingId: "fixture-id", attempt: 2 };
  const choice = { kind: "afterRefusal", message: "new text" } as const;
  let done!: () => void;
  ipc.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        done = resolve;
      }),
  );
  const retry = account.retryPendingPost(key, choice);
  expect(ipc).toHaveBeenLastCalledWith("retry_pending_post", {
    rid: 23,
    ...key,
    choice,
  });
  await account.close();
  done();
  await expect(retry).rejects.toBe("cancelled");
  await expect(account.dismissPendingPost(key)).rejects.toBe(
    "unknown_connection",
  );
});

test("explicit offline submission leaves the editor and prior attempt untouched", async () => {
  ipc.mockResolvedValueOnce(31);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  vi.stubGlobal("navigator", { onLine: false });
  try {
    await expect(
      account.submitDraft({
        channelId: "c".repeat(26),
        revision: "a".repeat(32),
      }),
    ).resolves.toEqual({ kind: "offline" });
    await expect(
      account.resendPost(
        { pendingId: "waiting", attempt: 1 },
        { kind: "despiteUnknownDelivery" },
      ),
    ).resolves.toEqual({ kind: "offline" });
    expect(ipc).toHaveBeenCalledTimes(1);
    await account.close();
    await expect(
      account.submitDraft({ channelId: "c".repeat(26), revision: "stale" }),
    ).rejects.toBe("unknown_connection");
    await expect(
      account.resendPost(
        { pendingId: "waiting", attempt: 1 },
        { kind: "despiteUnknownDelivery" },
      ),
    ).rejects.toBe("unknown_connection");
    expect(ipc).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("a directory delivered after the account signs out is discarded", async () => {
  const user = "a".repeat(26);
  ipc.mockResolvedValueOnce(18);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    user,
  );
  let finish!: (
    value: Awaited<ReturnType<typeof directory.loadAccountDirectory>>,
  ) => void;
  const read = vi
    .spyOn(directory, "loadAccountDirectory")
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
  try {
    const pending = account.readAccountDirectory();
    expect(read.mock.calls[0]?.[1]).toBe(user);
    ipc.mockResolvedValueOnce({ status: "signed_out" });
    await account.signOut();
    finish({
      teams: [],
      preferences: [],
      formattingBarHidden: { post: false, comment: false, edit: false },
      emojiTone: "default",
      recentSchedule: null,
    });
    await expect(pending).rejects.toBe("cancelled");
    await expect(account.readAccountDirectory()).rejects.toBe("cancelled");
    expect(read).toHaveBeenCalledTimes(1);

    const nextUser = "b".repeat(26);
    ipc.mockResolvedValueOnce(19);
    const next = await openAccountRestConnection(
      "https://chat.example.test",
      nextUser,
    );
    try {
      read.mockResolvedValueOnce({
        teams: [],
        preferences: [],
        formattingBarHidden: { post: false, comment: false, edit: false },
        emojiTone: "1F3FF",
        recentSchedule: null,
      });
      await expect(next.readAccountDirectory()).resolves.toMatchObject({
        emojiTone: "1F3FF",
      });
      expect(read.mock.calls[1]?.[1]).toBe(nextUser);
      await expect(account.updateEmojiTonePreference("default")).rejects.toBe(
        "cancelled",
      );
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      await next.close();
    }
  } finally {
    read.mockRestore();
  }
});

test.each([true, false])("retired preference (emoji %s)", async (emoji) => {
  const userId = "a".repeat(26);
  const basePath = "https://chat.example.test/mm";
  let deliver!: (head: unknown) => void;
  const delayed = new Promise((resolve) => {
    deliver = resolve;
  });
  ipc.mockImplementation(async (command) => {
    switch (command) {
      case "open_rest_connection":
        return 18;
      case "begin_composer_preference_write":
        return 19;
      case "end_composer_preference_write":
        return undefined;
      case "prepare_rest_request":
        return 27;
      case "send_rest_request":
        return delayed;
      case "cancel_rest_request":
        return undefined;
      case "sign_out_account":
        return { status: "signed_out" };
      default:
        throw Error(`Unexpected native command ${command}`);
    }
  });
  const account = await openAccountRestConnection(basePath, userId);
  const preference = emoji
    ? { category: "emoji", name: "emoji_skintone", value: "1F3FD" }
    : { category: "advanced_text_editor", name: "comment", value: "true" };
  const write = () =>
    emoji
      ? account.updateEmojiTonePreference("1F3FD")
      : account.updateFormattingBarPreference("comment", true);
  const pending = write().catch((error: unknown) => error);
  await vi.waitFor(() =>
    expect(ipc).toHaveBeenCalledWith(
      "send_rest_request",
      expect.objectContaining({
        connection: 18,
        exchange: 27,
        method: "PUT",
        url: `${basePath}/api/v4/users/me/preferences`,
        body: JSON.stringify([
          {
            user_id: userId,
            ...preference,
          },
        ]),
      }),
    ),
  );
  try {
    await expect(account.signOut()).resolves.toEqual({
      status: "signed_out",
    });
    expect(await pending).toBe("cancelled");
    expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
      connection: 18,
      exchange: 27,
    });
    expect(ipc).toHaveBeenCalledWith("end_composer_preference_write", {
      rid: 18,
      reservation: 19,
    });
    expect(ipc).not.toHaveBeenCalledWith(
      "store_composer_preference",
      expect.anything(),
    );
    await expect(write()).rejects.toBe("cancelled");
    expect(
      ipc.mock.calls.filter(([command]) => command === "prepare_rest_request"),
    ).toHaveLength(1);
  } finally {
    deliver({ status: 200, headers: [], hasBody: true });
  }
});

test("a signed composer preference reports success only after its local ACK is stored", async () => {
  const userId = "a".repeat(26);
  ipc.mockResolvedValueOnce(18);
  const account = await openAccountRestConnection(
    "https://chat.example.test/mm",
    userId,
  );
  const write = vi
    .spyOn(PreferencesApi.prototype, "updatePreferencesRaw")
    .mockImplementation(async () => ({
      raw: Response.json({ status: "OK" }),
      value: async () => ({ status: "OK" }),
    }));
  try {
    ipc
      .mockResolvedValueOnce(19)
      .mockRejectedValueOnce("history_storage_unavailable");
    await expect(account.updateEmojiTonePreference("1F3FB")).rejects.toBe(
      "history_storage_unavailable",
    );
    expect(ipc.mock.calls.slice(1)).toEqual([
      [
        "begin_composer_preference_write",
        { rid: 18, change: { kind: "emojiTone", tone: "1F3FB" } },
      ],
      ["store_composer_preference", { rid: 18, reservation: 19 }],
      ["end_composer_preference_write", { rid: 18, reservation: 19 }],
    ]);
    expect(write).toHaveBeenCalledOnce();

    let stored!: () => void;
    ipc.mockResolvedValueOnce(20).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          stored = resolve;
        }),
    );
    const finished = vi.fn();
    const pending = account
      .updateFormattingBarPreference("comment", true)
      .then(finished);
    await vi.waitFor(() =>
      expect(ipc).toHaveBeenLastCalledWith("store_composer_preference", {
        rid: 18,
        reservation: 20,
      }),
    );
    expect(finished).not.toHaveBeenCalled();
    expect(ipc).not.toHaveBeenCalledWith("end_composer_preference_write", {
      rid: 18,
      reservation: 20,
    });
    stored();
    await pending;
    expect(finished).toHaveBeenCalledWith("confirmed");
    expect(write).toHaveBeenCalledTimes(2);
    ipc.mockResolvedValueOnce({
      formattingBarHidden: { post: null, comment: true, edit: null },
    });
    await expect(account.readSavedComposerPreferences()).resolves.toEqual({
      formattingBarHidden: { post: null, comment: true, edit: null },
    });
    expect(ipc).toHaveBeenLastCalledWith("read_composer_preferences", {
      rid: 18,
    });
  } finally {
    write.mockRestore();
    await account.close();
  }
});

test("a busy composer key makes no HTTP request and allows an explicit retry", async () => {
  ipc.mockResolvedValueOnce(18);
  const account = await openAccountRestConnection(
    "https://chat.example.test/mm",
    "a".repeat(26),
  );
  const write = vi
    .spyOn(PreferencesApi.prototype, "updatePreferencesRaw")
    .mockResolvedValue({
      raw: Response.json({ status: "OK" }),
      value: async () => ({ status: "OK" }),
    });
  try {
    ipc.mockResolvedValueOnce(null);
    await expect(
      account.updateEmojiTonePreference("1F3FF"),
    ).rejects.toBeInstanceOf(ComposerPreferenceBusyError);
    expect(write).not.toHaveBeenCalled();
    expect(ipc.mock.calls.slice(1)).toEqual([
      [
        "begin_composer_preference_write",
        { rid: 18, change: { kind: "emojiTone", tone: "1F3FF" } },
      ],
    ]);

    ipc.mockResolvedValueOnce(19);
    await expect(account.updateEmojiTonePreference("1F3FF")).resolves.toBe(
      "confirmed",
    );
    expect(write).toHaveBeenCalledOnce();
    expect(ipc.mock.calls.slice(3)).toEqual([
      ["store_composer_preference", { rid: 18, reservation: 19 }],
      ["end_composer_preference_write", { rid: 18, reservation: 19 }],
    ]);
  } finally {
    write.mockRestore();
    await account.close();
  }
});

test("aborting a pending reservation releases its handle before any write", async () => {
  ipc.mockResolvedValueOnce(18);
  const account = await openAccountRestConnection(
    "https://chat.example.test/mm",
    "a".repeat(26),
  );
  const write = vi.spyOn(PreferencesApi.prototype, "updatePreferencesRaw");
  let acquired!: (id: number) => void;
  ipc.mockReturnValueOnce(
    new Promise((resolve) => {
      acquired = resolve;
    }),
  );
  const abort = new AbortController();
  const reason = Error("Withdrawn settings choice");
  try {
    const pending = account.updateFormattingBarPreference(
      "edit",
      true,
      abort.signal,
    );
    const rejected = expect(pending).rejects.toBe(reason);
    abort.abort(reason);
    acquired(19);
    await rejected;
    expect(write).not.toHaveBeenCalled();
    expect(ipc).toHaveBeenLastCalledWith("end_composer_preference_write", {
      rid: 18,
      reservation: 19,
    });
  } finally {
    write.mockRestore();
    await account.close();
  }
});

test("an abort after the signed acknowledgement but before SQLite handoff releases the preference", async () => {
  ipc.mockResolvedValueOnce(18);
  const account = await openAccountRestConnection(
    "https://chat.example.test/mm",
    "a".repeat(26),
  );
  const abort = new AbortController();
  const reason = Error("Withdrawn acknowledged settings choice");
  const write = vi
    .spyOn(PreferencesApi.prototype, "updatePreferencesRaw")
    .mockResolvedValue({
      raw: Response.json({ status: "OK" }),
      value() {
        const acknowledged = Promise.resolve({ status: "OK" });
        // Let the signed response, preference helper and account check unwind.
        // Withdraw before the last continuation dispatches SQLite.
        void acknowledged
          .then(() => {})
          .then(() => {})
          .then(() => {})
          .then(() => abort.abort(reason));
        return acknowledged;
      },
    });
  try {
    ipc.mockResolvedValueOnce(19);
    await expect(
      account.updateEmojiTonePreference("1F3FB", abort.signal),
    ).rejects.toBe(reason);
    expect(write).toHaveBeenCalledOnce();
    expect(ipc.mock.calls.slice(1)).toEqual([
      [
        "begin_composer_preference_write",
        { rid: 18, change: { kind: "emojiTone", tone: "1F3FB" } },
      ],
      ["end_composer_preference_write", { rid: 18, reservation: 19 }],
    ]);
  } finally {
    write.mockRestore();
    await account.close();
  }
});

test("only an explicit local sign-out sends the device command", async () => {
  ipc
    .mockResolvedValueOnce(27)
    .mockResolvedValueOnce({ status: "unconfirmed" });
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "a".repeat(26),
  );
  expect(await account.signOut()).toEqual({ status: "unconfirmed" });
  expect(ipc).toHaveBeenCalledTimes(2);
  ipc.mockResolvedValueOnce("removed");
  expect(await account.signOutOnDevice()).toBe("removed");
  expect(ipc.mock.calls.slice(1)).toEqual([
    ["sign_out_account", { rid: 27 }],
    ["sign_out_on_device", { rid: 27 }],
  ]);
});

test("an absent account ID cannot open an anonymous connection", async () => {
  await expect(
    Reflect.apply(openAccountRestConnection, undefined, [
      "https://chat.example.test",
    ]),
  ).rejects.toThrow(TypeError);
  expect(ipc).not.toHaveBeenCalled();
});

test("preserves native errors from open and close", async () => {
  ipc.mockRejectedValueOnce("network");
  await expect(
    openNativeRestConnection("https://chat.example.test"),
  ).rejects.toBe("network");
  ipc.mockResolvedValueOnce(7).mockRejectedValueOnce("unknown_connection");
  const connection = await openNativeRestConnection(
    "https://chat.example.test",
  );
  await expect(connection.close()).rejects.toBe("unknown_connection");
});

test("an aborted directory refresh releases its ticket without publishing teams", async () => {
  const accountId = "a".repeat(26);
  ipc.mockResolvedValueOnce(7);
  const connection = await openAccountRestConnection(
    "https://chat.example.test",
    accountId,
  );
  const notified = vi.fn();
  connection.subscribeToWorkspacePreferences(notified);
  const abort = new AbortController();
  const reason = new Error("stopped test request");
  const read = vi
    .spyOn(directory, "loadAccountDirectory")
    .mockImplementation(async () => {
      abort.abort(reason);
      return {
        teams: [],
        preferences: [],
        formattingBarHidden: { post: false, comment: false, edit: false },
        emojiTone: "default",
        recentSchedule: null,
      };
    });
  try {
    ipc
      .mockResolvedValueOnce(21)
      .mockResolvedValueOnce("superseded")
      .mockResolvedValueOnce(undefined);
    await expect(connection.refreshJoinedTeams(abort.signal)).rejects.toBe(
      reason,
    );
    expect(ipc.mock.calls.slice(1)).toEqual([
      ["begin_team_directory_load", { rid: 7 }],
      [
        "begin_composer_preference_write",
        { rid: 7, change: { kind: "recoverRecentSchedule" } },
      ],
      ["cancel_team_directory_load", { rid: 7, load: 21 }],
    ]);
    await expect(connection.refreshJoinedTeams(abort.signal)).rejects.toBe(
      reason,
    );
    expect(read).toHaveBeenCalledTimes(1);
    expect(notified).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
  }
});

test("a directory commit notifies only its live account's workspace preference listeners", async () => {
  const base = "https://chat.example.test";
  ipc.mockResolvedValueOnce(7).mockResolvedValueOnce(8);
  const owner = await openAccountRestConnection(base, "a".repeat(26));
  const peer = await openAccountRestConnection(base, "b".repeat(26));
  const read = vi.spyOn(directory, "loadAccountDirectory").mockResolvedValue({
    teams: [],
    preferences: [],
    formattingBarHidden: { post: false, comment: false, edit: false },
    emojiTone: "default",
    recentSchedule: null,
  });
  const sourceNotice = vi.fn();
  owner.subscribeToChannelHistory(
    "c".repeat(26),
    () => {},
    undefined,
    sourceNotice,
  );
  const first = vi.fn();
  const released = vi.fn();
  const foreign = vi.fn();
  owner.subscribeToWorkspacePreferences(first);
  const unsubscribe = owner.subscribeToWorkspacePreferences(released);
  peer.subscribeToWorkspacePreferences(foreign);

  try {
    ipc
      .mockResolvedValueOnce(21)
      .mockResolvedValueOnce("superseded")
      .mockResolvedValueOnce(false);
    await expect(owner.refreshJoinedTeams()).resolves.toBe(false);
    expect(first).not.toHaveBeenCalled();

    let commit!: (accepted: boolean) => void;
    const holding = new Promise<boolean>((resolve) => {
      commit = resolve;
    });
    ipc
      .mockResolvedValueOnce(22)
      .mockResolvedValueOnce("superseded")
      .mockReturnValueOnce(holding);
    const changedRoute = new AbortController();
    const accepted = owner.refreshJoinedTeams(changedRoute.signal);
    await vi.waitFor(() =>
      expect(ipc).toHaveBeenLastCalledWith(
        "store_team_directory",
        expect.objectContaining({ rid: 7, load: 22 }),
      ),
    );
    expect(first).not.toHaveBeenCalled();
    unsubscribe();
    changedRoute.abort();
    commit(true);
    await expect(accepted).resolves.toBe(true);
    expect(sourceNotice).toHaveBeenCalledWith({
      kind: "roster",
      teams: new Set(),
    });
    expect(first).toHaveBeenCalledOnce();
    expect(released).not.toHaveBeenCalled();
    expect(foreign).not.toHaveBeenCalled();

    let finishRetired!: (accepted: boolean) => void;
    const afterClose = new Promise<boolean>((resolve) => {
      finishRetired = resolve;
    });
    ipc
      .mockResolvedValueOnce(23)
      .mockResolvedValueOnce("superseded")
      .mockReturnValueOnce(afterClose);
    const retired = owner.refreshJoinedTeams();
    await vi.waitFor(() =>
      expect(ipc).toHaveBeenLastCalledWith(
        "store_team_directory",
        expect.objectContaining({ rid: 7, load: 23 }),
      ),
    );
    await owner.close();
    finishRetired(true);
    await expect(retired).rejects.toBe("cancelled");
    expect(first).toHaveBeenCalledOnce();

    ipc
      .mockResolvedValueOnce(24)
      .mockResolvedValueOnce("superseded")
      .mockResolvedValueOnce(true);
    await expect(peer.refreshJoinedTeams()).resolves.toBe(true);
    expect(foreign).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledTimes(4);
  } finally {
    read.mockRestore();
    await peer.close();
  }
});

test.each(["member", "absent"] as const)(
  "a fresh sidebar verifies an uncertain join before publishing %s",
  async (observed) => {
    const userId = "u".repeat(26),
      teamId = "t".repeat(26),
      channelId = "c".repeat(26);
    const target = { teamId, id: channelId, kind: "channel" as const };
    const data = {
      teamId,
      categories: [],
      channels:
        observed === "absent"
          ? []
          : [
              {
                channel: {
                  id: channelId,
                  type: "O",
                  name: "design",
                  displayName: "Design",
                  deleteAt: 0,
                },
                membership: { channelId, userId },
              },
            ],
    };
    let departed = true;
    const mutate = vi
      .spyOn(membership, "changeOwnMembership")
      .mockResolvedValue({ kind: "unconfirmed" });
    const read = vi
      .spyOn(ownMembership, "readOwnChannelMembership")
      .mockResolvedValue(observed);
    const list = vi
      .spyOn(directory, "loadTeamDirectory")
      .mockResolvedValue(data);
    ipc.mockImplementation(async (command) => {
      switch (command) {
        case "open_rest_connection":
          return 7;
        case "begin_channel_membership_change":
          return 3;
        case "apply_channel_membership_change":
          departed = false;
          return true;
        case "begin_sidebar_load":
          return 9;
        case "store_team_sidebar":
          return true;
        case "read_team_sidebar":
          return {
            selectedChannel: null,
            data: projectTeamSidebar(
              departed ? { ...data, channels: [] } : data,
            ),
          };
        default:
          return undefined;
      }
    });
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      userId,
    );
    const controller = new AbortController();
    const settle = vi.fn(() => controller.abort());
    try {
      account.watchChannelLeave(teamId, channelId, controller.signal, settle);
      expect(await account.changeOwnMembership(target, "join")).toEqual({
        kind: "unconfirmed",
      });
      expect(account.needsChannelJoinCheck(teamId, channelId)).toBe(true);
      expect(await account.refreshTeamSidebar(teamId)).toBe(true);
      expect(account.needsChannelJoinCheck(teamId, channelId)).toBe(false);
      expect(settle).toHaveBeenCalledTimes(observed === "member" ? 1 : 0);
      expect(departed).toBe(observed === "absent");
      expect(read).toHaveBeenCalledOnce();
      expect(mutate).toHaveBeenCalledOnce();
      const commands = ipc.mock.calls.map(([command]) => command);
      expect(
        commands.filter((c) => c === "begin_channel_membership_change"),
      ).toHaveLength(2);
      if (observed === "member")
        expect(
          commands.indexOf("apply_channel_membership_change"),
        ).toBeLessThan(commands.indexOf("begin_sidebar_load"));
    } finally {
      controller.abort();
      mutate.mockRestore();
      read.mockRestore();
      list.mockRestore();
      await account.close();
    }
  },
);
test("orders bulk channel writes before concurrent member observations", async () => {
  const channel = "c".repeat(26);
  ipc.mockResolvedValueOnce(7);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const post = vi
    .spyOn(ChannelsApi.prototype, "markChannelsReadForUserRaw")
    .mockImplementation(async () => {
      await held;
      return {
        raw: new Response(),
        value: async () => ({
          status: "OK",
          lastViewedAtTimes: { [channel]: 125 },
        }),
      };
    });
  try {
    let order = 40;
    ipc.mockImplementation(async (command) =>
      command === "reserve_channel_read_order" ? String(++order) : undefined,
    );
    const written = account.recordChannelsRead([channel]);
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
    // Another device marks this channel unread while the POST response is held.
    const memberReadOrder = ++order;
    release();
    const receipt = await written;
    expect(receipt.times).toEqual({ [channel]: 125 });
    expect(Number(receipt.order)).toBeLessThan(memberReadOrder);
    expect(ipc).toHaveBeenCalledWith("reserve_channel_read_order", { rid: 7 });
  } finally {
    release();
    post.mockRestore();
    await account.close();
  }
});

test("stores the exact signed unread counters and skips the POST after losing the team", async () => {
  const userId = "u".repeat(26),
    teamId = "t".repeat(26),
    channelId = "c".repeat(26),
    postId = "p".repeat(26);
  ipc.mockResolvedValueOnce(7);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    userId,
  );
  const mark = {
    channelId,
    teamId,
    userId,
    lastViewedAt: 123,
    msgCount: 0,
    msgCountRoot: 0,
    mentionCount: 1,
    mentionCountRoot: 0,
    urgentMentionCount: 0,
  };
  const write = vi
    .spyOn(PostsApi.prototype, "setPostUnreadRaw")
    .mockResolvedValue({
      raw: new Response(),
      value: async () => mark,
    });
  const { channelId: _channel, teamId: _team, userId: _user, ...counts } = mark;
  try {
    ipc.mockResolvedValueOnce(39).mockResolvedValueOnce({
      memberOrder: "12",
      channel: { id: channelId, ...counts },
    });
    expect(
      await account.recordChannelUnread(teamId, channelId, postId, false),
    ).toEqual({ channelId, order: "12", counts });
    expect(
      write.mock.calls[0][0].setPostUnreadRequest.collapsedThreadsSupported,
    ).toBe(false);
    expect(ipc).toHaveBeenCalledWith("store_channel_member_counts", {
      rid: 7,
      load: 39,
      data: mark,
    });
    expect(ipc).not.toHaveBeenCalledWith(
      "begin_sidebar_load",
      expect.anything(),
    );
    ipc.mockResolvedValueOnce(null);
    expect(
      await account.recordChannelUnread(teamId, channelId, postId, false),
    ).toBeNull();
    expect(write).toHaveBeenCalledTimes(1);
  } finally {
    write.mockRestore();
    await account.close();
  }
});

test("a lost event queue reads just the signed membership even when the catalog wins in SQLite", async () => {
  ipc.mockResolvedValueOnce(7);
  const userId = "u".repeat(26),
    teamId = "t".repeat(26),
    channelId = "c".repeat(26);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    userId,
  );
  const member = vi
    .spyOn(ChannelsApi.prototype, "getChannelMember")
    .mockResolvedValue({ userId, channelId, lastViewedAt: 301 });
  const totals = vi.spyOn(ChannelsApi.prototype, "getChannel");
  const view = vi.spyOn(ChannelsApi.prototype, "viewChannelRaw");
  const primary = vi.fn();
  try {
    ipc.mockResolvedValueOnce(23).mockResolvedValueOnce(null);
    const signal = new AbortController().signal;
    expect(
      await account.checkChannelMember(teamId, channelId, signal, primary),
    ).toBeNull();
    expect(member).toHaveBeenCalledExactlyOnceWith(
      { userId, channelId },
      { signal: expect.any(AbortSignal) },
    );
    expect(primary).toHaveBeenCalledExactlyOnceWith(301);
    expect(totals).not.toHaveBeenCalled();
    expect(view).not.toHaveBeenCalled();
  } finally {
    member.mockRestore();
    totals.mockRestore();
    view.mockRestore();
    await account.close();
  }
});

test("a remote unread observes the addressed channel total and membership without a view or a catalog load", async () => {
  ipc.mockResolvedValueOnce(7);
  const userId = "u".repeat(26),
    team = "t".repeat(26),
    other = "o".repeat(26),
    channel = "c".repeat(26);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    userId,
  );
  const list = vi.spyOn(directory, "loadTeamDirectory");
  const read = vi
    .spyOn(ChannelsApi.prototype, "getChannelMember")
    .mockResolvedValue({
      userId,
      channelId: channel,
      lastViewedAt: 50,
      mentionCount: 0,
      mentionCountRoot: 0,
      msgCount: 3,
      msgCountRoot: 3,
    });
  const channelTotal = vi
    .spyOn(ChannelsApi.prototype, "getChannel")
    .mockImplementation(async ({ channelId }) => ({
      id: channelId,
      type: "D",
      teamId: "",
      deleteAt: 0,
      totalMsgCount: 4,
      totalMsgCountRoot: 4,
    }));
  function stored(order: string, args: unknown) {
    const { data } = args as {
      data: {
        channelId: string;
        totals: { totalMsgCount: number; totalMsgCountRoot: number };
        msgCount: number;
      };
    };
    return {
      memberOrder: order,
      totalOrder: order,
      channel: { ...data, ...data.totals, id: data.channelId, muted: false },
    };
  }
  const view = vi.spyOn(ChannelsApi.prototype, "viewChannelRaw");
  const publish = vi.fn();
  const observation = { channelId: channel, confirm: vi.fn() };
  const signal = new AbortController().signal;
  try {
    ipc
      .mockResolvedValueOnce({ [other]: [channel] })
      .mockResolvedValueOnce(23)
      .mockResolvedValueOnce(24)
      .mockImplementationOnce(async (_op, args) => {
        expect(args).toMatchObject({ load: 23, totalsLoad: 24 });
        return stored("13", args);
      });
    await account.refreshReadSidebars(
      team,
      [channel],
      signal,
      publish,
      checkScope,
      undefined,
      observation,
    );
    expect(observation.confirm).toHaveBeenCalledExactlyOnceWith(
      publish.mock.lastCall?.[0][0],
    );
    expect(channelTotal).toHaveBeenCalledExactlyOnceWith(
      { channelId: channel },
      { signal: expect.any(AbortSignal) },
    );
    expect(publish).toHaveBeenLastCalledWith([
      expect.objectContaining({
        channelId: channel,
        order: "13",
        counts: expect.objectContaining({
          lastViewedAt: 50,
          mentionCount: 0,
          msgCountRoot: 3,
        }),
        totals: {
          order: "13",
          counts: { totalMsgCount: 4, totalMsgCountRoot: 4 },
        },
      }),
    ]);
    const mark = publish.mock.lastCall?.[0][0];
    const row = { ...mark.counts, ...mark.totals.counts, muted: false };
    for (const crt of [true, false])
      expect(channelUnreadCounts(row, crt)).toEqual({
        messages: 1,
        mentions: 0,
        unread: true,
      });
    expect(ipc).toHaveBeenCalledWith("begin_channel_member_load", {
      rid: 7,
      teamId: other,
      channelId: channel,
    });
    ipc.mockResolvedValueOnce({});
    await account.refreshReadSidebars(
      team,
      [channel],
      signal,
      publish,
      checkScope,
    );
    expect(publish).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledOnce();
    expect(list).not.toHaveBeenCalled();
    expect(view).not.toHaveBeenCalled();
    // Only totals won the SQLite race. The paired member row came from a stale team replica.
    ipc
      .mockResolvedValueOnce({ [other]: [channel] })
      .mockResolvedValueOnce(27)
      .mockResolvedValueOnce(28)
      .mockImplementationOnce(async (_op, args) => {
        const paired = stored("15", args);
        return { ...paired, channel: { ...paired.channel, lastViewedAt: 90 } };
      });
    await account.refreshReadSidebars(
      team,
      [channel],
      signal,
      publish,
      checkScope,
      undefined,
      observation,
    );
    expect(publish.mock.lastCall?.[0][0].counts.lastViewedAt).toBe(90);
    expect(observation.confirm).toHaveBeenCalledOnce();
    channelTotal.mockRejectedValueOnce(new Error("interrupted total"));
    ipc
      .mockResolvedValueOnce({ [other]: [channel] })
      .mockResolvedValueOnce(31)
      .mockResolvedValueOnce(32);
    await expect(
      account.refreshReadSidebars(team, [channel], signal, publish, checkScope),
    ).rejects.toThrow("interrupted total");
    for (const load of [31, 32])
      expect(ipc).toHaveBeenCalledWith("cancel_channel_member_load", {
        rid: 7,
        load,
      });
    const denied = "d".repeat(26);
    const broken = "b".repeat(26);
    const failure = new ResponseError(new Response(null, { status: 401 }));
    ipc.mockImplementation(async (op, args) => {
      if (op === "read_state_teams")
        return { [team]: [broken, channel, denied] };
      if (
        op === "begin_channel_member_load" &&
        args &&
        "channelId" in args &&
        args.channelId === broken
      )
        throw "history_storage_unavailable";
      if (op === "begin_channel_member_load")
        return args && "channelId" in args && args.channelId === channel
          ? 25
          : 26;
      if (op === "store_channel_member_counts") return stored("14", args);
      if (op === "cancel_channel_member_load") return;
      throw new Error("Unexpected native command: " + op);
    });
    read.mockImplementation(async (request) => {
      if (request.channelId === denied) throw failure;
      return {
        userId,
        channelId: channel,
        lastViewedAt: 55,
        mentionCount: 0,
        msgCount: 5,
      };
    });
    await expect(
      account.refreshReadSidebars(
        team,
        [broken, channel, denied],
        signal,
        publish,
        checkScope,
      ),
    ).rejects.toBe(failure);
    expect(publish).toHaveBeenLastCalledWith([
      expect.objectContaining({ channelId: channel, order: "14" }),
    ]);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slowRead = vi.fn();
    read.mockImplementation(async ({ channelId }, init) => {
      if (channelId === denied) throw failure;
      slowRead(typeof init === "object" ? init.signal : undefined);
      await held;
      return { userId, channelId, msgCount: 6 };
    });
    try {
      const session = vi.fn();
      const request = account
        .refreshReadSidebars(
          team,
          [broken, channel, denied],
          signal,
          publish,
          checkScope,
        )
        .catch(session);
      await vi.waitFor(() =>
        expect(session).toHaveBeenCalledExactlyOnceWith(failure),
      );
      expect(slowRead).toHaveBeenCalledOnce();
      expect(slowRead.mock.calls[0][0].aborted).toBe(true);
      await request;
    } finally {
      release();
    }
  } finally {
    ipc.mockReset();
    channelTotal.mockRestore();
    read.mockRestore();
    list.mockRestore();
    view.mockRestore();
    await account.close();
  }
});

test("a late passive SQLite reservation cannot displace navigation", async () => {
  ipc.mockResolvedValueOnce(7);
  const open = "t".repeat(26),
    origin = "o".repeat(26);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  let passiveStart!: () => void;
  const passiveStartDone = new Promise<void>((resolve) => {
    passiveStart = resolve;
  });
  let resumePassive!: () => void;
  const resumePassiveDone = new Promise<void>((resolve) => {
    resumePassive = resolve;
  });
  let releaseHttp!: () => void;
  const releaseHttpDone = new Promise<void>((resolve) => {
    releaseHttp = resolve;
  });
  let next = 0,
    current = 0;
  ipc.mockImplementation(async (op, args) => {
    if (op === "read_state_teams") return { [origin]: [] };
    if (op === "begin_sidebar_load") {
      const id = ++next;
      if (id === 1) {
        passiveStart();
        await resumePassiveDone;
      }
      current = id;
      return id;
    }
    if (op === "store_team_sidebar")
      return (args as { load: number }).load === current;
    if (op === "read_team_sidebar") return null;
  });
  const list = vi
    .spyOn(directory, "loadTeamDirectory")
    .mockImplementation(async () => {
      await releaseHttpDone;
      return { teamId: origin, channels: [], categories: [] };
    });
  const delivery = new AbortController();
  const recovery = account.refreshReadSidebars(
    open,
    null,
    delivery.signal,
    vi.fn(),
    checkScope,
  );
  try {
    await passiveStartDone;
    const navigation = refreshNavigationSidebar(
      account,
      origin,
      new AbortController().signal,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    resumePassive();
    await vi.waitFor(() => expect(list).toHaveBeenCalledOnce());
    releaseHttp();
    expect(await navigation).toBe(true);
    await recovery;
  } finally {
    delivery.abort();
    resumePassive();
    releaseHttp();
    await recovery.catch(() => {});
    list.mockRestore();
    await account.close();
  }
});

test.each(["navigation", "reconnect", "two navigations"] as const)(
  "prioritizes explicit roster reads across team transitions (%s)",
  async (first) => {
    const open = "t".repeat(26),
      background = "b".repeat(26);
    ipc.mockResolvedValueOnce(7);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "u".repeat(26),
    );
    const owner = new AbortController();
    let pending = 0;
    ipc.mockImplementation(async (op, args) => {
      if (op === "read_state_teams") return { [background]: [] };
      if (op === "begin_team_directory_load") return ++pending;
      if (op === "store_team_directory")
        return (args as { load: number }).load === pending;
      if (op === "begin_sidebar_load") return 7;
    });
    const deny = vi
      .spyOn(directory, "loadTeamDirectory")
      .mockRejectedValue(
        new ResponseError(new Response(null, { status: 403 })),
      );
    const data = {
      teams: [],
      preferences: [],
      formattingBarHidden: { post: false, comment: false, edit: false },
      emojiTone: "default" as const,
      recentSchedule: null,
    };
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    const roster = vi
      .spyOn(directory, "loadAccountDirectory")
      .mockImplementationOnce(async () => {
        await held;
        return data;
      })
      .mockResolvedValue(data);
    const requests: Promise<unknown>[] = [];
    function track<T>(request: Promise<T>) {
      requests.push(request);
      return request;
    }
    const check = createReadStateChecks(
      owner.signal,
      (task) => task(),
      vi.fn(),
      createAccountRosterCheck(
        account.lifetime,
        (signal) => account.refreshJoinedTeams(signal, "passive"),
        vi.fn(),
      ),
    );
    const recover = () =>
      track(
        account.refreshReadSidebars(open, null, owner.signal, vi.fn(), check),
      );
    const navigate = () => track(account.refreshJoinedTeams(owner.signal));
    try {
      if (first === "navigation") {
        const nav = navigate();
        await vi.waitFor(() => expect(roster).toHaveBeenCalledOnce());
        const recovery = recover();
        await vi.waitFor(() => expect(deny).toHaveBeenCalledOnce());
        expect(pending).toBe(1);
        release();
        await expect(nav).resolves.toBe(true);
        await recovery;
        await vi.waitFor(() => expect(roster).toHaveBeenCalledTimes(2));
      } else if (first === "two navigations") {
        const firstRead = navigate();
        await vi.waitFor(() => expect(roster).toHaveBeenCalledOnce());
        await expect(navigate()).resolves.toBe(true);
        release();
        await expect(firstRead).resolves.toBe(false);
        expect(roster).toHaveBeenCalledTimes(2);
      } else {
        const recovery = recover();
        await vi.waitFor(() => expect(roster).toHaveBeenCalledOnce());
        const signal = roster.mock.calls[0][2];
        await expect(navigate()).resolves.toBe(true);
        expect(signal?.aborted).toBe(true);
        release();
        await recovery;
        await vi.waitFor(() => expect(roster).toHaveBeenCalledTimes(3));
      }
    } finally {
      release();
      owner.abort();
      await Promise.allSettled(requests);
      deny.mockRestore();
      roster.mockRestore();
      await account.close();
    }
  },
);

test("reconnect waits for navigation in the origin team without delaying other teams", async () => {
  ipc.mockResolvedValueOnce(7);
  const open = "t".repeat(26),
    origin = "o".repeat(26),
    another = "a".repeat(26);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let first = true;
  const directoryRead = vi
    .spyOn(directory, "loadTeamDirectory")
    .mockImplementation(async (_config, _user, teamId) => {
      if (teamId === origin && first) {
        first = false;
        await held;
      }
      return { teamId, channels: [], categories: [] };
    });
  ipc.mockImplementation(async (op) => {
    if (op === "read_state_teams")
      return { [open]: [], [origin]: [], [another]: [] };
    if (op === "begin_sidebar_load") return 23;
    if (op === "store_team_sidebar") return true;
    if (op === "read_team_sidebar") return null;
  });
  const signal = new AbortController().signal;
  try {
    const navigation = refreshNavigationSidebar(account, origin, signal);
    await vi.waitFor(() => expect(directoryRead).toHaveBeenCalledOnce());
    const recovery = account.refreshReadSidebars(
      open,
      null,
      signal,
      vi.fn(),
      checkScope,
    );
    await vi.waitFor(() =>
      expect(directoryRead.mock.calls.map((call) => call[2])).toContain(
        another,
      ),
    );
    expect(
      directoryRead.mock.calls.filter((call) => call[2] === origin),
    ).toHaveLength(1);
    release();
    expect(await navigation).toBe(true);
    await recovery;
    expect(
      directoryRead.mock.calls.filter((call) => call[2] === origin),
    ).toHaveLength(2);
  } finally {
    release();
    directoryRead.mockRestore();
    await account.close();
  }
});

test("after missed events all stored teams are checked; the active view receives its signed snapshot", async () => {
  ipc.mockResolvedValueOnce(7);
  const team = "t".repeat(26),
    other = "o".repeat(26);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  const read = vi
    .spyOn(directory, "loadTeamDirectory")
    .mockImplementation(async (_config, _user, teamId) => ({
      teamId,
      channels: [],
      categories: [],
    }));
  const publish = vi.fn();
  const counts = {
    lastViewedAt: 20,
    msgCount: 6,
    msgCountRoot: null,
    mentionCount: 0,
    mentionCountRoot: 0,
    urgentMentionCount: null,
  };
  const totals = { totalMsgCount: 8, totalMsgCountRoot: 7 };
  const shared = { ...totals, kind: "D", id: "d".repeat(26), ...counts };
  const group = { ...totals, kind: "G", id: "g".repeat(26), ...counts };
  const normal = { kind: "O", id: "c".repeat(26), ...counts };
  try {
    const stored = {
      data: { channels: [shared, normal, group], categories: [] },
      totalOrders: { [shared.id]: "45", [group.id]: "40" },
      memberOrders: { [shared.id]: "42", [group.id]: "43", [normal.id]: "44" },
    };
    ipc.mockImplementation(async (op) => {
      if (op === "read_state_teams") return { [team]: [], [other]: [] };
      if (op === "begin_sidebar_load") return 23;
      if (op === "store_team_sidebar") return true;
      if (op === "read_team_sidebar") return stored;
    });
    const show = vi.fn();
    await account.refreshReadSidebars(
      team,
      null,
      new AbortController().signal,
      publish,
      checkScope,
      (id) =>
        id === team ? { begin: () => show, denied: vi.fn() } : undefined,
    );
    expect(show).toHaveBeenCalledExactlyOnceWith(stored);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenCalledWith([
      {
        channelId: shared.id,
        order: "42",
        counts,
        totals: { order: "45", counts: totals },
      },
      {
        channelId: group.id,
        order: "43",
        counts,
        totals: { order: "40", counts: totals },
      },
    ]);
    expect(read.mock.calls.map((call) => call[2])).toEqual([team, other]);
  } finally {
    read.mockRestore();
    await account.close();
  }
});

test.each(["held catalog", "held retry"] as const)(
  "a team switch keeps catalog ownership with the account (%s)",
  async (kind) => {
    const alpha = "a".repeat(26),
      beta = "b".repeat(26);
    ipc.mockResolvedValueOnce(7);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "u".repeat(26),
    );
    const socket = new AbortController();
    const reconnect = new AbortController();
    const report = vi.fn();
    const check = createReadStateChecks(
      account.lifetime,
      (run) => run(),
      report,
    );
    const stored: string[] = [];
    ipc.mockImplementation(async (op, args) => {
      if (op === "read_state_teams") return { [alpha]: [], [beta]: [] };
      if (op === "begin_sidebar_load")
        return (args as { teamId: string }).teamId === alpha ? 1 : 2;
      if (op === "store_team_sidebar") {
        stored.push((args as { load: number }).load === 1 ? alpha : beta);
        return true;
      }
      if (op === "read_team_sidebar")
        return { data: { channels: [], categories: [] } };
    });
    let unhold!: () => void;
    const held = new Promise<void>((done) => {
      unhold = done;
    });
    let stalled: AbortSignal | undefined;
    let betaAttempt = 0;
    const http = vi
      .spyOn(directory, "loadTeamDirectory")
      .mockImplementation(async (_config, _user, teamId, signal) => {
        if (teamId === beta) betaAttempt++;
        if (kind === "held retry" && teamId === beta && betaAttempt === 1)
          throw new ResponseError(new Response(null, { status: 503 }));
        if (
          (kind === "held catalog" && teamId === alpha) ||
          (kind === "held retry" && teamId === beta && betaAttempt === 2)
        ) {
          stalled = signal;
          await held;
        }
        return { teamId, channels: [], categories: [] };
      });
    let selected = alpha;
    const begin = vi.fn(() => vi.fn());
    const read = (signal: AbortSignal) =>
      account.refreshReadSidebars(
        selected,
        null,
        signal,
        vi.fn(),
        check,
        (id) => (id === selected ? { begin, denied: vi.fn() } : undefined),
      );
    const initial = read(socket.signal);
    try {
      await vi.waitFor(() => expect(stalled).toBeDefined(), { timeout: 3000 });
      selected = beta;
      if (kind === "held catalog") {
        expect(stalled?.aborted).toBe(false);
        unhold();
        await initial;
        expect(stored.sort()).toEqual([alpha, beta]);
      } else {
        await initial;
        socket.abort();
        await read(reconnect.signal);
        expect(stalled?.aborted).toBe(true);
        expect(betaAttempt).toBe(3);
        expect(stored).toContain(beta);
      }
      expect(report).not.toHaveBeenCalled();
    } finally {
      unhold();
      reconnect.abort();
      socket.abort();
      await initial;
      http.mockRestore();
      await account.close();
    }
  },
);

test("a departed team's transient catalog retry stops after its signed roster disappears", async () => {
  vi.useFakeTimers();
  ipc.mockResolvedValueOnce(7);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  const team = "t".repeat(26);
  let joined = true,
    reservations = 0;
  ipc.mockImplementation(async (op) => {
    if (op === "read_state_teams") return joined ? { [team]: [] } : {};
    if (op === "begin_sidebar_load") {
      reservations++;
      return joined ? 1 : null;
    }
    if (op === "read_joined_teams")
      return { teams: joined ? [{ id: team }] : [], selectedTeam: null };
  });
  const http = vi
    .spyOn(directory, "loadTeamDirectory")
    .mockRejectedValue(new ResponseError(new Response(null, { status: 503 })));
  const report = vi.fn();
  const check = createReadStateChecks(account.lifetime, (run) => run(), report);
  const reconcile = () =>
    account.refreshReadSidebars(team, null, account.lifetime, vi.fn(), check);
  try {
    await reconcile();
    joined = false;
    await reconcile();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reservations).toBe(2);
    expect(http).toHaveBeenCalledOnce();
    expect(report).not.toHaveBeenCalled();
  } finally {
    http.mockRestore();
    await account.close();
    vi.useRealTimers();
  }
});

test.each([
  "before reservation",
  "before totals",
  "before publication",
  "last team",
])(
  "an addressed shared conversation follows current membership (%s)",
  async (change) => {
    vi.useFakeTimers();
    const first = "a".repeat(26),
      second = "b".repeat(26),
      id = "d".repeat(26),
      userId = "u".repeat(26);
    ipc.mockResolvedValueOnce(7);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      userId,
    );
    let joined = true,
      order = 0;
    const loads = new Map<number, string>();
    const committed: string[] = [];
    ipc.mockImplementation(async (op, args) => {
      if (op === "read_state_teams") {
        if (joined) {
          if (change === "before reservation" || change === "last team")
            joined = false;
          return { [first]: [id] };
        }
        return change === "last team" ? {} : { [second]: [id] };
      }
      if (op === "begin_channel_member_load") {
        const { teamId } = args as { teamId: string };
        if (!joined && teamId === first) return null;
        loads.set(++order, teamId);
        return order;
      }
      if (op === "store_channel_member_counts") {
        const { load, data } = args as {
          load: number;
          data: { totals: object };
        };
        if (joined) {
          joined = false;
          return null;
        }
        const storedTeam = loads.get(load);
        if (!storedTeam) throw new Error("Missing membership reservation");
        committed.push(storedTeam);
        return {
          memberOrder: "42",
          totalOrder: "43",
          channel: { id, ...data, ...data.totals },
        };
      }
    });
    const member = vi
      .spyOn(ChannelsApi.prototype, "getChannelMember")
      .mockResolvedValue({ userId, channelId: id, msgCount: 3 });
    const total = vi
      .spyOn(ChannelsApi.prototype, "getChannel")
      .mockResolvedValue({
        id,
        type: "D",
        teamId: "",
        totalMsgCount: 4,
        totalMsgCountRoot: 4,
      });
    const report = vi.fn(),
      publish = vi.fn();
    const check = createReadStateChecks(
      account.lifetime,
      (run) => run(),
      report,
    );
    try {
      await account.refreshReadSidebars(
        first,
        [id],
        account.lifetime,
        publish,
        check,
      );
      await vi.advanceTimersByTimeAsync(120_000);
      expect(committed).toEqual(change === "last team" ? [] : [second]);
      expect(publish).toHaveBeenCalledTimes(committed.length);
      expect(member).toHaveBeenCalledTimes(
        change === "last team" ? 0 : change === "before reservation" ? 1 : 2,
      );
      expect(report).not.toHaveBeenCalled();
    } finally {
      member.mockRestore();
      total.mockRestore();
      await account.close();
      vi.useRealTimers();
    }
  },
);

test("a visit stores only its signed membership while departure and an absent catalog row issue no member read", async () => {
  ipc.mockResolvedValueOnce(7);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  const teamId = "t".repeat(26),
    channelId = "c".repeat(26);
  const view = vi
    .spyOn(ChannelsApi.prototype, "viewChannelRaw")
    .mockImplementation(async ({ viewChannelRequest }) => ({
      raw: new Response(),
      value: async () => ({
        status: "OK",
        lastViewedAtTimes: viewChannelRequest.channelId
          ? { [channelId]: 7 }
          : {},
      }),
    }));
  const read = vi
    .spyOn(directory, "loadTeamDirectory")
    .mockResolvedValue({ teamId, channels: [], categories: [] });
  const counts = {
    lastViewedAt: 7,
    msgCount: 4,
    msgCountRoot: 3,
    mentionCount: 0,
    mentionCountRoot: 0,
    urgentMentionCount: 0,
  };
  const membership = vi
    .spyOn(ChannelsApi.prototype, "getChannelMember")
    .mockResolvedValue({ channelId, userId: "u".repeat(26), ...counts });
  try {
    let reservation: number | null = 23;
    ipc.mockImplementation(async (command) => {
      if (command === "begin_channel_member_load") return reservation;
      if (command === "store_channel_member_counts")
        return { memberOrder: "13", channel: { id: channelId, ...counts } };
      if (command === "android_push_cards") return ["generation", []];
      if (command === "close_rest_connection") return;
      throw new Error(command);
    });
    expect(await account.recordChannelVisit(teamId, channelId)).toEqual({
      channelId,
      order: "13",
      counts,
    });
    expect(ipc).toHaveBeenCalledWith("store_channel_member_counts", {
      load: 23,
      rid: 7,
      data: { channelId, userId: "u".repeat(26), ...counts },
    });
    const cardChecks = () =>
      ipc.mock.calls.filter(([command]) => command === "android_push_cards");
    expect(cardChecks()).toHaveLength(isAndroid ? 1 : 0);
    reservation = null;
    expect(await account.recordChannelVisit(teamId, channelId)).toBeNull();
    expect(cardChecks()).toHaveLength(isAndroid ? 2 : 0);
    expect(await account.recordChannelVisit(teamId, null)).toBeNull();
    expect(cardChecks()).toHaveLength(isAndroid ? 2 : 0);
    expect(membership).toHaveBeenCalledExactlyOnceWith(
      { userId: "u".repeat(26), channelId },
      { signal: expect.any(AbortSignal) },
    );
    expect(read).not.toHaveBeenCalled();
    expect(
      view.mock.calls.map(([request]) => request.viewChannelRequest.channelId),
    ).toEqual([channelId, channelId, ""]);
  } finally {
    membership.mockRestore();
    view.mockRestore();
    read.mockRestore();
    await account.close();
  }
});

test.each(["abort", "fail"])(
  "interrupted sidebar baseline (%s) releases the reservation",
  async (mode) => {
    ipc.mockResolvedValueOnce(7);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "b".repeat(26),
    );
    const teamId = "z".repeat(26),
      controller = new AbortController(),
      reason = new Error("interrupted");
    const stop = account.subscribeToDepartures(vi.fn());
    const read = vi
      .spyOn(directory, "loadTeamDirectory")
      .mockResolvedValue({ teamId, channels: [], categories: [] });
    try {
      ipc.mockImplementation(async (command) => {
        if (command === "begin_sidebar_load") return 11;
        if (command === "read_team_sidebar") {
          if (mode === "fail") throw reason;
          controller.abort(reason);
          return null;
        }
      });
      await expect(
        account.refreshTeamSidebar(teamId, controller.signal),
      ).rejects.toBe(reason);
      expect(ipc).toHaveBeenLastCalledWith("cancel_sidebar_load", {
        rid: 7,
        load: 11,
      });
    } finally {
      stop();
      read.mockRestore();
      await account.close();
    }
  },
);
test.each([
  "source",
  "destination",
  "unrelated",
  "outage",
  "offlineThenLeft",
  "staleSource",
  "cancel",
])("a signed move follows current channel membership (%s)", async (first) => {
  const userId = "j".repeat(26),
    source = "s".repeat(26),
    destination = "d".repeat(26),
    id = "m".repeat(26);
  ipc.mockResolvedValueOnce(7);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    userId,
  );
  const removed = vi.fn(),
    stop = account.subscribeToDepartures(removed, () => first !== "unrelated");
  const channel = {
    channel: {
      id,
      type: "P" as const,
      name: "room",
      displayName: "Room",
      deleteAt: 0,
    },
    membership: { channelId: id, userId },
  };
  let owner = source;
  const membership = vi
    .spyOn(ChannelsApi.prototype, "getChannelMember")
    .mockResolvedValue({ channelId: id, userId });
  const read = vi
    .spyOn(directory, "loadTeamDirectory")
    .mockImplementation(async (_config, _user, teamId) => ({
      teamId,
      channels: teamId === owner ? [channel] : [],
      categories: [],
    }));
  try {
    ipc.mockImplementation(async (command) => {
      switch (command) {
        case "begin_sidebar_load":
          return 4;
        case "read_team_sidebar":
          return null;
        case "store_team_sidebar":
          return true;
      }
    });
    const refresh = async (teamId: string) =>
      expect(await account.refreshTeamSidebar(teamId)).toBe(true);
    await refresh(source);
    await refresh(destination);
    owner = destination;
    if (first === "cancel") {
      const controller = new AbortController(),
        reason = new Error("left team");
      let cancelled = false;
      membership.mockImplementationOnce(async (_address, options) => {
        controller.abort(reason);
        cancelled =
          typeof options === "object" && Boolean(options.signal?.aborted);
        throw reason;
      });
      await expect(
        account.refreshTeamSidebar(source, controller.signal),
      ).rejects.toBe(reason);
      expect(cancelled).toBe(true);
      expect(removed).not.toHaveBeenCalled();
      await refresh(source);
      expect(membership).toHaveBeenCalledTimes(2);
      return;
    }
    if (first === "outage")
      membership.mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 503 })),
      );
    if (first === "offlineThenLeft") {
      membership.mockRejectedValueOnce(new TypeError("offline"));
      await refresh(source);
      expect(removed).not.toHaveBeenCalled();
      membership.mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 403 })),
      );
      await refresh(source);
      expect(removed).toHaveBeenCalledExactlyOnceWith(id);
      return;
    }
    if (first === "staleSource") {
      await refresh(destination);
      owner = "";
      membership.mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 403 })),
      );
      await refresh(destination);
      owner = destination;
      await refresh(destination);
      expect(removed).toHaveBeenCalledExactlyOnceWith(id);
      expect(membership).toHaveBeenCalledOnce();
      return;
    }
    if (first === "destination") await refresh(destination);
    await refresh(source);
    if (first !== "destination") await refresh(destination);
    expect(removed).not.toHaveBeenCalled();
    expect(membership).toHaveBeenCalledTimes(first === "unrelated" ? 0 : 1);
    if (first !== "unrelated") {
      owner = "";
      membership.mockRejectedValue(
        new ResponseError(new Response(null, { status: 404 })),
      );
      await refresh(destination);
      expect(removed).toHaveBeenCalledExactlyOnceWith(id);
    }
  } finally {
    stop();
    read.mockRestore();
    membership.mockRestore();
    await account.close();
  }
});

test.each([true, false])(
  "only an accepted sidebar loss clears cached channel memberships (read first: %s)",
  async (readFirst) => {
    ipc.mockResolvedValueOnce(7);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "h".repeat(26),
    );
    const teamId = "t".repeat(26),
      id = "c".repeat(26);
    const membership = vi
      .spyOn(ChannelsApi.prototype, "getChannelMember")
      .mockRejectedValue(
        new ResponseError(new Response(null, { status: 403 })),
      );
    const removed = vi.fn();
    const stop = account.subscribeToDepartures(removed);
    const read = vi
      .spyOn(directory, "loadTeamDirectory")
      .mockResolvedValue({ teamId, channels: [], categories: [] });
    try {
      let stored = false,
        accept = false;
      ipc.mockImplementation(async (command) => {
        switch (command) {
          case "begin_sidebar_load":
            return 11;
          case "read_team_sidebar":
            return {
              data: {
                channels: stored ? [] : [{ id }, { id: "x".repeat(26) }],
              },
            };
          case "store_team_sidebar":
            stored = accept;
            return accept;
        }
      });
      if (readFirst) await account.readTeamSidebar(teamId);
      expect(await account.refreshTeamSidebar(teamId)).toBe(false);
      expect(removed).not.toHaveBeenCalled();
      accept = true;
      const archived = "x".repeat(26);
      read.mockResolvedValue({
        teamId,
        categories: [],
        channels: [
          {
            channel: {
              id: archived,
              type: "P",
              name: "closed",
              displayName: "Closed",
              deleteAt: 123,
            },
            membership: { channelId: archived, userId: "h".repeat(26) },
          },
        ],
      });
      expect(await account.refreshTeamSidebar(teamId)).toBe(true);
      expect(removed).toHaveBeenCalledExactlyOnceWith(id);
    } finally {
      stop();
      read.mockRestore();
      membership.mockRestore();
      await account.close();
    }
  },
);

test("aborting an active channel directory releases the native ticket and skips publication", async () => {
  ipc.mockResolvedValueOnce(7);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  const teamId = "t".repeat(26);
  const expected = { channelId: "c".repeat(26), state: "absent" } as const;
  const controller = new AbortController();
  const reason = new Error("left team");
  const read = vi
    .spyOn(directory, "loadTeamDirectory")
    .mockImplementation(async () => {
      controller.abort(reason);
      return { teamId, channels: [], categories: [] };
    });
  try {
    ipc.mockResolvedValueOnce(23).mockResolvedValueOnce(undefined);
    await expect(
      account.refreshTeamSidebar(teamId, controller.signal, expected),
    ).rejects.toBe(reason);
    expect(ipc.mock.calls.slice(1)).toEqual([
      ["begin_sidebar_load", { rid: 7, teamId }],
      ["cancel_sidebar_load", { rid: 7, load: 23 }],
    ]);
    expect(read).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      "u".repeat(26),
      teamId,
      expect.objectContaining({ aborted: true, reason }),
      expected,
    );
  } finally {
    read.mockRestore();
  }
});

test("a team no longer on the device does not start a sidebar network fetch", async () => {
  ipc.mockResolvedValueOnce(9);
  const connection = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  ipc.mockResolvedValueOnce(null);
  expect(await connection.refreshTeamSidebar("t".repeat(26))).toBe(false);
  expect(ipc.mock.calls.slice(1)).toEqual([
    ["begin_sidebar_load", { rid: 9, teamId: "t".repeat(26) }],
  ]);
});

test("a role refresh uses the reserved assignments and releases the reservation on a failed read", async () => {
  ipc.mockResolvedValueOnce(7);
  const userId = "u".repeat(26);
  const teamId = "t".repeat(26);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    userId,
  );
  const read = vi.spyOn(roles, "fetchTeamRoleSnapshot");
  try {
    ipc.mockResolvedValueOnce(null);
    expect(await account.refreshTeamRoles(teamId)).toBe(false);
    expect(read).not.toHaveBeenCalled();

    const failure = new Error("second role batch failed");
    read.mockRejectedValueOnce(failure);
    ipc
      .mockResolvedValueOnce({ load: 9, roleNames: ["writer"] })
      .mockResolvedValueOnce(undefined);
    await expect(account.refreshTeamRoles(teamId)).rejects.toBe(failure);
    expect(read).toHaveBeenCalledWith(
      expect.anything(),
      userId,
      ["writer"],
      undefined,
    );
    expect(ipc.mock.calls.slice(1)).toEqual([
      ["begin_team_role_load", { rid: 7, teamId }],
      ["begin_team_role_load", { rid: 7, teamId }],
      ["cancel_team_role_load", { rid: 7, load: 9 }],
    ]);
    const data = {
      systemRoles: "system_user",
      definitions: [{ name: "system_user", permissions: [] }],
    };
    read.mockResolvedValueOnce(data);
    ipc
      .mockResolvedValueOnce({ load: 10, roleNames: [] })
      .mockResolvedValueOnce(false);
    expect(await account.refreshTeamRoles(teamId)).toBe(false);
    expect(ipc.mock.calls.at(-1)).toEqual([
      "store_team_roles",
      { rid: 7, load: 10, data },
    ]);
  } finally {
    read.mockRestore();
  }
});

test("an exact emoji read cannot publish after its account connection closes", async () => {
  ipc.mockResolvedValueOnce(31);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  let finish!: (
    result: Awaited<ReturnType<typeof emoji.readCustomEmoji>>,
  ) => void;
  const read = vi.spyOn(emoji, "readCustomEmoji").mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  try {
    const pending = account.readCustomEmoji("fixture");
    expect(read).toHaveBeenCalledTimes(1);
    await account.close();
    finish({ kind: "missing" });
    await expect(pending).rejects.toBe("cancelled");
    await expect(account.readCustomEmoji("fixture")).rejects.toBe(
      "unknown_connection",
    );
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    read.mockRestore();
  }
});

test("closing an account discards its pending reaction confirmation", async () => {
  ipc.mockResolvedValueOnce(41);
  const userId = "a".repeat(26);
  const postId = "p".repeat(26);
  const account = await openAccountRestConnection(
    "https://fixture.test",
    userId,
  );
  let confirm!: (value: Reaction) => void;
  const answer = new Promise<Reaction>((resolve) => {
    confirm = resolve;
  });
  const save = vi
    .spyOn(ReactionsApi.prototype, "saveReaction")
    .mockReturnValue(answer);
  try {
    const pending = account.addOwnReaction(postId, "wave");
    await account.close();
    confirm({
      userId,
      postId,
      emojiName: "wave",
      channelId: "c".repeat(26),
      createAt: 1,
      updateAt: 1,
      deleteAt: 0,
      remoteId: "",
    });
    await expect(pending).rejects.toBe("cancelled");
    await expect(account.addOwnReaction(postId, "wave")).rejects.toBe(
      "unknown_connection",
    );
    expect(save).toHaveBeenCalledOnce();
  } finally {
    save.mockRestore();
  }
});

test("one signed reaction check returns only the projection committed by native history", async () => {
  const userId = "a".repeat(26);
  const channelId = "c".repeat(26);
  const postId = "p".repeat(26);
  const address = { postId, channelId };
  const stale: Reaction = {
    postId,
    userId,
    channelId,
    emojiName: "wave",
    createAt: 1,
    updateAt: 1,
    deleteAt: 0,
    remoteId: "",
  };
  const winner = { reactions: [], observation: "51" };
  ipc
    .mockResolvedValueOnce(41)
    .mockResolvedValueOnce({ kind: "needed", load: 73 })
    .mockResolvedValueOnce(winner)
    .mockResolvedValueOnce({ kind: "needed", load: 74 })
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ kind: "needed", load: 75 })
    .mockResolvedValueOnce({ reactions: [stale], observation: "52" });
  const account = await openAccountRestConnection(
    "https://fixture.test",
    userId,
  );
  const changed = vi.fn();
  account.subscribeToChannelHistory(channelId, changed);
  const get = vi
    .spyOn(ReactionsApi.prototype, "getReactions")
    .mockResolvedValue([stale]);
  try {
    await expect(account.verifySelectedPostReactions(address)).resolves.toEqual(
      [],
    );
    expect(get).toHaveBeenCalledOnce();
    expect(ipc.mock.calls.slice(1)).toEqual([
      ["begin_live_reaction_load", { rid: 41, address, exact: true }],
      ["store_live_reactions", { rid: 41, load: 73, rows: [stale] }],
    ]);
    expect(changed).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ aborted: false }),
      undefined,
      undefined,
      undefined,
      { ...address, ...winner },
    );
    await expect(account.verifySelectedPostReactions(address)).rejects.toThrow(
      "The selected post reactions could not be confirmed.",
    );
    expect(get).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenCalledOnce();

    await expect(account.verifySelectedPostReactions(address)).resolves.toEqual(
      [stale],
    );
    expect(changed).toHaveBeenLastCalledWith(
      expect.objectContaining({ aborted: false }),
      undefined,
      undefined,
      expect.any(Number),
      { ...address, reactions: [stale], observation: "52" },
    );
  } finally {
    get.mockRestore();
  }
});

test("the signed connection supplies its own user and discards a late membership result after close", async () => {
  const userId = "u".repeat(26);
  const target = { kind: "team" as const, id: "t".repeat(26) };
  ipc.mockResolvedValueOnce(19);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    userId,
  );
  let finish!: () => void;
  const mutate = vi.spyOn(membership, "changeOwnMembership").mockImplementation(
    () =>
      new Promise((accept) => {
        finish = () => accept({ kind: "applied" });
      }),
  );
  try {
    const change = account.changeOwnMembership(target, "join");
    expect(mutate).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      userId,
      target,
      "join",
      expect.any(AbortSignal),
    );
    await account.close();
    finish();
    await expect(change).rejects.toBe("cancelled");
    await expect(account.changeOwnMembership(target, "leave")).rejects.toBe(
      "unknown_connection",
    );
    expect(mutate).toHaveBeenCalledTimes(1);
  } finally {
    mutate.mockRestore();
  }
});

test("closing an account discards its pending bookmark list", async () => {
  ipc.mockResolvedValueOnce(42);
  const account = await openAccountRestConnection(
    "https://fixture.test",
    "u".repeat(26),
  );
  let finish!: (rows: ChannelBookmarkWithFileInfo[]) => void;
  const response = new Promise<ChannelBookmarkWithFileInfo[]>((resolve) => {
    finish = resolve;
  });
  const call = vi
    .spyOn(BookmarksApi.prototype, "listChannelBookmarksForChannel")
    .mockReturnValueOnce(response);
  try {
    const channelId = "c".repeat(26);
    const pending = account.readChannelBookmarks(channelId);
    expect(call).toHaveBeenCalledOnce();
    await account.close();
    finish([]);
    await expect(pending).rejects.toBe("cancelled");
    await expect(account.readChannelBookmarks(channelId)).rejects.toBe(
      "unknown_connection",
    );
    expect(call).toHaveBeenCalledOnce();
  } finally {
    call.mockRestore();
  }
});

test("closing an account while its recipient scope loads never dispatches the search", async () => {
  const userId = "u".repeat(26);
  let complete!: (value: unknown) => void;
  ipc
    .mockResolvedValueOnce(9)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        complete = resolve;
      }),
    )
    .mockResolvedValueOnce(undefined);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    userId,
  );
  const pending = account.readConversationRecipients("t".repeat(26), {
    kind: "search",
    term: "anna",
  });
  expect(ipc).toHaveBeenLastCalledWith("read_workspace_settings", { rid: 9 });
  await account.close();
  complete({ server: { dmRecipientScope: "any" } });
  await expect(pending).rejects.toBe("cancelled");
  expect(ipc).toHaveBeenCalledTimes(3);
});

test("a recipient result cannot outlive its account connection", async () => {
  ipc
    .mockResolvedValueOnce(9)
    .mockResolvedValueOnce({ server: { dmRecipientScope: "any" } })
    .mockResolvedValueOnce(undefined);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  let finish!: (profiles: User[]) => void;
  const response = new Promise<User[]>((resolve) => {
    finish = resolve;
  });
  const search = vi
    .spyOn(UsersApi.prototype, "searchUsersRaw")
    .mockResolvedValue({
      raw: new Response(),
      value: () => response,
    });
  try {
    const pending = account.readConversationRecipients("t".repeat(26), {
      kind: "search",
      term: "anna",
    });
    await vi.waitFor(() => expect(search).toHaveBeenCalledOnce());
    await account.close();
    finish([{ id: "p".repeat(26), username: "anna", deleteAt: 0 }]);
    await expect(pending).rejects.toBe("cancelled");
    expect(search).toHaveBeenCalledOnce();
    expect(ipc).toHaveBeenCalledTimes(3);
  } finally {
    search.mockRestore();
  }
});

test("closing after reading the recipient scope never prepares a REST query", async () => {
  ipc.mockResolvedValueOnce(9);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  let closed: Promise<void> | undefined;
  const readScope = vi.fn(() => {
    closed = account.close();
    return "any";
  });
  ipc
    .mockResolvedValueOnce({
      server: {
        get dmRecipientScope() {
          return readScope();
        },
      },
    })
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce("unknown_connection");
  const [result] = await Promise.allSettled([
    account.readConversationRecipients("t".repeat(26), {
      kind: "search",
      term: "anna",
    }),
  ]);
  await closed;
  expect(readScope).toHaveBeenCalledOnce();
  expect(ipc.mock.calls.map(([command]) => command)).toEqual([
    "open_rest_connection",
    "read_workspace_settings",
    "close_rest_connection",
  ]);
  expect(result).toEqual({ status: "rejected", reason: "cancelled" });
});

test("a recipient request belongs to its connection until the receipt arrives", async () => {
  const userId = "u".repeat(26);
  const peer = "p".repeat(26);
  ipc.mockResolvedValueOnce(31);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    userId,
  );
  let finish!: () => void;
  const open = vi
    .spyOn(recipient, "openRecipientConversation")
    .mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              kind: "applied",
              channelId: "d".repeat(26),
              channelKind: "D",
            });
        }),
    );
  try {
    const pending = account.openRecipientConversation([peer]);
    expect(open).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      userId,
      [peer],
      expect.any(AbortSignal),
    );
    await account.close();
    finish();
    await expect(pending).rejects.toBe("cancelled");
    await expect(account.openRecipientConversation([peer])).rejects.toBe(
      "unknown_connection",
    );
    expect(open).toHaveBeenCalledTimes(1);
  } finally {
    open.mockRestore();
  }
});

test("closing an account during the group hash never prepares a REST request", async () => {
  ipc.mockResolvedValueOnce(31).mockResolvedValueOnce(undefined);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  let finish!: (bytes: ArrayBuffer) => void;
  const hash = new Promise<ArrayBuffer>((resolve) => {
    finish = resolve;
  });
  const digest = vi.spyOn(crypto.subtle, "digest").mockReturnValue(hash);
  try {
    const pending = account.openRecipientConversation([
      "p".repeat(26),
      "q".repeat(26),
    ]);
    expect(digest).toHaveBeenCalledExactlyOnceWith("SHA-1", expect.anything());
    await account.close();
    finish(new ArrayBuffer(20));
    await expect(pending).rejects.toBe("cancelled");
    expect(ipc.mock.calls.map(([command]) => command)).toEqual([
      "open_rest_connection",
      "close_rest_connection",
    ]);
  } finally {
    digest.mockRestore();
  }
});

test.each([
  ["close", "headers"],
  ["close", "body"],
  ["abort", "headers"],
  ["abort", "body"],
  ["device sign-out", "body"],
] as const)(
  "%s during bookmark %s discards late success",
  async (mode, phase) => {
    ipc.mockResolvedValueOnce(42);
    const account = await openAccountRestConnection(
      "https://fixture.test",
      "u".repeat(26),
    );
    const channelId = "c".repeat(26);
    const target = {
      id: "b".repeat(26),
      destination: { kind: "link" as const, href: "https://example.org/" },
    };
    let finishHeaders!: (
      value: ApiResponse<ChannelBookmarkWithFileInfo>,
    ) => void;
    let finishBody!: (value: ChannelBookmarkWithFileInfo) => void;
    let beginBody!: () => void;
    const headers = new Promise<ApiResponse<ChannelBookmarkWithFileInfo>>(
      (resolve) => {
        finishHeaders = resolve;
      },
    );
    const body = new Promise<ChannelBookmarkWithFileInfo>((resolve) => {
      finishBody = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      beginBody = resolve;
    });
    const completed = {
      raw: new Response(null, { status: 200 }),
      value() {
        beginBody();
        return body;
      },
    };
    const call = vi
      .spyOn(BookmarksApi.prototype, "deleteChannelBookmarkRaw")
      .mockReturnValueOnce(headers);
    const controller = new AbortController();
    try {
      const pending = account.deleteChannelBookmark(
        channelId,
        target,
        controller.signal,
      );
      expect(call).toHaveBeenCalledWith(
        { channelId, bookmarkId: target.id },
        { signal: expect.any(AbortSignal) },
      );
      const active = (call.mock.calls[0][1] as RequestInit).signal;
      expect(active?.aborted).toBe(false);
      if (phase === "body") {
        finishHeaders(completed);
        await ready;
      }
      if (mode === "close") await account.close();
      else if (mode === "device sign-out") {
        ipc.mockResolvedValueOnce("removed");
        await account.signOutOnDevice();
      } else controller.abort("cancelled");
      expect(active?.aborted).toBe(true);
      finishHeaders(completed);
      finishBody({
        id: target.id,
        channelId,
        type: "link",
        deleteAt: 100,
      });
      await expect(pending).rejects.toBe("cancelled");
      if (mode === "close")
        await expect(
          account.deleteChannelBookmark(channelId, target),
        ).rejects.toBe("unknown_connection");
      if (mode === "device sign-out")
        await expect(
          account.deleteChannelBookmark(channelId, target),
        ).rejects.toBe("cancelled");
      expect(call).toHaveBeenCalledTimes(1);
    } finally {
      call.mockRestore();
    }
  },
);

test("bookmark preflight prevents calling the SDK after abort or with invalid arguments", async () => {
  ipc.mockResolvedValueOnce(42);
  const account = await openAccountRestConnection(
    "https://fixture.test",
    "u".repeat(26),
  );
  const call = vi.spyOn(BookmarksApi.prototype, "createChannelBookmarkRaw");
  try {
    const draft = {
      type: "link" as const,
      displayName: "Guide",
      linkUrl: "https://example.test/",
    };
    await expect(account.createChannelBookmark("bad", draft)).rejects.toThrow(
      TypeError,
    );
    await expect(
      account.createChannelBookmark(
        "c".repeat(26),
        draft,
        AbortSignal.abort("cancelled"),
      ),
    ).rejects.toBe("cancelled");
    expect(call).not.toHaveBeenCalled();
  } finally {
    call.mockRestore();
  }
});

test("only a committed destination rejoin restores the departed quote source", async () => {
  const channelId = "c".repeat(26);
  const postId = "p".repeat(26);
  let superseded = false;
  ipc.mockImplementation(async (command, input) => {
    if (command === "open_rest_connection") return 42;
    if (command === "begin_cached_post_observation") return 7;
    if (command === "finish_cached_post_observation") {
      const { destination } = input as {
        destination: { channelJoined: boolean };
      };
      if (superseded) return { kind: "superseded" };
      return destination.channelJoined
        ? { kind: "uncached" }
        : { kind: "archived", channelId };
    }
  });
  const account = await openAccountRestConnection(
    "https://destination.test",
    "u".repeat(26),
  );
  const notice = vi.fn();
  const other = vi.fn();
  account.subscribeToChannelHistory(channelId, vi.fn(), undefined, notice);
  account.subscribeToChannelHistory("a".repeat(26), vi.fn(), undefined, other);
  const group: PostInfo = {
    channelId,
    channelType: "G",
    channelDisplayName: "",
    hasJoinedChannel: true,
    teamId: "",
    teamType: "",
    teamDisplayName: "",
    hasJoinedTeam: false,
  };
  const call = vi
    .spyOn(PostsApi.prototype, "getPostInfo")
    .mockResolvedValueOnce({ ...group, hasJoinedChannel: false })
    .mockResolvedValue(group);
  try {
    await account.readPostDestination(postId);
    expect(notice).toHaveBeenLastCalledWith({ kind: "left" });
    superseded = true;
    await expect(account.readPostDestination(postId)).rejects.toThrow();
    expect(notice).toHaveBeenCalledOnce();
    superseded = false;
    await account.readPostDestination(postId);
    await account.readPostDestination(postId);
    expect(notice.mock.calls).toEqual([
      [{ kind: "left" }],
      [{ kind: "joined" }],
    ]);
    expect(other).not.toHaveBeenCalled();
  } finally {
    call.mockRestore();
    await account.close();
  }
});

test("a post destination from a retired account cannot open in the replacement window", async () => {
  ipc.mockResolvedValueOnce(42);
  const account = await openAccountRestConnection(
    "https://fixture.test",
    "u".repeat(26),
  );
  let resolve!: (info: PostInfo) => void;
  const response = new Promise<PostInfo>((done) => {
    resolve = done;
  });
  const call = vi
    .spyOn(PostsApi.prototype, "getPostInfo")
    .mockReturnValueOnce(response);
  try {
    const pending = account.readPostDestination("p".repeat(26));
    await account.close();
    resolve({
      channelId: "c".repeat(26),
      channelType: "G",
      channelDisplayName: "",
      hasJoinedChannel: true,
      teamId: "",
      teamType: "",
      teamDisplayName: "",
      hasJoinedTeam: false,
    });
    await expect(pending).rejects.toBe("cancelled");
    await expect(account.readPostDestination("p".repeat(26))).rejects.toBe(
      "unknown_connection",
    );
    expect(call).toHaveBeenCalledOnce();
  } finally {
    call.mockRestore();
  }
});

test("retiring an account hides its in-flight timezone", async () => {
  ipc.mockResolvedValueOnce(51);
  const userId = "u".repeat(26);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    userId,
  );
  let resolve!: (zone: string) => void;
  const read = vi
    .spyOn(searchClock, "readSearchTimezone")
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
  try {
    const pending = account.readSearchTimezone();
    await account.close();
    resolve("Asia/Kathmandu");
    await expect(pending).rejects.toBe("cancelled");
    await expect(account.readSearchTimezone()).rejects.toBe(
      "unknown_connection",
    );
    expect(read).toHaveBeenCalledOnce();
  } finally {
    read.mockRestore();
  }
});

test.each([
  ["view", "close"],
  ["view", "abort"],
  ["unread", "close"],
  ["unread", "abort"],
] as const)(
  "discards signed %s confirmations after %s",
  async (operation, action) => {
    ipc.mockResolvedValueOnce(41);
    const channel = "c".repeat(26);
    const account = await openAccountRestConnection(
      "https://example.test/prefix",
      "u".repeat(26),
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const controller = new AbortController();
    const request = vi
      .spyOn(ChannelsApi.prototype, "viewChannelRaw")
      .mockImplementation(async () => {
        await gate;
        return {
          raw: new Response(null),
          value: async () => ({
            status: "OK",
            lastViewedAtTimes: { [channel]: 10 },
          }),
        };
      });
    const unread = vi
      .spyOn(PostsApi.prototype, "setPostUnreadRaw")
      .mockImplementation(async () => {
        await gate;
        return {
          raw: new Response(null),
          value: async () => ({
            userId: "u".repeat(26),
            channelId: channel,
            teamId: "",
            msgCount: 0,
            msgCountRoot: 0,
            mentionCount: 0,
            mentionCountRoot: 0,
            urgentMentionCount: 0,
            lastViewedAt: 0,
          }),
        };
      });
    try {
      const pending =
        operation === "view"
          ? account.viewChannel(channel, controller.signal)
          : account.markPostUnread(channel, "p".repeat(26), controller.signal);
      if (action === "close") await account.close();
      else controller.abort();
      release();
      if (action === "close") await expect(pending).rejects.toBe("cancelled");
      else await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      expect(request).toHaveBeenCalledTimes(operation === "view" ? 1 : 0);
      expect(unread).toHaveBeenCalledTimes(operation === "unread" ? 1 : 0);
    } finally {
      request.mockRestore();
      unread.mockRestore();
    }
  },
);

test("a closed account drops an in-flight channel identity", async () => {
  ipc.mockResolvedValueOnce(27);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "a".repeat(26),
  );
  const id = "c".repeat(26);
  let complete = () => {};
  const pendingReply = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const call = vi
    .spyOn(ChannelsApi.prototype, "getChannelRaw")
    .mockImplementation(async () => {
      await pendingReply;
      return {
        raw: new Response(null),
        value: async () => ({
          id,
          type: "D",
          teamId: "",
          name: "a".repeat(26) + "__" + "b".repeat(26),
          displayName: "",
          deleteAt: 0,
        }),
      };
    });
  try {
    const pending = account.readChannelIdentity(id);
    await account.close();
    complete();
    await expect(pending).rejects.toBe("cancelled");
    await expect(account.readChannelIdentity(id)).rejects.toBe(
      "unknown_connection",
    );
    expect(call).toHaveBeenCalledOnce();
  } finally {
    complete();
    call.mockRestore();
  }
});
test("uses the signed account's mobile upload policy on phone and tablet widths without saving it", async () => {
  const stored = {
    collapsedThreads: "always_on",
    separateUnreads: false,
    nameFormat: "username",
    lockNameFormat: false,
    userStatusesEnabled: true,
    scheduledPostsEnabled: false,
    recurringScheduledPostsEnabled: false,
    search: { allTeams: false, files: false, archivedChannels: true },
    sharedChannelDMs: false,
  } as const;
  const eventAddress = { url: "", securePort: "443" };
  const url = "https://chat.example.test/prefix";
  const user = "u".repeat(26);
  const peer = "p".repeat(26);
  let sequence = 50;
  let limit: string | undefined;
  let mobile: string;
  const bodies = new Map<number, ArrayBuffer>();
  const requests: string[] = [];
  ipc.mockImplementation(async (command, input) => {
    const args = input as Record<string, unknown> | undefined;
    switch (command) {
      case "open_rest_connection":
        expect(args?.basePath).toBe(url);
        expect([user, peer]).toContain(args?.userId);
        return args?.userId === user ? 41 : 42;
      case "begin_workspace_policy_load":
        expect(args).toEqual({ rid: 41 });
        return 10;
      case "prepare_rest_request":
        expect(args).toEqual({ connection: 41 });
        return ++sequence;
      case "send_rest_request": {
        expect(args?.connection).toBe(41);
        expect(args?.method).toBe("GET");
        const request = String(args?.url);
        requests.push(request);
        const configuration =
          request === `${url}/api/v4/config/client?format=old`;
        if (!configuration)
          expect(request).toBe(`${url}/api/v4/license/client?format=old`);
        const response = configuration
          ? {
              CollapsedThreads: "always_on",
              EnableFileAttachments: "true",
              EnableFileSearch: "false",
              ...(limit !== undefined && { MinimumHashtagLength: "5" }),
              EnableMobileFileUpload: mobile,
              EnableEmailInvitations: mobile,
              EnableGuestAccounts: "true",
              MaxFileSize: limit,
              WebsocketURL: "",
              WebsocketSecurePort: "443",
            }
          : { IsLicensed: "true", Compliance: "true", GuestAccounts: "true" };
        const bytes = new TextEncoder().encode(JSON.stringify(response));
        const body = new ArrayBuffer(bytes.length);
        new Uint8Array(body).set(bytes);
        bodies.set(Number(args?.exchange), body);
        return { status: 200, headers: [], hasBody: true };
      }
      case "read_rest_body": {
        const id = Number(args?.exchange);
        const body = bodies.get(id);
        bodies.delete(id);
        return body ?? new ArrayBuffer(0);
      }
      case "store_workspace_policy":
        expect(args).toEqual({
          rid: 41,
          load: 10,
          server: stored,
          eventAddress,
        });
        return "sameInstallation";
      case "read_workspace_settings":
        return { server: stored, preferences: null };
      case "close_rest_connection":
        return undefined;
      default:
        throw Error(`Unexpected IPC command ${command}`);
    }
  });
  const account = await openAccountRestConnection(url, user);
  const other = await openAccountRestConnection(url, peer);
  const widthBefore = window.innerWidth;
  const platform = process.env.TAURI_ENV_PLATFORM;
  const routes: workspace.AccountEventRoute[] = [];
  const onRoute = (route: workspace.AccountEventRoute) => routes.push(route);
  const channel = { kind: "P", roles: "channel_user" };
  const check = roles.savedChannelPermissions(
    {
      systemRoles: "",
      definitions: [{ name: "channel_user", permissions: ["upload_file"] }],
    },
    "",
  );
  try {
    expect((await account.readWorkspaceSettings()).server).toEqual(stored);
    for (const [width, flag, bytes] of [
      [360, "false", "0"],
      [1200, "false", "9007199254740993"],
      [1200, "true", "9007199254740993"],
      [1200, "true", undefined],
    ] as const) {
      window.innerWidth = width;
      mobile = flag;
      limit = bytes;
      await expect(
        account.refreshWorkspaceServerPolicy(undefined, onRoute),
      ).resolves.toBe(true);
      const { server } = await account.readWorkspaceSettings();
      expect(server?.minimumHashtagLength).toBe(bytes === undefined ? 3 : 5);
      expect(server?.emailInvitationsEnabled).toBe(
        flag === "true" ? true : undefined,
      );
      expect(server?.guestInvitationsEnabled).toBe(
        flag === "true" ? true : undefined,
      );
      const kind = !bytes
        ? "unknown"
        : platform === "android" && flag === "false"
          ? "denied"
          : "allowed";
      const capability = channelUploadCapability(server, check, channel);
      expect(capability.kind).toBe(kind);
      if (capability.kind === "allowed")
        expect(capability.maxFileBytes).toBe(bytes);
      expect((await other.readWorkspaceSettings()).server).toEqual(stored);
    }
    expect(routes).toEqual(Array(4).fill("sameInstallation"));
    for (const path of ["config", "license"])
      expect(
        requests.filter(
          (request) => request === `${url}/api/v4/${path}/client?format=old`,
        ),
      ).toHaveLength(4);
  } finally {
    window.innerWidth = widthBefore;
    await account.close();
    await other.close();
  }
});

test("refreshes scheduling and weekly permission on each signed server", async () => {
  const sites = [
    { rid: 41, base: "https://north.example.test/mm", user: "a".repeat(26) },
    { rid: 42, base: "https://south.example.test/chat", user: "b".repeat(26) },
  ];
  const legacy = {
    collapsedThreads: "disabled",
    separateUnreads: false,
    userStatusesEnabled: true,
    nameFormat: "username",
    lockNameFormat: false,
  };
  const snapshots = new Map<
    number,
    typeof legacy & {
      scheduledPostsEnabled?: boolean;
      recurringScheduledPostsEnabled?: boolean;
    }
  >();
  const configs = [
    {
      ScheduledPosts: "true",
      IsLicensed: "true",
      FeatureFlagRecurringScheduledPosts: "true",
    },
    {
      ScheduledPosts: "true",
      IsLicensed: "false",
      FeatureFlagRecurringScheduledPosts: undefined,
    },
  ];
  const pending = new Map<number, ArrayBuffer>();
  const requests: [number, string][] = [];
  let sequence = 100;
  ipc.mockImplementation(async (command, input) => {
    const args = input as Record<string, unknown>;
    switch (command) {
      case "open_rest_connection": {
        const site = sites.find(({ base }) => base === args.basePath);
        expect(args.userId).toBe(site?.user);
        return site?.rid;
      }
      case "begin_workspace_policy_load":
      case "prepare_rest_request":
        return ++sequence;
      case "send_rest_request": {
        const rid = Number(args.connection);
        const index = sites.findIndex((site) => site.rid === rid);
        const { base } = sites[index];
        const {
          ScheduledPosts,
          IsLicensed,
          FeatureFlagRecurringScheduledPosts,
        } = configs[index];
        const configUrl = `${base}/api/v4/config/client?format=old`;
        const licenseUrl = `${base}/api/v4/license/client?format=old`;
        const url = String(args.url);
        expect(args.method).toBe("GET");
        expect([configUrl, licenseUrl]).toContain(url);
        requests.push([rid, url]);
        const body = await Response.json(
          url === configUrl
            ? { ScheduledPosts, FeatureFlagRecurringScheduledPosts }
            : { IsLicensed },
        ).arrayBuffer();
        pending.set(Number(args.exchange), body);
        return { status: 200, headers: [], hasBody: true };
      }
      case "read_rest_body": {
        const exchange = Number(args.exchange);
        const body = pending.get(exchange);
        pending.delete(exchange);
        return body ?? new ArrayBuffer(0);
      }
      case "store_workspace_policy":
        snapshots.set(Number(args.rid), args.server as typeof legacy);
        return "sameInstallation";
      case "read_workspace_settings":
        return {
          server: snapshots.get(Number(args.rid)) ?? legacy,
          preferences: null,
        };
      case "close_rest_connection":
        return undefined;
      default:
        throw Error(`Unexpected IPC command ${command}`);
    }
  });
  const [north, south] = await Promise.all(
    sites.map(({ base, user }) => openAccountRestConnection(base, user)),
  );
  try {
    expect((await north.readWorkspaceSettings()).server).toEqual(legacy);
    expect(requests).toHaveLength(0);
    await Promise.all([
      north.refreshWorkspaceServerPolicy(),
      south.refreshWorkspaceServerPolicy(),
    ]);
    expect(
      (await north.readWorkspaceSettings()).server?.scheduledPostsEnabled,
    ).toBe(true);
    expect(
      (await south.readWorkspaceSettings()).server?.scheduledPostsEnabled,
    ).toBe(false);
    expect(
      (await north.readWorkspaceSettings()).server
        ?.recurringScheduledPostsEnabled,
    ).toBe(true);
    expect(
      (await south.readWorkspaceSettings()).server
        ?.recurringScheduledPostsEnabled,
    ).toBe(false);

    configs[0].ScheduledPosts = "false";
    configs[0].FeatureFlagRecurringScheduledPosts = "false";
    configs[1].IsLicensed = "true";
    configs[1].FeatureFlagRecurringScheduledPosts = "true";
    await south.refreshWorkspaceServerPolicy();
    expect(
      (await south.readWorkspaceSettings()).server?.scheduledPostsEnabled,
    ).toBe(true);
    expect(
      (await north.readWorkspaceSettings()).server?.scheduledPostsEnabled,
    ).toBe(true);
    expect(
      (await south.readWorkspaceSettings()).server
        ?.recurringScheduledPostsEnabled,
    ).toBe(true);
    await north.refreshWorkspaceServerPolicy();
    expect(
      (await north.readWorkspaceSettings()).server?.scheduledPostsEnabled,
    ).toBe(false);
    expect(
      (await north.readWorkspaceSettings()).server
        ?.recurringScheduledPostsEnabled,
    ).toBe(false);
    for (const { rid, base } of sites) {
      expect(
        requests
          .filter(([id]) => id === rid)
          .map(([, url]) => url)
          .sort(),
      ).toEqual(
        ["config", "config", "license", "license"].map(
          (part) => `${base}/api/v4/${part}/client?format=old`,
        ),
      );
    }
  } finally {
    await Promise.all([north.close(), south.close()]);
  }
});

test.each(["newer", "abort", "close", "storage", "superseded"] as const)(
  "only delivers an accepted route and typing policy to the current account read (%s)",
  async (outcome) => {
    ipc.mockResolvedValueOnce(41);
    const account = await openAccountRestConnection(
      "https://chat.example.test/prefix",
      "u".repeat(26),
    );
    const config = vi
      .spyOn(workspace, "loadWorkspaceConfiguration")
      .mockResolvedValue({
        server: {
          collapsedThreads: "disabled",
          separateUnreads: false,
          nameFormat: "username",
          lockNameFormat: false,
          userStatusesEnabled: true,
          delayChannelAutocomplete: true,
          fileUpload: { kind: "enabled", maxFileBytes: "16" },
        },
        eventAddress: { url: "", securePort: "443" },
        typing: { enabled: true, intervalMs: "5000", maxMembers: "1000" },
      });
    const consumer = vi.fn();
    const abort = new AbortController();
    try {
      let release!: (route: workspace.AccountEventRoute | null) => void;
      let refuse!: (cause: string) => void;
      const pending = new Promise<workspace.AccountEventRoute | null>(
        (resolve, reject) => {
          release = resolve;
          refuse = reject;
        },
      );
      ipc.mockResolvedValueOnce(10).mockReturnValueOnce(pending);
      const first = account.refreshWorkspaceServerPolicy(
        abort.signal,
        consumer,
      );
      await vi.waitFor(() =>
        expect(ipc).toHaveBeenCalledWith("store_workspace_policy", {
          rid: 41,
          load: 10,
          server: expect.not.objectContaining({
            delayChannelAutocomplete: true,
          }),
          eventAddress: { url: "", securePort: "443" },
        }),
      );
      expect(consumer).not.toHaveBeenCalled();
      expect(account.composerTyping.enabled()).toBe(false);
      if (outcome === "newer") {
        config.mockResolvedValueOnce({
          server: {
            collapsedThreads: "disabled",
            separateUnreads: false,
            nameFormat: "username",
            lockNameFormat: false,
            userStatusesEnabled: true,
            fileUpload: { kind: "disabled" },
          },
          eventAddress: { url: "", securePort: "443" },
          typing: null,
        });
        ipc.mockResolvedValueOnce(11).mockResolvedValueOnce("unsupported");
        await expect(
          account.refreshWorkspaceServerPolicy(undefined, consumer),
        ).resolves.toBe(true);
      }
      if (outcome === "abort") abort.abort("left settings");
      if (outcome === "close") {
        ipc.mockResolvedValueOnce(undefined);
        await account.close();
      }
      if (outcome === "storage") refuse("invalid_directory");
      else release(outcome === "superseded" ? null : "sameInstallation");
      if (outcome === "abort")
        await expect(first).rejects.toBe("left settings");
      else if (outcome === "close")
        await expect(first).rejects.toBe("cancelled");
      else if (outcome === "storage")
        await expect(first).rejects.toBe("invalid_directory");
      else await expect(first).resolves.toBe(outcome === "newer");
      expect(consumer.mock.calls).toEqual(
        outcome === "newer" ? [["unsupported", null]] : [],
      );
      expect(account.composerTyping.enabled()).toBe(false);
      if (outcome !== "close") {
        ipc.mockResolvedValueOnce({
          preferences: null,
          server: {
            collapsedThreads: "disabled",
            separateUnreads: false,
            nameFormat: "username",
            lockNameFormat: false,
            userStatusesEnabled: true,
          },
        });
        expect(
          (await account.readWorkspaceSettings()).server?.fileUpload,
        ).toEqual(outcome === "newer" ? { kind: "disabled" } : undefined);
      }
    } finally {
      config.mockRestore();
    }
  },
);

test("discard an old profile picture even if its reader finishes after the account changes", async () => {
  const id = "p".repeat(26);
  const picture = { id, lastPictureUpdate: 7 };
  ipc.mockResolvedValueOnce(71);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    id,
  );
  let finish!: (value: Blob) => void;
  const read = vi.spyOn(pictures, "readProfileImage").mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  try {
    const old = account.readProfileImage(picture);
    await account.close();
    finish(new Blob(["old"]));
    await expect(old).rejects.toBe("cancelled");
    await expect(account.readProfileImage(picture)).rejects.toBe(
      "unknown_connection",
    );
    ipc.mockResolvedValueOnce(72);
    const next = await openAccountRestConnection(
      "https://chat.example.test",
      "a".repeat(26),
    );
    const fresh = new Blob(["new"]);
    read.mockResolvedValueOnce(fresh);
    await expect(next.readProfileImage(picture)).resolves.toBe(fresh);
    expect(read).toHaveBeenCalledTimes(2);
    await next.close();
  } finally {
    read.mockRestore();
  }
});

test("a signed channel link cannot finish in a replacement account", async () => {
  const userId = "u".repeat(26);
  const channelId = "c".repeat(26);
  ipc.mockResolvedValueOnce(73);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    userId,
  );
  let finish!: () => void;
  const hold = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const read = vi
    .spyOn(ChannelsApi.prototype, "getChannelRaw")
    .mockImplementation(async () => {
      await hold;
      return {
        raw: Response.json({}),
        value: async () => ({
          id: channelId,
          teamId: "t".repeat(26),
          name: "release",
          type: "O",
        }),
      };
    });
  try {
    const resolved = account.resolveConversationIdentifier({
      serverUrl: account.basePath,
      team: "team",
      kind: "conversation",
      route: "channels",
      identifier: channelId,
      postId: null,
    });
    expect(read).toHaveBeenCalledTimes(1);
    await account.close();
    ipc.mockResolvedValueOnce(74);
    const replacement = await openAccountRestConnection(
      account.basePath,
      "v".repeat(26),
    );
    await expect(
      replacement.resolveConversationIdentifier({
        serverUrl: replacement.basePath,
        team: "team",
        kind: "conversation",
        route: "channels",
        identifier: "replacement-room",
        postId: null,
      }),
    ).resolves.toEqual({ kind: "channel-name", name: "replacement-room" });
    finish();
    await expect(resolved).rejects.toBe("cancelled");
    expect(read).toHaveBeenCalledTimes(1);
    await replacement.close();
  } finally {
    finish();
    read.mockRestore();
  }
});

test("a signed team directory read stays scoped and discards membership after account close", async () => {
  const userId = "u".repeat(26);
  const teamId = "t".repeat(26);
  const missingId = "m".repeat(26);
  const profile = { id: userId, username: "person" };
  const visibleStatus = { emoji: "eyes", text: "Reviewing" };
  const missingStatus = { emoji: "wave", text: "Away" };
  const member = {
    teamId,
    userId,
    roles: "team_user",
    deleteAt: 0,
    explicitRoles: "",
    schemeAdmin: false,
    schemeGuest: false,
    schemeUser: true,
  };
  const page = { kind: "page", page: 0 } as const;
  const caller = new AbortController();
  ipc.mockResolvedValueOnce(45);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    userId,
  );
  const profiles = vi.spyOn(UsersApi.prototype, "getUsers").mockResolvedValue([
    {
      ...profile,
      updateAt: 100,
      props: { customStatus: JSON.stringify(visibleStatus) },
    },
    {
      id: missingId,
      username: "outside",
      updateAt: 100,
      props: { customStatus: JSON.stringify(missingStatus) },
    },
  ]);
  const members = vi.spyOn(TeamsApi.prototype, "getTeamMembersByIds");
  let finish!: (rows: (typeof member)[]) => void;
  const held = new Promise<(typeof member)[]>((resolve) => {
    finish = resolve;
  });
  members.mockResolvedValueOnce([member]).mockReturnValueOnce(held);
  ipc.mockResolvedValueOnce({ profiles: {}, usernames: {} });
  try {
    await expect(
      account.readTeamMemberDirectory(teamId, page),
    ).resolves.toMatchObject({
      members: [{ profile, role: { kind: "known", schemeAdmin: false } }],
      nextPage: null,
    });
    const status = accountProfilesFor(account.lifetime);
    expect(status.statusFor({ id: userId })).toMatchObject(visibleStatus);
    expect(status.statusFor({ id: missingId })).toBeNull();
    expect(ipc).toHaveBeenLastCalledWith("read_saved_profiles", {
      rid: 45,
      query: { ids: [userId], usernames: [] },
    });
    const pending = account.readTeamMemberDirectory(
      teamId,
      page,
      caller.signal,
    );
    await vi.waitFor(() => expect(members).toHaveBeenCalledTimes(2));
    expect(profiles).toHaveBeenNthCalledWith(
      2,
      { inTeam: teamId, active: true, page: 0, perPage: 100 },
      { signal: expect.any(AbortSignal) },
    );
    expect(members).toHaveBeenNthCalledWith(
      2,
      { teamId, requestBody: [userId, missingId] },
      profiles.mock.calls[1][1],
    );
    await account.close();
    expect(members.mock.calls[1][1]).toMatchObject({
      signal: { aborted: true },
    });
    finish([member]);
    await expect(pending).rejects.toBe("cancelled");
    await expect(account.readTeamMemberDirectory(teamId, page)).rejects.toBe(
      "unknown_connection",
    );
  } finally {
    finish([member]);
    profiles.mockRestore();
    members.mockRestore();
  }
});

test.each([true, false])(
  "a new connection rechecks a saved team profile refusal without custom status (restored: %s)",
  async (restored) => {
    const userId = "u".repeat(26);
    const teamId = "t".repeat(26);
    const id = "a".repeat(26);
    const listed = { id, username: "listed", updateAt: 100 };
    const fresh = { id, username: "confirmed", updateAt: 101 };
    const role = { kind: "hidden" };
    ipc.mockResolvedValueOnce(45);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      userId,
    );
    const authors = accountProfilesFor(account.lifetime);
    expect(authors.isDenied(id)).toBe(false);
    const profiles = vi
      .spyOn(UsersApi.prototype, "getUsers")
      .mockResolvedValue([listed]);
    const members = vi
      .spyOn(TeamsApi.prototype, "getTeamMembersByIds")
      .mockResolvedValue([
        {
          teamId,
          userId: id,
          roles: "",
          deleteAt: -1,
          explicitRoles: "",
          schemeAdmin: false,
          schemeGuest: false,
          schemeUser: false,
        },
      ]);
    const exact = vi.spyOn(UsersApi.prototype, "getUserRaw");
    if (restored)
      exact.mockResolvedValue({
        raw: new Response(),
        value: async () => fresh,
      });
    else
      exact.mockRejectedValue(
        new ResponseError(new Response(null, { status: 403 })),
      );
    const confirmed = { ...channelProfile(fresh), nameObservation: "13" };
    ipc
      .mockResolvedValueOnce({
        profiles: {},
        usernames: {},
        visibility: { [id]: { grantedThrough: "0", deniedThrough: "12" } },
      })
      .mockResolvedValueOnce(13)
      .mockResolvedValueOnce({
        observation: "13",
        profiles: restored ? [confirmed] : [],
        visibility: {
          [id]: restored
            ? { grantedThrough: "13", deniedThrough: "12" }
            : { grantedThrough: "0", deniedThrough: "13" },
        },
      });
    try {
      await expect(
        account.readTeamMemberDirectory(teamId, { kind: "page", page: 0 }),
      ).resolves.toMatchObject({ members: [{ profile: { id }, role }] });
      expect(exact).toHaveBeenCalledExactlyOnceWith(
        { userId: id },
        { signal: expect.any(AbortSignal) },
      );
      expect(ipc).toHaveBeenNthCalledWith(2, "read_saved_profiles", {
        rid: 45,
        query: { ids: [id], usernames: [] },
      });
      expect(authors.confirmed(id)).toEqual(restored ? confirmed : null);
      expect(authors.isDenied(id)).toBe(!restored);
    } finally {
      exact.mockRestore();
      members.mockRestore();
      profiles.mockRestore();
      await account.close();
    }
  },
);

test("the signed team invite link keeps the account installation prefix and rereads the current code", async () => {
  const teamId = "t".repeat(26);
  const inviteId = "i".repeat(26);
  const team = { id: teamId, deleteAt: 0, inviteId };
  const installation = "https://chat.example.test/install";
  ipc.mockResolvedValueOnce(45);
  const account = await openAccountRestConnection(installation, "u".repeat(26));
  const read = vi
    .spyOn(TeamsApi.prototype, "getTeam")
    .mockResolvedValueOnce(team)
    .mockResolvedValueOnce({ ...team, inviteId: "" })
    .mockResolvedValueOnce({ ...team, groupConstrained: true })
    .mockResolvedValueOnce({ ...team, deleteAt: 90 })
    .mockResolvedValueOnce({ ...team, id: "z".repeat(26) })
    .mockResolvedValueOnce({ ...team, inviteId: "invalid/code" });
  try {
    await expect(account.readTeamInviteLink(teamId)).resolves.toBe(
      `${installation}/signup_user_complete/?id=${inviteId}`,
    );
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(account.readTeamInviteLink(teamId)).resolves.toBeNull();
    }
    await expect(account.readTeamInviteLink(teamId)).rejects.toThrow(
      "Unexpected Mattermost team invite response.",
    );
    await expect(account.readTeamInviteLink(teamId)).rejects.toThrow(
      "Invalid Mattermost team invite code.",
    );
    expect(read).toHaveBeenCalledTimes(6);
    for (const [request, options] of read.mock.calls) {
      expect(request).toEqual({ teamId });
      expect(options).toEqual({ signal: expect.any(AbortSignal) });
    }
    expect(ipc.mock.calls.map(([command]) => command)).toEqual([
      "open_rest_connection",
    ]);
    let respond!: (result: typeof team) => void;
    read.mockReturnValueOnce(new Promise((resolve) => (respond = resolve)));
    const caller = new AbortController();
    const reason = new Error("The team menu closed");
    const request = account.readTeamInviteLink(teamId, caller.signal);
    caller.abort(reason);
    respond(team);
    await expect(request).rejects.toBe(reason);
  } finally {
    read.mockRestore();
    await account.close();
  }
});

test("the signed team invite read awaits native cleanup before rejecting an HTTP refusal", async () => {
  let confirmCancellation!: () => void;
  const cancelled = new Promise<void>((complete) => {
    confirmCancellation = complete;
  });
  const rejection = vi.fn((error: unknown) => error);
  ipc.mockImplementation(async (command) => {
    switch (command) {
      case "open_rest_connection":
        return 9;
      case "prepare_rest_request":
        return 27;
      case "send_rest_request":
        return { status: 403, headers: [], hasBody: true };
      case "cancel_rest_request":
        return cancelled;
      case "close_rest_connection":
        return;
      default:
        throw Error(command);
    }
  });
  const account = await openAccountRestConnection(
    "https://chat.example.test/team",
    "a".repeat(26),
  );
  const response = account.readTeamInviteLink("t".repeat(26)).catch(rejection);
  try {
    await vi.waitFor(() =>
      expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
        connection: 9,
        exchange: 27,
      }),
    );
    expect(rejection).not.toHaveBeenCalled();
    confirmCancellation();
    expect(await response).toMatchObject({ response: { status: 403 } });
  } finally {
    confirmCancellation();
    await response;
    await account.close();
  }
});

test("the signed account rotates an invite once and preserves uncertain outcomes", async () => {
  const teamId = "t".repeat(26);
  ipc.mockResolvedValueOnce(45);
  const account = await openAccountRestConnection(
    "https://chat.example.test/install",
    "u".repeat(26),
  );
  const inviteId = "i".repeat(26);
  const reply = (id: string, inviteId?: string) => ({
    raw: new Response(null),
    async value() {
      return { id, inviteId };
    },
  });
  const replyError = (status: number, id = "fixture.error") =>
    new ResponseError(Response.json({ id, status_code: status }, { status }));
  const write = vi
    .spyOn(TeamsApi.prototype, "regenerateTeamInviteIdRaw")
    .mockResolvedValueOnce(reply(teamId, inviteId))
    .mockResolvedValueOnce(reply("x".repeat(26), inviteId))
    .mockResolvedValueOnce(reply(teamId))
    .mockResolvedValueOnce(reply(teamId, "invalid-code"))
    .mockRejectedValueOnce(replyError(503))
    .mockRejectedValueOnce(replyError(400))
    .mockRejectedValueOnce(replyError(403))
    .mockRejectedValueOnce(replyError(404, "app.team.get.find.app_error"))
    .mockRejectedValueOnce(replyError(400, "app.team.update.find.app_error"))
    .mockRejectedValueOnce(replyError(401));
  try {
    await expect(account.regenerateTeamInviteLink(teamId)).resolves.toEqual({
      kind: "applied",
      url: `https://chat.example.test/install/signup_user_complete/?id=${inviteId}`,
    });
    for (let attempt = 0; attempt < 5; attempt++) {
      await expect(account.regenerateTeamInviteLink(teamId)).resolves.toEqual({
        kind: "unconfirmed",
      });
    }
    for (const status of [403, 404, 400]) {
      await expect(
        account.regenerateTeamInviteLink(teamId),
      ).resolves.toMatchObject({ kind: "refused", refusal: { status } });
    }
    await expect(account.regenerateTeamInviteLink(teamId)).resolves.toEqual({
      kind: "unauthorized",
    });
    expect(write).toHaveBeenCalledTimes(10);
    expect(ipc.mock.calls.map(([command]) => command)).toEqual([
      "open_rest_connection",
    ]);
    const caller = new AbortController();
    let respond!: (result: ReturnType<typeof reply>) => void;
    write.mockReturnValueOnce(new Promise((resolve) => (respond = resolve)));
    const pending = account.regenerateTeamInviteLink(teamId, caller.signal);
    const reason = new Error("Account switched");
    caller.abort(reason);
    respond(reply(teamId, inviteId));
    await expect(pending).rejects.toBe(reason);
    await expect(
      account.regenerateTeamInviteLink("invalid/id"),
    ).rejects.toThrow(TypeError);
    expect(write).toHaveBeenCalledTimes(11);
    for (const [request, options] of write.mock.calls) {
      expect(request).toEqual({ teamId });
      expect(options).toEqual({ signal: expect.any(AbortSignal) });
    }
  } finally {
    write.mockRestore();
    await account.close();
  }
});

test("the signed account writes only changed access fields, including an explicit empty domain list", async () => {
  const teamId = "t".repeat(26);
  ipc.mockResolvedValueOnce(45);
  const account = await openAccountRestConnection(
    "https://chat.example.test/install",
    "u".repeat(26),
  );
  const original = { allowOpenInvite: false, allowedDomains: "example.test" };
  const inviteId = "i".repeat(26);
  const invitationUrl = `https://chat.example.test/install/signup_user_complete/?id=${inviteId}`;
  const rawTeam = {
    id: teamId,
    delete_at: 0,
    allow_open_invite: false,
    allowed_domains: "example.test",
    group_constrained: true,
  };
  const reply = (raw: unknown) =>
    new JSONApiResponse(Response.json(raw), TeamFromJSON);
  const read = vi
    .spyOn(TeamsApi.prototype, "getTeamRaw")
    .mockResolvedValueOnce(reply({ ...rawTeam, invite_id: inviteId }))
    .mockResolvedValueOnce(reply({ ...rawTeam, policy_enforced: true }))
    .mockResolvedValueOnce(reply({ ...rawTeam, group_constrained: null }))
    .mockResolvedValueOnce(
      reply({ ...rawTeam, group_constrained: false, invite_id: inviteId }),
    )
    .mockResolvedValueOnce(reply({ ...rawTeam, allowed_domains: null }))
    .mockResolvedValueOnce(reply({ ...rawTeam, allowed_domains: undefined }))
    .mockResolvedValueOnce(reply({ ...rawTeam, policy_enforced: null }));
  const write = vi.spyOn(TeamsApi.prototype, "patchTeamRaw");
  try {
    await expect(account.readTeamAccess(teamId)).resolves.toEqual({
      ...original,
      groupConstrained: true,
      policyEnforced: false,
    });
    await expect(account.readTeamAccess(teamId)).resolves.toEqual({
      ...original,
      groupConstrained: true,
      policyEnforced: true,
    });
    await expect(account.readTeamAccess(teamId)).resolves.toEqual({
      ...original,
      groupConstrained: false,
      policyEnforced: false,
    });
    await expect(account.readTeamAccess(teamId)).resolves.toEqual({
      ...original,
      groupConstrained: false,
      policyEnforced: false,
      invitationUrl,
    });
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(account.readTeamAccess(teamId)).rejects.toThrow(TypeError);
    }
    await expect(
      account.patchTeamAccess(teamId, original, original),
    ).resolves.toEqual({ kind: "unchanged" });
    expect(write).not.toHaveBeenCalled();
    write.mockResolvedValueOnce(reply({ ...rawTeam, allowed_domains: "" }));
    await expect(
      account.patchTeamAccess(teamId, original, {
        ...original,
        allowedDomains: "",
      }),
    ).resolves.toEqual({ kind: "applied" });
    const open = { ...original, allowOpenInvite: true };
    write.mockResolvedValueOnce(reply({ ...rawTeam, allow_open_invite: true }));
    await expect(
      account.patchTeamAccess(teamId, original, open),
    ).resolves.toEqual({ kind: "applied" });
    const cleared = { allowOpenInvite: false, allowedDomains: "" };
    const receipt = {
      ...rawTeam,
      allow_open_invite: false,
      allowed_domains: "",
      group_constrained: false,
      invite_id: inviteId,
    };
    write.mockResolvedValueOnce(reply(receipt));
    await expect(
      account.patchTeamAccess(teamId, open, cleared),
    ).resolves.toEqual({ kind: "applied", invitationUrl });
    expect(write.mock.calls.map(([request]) => request)).toEqual([
      { teamId, patchTeamRequest: { allowedDomains: "" } },
      { teamId, patchTeamRequest: { allowOpenInvite: true } },
      {
        teamId,
        patchTeamRequest: { allowOpenInvite: false, allowedDomains: "" },
      },
    ]);
    await expect(
      account.patchTeamAccess(teamId, original, original, AbortSignal.abort()),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(write).toHaveBeenCalledTimes(3);
    for (const invalid of [
      { ...receipt, allow_open_invite: true },
      rawTeam,
      { ...receipt, allow_open_invite: undefined },
      { ...receipt, allowed_domains: undefined },
      { ...receipt, id: "x".repeat(26) },
      { ...receipt, delete_at: 1 },
    ]) {
      write.mockResolvedValueOnce(reply(invalid));
      await expect(
        account.patchTeamAccess(teamId, open, cleared),
      ).resolves.toEqual({ kind: "unconfirmed" });
    }
    for (const [status, code] of [
      [403, "api.context.permissions.app_error"],
      [404, "app.team.get.find.app_error"],
      [400, "app.team.update.find.app_error"],
    ] as const) {
      write.mockRejectedValueOnce(
        new ResponseError(
          Response.json({ id: code, status_code: status }, { status }),
        ),
      );
      await expect(
        account.patchTeamAccess(teamId, original, open),
      ).resolves.toMatchObject({
        kind: "refused",
        refusal: { status, code },
      });
    }
    write.mockRejectedValueOnce(
      new ResponseError(
        Response.json(
          {
            id: "api.team.update_restricted_domains.mismatch.app_error",
            status_code: 400,
          },
          { status: 400 },
        ),
      ),
    );
    await expect(
      account.patchTeamAccess(teamId, original, open),
    ).resolves.toEqual({ kind: "invalid-domains" });
    write.mockRejectedValueOnce(
      new ResponseError(
        Response.json(
          { id: "fixture.error", status_code: 503 },
          { status: 503 },
        ),
      ),
    );
    await expect(
      account.patchTeamAccess(teamId, original, open),
    ).resolves.toEqual({
      kind: "unconfirmed",
    });
    expect(read).toHaveBeenCalledTimes(7);
    for (const [request, options] of read.mock.calls) {
      expect(request).toEqual({ teamId });
      expect(options).toEqual({ signal: expect.any(AbortSignal) });
    }
  } finally {
    read.mockRestore();
    write.mockRestore();
    await account.close();
  }
});

test("switching the signed account off cancels the scoped team candidate read and batch addition", async () => {
  const teamId = "t".repeat(26);
  const userId = "a".repeat(26);
  ipc.mockResolvedValueOnce(45);
  const account = await openAccountRestConnection(
    "https://chat.example.test/team",
    "v".repeat(26),
  );
  let releaseTeam!: (value: {
    id: string;
    deleteAt: number;
    allowOpenInvite: boolean;
  }) => void;
  const team = vi.spyOn(TeamsApi.prototype, "getTeam").mockReturnValueOnce(
    new Promise((resolve) => {
      releaseTeam = resolve;
    }),
  );
  const candidates = vi.spyOn(UsersApi.prototype, "searchUsers");
  const batch = vi
    .spyOn(TeamsApi.prototype, "addTeamMembersRaw")
    .mockResolvedValueOnce({
      raw: new Response(null, { status: 201 }),
      value: async () => [
        { userId, member: { teamId, userId, deleteAt: 0 }, error: null },
      ],
    });
  try {
    const request = account.searchTeamMemberCandidates(teamId, "vera");
    void request.catch(() => {});
    await expect(
      account.addTeamMembers(teamId, [userId]),
    ).resolves.toMatchObject({ kind: "results" });
    expect(batch).toHaveBeenCalledExactlyOnceWith(
      {
        teamId,
        graceful: true,
        addTeamMemberRequest: [{ teamId, userId }],
      },
      { signal: expect.any(AbortSignal) },
    );
    const closing = account.close();
    releaseTeam({ id: teamId, deleteAt: 0, allowOpenInvite: true });
    await expect(request).rejects.toBeDefined();
    await closing;
    expect(candidates).not.toHaveBeenCalled();
    await expect(
      account.addTeamMembers(teamId, [userId]),
    ).rejects.toBeDefined();
    expect(batch).toHaveBeenCalledOnce();
  } finally {
    await account.close();
    team.mockRestore();
    candidates.mockRestore();
    batch.mockRestore();
  }
});

test.each(["member", "guest"] as const)(
  "returns a normalized signed %s invitation receipt through native REST",
  async (kind) => {
    const teamId = "t".repeat(26);
    const channelId = "c".repeat(26);
    const base = "https://chat.example.test/team";
    const address = "lin@example.test";
    const bytes = new TextEncoder().encode(
      JSON.stringify([{ email: address, error: null }]),
    );
    const response = new ArrayBuffer(bytes.length);
    new Uint8Array(response).set(bytes);
    ipc
      .mockResolvedValueOnce(9)
      .mockResolvedValueOnce(27)
      .mockResolvedValueOnce({ status: 200, headers: [], hasBody: true })
      .mockResolvedValueOnce(response)
      .mockResolvedValueOnce(new ArrayBuffer(0));
    const account = await openAccountRestConnection(base, "v".repeat(26));
    const guest = kind === "guest";
    try {
      const emails = [" Lin@Example.test "];
      const invitation = guest
        ? account.inviteTeamGuests(teamId, [channelId], emails)
        : account.inviteTeamEmails(teamId, emails);
      await expect(invitation).resolves.toEqual({
        kind: "results",
        results: new Map([[address, "accepted"]]),
      });
      const route = guest ? "invite-guests/email" : "invite/email";
      expect(ipc).toHaveBeenNthCalledWith(
        3,
        "send_rest_request",
        expect.objectContaining({
          connection: 9,
          exchange: 27,
          method: "POST",
          url: `${base}/api/v4/teams/${teamId}/${route}?graceful=true`,
          body: JSON.stringify({
            emails: [address],
            ...(guest ? { channels: [channelId] } : {}),
          }),
        }),
      );
      expect(ipc).toHaveBeenCalledTimes(5);
    } finally {
      await account.close();
    }
  },
);

test.each([
  ["caller", "member addition"],
  ["caller", "email invitation"],
  ["account closure", "email invitation"],
  ["account closure without a caller signal", "email invitation"],
] as const)(
  "%s cancels one dispatched signed team %s",
  async (action, kind) => {
    const teamId = "t".repeat(26);
    const userId = "a".repeat(26);
    const base = "https://chat.example.test/team";
    const caller = new AbortController();
    const reason = new Error("team invitation dismissed");
    let release!: (response: unknown) => void;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    ipc.mockImplementation(async (command) => {
      switch (command) {
        case "open_rest_connection":
          return 9;
        case "prepare_rest_request":
          return 27;
        case "send_rest_request":
          return held;
        case "cancel_rest_request":
        case "close_rest_connection":
          return;
        default:
          throw Error(command);
      }
    });
    const account = await openAccountRestConnection(base, "v".repeat(26));
    const pending =
      kind === "member addition"
        ? account.addTeamMembers(teamId, [userId], caller.signal)
        : account.inviteTeamEmails(
            teamId,
            ["anna@example.test"],
            action === "account closure without a caller signal"
              ? undefined
              : caller.signal,
          );
    const route = kind === "member addition" ? "members/batch" : "invite/email";
    void pending.catch(() => {});
    try {
      await vi.waitFor(() =>
        expect(ipc).toHaveBeenCalledWith(
          "send_rest_request",
          expect.objectContaining({
            exchange: 27,
            method: "POST",
            url: `${base}/api/v4/teams/${teamId}/${route}?graceful=true`,
          }),
        ),
      );
      if (action === "caller") caller.abort(reason);
      else await account.close();
      await vi.waitFor(() =>
        expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
          connection: 9,
          exchange: 27,
        }),
      );
      await expect(pending).rejects.toBe(
        action === "caller" ? reason : "cancelled",
      );
      expect(
        ipc.mock.calls.filter(([command]) => command === "send_rest_request"),
      ).toHaveLength(1);
    } finally {
      release({
        status: kind === "member addition" ? 201 : 200,
        headers: [],
        hasBody: false,
      });
      await account.close();
    }
  },
);

test("closing an account aborts a pending private roster before the next request", async () => {
  ipc.mockResolvedValueOnce(45);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "m".repeat(26),
  );
  const channelId = "c".repeat(26);
  let finish!: () => void;
  const block = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let signal: AbortSignal | undefined;
  const readChannel = vi
    .spyOn(ChannelsApi.prototype, "getChannel")
    .mockImplementation(async (_query, init) => {
      if (typeof init === "object") signal = init.signal ?? undefined;
      await block;
      return { id: channelId, type: "G", teamId: "", deleteAt: 0 };
    });
  const members = vi.spyOn(ChannelsApi.prototype, "getChannelMembers");
  try {
    const started = account.readPrivateConversationRoster(channelId);
    expect(readChannel).toHaveBeenCalledOnce();
    await account.close();
    expect(signal?.aborted).toBe(true);
    finish();
    await expect(started).rejects.toBe("cancelled");
    expect(members).not.toHaveBeenCalled();
    await expect(account.readPrivateConversationRoster(channelId)).rejects.toBe(
      "unknown_connection",
    );
  } finally {
    readChannel.mockRestore();
    members.mockRestore();
  }
});

test("fresh composer preferences read only the signed account endpoint and returns the stored snapshot", async () => {
  const userId = "a".repeat(26);
  const basePath = "https://chat.example.test/mm";
  const retained = {
    formattingBarHidden: { post: true, comment: false, edit: false },
    emojiTone: "1F3FF",
  };
  ipc
    .mockResolvedValueOnce(18)
    .mockResolvedValueOnce(27)
    .mockResolvedValueOnce("superseded")
    .mockResolvedValueOnce(retained);
  const owner = await openAccountRestConnection(basePath, userId);
  const read = vi
    .spyOn(PreferencesApi.prototype, "getPreferences")
    .mockResolvedValueOnce([
      { userId, category: "advanced_text_editor", name: "post", value: "true" },
      { userId, category: "emoji", name: "emoji_skintone", value: "1F3FB" },
    ]);
  const write = vi.spyOn(PreferencesApi.prototype, "updatePreferencesRaw");
  const team = vi.spyOn(TeamsApi.prototype, "getTeamsForUser");
  const memberships = vi.spyOn(TeamsApi.prototype, "getTeamMembersForUser");
  try {
    await expect(owner.refreshComposerPreferences()).resolves.toEqual(retained);
    expect(read).toHaveBeenCalledExactlyOnceWith(
      { userId: "me" },
      { signal: expect.any(AbortSignal) },
    );
    expect(ipc.mock.calls.slice(1)).toEqual([
      ["begin_composer_preferences_read", { rid: 18 }],
      [
        "begin_composer_preference_write",
        { rid: 18, change: { kind: "recoverRecentSchedule" } },
      ],
      [
        "store_composer_preferences_read",
        {
          rid: 18,
          load: 27,
          preferences: {
            formattingBarHidden: { post: true, comment: false, edit: false },
            emojiTone: "1F3FB",
            recentSchedule: null,
          },
        },
      ],
    ]);
    expect(write).not.toHaveBeenCalled();
    expect(team).not.toHaveBeenCalled();
    expect(memberships).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
    write.mockRestore();
    team.mockRestore();
    memberships.mockRestore();
  }
});

test("a known newer manual choice skips both the preference PUT and native publication", async () => {
  const basePath = "https://chat.example.test/mm";
  const userId = "a".repeat(26);
  const choice = {
    scheduledAt: 1_900_000_000_000,
    updatedAt: 1_800_000_000_005,
  };
  ipc.mockResolvedValueOnce(18).mockResolvedValueOnce("superseded");
  const owner = await openAccountRestConnection(basePath, userId);
  const write = vi.spyOn(PreferencesApi.prototype, "updatePreferencesRaw");
  try {
    await expect(owner.rememberRecentManualSchedule(choice)).resolves.toBe(
      "superseded",
    );
    expect(ipc.mock.calls.slice(1)).toEqual([
      [
        "begin_composer_preference_write",
        {
          rid: 18,
          change: { kind: "recentSchedule", choice },
        },
      ],
    ]);
    expect(write).not.toHaveBeenCalled();
  } finally {
    write.mockRestore();
    await owner.close();
  }
});

test("a delayed local reservation does not send a choice the other window retired", async () => {
  const userId = "a".repeat(26);
  const base = "https://chat.example.test/mm";
  const choice = {
    scheduledAt: 1_940_000_000_000,
    updatedAt: 1_780_000_000_001,
  };
  const newer = {
    scheduledAt: 1_945_000_000_000,
    updatedAt: 1_780_000_000_002,
  };
  const reservation = 31;
  let reserved!: () => void;
  let allowWriter!: () => void;
  const ready = new Promise<void>((resolve) => {
    reserved = resolve;
  });
  const held = new Promise<void>((resolve) => {
    allowWriter = resolve;
  });
  let windowId = 17;
  const trace: string[] = [];
  let pending = true;
  let bound = false;
  ipc.mockImplementation(async (command, args) => {
    switch (command) {
      case "open_rest_connection":
        return ++windowId;
      case "begin_composer_preference_write":
        if ((args as { rid: number }).rid === 19) return null;
        reserved();
        await held;
        return { reservation, choice, action: "write" };
      case "begin_composer_preferences_read":
        return 27;
      case "store_composer_preferences_read":
        trace.push("catalog");
        pending = false;
        return (args as { preferences: unknown }).preferences;
      case "prepare_rest_request":
        bound =
          (args as { composerPreferenceReservation?: number })
            .composerPreferenceReservation === reservation;
        return 35;
      case "send_rest_request":
        if (bound && !pending) throw "superseded_preference";
        trace.push("PUT");
        return {
          status: 200,
          headers: [["content-type", "application/json"]],
          hasBody: true,
        };
      case "read_rest_body": {
        const ack = new TextEncoder().encode('{"status":"OK"}').buffer;
        if (trace.at(-1) === "body") return new ArrayBuffer(0);
        trace.push("body");
        return ack;
      }
      case "store_composer_preference":
        return true;
    }
  });
  const read = vi
    .spyOn(PreferencesApi.prototype, "getPreferences")
    .mockResolvedValue([
      {
        userId,
        category: "scheduled_posts",
        name: "recently_used_custom_time",
        value: JSON.stringify({
          timestamp: newer.scheduledAt,
          update_at: newer.updatedAt,
        }),
      },
    ]);
  const sending = await openAccountRestConnection(base, userId);
  const catalog = await openAccountRestConnection(base, userId);
  try {
    const operation = sending.rememberRecentManualSchedule(choice);
    await ready;
    await expect(catalog.refreshComposerPreferences()).resolves.toMatchObject({
      recentSchedule: newer,
    });
    allowWriter();
    const result = await operation;
    expect(trace).toEqual(["catalog"]);
    expect(result).toBe("superseded");
  } finally {
    allowWriter();
    await Promise.all([sending.close(), catalog.close()]);
    read.mockRestore();
  }
});

test.each([true, false])(
  "an explicit manual preference check uses its observation only when native publication accepts it (%s)",
  async (published) => {
    const userId = "a".repeat(26);
    const choice = {
      scheduledAt: 1_940_000_000_000,
      updatedAt: 1_780_000_000_001,
    };
    const observed = {
      scheduledAt: choice.scheduledAt + 60_000,
      updatedAt: choice.updatedAt + 1,
    };
    ipc
      .mockResolvedValueOnce(18)
      .mockResolvedValueOnce({ reservation: 31, choice, action: "check" })
      .mockResolvedValueOnce(published);
    const owner = await openAccountRestConnection(
      "https://chat.example.test/mm",
      userId,
    );
    const get = vi
      .spyOn(PreferencesApi.prototype, "getPreferences")
      .mockResolvedValue([
        {
          userId,
          category: "scheduled_posts",
          name: "recently_used_custom_time",
          value: JSON.stringify({
            timestamp: observed.scheduledAt,
            update_at: observed.updatedAt,
          }),
        },
      ]);
    const put = vi.spyOn(PreferencesApi.prototype, "updatePreferencesRaw");
    try {
      await expect(owner.rememberRecentManualSchedule(choice)).resolves.toBe(
        published ? "superseded" : "unconfirmed",
      );
      expect(get).toHaveBeenCalledExactlyOnceWith(
        { userId: "me" },
        { signal: expect.any(AbortSignal) },
      );
      expect(put).not.toHaveBeenCalled();
      expect(ipc.mock.calls.slice(1)).toEqual([
        [
          "begin_composer_preference_write",
          { rid: 18, change: { kind: "recentSchedule", choice } },
        ],
        ["store_composer_preference", { rid: 18, reservation: 31, observed }],
        ["end_composer_preference_write", { rid: 18, reservation: 31 }],
      ]);
    } finally {
      get.mockRestore();
      put.mockRestore();
      await owner.close();
    }
  },
);

test.each(["same", "tied"] as const)(
  "a signed preference check confirms only the requested deadline (%s)",
  async (selection) => {
    const userId = "a".repeat(26);
    const choice = {
      scheduledAt: 1_940_000_000_000,
      updatedAt: 1_780_000_000_001,
    };
    const wanted =
      selection === "same"
        ? choice
        : { ...choice, scheduledAt: choice.scheduledAt + 60_000 };
    ipc
      .mockResolvedValueOnce(18)
      .mockResolvedValueOnce({ reservation: 31, choice, action: "check" })
      .mockResolvedValueOnce(true);
    const owner = await openAccountRestConnection(
      "https://chat.example.test/mm",
      userId,
    );
    const get = vi
      .spyOn(PreferencesApi.prototype, "getPreferences")
      .mockResolvedValue([
        {
          userId,
          category: "scheduled_posts",
          name: "recently_used_custom_time",
          value: JSON.stringify({
            timestamp: choice.scheduledAt,
            update_at: choice.updatedAt,
          }),
        },
      ]);
    const put = vi.spyOn(PreferencesApi.prototype, "updatePreferencesRaw");
    try {
      await expect(owner.rememberRecentManualSchedule(wanted)).resolves.toBe(
        selection === "same" ? "confirmed" : "superseded",
      );
      expect(get).toHaveBeenCalledExactlyOnceWith(
        { userId: "me" },
        { signal: expect.any(AbortSignal) },
      );
      expect(put).not.toHaveBeenCalled();
      expect(ipc).toHaveBeenCalledWith("store_composer_preference", {
        rid: 18,
        reservation: 31,
        observed: choice,
      });
    } finally {
      get.mockRestore();
      put.mockRestore();
      await owner.close();
    }
  },
);

test.each(["composer", "directory", "discarded directory"] as const)(
  "cold %s refresh reads the newer signed choice before any recovery PUT",
  async (entry) => {
    const userId = "a".repeat(26);
    const choice = {
      scheduledAt: 1_940_000_000_000,
      updatedAt: 1_780_000_000_001,
    };
    const newer = {
      scheduledAt: choice.scheduledAt + 60_000,
      updatedAt: choice.updatedAt + 1,
    };
    const order: string[] = [];
    ipc.mockImplementation(async (command, args) => {
      switch (command) {
        case "open_rest_connection":
          return 18;
        case "begin_composer_preferences_read":
        case "begin_team_directory_load":
          return 27;
        case "begin_composer_preference_write":
          order.push("reserve");
          return { reservation: 31, choice, action: "readBeforeWrite" };
        case "store_composer_preferences_read":
        case "store_team_directory": {
          order.push("publish");
          const input = (args as { preferences: unknown }).preferences;
          const preferences =
            command === "store_team_directory"
              ? (input as { composerPreferences: unknown }).composerPreferences
              : input;
          expect(preferences).toMatchObject({
            recentSchedule: newer,
            emojiTone: "1F3FB",
          });
          return command === "store_team_directory"
            ? entry !== "discarded directory"
            : preferences;
        }
        case "store_composer_preference":
          order.push("authorize");
          expect(args).toEqual({
            rid: 18,
            reservation: 31,
            authorizeRecovery: true,
            observed: newer,
          });
          return false;
        case "end_composer_preference_write":
          order.push("release");
          break;
      }
    });
    const owner = await openAccountRestConnection(
      "https://chat.example.test/mm",
      userId,
    );
    const read = vi
      .spyOn(PreferencesApi.prototype, "getPreferences")
      .mockImplementation(async () => {
        order.push("GET");
        return [
          {
            userId,
            category: "scheduled_posts",
            name: "recently_used_custom_time",
            value: JSON.stringify({
              timestamp: newer.scheduledAt,
              update_at: newer.updatedAt,
            }),
          },
          { userId, category: "emoji", name: "emoji_skintone", value: "1F3FB" },
        ];
      });
    const put = vi.spyOn(PreferencesApi.prototype, "updatePreferencesRaw");
    const teams = vi
      .spyOn(TeamsApi.prototype, "getTeamsForUser")
      .mockResolvedValue([]);
    const memberships = vi
      .spyOn(TeamsApi.prototype, "getTeamMembersForUser")
      .mockResolvedValue([]);
    try {
      if (entry !== "composer")
        await expect(owner.refreshJoinedTeams()).resolves.toBe(
          entry === "directory",
        );
      else
        await expect(owner.refreshComposerPreferences()).resolves.toMatchObject(
          {
            recentSchedule: newer,
            emojiTone: "1F3FB",
          },
        );
      await vi.waitFor(() =>
        expect(order).toEqual([
          "reserve",
          "GET",
          "publish",
          ...(entry === "discarded directory" ? [] : ["authorize"]),
          "release",
        ]),
      );
      expect(read).toHaveBeenCalledOnce();
      expect(put).not.toHaveBeenCalled();
    } finally {
      await owner.close();
      for (const mock of [read, put, teams, memberships]) mock.mockRestore();
    }
  },
);

test.each(["lost", "accepted", "overtaken"] as const)(
  "the signed catalog returns while a recovery PUT is pending (%s response)",
  async (outcome) => {
    const userId = "a".repeat(26);
    const choice = {
      scheduledAt: 1_940_000_000_000,
      updatedAt: 1_780_000_000_001,
    };
    const order: string[] = [];
    ipc.mockImplementation(async (command, args) => {
      switch (command) {
        case "open_rest_connection":
          return 18;
        case "begin_composer_preferences_read":
          return 27;
        case "begin_composer_preference_write":
          order.push("reserve");
          return { reservation: 31, choice, action: "readBeforeWrite" };
        case "store_composer_preferences_read":
          order.push("publish");
          return (args as { preferences: unknown }).preferences;
        case "store_composer_preference":
          if (!(args as { authorizeRecovery?: boolean }).authorizeRecovery) {
            expect(args).toEqual({ rid: 18, reservation: 31 });
            order.push("ACK");
            return outcome === "accepted";
          }
          expect(args).toEqual({
            rid: 18,
            reservation: 31,
            authorizeRecovery: true,
            observed: null,
          });
          order.push("authorize");
          return true;
        case "end_composer_preference_write":
          order.push("release");
          break;
      }
    });
    let acceptPut!: (
      receipt: Awaited<ReturnType<PreferencesApi["updatePreferencesRaw"]>>,
    ) => void;
    let rejectPut!: (error: Error) => void;
    const read = vi
      .spyOn(PreferencesApi.prototype, "getPreferences")
      .mockImplementation(async () => {
        order.push("GET");
        return [
          { userId, category: "emoji", name: "emoji_skintone", value: "1F3FB" },
        ];
      });
    const put = vi
      .spyOn(PreferencesApi.prototype, "updatePreferencesRaw")
      .mockImplementation(
        () =>
          new Promise((resolve, reject) => {
            order.push("PUT");
            acceptPut = resolve;
            rejectPut = reject;
          }),
      );
    const owner = await openAccountRestConnection(
      "https://chat.example.test/mm",
      userId,
    );
    try {
      await expect(owner.refreshComposerPreferences()).resolves.toMatchObject({
        emojiTone: "1F3FB",
      });
      await vi.waitFor(() =>
        expect(order).toEqual([
          "reserve",
          "GET",
          "publish",
          "authorize",
          "PUT",
        ]),
      );
      if (outcome === "lost")
        rejectPut(new TypeError("Lost scheduling preference response"));
      else
        acceptPut({
          raw: Response.json({ status: "OK" }),
          value: async () => ({ status: "OK" }),
        });
      await vi.waitFor(() => expect(order.at(-1)).toBe("release"));
      expect(order.slice(5)).toEqual(
        outcome === "lost"
          ? ["release"]
          : outcome === "accepted"
            ? ["ACK", "release"]
            : ["ACK", "GET", "publish", "release"],
      );
      expect(put).toHaveBeenCalledOnce();
      expect(read).toHaveBeenCalledTimes(outcome === "overtaken" ? 2 : 1);
    } finally {
      await owner.close();
      put.mockRestore();
      read.mockRestore();
    }
  },
);

test("a cancelled or mismatched signed composer preferences response cannot publish defaults", async () => {
  const userId = "a".repeat(26);
  const basePath = "https://chat.example.test/mm";
  ipc.mockResolvedValueOnce(18);
  const owner = await openAccountRestConnection(basePath, userId);
  const cancellation = new AbortController();
  let rejectRead!: () => void;
  const read = vi
    .spyOn(PreferencesApi.prototype, "getPreferences")
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectRead = () =>
            reject(new TypeError("Wrapped native cancellation"));
        }),
    )
    .mockResolvedValueOnce([
      {
        userId: "b".repeat(26),
        category: "emoji",
        name: "emoji_skintone",
        value: "default",
      },
    ]);
  try {
    ipc
      .mockResolvedValueOnce(26)
      .mockResolvedValueOnce("superseded")
      .mockResolvedValueOnce(undefined);
    const stopped = Error("Permission context changed");
    const pending = owner
      .refreshComposerPreferences(cancellation.signal)
      .catch((error: unknown) => error);
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    cancellation.abort(stopped);
    rejectRead();
    expect(await pending).toBe(stopped);
    ipc
      .mockResolvedValueOnce(27)
      .mockResolvedValueOnce("superseded")
      .mockResolvedValueOnce(undefined);
    await expect(owner.refreshComposerPreferences()).rejects.toThrow();
    expect(ipc.mock.calls.slice(1)).toEqual([
      ["begin_composer_preferences_read", { rid: 18 }],
      [
        "begin_composer_preference_write",
        { rid: 18, change: { kind: "recoverRecentSchedule" } },
      ],
      ["cancel_composer_preferences_read", { rid: 18, load: 26 }],
      ["begin_composer_preferences_read", { rid: 18 }],
      [
        "begin_composer_preference_write",
        { rid: 18, change: { kind: "recoverRecentSchedule" } },
      ],
      ["cancel_composer_preferences_read", { rid: 18, load: 27 }],
    ]);
  } finally {
    read.mockRestore();
  }
});

test("the signed composer reader rejects an abort during native publication even when SQLite has committed", async () => {
  const userId = "a".repeat(26);
  const published = {
    formattingBarHidden: { post: false, comment: false, edit: false },
    emojiTone: "1F3FB",
  };
  let bridgeAccepted!: (snapshot: typeof published) => void;
  ipc
    .mockResolvedValueOnce(18)
    .mockResolvedValueOnce(26)
    .mockResolvedValueOnce("superseded")
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          bridgeAccepted = resolve;
        }),
    );
  const owner = await openAccountRestConnection(
    "https://chat.example.test/mm",
    userId,
  );
  const read = vi
    .spyOn(PreferencesApi.prototype, "getPreferences")
    .mockResolvedValue([
      { userId, category: "emoji", name: "emoji_skintone", value: "1F3FB" },
    ]);
  const abort = new AbortController();
  const reason = Error("Exited while native publication was completing");
  try {
    const pending = owner
      .refreshComposerPreferences(abort.signal)
      .catch((error: unknown) => error);
    await vi.waitFor(() =>
      expect(ipc).toHaveBeenLastCalledWith("store_composer_preferences_read", {
        rid: 18,
        load: 26,
        preferences: { ...published, recentSchedule: null },
      }),
    );
    abort.abort(reason);
    bridgeAccepted(published);
    expect(await pending).toBe(reason);
    expect(ipc).not.toHaveBeenCalledWith(
      "cancel_composer_preferences_read",
      expect.anything(),
    );
    expect(read).toHaveBeenCalledOnce();
  } finally {
    read.mockRestore();
  }
});

test("publishes a complete profile batch against the requested ID scope, independently of username hints", async () => {
  const id = "a".repeat(26);
  const query = { ids: [id], usernames: ["requested-name"] };
  ipc
    .mockResolvedValueOnce(9)
    .mockResolvedValueOnce(33)
    .mockResolvedValueOnce({ observation: "33", profiles: [], visibility: {} })
    .mockResolvedValueOnce(34)
    .mockResolvedValueOnce({ observation: "34", profiles: [], visibility: {} });
  const read = vi
    .spyOn(UsersApi.prototype, "getUsersByIdsRaw")
    .mockResolvedValue({
      raw: new Response(),
      value: async () => [],
    });
  const readNames = vi
    .spyOn(UsersApi.prototype, "getUsersByUsernamesRaw")
    .mockResolvedValue({
      raw: new Response(),
      value: async () => [],
    });
  try {
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "u".repeat(26),
    );
    await expect(account.refreshSavedProfiles(query)).resolves.toEqual([]);
    expect(ipc.mock.calls.slice(1)).toEqual([
      ["begin_channel_profile_load", { rid: 9, ids: [id] }],
      ["store_channel_profiles", { rid: 9, load: 33, profiles: [] }],
      ["begin_channel_profile_load", { rid: 9, ids: [] }],
      ["store_channel_profiles", { rid: 9, load: 34, profiles: [] }],
    ]);
  } finally {
    read.mockRestore();
    readNames.mockRestore();
  }
});

test("only a committed signed username or an exact omission reaches the alias observer", async () => {
  const accountId = "a".repeat(26);
  const person = { id: "p".repeat(26), username: "previous", updateAt: 4 };
  const next = {
    ...channelProfile({ ...person, username: "current", updateAt: 5 }),
    nameObservation: "12",
  };
  const afterCancellation = {
    ...channelProfile(person),
    nameObservation: "13",
  };
  const lookup = vi.spyOn(UsersApi.prototype, "getUsersByUsernamesRaw");
  const matched = vi.fn();
  const observe = () => ({ matched, refused: vi.fn() });
  const controller = new AbortController();
  const query = { ids: [], usernames: ["previous", "absent"] };
  const retired = new Error("switched account");
  ipc.mockResolvedValueOnce(9);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    accountId,
  );
  lookup.mockImplementation(async () => ({
    raw: new Response(),
    value: async () => [person],
  }));
  try {
    ipc.mockResolvedValueOnce(10).mockResolvedValueOnce({
      observation: "12",
      ownershipRevision: "12",
      nameClaims: { [next.username]: next.id },
      profiles: [next],
      visibility: { [next.id]: { grantedThrough: "12", deniedThrough: "0" } },
    });
    await expect(
      account.refreshSavedProfiles(query, controller.signal, observe),
    ).resolves.toEqual([next]);
    expect(matched).toHaveBeenCalledExactlyOnceWith(
      new Map([["absent", null]]),
    );
    matched.mockClear();
    ipc.mockResolvedValueOnce(11).mockImplementationOnce(async () => {
      controller.abort(retired);
      return {
        observation: "13",
        ownershipRevision: "13",
        nameClaims: { [afterCancellation.username]: afterCancellation.id },
        profiles: [afterCancellation],
        visibility: {
          [person.id]: { grantedThrough: "13", deniedThrough: "0" },
        },
      };
    });
    await expect(
      account.refreshSavedProfiles(query, controller.signal, observe),
    ).rejects.toBe(retired);
    expect(matched).not.toHaveBeenCalled();
  } finally {
    lookup.mockRestore();
    ipc.mockResolvedValueOnce(undefined);
    await account.close();
  }
});

test("settled observer attempts detach from the account lifetime on older WebViews", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any");
  Reflect.deleteProperty(AbortSignal, "any");
  installAbortSignalMethods();
  const receive = vi.fn().mockRejectedValue("event_stream_failed");
  const bridge = vi.spyOn(eventBridge, "accountChannelEvents").mockReturnValue({
    observeChannelEvents: receive,
    sendTyping: vi.fn(),
    revokePersonal: vi.fn(),
    hasPersonal: vi.fn(),
  });
  ipc.mockResolvedValueOnce(27);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  try {
    const add = vi.spyOn(account.lifetime, "addEventListener");
    const remove = vi.spyOn(account.lifetime, "removeEventListener");
    const owner = new AbortController();
    for (let attempt = 0; attempt < 4; attempt++) {
      await expect(
        account.observeChannelEvents(async () => {}, owner.signal),
      ).rejects.toBe("event_stream_failed");
    }
    expect(receive).toHaveBeenCalledTimes(4);
    expect(add.mock.calls.length).toBe(remove.mock.calls.length);
  } finally {
    bridge.mockRestore();
    if (descriptor) Object.defineProperty(AbortSignal, "any", descriptor);
    else Reflect.deleteProperty(AbortSignal, "any");
    ipc.mockResolvedValueOnce(undefined);
    await account.close();
  }
});

test("confirmed languages survive cache failures without retaining old WebView abort listeners", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any");
  Reflect.deleteProperty(AbortSignal, "any");
  installAbortSignalMethods();
  const id = "u".repeat(26);
  const read = vi
    .spyOn(UsersApi.prototype, "getUser")
    .mockResolvedValue({ id, locale: "en", updateAt: 10 });
  const patch = vi
    .spyOn(UsersApi.prototype, "patchUser")
    .mockResolvedValue({ id, locale: "ru", updateAt: 11 });
  ipc.mockImplementation(async (command) => {
    if (command === "open_rest_connection") return 27;
    if (command === "read_account_display_language")
      return { locale: "en", profileUpdatedAt: 10 };
    if (command === "store_account_display_language")
      throw "history_storage_unavailable";
    if (command === "close_rest_connection") return;
    throw Error(command);
  });
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    id,
  );
  const owner = new AbortController();
  const add = vi.spyOn(owner.signal, "addEventListener");
  const remove = vi.spyOn(owner.signal, "removeEventListener");
  try {
    await expect(account.readCachedAccountDisplayLanguage()).resolves.toBe(
      "en",
    );
    await expect(
      account.updateAccountDisplayLanguage("ru", owner.signal),
    ).resolves.toBe("ru");
    // Both the stored profile and a late signed read can still describe the earlier locale.
    await expect(
      account.refreshAccountDisplayLanguage(owner.signal),
    ).resolves.toBe("ru");
    await expect(account.readCachedAccountDisplayLanguage()).resolves.toBe(
      "ru",
    );
    expect(add).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenCalledTimes(2);
  } finally {
    read.mockRestore();
    patch.mockRestore();
    add.mockRestore();
    remove.mockRestore();
    if (descriptor) Object.defineProperty(AbortSignal, "any", descriptor);
    else Reflect.deleteProperty(AbortSignal, "any");
    await account.close();
  }
});

test("a failed language cache write does not block the next save or replace a newer stored profile", async () => {
  const id = "u".repeat(26);
  const failure = Error("write failed");
  const read = vi
    .spyOn(UsersApi.prototype, "getUser")
    .mockResolvedValue({ id, locale: "en", updateAt: 10 });
  const patch = vi
    .spyOn(UsersApi.prototype, "patchUser")
    .mockResolvedValue({ id, locale: "ru", updateAt: 11 });
  const store = vi
    .fn()
    .mockRejectedValueOnce(failure)
    .mockResolvedValueOnce({ locale: "es", profileUpdatedAt: 12 });
  ipc.mockImplementation(async (command, args) => {
    if (command === "open_rest_connection") return 27;
    if (command === "store_account_display_language") return store(args);
    if (command === "read_account_display_language") return null;
    if (command === "close_rest_connection") return;
    throw Error(command);
  });
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    id,
  );
  try {
    await expect(account.refreshAccountDisplayLanguage()).rejects.toBe(failure);
    // The patch confirms the requested locale. The cache keeps the newest profile.
    await expect(account.updateAccountDisplayLanguage("ru")).resolves.toBe(
      "ru",
    );
    expect(store).toHaveBeenLastCalledWith({
      rid: 27,
      locale: "ru",
      profileUpdatedAt: 11,
    });
    await expect(account.readCachedAccountDisplayLanguage()).resolves.toBe(
      "es",
    );
    await expect(account.refreshAccountDisplayLanguage()).resolves.toBe("es");
    expect(store).toHaveBeenCalledTimes(2);
  } finally {
    read.mockRestore();
    patch.mockRestore();
    await account.close();
  }
});

test("an earlier profile read with the same timestamp cannot undo a cached language save", async () => {
  const id = "u".repeat(26);
  const url = "https://chat.example.test";
  let resolveRead!: (user: User) => void;
  const held = new Promise<User>((resolve) => {
    resolveRead = resolve;
  });
  const read = vi.spyOn(UsersApi.prototype, "getUser").mockReturnValue(held);
  const patch = vi
    .spyOn(UsersApi.prototype, "patchUser")
    .mockResolvedValue({ id, locale: "ru", updateAt: 10 });
  let saved = { locale: "en", profileUpdatedAt: 10 };
  const store = vi.fn((observation: typeof saved) => {
    saved =
      observation.profileUpdatedAt >= saved.profileUpdatedAt
        ? observation
        : saved;
    return saved;
  });
  ipc.mockImplementation(async (command, args) => {
    if (command === "open_rest_connection") return 27;
    if (command === "read_account_display_language") return saved;
    if (command === "store_account_display_language")
      return store(args as typeof saved);
    if (command === "close_rest_connection") return;
    throw Error(command);
  });
  const account = await openAccountRestConnection(url, id);
  try {
    const earlier = account.refreshAccountDisplayLanguage();
    await expect(account.updateAccountDisplayLanguage("ru")).resolves.toBe(
      "ru",
    );
    resolveRead({ id, locale: "en", updateAt: 10 });
    await expect(earlier).resolves.toBe("ru");
    expect(store).toHaveBeenCalledExactlyOnceWith({
      rid: 27,
      locale: "ru",
      profileUpdatedAt: 10,
    });
    await account.close();
    const reopened = await openAccountRestConnection(url, id);
    try {
      await expect(reopened.readCachedAccountDisplayLanguage()).resolves.toBe(
        "ru",
      );
    } finally {
      await reopened.close();
    }
  } finally {
    read.mockRestore();
    patch.mockRestore();
    await account.close();
  }
});

test("the signed account observer publishes closed-channel revocations and confirmed display preferences", async () => {
  const receive = vi
    .fn<
      ReturnType<
        typeof eventBridge.accountChannelEvents
      >["observeChannelEvents"]
    >()
    .mockResolvedValue();
  const bridge = vi.spyOn(eventBridge, "accountChannelEvents").mockReturnValue({
    observeChannelEvents: receive,
    sendTyping: vi.fn(),
    revokePersonal: vi.fn(),
    hasPersonal: vi.fn(),
  });
  ipc.mockResolvedValueOnce(27);
  const base = "https://chat.example.test";
  const user = "u".repeat(26);
  const source = "c".repeat(26),
    destination = "d".repeat(26),
    postId = "p".repeat(26);
  const account = await openAccountRestConnection(base, user);
  const sourceChanged = vi.fn(),
    otherChanged = vi.fn();
  const setting = imageDisclosure(
    disclosureScope(base, user),
    postId,
    "image",
    true,
  );
  try {
    account.subscribeToChannelHistory(
      source,
      vi.fn(),
      undefined,
      sourceChanged,
    );
    account.subscribeToChannelHistory(
      destination,
      vi.fn(),
      undefined,
      otherChanged,
    );
    const viewed = vi.fn().mockResolvedValue(undefined);
    await account.observeChannelEvents(viewed, account.lifetime);
    const listener = receive.mock.calls[0][0];
    await listener(
      {
        kind: "posts",
        changes: [{ kind: "deleted", postId, channelId: source, rootId: null }],
      },
      account.lifetime,
    );
    expect(sourceChanged).toHaveBeenCalledWith({
      kind: "deleted",
      postId,
      rootId: null,
    });
    const rootId = "r".repeat(26);
    viewed.mockImplementationOnce(async () => {
      expect(sourceChanged).toHaveBeenLastCalledWith({
        kind: "created",
        postId,
        rootId,
      });
    });
    await listener(
      {
        kind: "posts",
        changes: [
          {
            kind: "created",
            channelId: source,
            postId,
            rootId,
            audience: { mentioned: false, following: false },
            notification: {},
          },
        ],
      },
      account.lifetime,
    );
    await listener(
      { kind: "ownChannelMembership", change: "left", channelId: source },
      account.lifetime,
    );
    expect(sourceChanged).toHaveBeenCalledTimes(3);
    expect(otherChanged).not.toHaveBeenCalled();
    const removed = vi.fn();
    const stop = account.subscribeToDepartures(removed);
    await listener({ kind: "reconcile" }, account.lifetime);
    expect(removed).not.toHaveBeenCalled();
    expect(sourceChanged).toHaveBeenLastCalledWith({ kind: "reconcile" });
    expect(otherChanged).toHaveBeenLastCalledWith({ kind: "reconcile" });
    await listener({ kind: "reconcile", joinedTeams: [] }, account.lifetime);
    expect(removed).toHaveBeenCalledOnce();
    stop();
    expect(sourceChanged).toHaveBeenLastCalledWith({
      kind: "roster",
      teams: new Set(),
    });
    setting.toggle(true);
    await listener(
      { kind: "collapsePreference", collapsed: true },
      account.lifetime,
    );
    expect(setting.read()).toBe(false);
  } finally {
    await account.close();
    bridge.mockRestore();
    localStorage.clear();
  }
});

test.each([0, 10])(
  "a full native draft with %i local selections refuses pasted images before reading their bytes",
  async (local) => {
    ipc
      .mockResolvedValueOnce(27)
      .mockResolvedValueOnce(42)
      .mockResolvedValueOnce({
        files: Array(local).fill({ id: "local" }),
        channelDenial: null,
        availableSlots: 0,
      });
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "u".repeat(26),
    );
    try {
      const workspace = await account.openDraftFileWorkspace();
      const file = new File(["image bytes"], "copy.png", { type: "image/png" });
      const read = vi.fn();
      Object.defineProperty(file, "arrayBuffer", { value: read });
      const result = await workspace.choose(
        { channelId: "c".repeat(26) },
        { kind: "allowed", maxFileBytes: "10000" },
        { images: [file, file] },
      );
      expect(result.map((item) => item.kind)).toEqual([
        "limitReached",
        "limitReached",
      ]);
      expect(read).not.toHaveBeenCalled();
      expect(ipc.mock.calls.map(([command]) => command)).not.toContain(
        "paste_draft_image",
      );
    } finally {
      await account.close();
    }
  },
);

test("switching editors during native paste releases the unconfirmed image", async () => {
  const receiver = new AbortController();
  ipc
    .mockResolvedValueOnce(27)
    .mockResolvedValueOnce(42)
    .mockResolvedValueOnce({
      files: [],
      channelDenial: null,
      availableSlots: 10,
    })
    .mockImplementationOnce(async () => {
      receiver.abort();
      return [{ kind: "added", file: { id: "pasted" } }];
    })
    .mockResolvedValueOnce(undefined);
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  try {
    const workspace = await account.openDraftFileWorkspace();
    const channelId = "c".repeat(26);
    const file = new File(["sample"], "sample.png", { type: "image/png" });
    Object.defineProperty(file, "arrayBuffer", {
      value: async () => new ArrayBuffer(6),
    });
    await expect(
      workspace.choose(
        { channelId },
        { kind: "allowed", maxFileBytes: "10000" },
        { images: [file], signal: receiver.signal },
      ),
    ).rejects.toBe("cancelled");
    expect(
      ipc.mock.calls.filter(([cmd]) => cmd === "remove_draft_file"),
    ).toEqual([
      [
        "remove_draft_file",
        {
          rid: 27,
          workspace: 42,
          draft: { channelId, rootId: null },
          file: "pasted",
        },
      ],
    ]);
  } finally {
    await account.close();
  }
});

test.each(["permission_denied", "cancelled"])(
  "a later paste refusal (%s) removes only images staged by that paste",
  async (reason) => {
    ipc
      .mockResolvedValueOnce(27)
      .mockResolvedValueOnce(42)
      .mockResolvedValueOnce({
        files: [{ id: "existing" }],
        channelDenial: null,
        availableSlots: 9,
      })
      .mockResolvedValueOnce([{ kind: "added", file: { id: "pasted" } }])
      .mockRejectedValueOnce(reason)
      .mockResolvedValueOnce(undefined);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "u".repeat(26),
    );
    try {
      const workspace = await account.openDraftFileWorkspace();
      const channelId = "c".repeat(26);
      const file = new File(["copy"], "copy.png", { type: "image/png" });
      Object.defineProperty(file, "arrayBuffer", {
        value: async () => new ArrayBuffer(4),
      });
      await expect(
        workspace.choose(
          { channelId },
          { kind: "allowed", maxFileBytes: "10000" },
          { images: [file, file, file] },
        ),
      ).rejects.toBe(reason);
      expect(
        ipc.mock.calls.filter(([cmd]) => cmd === "paste_draft_image"),
      ).toHaveLength(2);
      expect(
        ipc.mock.calls.filter(([cmd]) => cmd === "remove_draft_file"),
      ).toEqual([
        [
          "remove_draft_file",
          {
            rid: 27,
            workspace: 42,
            draft: { channelId, rootId: null },
            file: "pasted",
          },
        ],
      ]);
    } finally {
      await account.close();
    }
  },
);

test("closing the inline edit during a clipboard read stops the batch before native staging", async () => {
  ipc
    .mockResolvedValueOnce(27)
    .mockResolvedValueOnce(42)
    .mockResolvedValueOnce("edit-owner")
    .mockResolvedValueOnce({ availableSlots: 10, channelDenial: null });
  const account = await openAccountRestConnection(
    "https://chat.example.test",
    "u".repeat(26),
  );
  try {
    const workspace = await account.openDraftFileWorkspace();
    const edit = await workspace.openEdit(
      { channelId: "c".repeat(26), postId: "p".repeat(26) },
      [],
    );
    let finish!: (data: ArrayBuffer) => void;
    const bytes = new Promise<ArrayBuffer>((resolve) => {
      finish = resolve;
    });
    const read = vi.fn(() => bytes);
    const file = new File(["copy"], "copy.png", { type: "image/png" });
    Object.defineProperty(file, "arrayBuffer", { value: read });
    const paste = edit.choose(
      { kind: "allowed", maxFileBytes: "10000" },
      { images: [file, file, file] },
    );
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    await edit.close();
    finish(new ArrayBuffer(4));
    await expect(paste).rejects.toBe("cancelled");
    expect(read).toHaveBeenCalledOnce();
    expect(ipc.mock.calls.map(([cmd]) => cmd)).not.toContain(
      "paste_draft_image",
    );
  } finally {
    await account.close();
  }
});

test.each(["permalink", "drafts", "schedule", "preference"])(
  "settled %s requests detach from both owners on older WebViews",
  async (source) => {
    const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any");
    Reflect.deleteProperty(AbortSignal, "any");
    installAbortSignalMethods();
    ipc.mockResolvedValueOnce(9);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "u".repeat(26),
    );
    const teamId = "t".repeat(26);
    const schedule = vi
      .spyOn(ScheduledPostApi.prototype, "getUserScheduledPostsRaw")
      .mockImplementation(async () => ({
        raw: Response.json({}),
        value: async () => ({ [teamId]: [] }),
      }));
    try {
      const owner = new AbortController();
      const listeners = [account.lifetime, owner.signal].map((signal) => ({
        add: vi.spyOn(signal, "addEventListener"),
        remove: vi.spyOn(signal, "removeEventListener"),
      }));
      const request = () => {
        if (source === "preference")
          return account.rememberRecentManualSchedule(
            { scheduledAt: 1_900_000_000_000, updatedAt: 1_800_000_000_005 },
            owner.signal,
          );
        if (source === "drafts")
          return account.refreshStoredSyncedDrafts(teamId, owner.signal, {
            installation: false,
            published: vi.fn(),
          });
        if (source === "schedule")
          return account.refreshStoredScheduledPosts(
            teamId,
            false,
            owner.signal,
          );
        return account.readPermalinkPost(
          "c".repeat(26),
          "p".repeat(26),
          false,
          owner.signal,
        );
      };
      for (const result of [null, null, Error("storage")]) {
        if (result instanceof Error) {
          ipc.mockRejectedValueOnce(result);
          await expect(request()).rejects.toBe(result);
        } else if (source === "preference") {
          ipc.mockResolvedValueOnce("superseded");
          await expect(request()).resolves.toBe("superseded");
        } else if (source === "permalink") {
          ipc.mockResolvedValueOnce(result);
          await expect(request()).resolves.toBeNull();
        } else {
          ipc
            .mockResolvedValueOnce(12)
            .mockResolvedValueOnce(true)
            .mockResolvedValueOnce(undefined);
          await expect(request()).resolves.toBe(true);
        }
        for (const { add, remove } of listeners) {
          expect(add).toHaveBeenCalled();
          expect(remove.mock.calls).toHaveLength(add.mock.calls.length);
          expect(remove.mock.calls).toEqual(
            expect.arrayContaining(add.mock.calls),
          );
          add.mockClear();
          remove.mockClear();
        }
      }
    } finally {
      schedule.mockRestore();
      if (descriptor) Object.defineProperty(AbortSignal, "any", descriptor);
      else Reflect.deleteProperty(AbortSignal, "any");
      await account.close();
    }
  },
);

test.each([false, true])(
  "a permalink membership receipt belongs to its remaining readers (shared: %s)",
  async (shared) => {
    const channelId = "c".repeat(26);
    const postId = "p".repeat(26);
    ipc.mockResolvedValueOnce(9);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "u".repeat(26),
    );
    let finish!: () => void;
    const receipt = new Promise<number>((resolve) => {
      finish = () => resolve(42);
    });
    const get = vi
      .spyOn(ChannelsApi.prototype, "getChannelMember")
      .mockResolvedValue({ channelId, userId: "x".repeat(26) });
    ipc.mockImplementation(async (command) => {
      if (command === "begin_channel_membership_change") return receipt;
    });
    const reader = new AbortController();
    const read = (signal: AbortSignal) =>
      account.readPermalinkPost(channelId, postId, true, signal, "sever");
    try {
      const first = read(reader.signal);
      const second = shared ? read(account.lifetime) : undefined;
      await vi.waitFor(() =>
        expect(ipc).toHaveBeenCalledWith(
          "begin_channel_membership_change",
          expect.anything(),
        ),
      );
      reader.abort("closed");
      finish();
      await expect(first).rejects.toBe("closed");
      if (second) await expect(second).resolves.toBeNull();
      await vi.waitFor(() =>
        expect(ipc).toHaveBeenCalledWith("release_channel_membership_change", {
          rid: 9,
          receipt: 42,
        }),
      );
      expect(get).toHaveBeenCalledTimes(shared ? 1 : 0);
      expect(
        ipc.mock.calls.filter(
          ([cmd]) => cmd === "begin_channel_membership_change",
        ),
      ).toHaveLength(1);
    } finally {
      finish();
      get.mockRestore();
      await account.close();
    }
  },
);

test.each(["preview", "account"])(
  "a permalink read discards a cached post after closing the %s",
  async (scope) => {
    ipc.mockResolvedValueOnce(9);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "u".repeat(26),
    );
    const owner = new AbortController();
    const channelId = "c".repeat(26);
    const postId = "p".repeat(26);
    ipc.mockImplementationOnce(async (command) => {
      expect(command).toBe("read_saved_post");
      if (scope === "account") await account.close();
      else owner.abort("dismissed");
      return { id: postId, channelId };
    });
    const read = account.readPermalinkPost(
      channelId,
      postId,
      false,
      owner.signal,
    );
    await expect(read).rejects.toBe(
      scope === "account" ? "cancelled" : "dismissed",
    );
    if (scope === "preview") await account.close();
  },
);

test.each([403, 404])(
  "a late permalink %s only hides a body when SQLite applied the denial",
  async (status) => {
    const postId = "p".repeat(26),
      channelId = "c".repeat(26);
    ipc.mockResolvedValueOnce(9);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "u".repeat(26),
    );
    const get = vi
      .spyOn(PostsApi.prototype, "getPost")
      .mockImplementation(async () => {
        throw new ResponseError(new Response(null, { status }));
      });
    const current = { id: postId, channelId, cards: [{ title: "Restored" }] };
    let effective = true;
    let reads = 0;
    ipc.mockImplementation(async (command, args) => {
      if (command === "begin_channel_history_load") return 12;
      if (command === "store_channel_history_changes") {
        expect(args).toMatchObject({ changes: [], archived: [postId] });
        return {
          kind: "applied",
          confirmed: [],
          changes: [],
          ...(effective && { archived: [postId] }),
        };
      }
      if (command === "read_saved_post") {
        expect(args).toMatchObject({
          postId,
          channelId,
          requireMembership: true,
        });
        reads++;
        return current;
      }
      if (command === "close_account_rest_connection") return;
      throw Error(String(command));
    });
    try {
      const read = () =>
        account.readPermalinkPost(channelId, postId, true, account.lifetime);
      expect(await read()).toBeNull();
      expect(reads).toBe(0);
      effective = false;
      expect(await read()).toBe(current);
      expect(reads).toBe(1);
    } finally {
      get.mockRestore();
      ipc.mockResolvedValue(undefined);
      await account.close();
    }
  },
);

test.each(["partial", "complete", "confirmed"])(
  "the first reaction search publishes a confirmed snapshot or retries an uncovered one (%s)",
  async (scenario) => {
    const complete = scenario !== "partial";
    const userId = "a".repeat(26),
      channelId = "c".repeat(26),
      id = "p".repeat(26),
      team = "t".repeat(26);
    ipc.mockResolvedValueOnce(41);
    const account = await openAccountRestConnection(
      "https://fixture.test",
      userId,
    );
    const profile = vi
      .spyOn(UsersApi.prototype, "getUser")
      .mockResolvedValue({ id: userId, username: "alice" } as User);
    const search = vi
      .spyOn(PostsApi.prototype, "searchPosts")
      .mockResolvedValue({
        order: [id],
        matches: {},
        firstInaccessiblePostTime: 0,
        posts: {
          [id]: {
            id,
            channelId,
            userId,
            rootId: "",
            createAt: 1,
            updateAt: 2,
            editAt: 0,
            deleteAt: 0,
            type: "",
            message: "works",
            hashtags: "",
            props: {},
            hasReactions: true,
            ...(complete && {
              metadata: {
                reactions: [
                  {
                    userId: "b".repeat(26),
                    postId: id,
                    channelId,
                    emojiName: "wave",
                    createAt: 2,
                    updateAt: 2,
                    deleteAt: 0,
                    remoteId: "",
                  },
                ],
              },
            }),
            isPinned: false,
          },
        },
      } as Awaited<ReturnType<PostsApi["searchPosts"]>>);
    const get = vi
      .spyOn(ReactionsApi.prototype, "getReactions")
      .mockRejectedValueOnce(new Error("lost GET"))
      .mockResolvedValue([]);
    const published = vi.fn();
    account.subscribeToChannelHistory(
      channelId,
      (_source, _changes, _order, _time, snapshot) => {
        if (snapshot) published(snapshot);
      },
    );
    const saved = {
      [channelId]: {
        kind: "applied",
        confirmed: complete ? [] : [id],
        changes: [
          { kind: "save", id, channelId, userId, updateAt: complete ? 3 : 2 },
        ],
      },
    };
    try {
      if (scenario === "confirmed") {
        const reactions = [
          { userId: "b".repeat(26), emojiName: "wave", postId: id, channelId },
        ];
        ipc
          .mockResolvedValueOnce({})
          .mockResolvedValueOnce(1)
          .mockResolvedValueOnce({
            [channelId]: {
              kind: "applied",
              confirmed: [id],
              confirmedReactions: [id],
              changes: [
                {
                  kind: "save",
                  id,
                  channelId,
                  userId,
                  rootId: "r".repeat(26),
                  updateAt: 2,
                  reactions,
                  reactionObservation: "12",
                },
              ],
            },
          });
        expect(await account.refreshReceivedReactions(team)).toBe("updated");
        expect(published).toHaveBeenCalledExactlyOnceWith({
          channelId,
          postId: id,
          reactions,
          observation: "12",
        });
        expect(get).not.toHaveBeenCalled();
        return;
      }
      ipc
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce(null);
      await expect(account.refreshReceivedReactions(team)).rejects.toThrow();
      ipc
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce({ [channelId]: { kind: "superseded" } });
      await expect(account.refreshReceivedReactions(team)).rejects.toThrow();
      ipc
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce(2)
        .mockResolvedValueOnce(saved)
        .mockResolvedValueOnce({ kind: "needed", load: 3 })
        .mockResolvedValueOnce(undefined);
      await expect(account.refreshReceivedReactions(team)).rejects.toThrow(
        "lost GET",
      );
      ipc
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce(4)
        .mockResolvedValueOnce(saved)
        .mockResolvedValueOnce({ kind: "needed", load: 5 })
        .mockResolvedValueOnce({ reactions: [], observation: "6" });
      const { accountBackgroundPages } = await import(
        "./thread-history-sync.ts"
      );
      const peer = accountBackgroundPages("https://fixture.test", userId);
      vi.useFakeTimers();
      try {
        const refresh = account.refreshReceivedReactions(team);
        await vi.advanceTimersByTimeAsync(20);
        expect(search).toHaveBeenCalledTimes(4);
        // The server throttles another connection during the merge window.
        await expect(
          peer(new AbortController().signal, async () => {
            throw new ResponseError(
              new Response(null, {
                status: 429,
                headers: { "retry-after": "120" },
              }),
            );
          }),
        ).rejects.toBeInstanceOf(ResponseError);
        await vi.advanceTimersByTimeAsync(119999);
        const beforeDeadline = get.mock.calls.length;
        await vi.advanceTimersByTimeAsync(1);
        await expect(refresh).resolves.toBe("updated");
        expect(beforeDeadline).toBe(1);
      } finally {
        vi.useRealTimers();
      }
      await account.refreshReceivedReactions(team);
      expect(search).toHaveBeenCalledTimes(4);
      expect(get).toHaveBeenCalledTimes(2);
      expect(published).toHaveBeenCalledExactlyOnceWith({
        channelId,
        postId: id,
        reactions: [],
        observation: "6",
      });
      expect(ipc).toHaveBeenCalledWith("store_live_reactions", {
        rid: 41,
        load: 5,
        rows: [],
      });
    } finally {
      profile.mockRestore();
      search.mockRestore();
      get.mockRestore();
      await account.close();
    }
  },
);

test.each([
  { empty: true, peer: true },
  { empty: false, peer: true },
  { empty: true, peer: false },
  { empty: false, peer: false },
])(
  "a post recovery probe publishes the committed snapshot (empty: $empty, peer: $peer)",
  async ({ empty, peer }) => {
    const userId = "a".repeat(26),
      channelId = "c".repeat(26),
      postId = "p".repeat(26);
    const factory = vi.spyOn(history, "accountHistorySync");
    ipc.mockResolvedValueOnce(41);
    const account = await openAccountRestConnection(
      "https://fixture.test",
      userId,
    );
    const owner = factory.mock.calls[0][1];
    factory.mockRestore();
    const published = vi.fn();
    account.subscribeToChannelHistory(
      channelId,
      (_source, _changes, _order, _time, snapshot) => {
        if (snapshot) published(snapshot);
      },
    );
    const reactions = empty
      ? []
      : [
          {
            userId: "b".repeat(26),
            emojiName: "wave",
            postId,
            channelId,
            createAt: 2,
            updateAt: 2,
            deleteAt: 0,
            remoteId: "",
          },
        ];
    const body = {
      id: postId,
      userId: peer ? "f".repeat(26) : userId,
      channelId,
      rootId: "r".repeat(26),
      createAt: 1,
      updateAt: 2,
      editAt: 0,
      deleteAt: 0,
      type: "",
      message: "reply",
      hashtags: "",
      props: {},
      hasReactions: !empty,
      isPinned: false,
      metadata: { reactions },
    };
    const get = vi
      .spyOn(PostsApi.prototype, "getPost")
      .mockResolvedValue(body as Awaited<ReturnType<PostsApi["getPost"]>>);
    ipc.mockResolvedValueOnce(7).mockResolvedValueOnce({
      kind: "applied",
      confirmed: [postId],
      confirmedReactions: [postId],
      changes: [
        { ...body, kind: "save", reactions, reactionObservation: "12" },
      ],
    });
    try {
      expect(
        await owner.probeReaction(
          {
            channelId,
            postId,
            action: "dirty",
            peer,
            revision: "10",
          },
          account.lifetime,
          vi.fn(),
        ),
      ).toBe(true);
      expect(published).toHaveBeenCalledExactlyOnceWith({
        channelId,
        postId,
        reactions,
        observation: "12",
      });
    } finally {
      get.mockRestore();
      await account.close();
    }
  },
);

test("an ownership-only get retires a peer revision conditionally without storing its body", async () => {
  const userId = "u".repeat(26),
    postId = "p".repeat(26),
    channelId = "c".repeat(26);
  const factory = vi.spyOn(history, "accountHistorySync");
  ipc.mockResolvedValueOnce(41);
  const account = await openAccountRestConnection(
    "https://fixture.test",
    userId,
  );
  const [store, owner] = factory.mock.calls[0];
  factory.mockRestore();
  const get = vi
    .spyOn(PostsApi.prototype, "getPost")
    .mockResolvedValue({ id: postId, userId: "b".repeat(26), channelId });
  const row = {
    channelId,
    postId,
    revision: "8",
    action: "body" as const,
    peer: false,
  };
  try {
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    const onPeer = vi.fn();
    ipc.mockResolvedValueOnce(7).mockReturnValueOnce(held);
    const result = owner.probeReaction(row, account.lifetime, onPeer);
    try {
      await vi.waitFor(() =>
        expect(ipc).toHaveBeenCalledWith("cancel_channel_history_load", {
          rid: 41,
          load: 7,
        }),
      );
      expect(onPeer).toHaveBeenCalledOnce();
    } finally {
      release();
    }
    expect(await result).toBe(true);
    expect(ipc.mock.calls.map(([cmd]) => cmd)).not.toContain(
      "store_channel_history_changes",
    );
    await store.finishReaction(row, true);
    expect(ipc).toHaveBeenLastCalledWith("history_sync", {
      rid: 41,
      operation: {
        kind: "finish",
        channelId,
        postId,
        revision: "8",
        ownershipOnly: true,
      },
    });
  } finally {
    get.mockRestore();
    await account.close();
  }
});

test.each([200, 403, 404])(
  "a background permalink rechecks its committed parent inside the page queue (%s)",
  async (status) => {
    const factory = vi.spyOn(history, "accountHistorySync");
    const userId = "u".repeat(26),
      channelId = "c".repeat(26),
      postId = "p".repeat(26),
      sourceChannelId = "s".repeat(26),
      sourcePostId = "r".repeat(26);
    const target = { channelId, postId, sourceChannelId, sourcePostId };
    const source = { channelId: sourceChannelId, postId: sourcePostId };
    const server = "https://quote.test";
    ipc.mockResolvedValueOnce(41);
    const account = await openAccountRestConnection(server, userId);
    const owner = factory.mock.calls[0][1];
    factory.mockRestore();
    const get = vi
      .spyOn(PostsApi.prototype, "getPost")
      .mockImplementation(async () => {
        if (status !== 200)
          throw new ResponseError(new Response(null, { status }));
        return {
          id: sourcePostId,
          channelId: sourceChannelId,
          userId,
          rootId: "",
          createAt: 10,
          updateAt: 10,
          editAt: 0,
          deleteAt: 0,
          type: "",
          message: "Complete original",
          hashtags: "",
          isPinned: false,
        };
      });
    const { accountBackgroundPages } = await import("./thread-history-sync.ts");
    const page = accountBackgroundPages(server, userId);
    try {
      const read = () => owner.quote(target, account.lifetime);
      let release!: () => void;
      const held = page(
        account.lifetime,
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
      await vi.waitFor(() => expect(release).toBeDefined());
      const changed = read();
      await Promise.resolve();
      expect(ipc).toHaveBeenCalledTimes(1);
      ipc.mockResolvedValueOnce({ ...source, postId: "x".repeat(26) });
      release();
      await held;
      await changed;
      expect(ipc).toHaveBeenLastCalledWith("history_sync", {
        rid: 41,
        operation: { kind: "missingQuote", channelId, postId },
      });
      ipc.mockResolvedValueOnce(null);
      await read();
      expect(get).not.toHaveBeenCalled();
      ipc
        .mockResolvedValueOnce(source)
        .mockResolvedValueOnce(7)
        .mockResolvedValueOnce({
          kind: "applied",
          confirmed: [],
          changes: [],
        });
      await read();
      expect(get).toHaveBeenCalledExactlyOnceWith(
        { postId: sourcePostId },
        expect.objectContaining({ signal: account.lifetime }),
      );
      expect(ipc).toHaveBeenCalledWith("store_channel_history_changes", {
        rid: 41,
        load: 7,
        changes:
          status === 200
            ? [
                expect.objectContaining({
                  id: sourcePostId,
                  channelId: sourceChannelId,
                  message: "Complete original",
                }),
              ]
            : [],
        archived: status === 200 ? [] : [sourcePostId],
      });
    } finally {
      get.mockRestore();
      await account.close();
    }
  },
);

test.each([
  "history_sync",
  "begin_channel_history_load",
  "prepare_rest_request",
])(
  "a concurrent 429 during %s defers the original and rechecks the link before dispatch",
  async (stage) => {
    vi.useFakeTimers();
    const factory = vi.spyOn(history, "accountHistorySync");
    const userId = "u".repeat(26),
      server = "https://quote-delay.test";
    const target = {
      channelId: "c".repeat(26),
      postId: "p".repeat(26),
      sourceChannelId: "s".repeat(26),
      sourcePostId: "r".repeat(26),
    };
    ipc.mockResolvedValueOnce(41);
    const account = await openAccountRestConnection(server, userId);
    const owner = factory.mock.calls[0][1];
    factory.mockRestore();
    const { accountBackgroundPages } = await import("./thread-history-sync.ts");
    const page = accountBackgroundPages(server, userId);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let checks = 0;
    ipc.mockImplementation(async (command) => {
      if (command === stage) await held;
      if (command === "history_sync")
        return ++checks === 1
          ? { channelId: target.sourceChannelId, postId: target.sourcePostId }
          : null;
      if (command === "begin_channel_history_load") return 7;
      if (command === "prepare_rest_request") return 8;
      if (command === "send_rest_request")
        return { status: 404, headers: [], hasBody: false };
      if (command === "store_channel_history_changes")
        return { kind: "applied", confirmed: [], changes: [] };
    });
    try {
      const original = owner.quote(target, account.lifetime);
      await vi.advanceTimersByTimeAsync(0);
      expect(ipc).toHaveBeenLastCalledWith(stage, expect.anything());
      const limit = new ResponseError(
        new Response(null, { status: 429, headers: { "Retry-After": "30" } }),
      );
      await expect(
        page(account.lifetime, async () => {
          throw limit;
        }),
      ).rejects.toBe(limit);
      release();
      await vi.advanceTimersByTimeAsync(29999);
      expect(ipc.mock.calls.map(([cmd]) => cmd)).not.toContain(
        "send_rest_request",
      );
      expect(checks).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(original).resolves.toBe("stale");
      expect(checks).toBe(2);
      expect(ipc.mock.calls.map(([cmd]) => cmd)).not.toContain(
        "send_rest_request",
      );
      if (stage === "prepare_rest_request")
        expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
          connection: 41,
          exchange: 8,
        });
      if (stage !== "history_sync")
        expect(ipc).toHaveBeenCalledWith(
          "cancel_channel_history_load",
          expect.anything(),
        );
    } finally {
      release();
      await vi.advanceTimersByTimeAsync(30000);

      await account.close();
      vi.useRealTimers();
    }
  },
);

test.each(["missing", "changed", "valid"])(
  "a prepared original rechecks a %s link at native dispatch",
  async (state) => {
    const factory = vi.spyOn(history, "accountHistorySync");
    ipc.mockResolvedValueOnce(41);
    const account = await openAccountRestConnection(
      "https://quote-dispatch.test",
      "u".repeat(26),
    );
    const owner = factory.mock.calls[0][1];
    factory.mockRestore();
    const target = {
      channelId: "c".repeat(26),
      postId: "p".repeat(26),
      sourceChannelId: "s".repeat(26),
      sourcePostId: "r".repeat(26),
    };
    const source = {
      channelId: target.sourceChannelId,
      postId: target.sourcePostId,
    };
    let saved: typeof source | null = source;
    ipc.mockImplementation(async (command) => {
      if (command === "history_sync") return saved;
      if (command === "begin_channel_history_load") {
        if (state === "missing") saved = null;
        if (state === "changed") saved = { ...source, postId: "x".repeat(26) };
        return 7;
      }
      if (command === "prepare_rest_request") return 8;
      if (command === "send_rest_request")
        return { status: 404, headers: [], hasBody: false };
      if (command === "store_channel_history_changes")
        return { kind: "applied", confirmed: [], changes: [] };
    });
    try {
      const outcome = await owner.quote(target, account.lifetime);
      const commands = ipc.mock.calls.map(([cmd]) => cmd);
      if (state === "valid") {
        expect(outcome).toBe("requested");
        expect(commands).toContain("send_rest_request");
      } else {
        expect(commands).not.toContain("send_rest_request");
        expect(outcome).toBe("stale");
        expect(commands).toContain("cancel_channel_history_load");
        expect(commands).toContain("cancel_rest_request");
      }
    } finally {
      await account.close();
    }
  },
);
