// @vitest-environment jsdom
import { invoke } from "@tauri-apps/api/core";
import { renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  ChannelsApi,
  PostsApi,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import { targetPlatform } from "../build-platform.ts";
import { channelVisitsFor } from "../channels/channel-visit.ts";
import { privateMessages } from "../channels/PrivateSystemMessages.tsx";
import {
  createAccountRosterCheck,
  createReadStateChecks,
} from "../channels/read-state-checks.ts";
import { useAccountPostObserver } from "../channels/use-account-post-observer.ts";
import type { WorkspaceConnection } from "../channels/use-workspace-read.ts";
import { installAbortSignalMethods } from "../device/abort-signal.ts";
import {
  accountChannelEvents,
  type ChannelEventNotice,
} from "./account-channel-events.ts";
import { accountEventConnections } from "./account-event-connections.ts";
import { openAccountRestConnection } from "./native-rest.ts";
import * as directory from "./navigation-data.ts";
import * as ownMembership from "./own-channel-membership.ts";
import * as membership from "./own-membership.ts";
import { sidebarReadsFor } from "./sidebar-read-queue.ts";
import * as workspace from "./workspace-server.ts";

const platform = vi.hoisted(() => ({ mobile: false }));
vi.mock("../build-platform.ts", async (original) => ({
  ...(await original<typeof import("../build-platform.ts")>()),
  get isMobile() {
    return platform.mobile;
  },
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class<T> {
    constructor(readonly onmessage: (packet: T) => void) {}
  },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}
afterEach(() => {
  platform.mobile = false;
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

test("Android acknowledges journaled posts while the workspace is still loading history", async () => {
  const started = deferred<(packet: unknown) => void>(),
    stopped = deferred<void>();
  const entered = deferred<void>(),
    held = deferred<void>();
  const receipts: string[] = [];
  vi.mocked(invoke).mockImplementation(async (op, args) => {
    if (op === "prepare_channel_observer") return "observer";
    if (op === "run_channel_observer") {
      const stream = args as {
        liveActivity: string;
        events: { onmessage(packet: unknown): void };
      };
      expect(stream.liveActivity).toBe("workspace");
      started.resolve(stream.events.onmessage);
      return stopped.promise;
    }
    if (op === "acknowledge_channel_notice")
      receipts.push((args as { receipt: string }).receipt);
    if (op === "close_channel_observer") stopped.resolve();
  });
  const owner = new AbortController();
  const apply = vi.fn(
    async (notice: ChannelEventNotice, _signal: AbortSignal) => {
      if (notice.kind === "posts") {
        entered.resolve();
        await held.promise;
      }
    },
  );
  const native = accountChannelEvents(7);
  const journal = vi
    .fn<
      NonNullable<Parameters<typeof native.observeChannelEvents>[7]>["notice"]
    >()
    .mockResolvedValue(undefined);
  const online = vi.fn();
  const refreshReadSidebars = vi.fn().mockResolvedValue(undefined);
  let observed!: Promise<void>;
  const account = {
    observeChannelEvents: (
      receive: Parameters<typeof native.observeChannelEvents>[0],
      signal: AbortSignal,
    ) => {
      observed = native.observeChannelEvents(
        receive,
        signal,
        undefined,
        undefined,
        undefined,
        undefined,
        "workspace",
        { online, notice: journal },
      );
      return observed;
    },
    refreshReadSidebars,
  } as unknown as WorkspaceConnection;
  const sessionIssue = vi.fn();
  const state = { preferredTeam: "team", check: vi.fn(), report: vi.fn() };
  const hook = renderHook(() =>
    useAccountPostObserver(account, sessionIssue, undefined, state),
  );
  hook.result.current.active.current = {
    channelId: "general",
    signal: owner.signal,
    apply,
    suppressDesktopNotification: () => false,
  };
  try {
    const send = await started.promise;
    send({
      kind: "notice",
      generation: 0,
      receipt: "history",
      notice: created,
    });
    await entered.promise;
    const neighboring = {
      kind: "postActivity",
      channelIds: ["design"],
      deletedReply: false,
    };
    const deletion = {
      kind: "postActivity",
      channelIds: [],
      deletedReply: true,
    };
    const removed = {
      kind: "postActivity",
      channelIds: [],
      deletedReply: false,
      post: {
        kind: "deleted",
        channelId: "general",
        rootId: null,
        postId: "pending",
      },
    };
    const unfollow = {
      kind: "followedThreadsChanged",
      change: "following",
      threadId: "root",
      following: false,
    };
    const personal = {
      scope: "channelViews",
      channelTimes: { general: 120 },
    } as const;
    const intent = { kind: "channelReadIntent", ...personal } as const;
    for (const notice of [neighboring, deletion, removed, unfollow, intent])
      send({ kind: "activity", generation: 0, notice });
    await vi.waitFor(() => {
      expect(refreshReadSidebars.mock.calls.map((call) => call[1])).toEqual([
        ["design"],
      ]);
      expect(apply.mock.calls.map(([n]) => n)).toEqual([
        { ...created, activityDelivered: true },
        deletion,
        removed,
        unfollow,
        intent,
      ]);
    });
    await vi.waitFor(() => expect(receipts).toEqual(["history"]));
    expect(online).toHaveBeenCalledWith(true);
    expect(journal.mock.calls.map(([notice]) => notice)).toEqual([created]);

    send({
      kind: "notice",
      generation: 0,
      receipt: "follow",
      notice: unfollow,
    });
    await vi.waitFor(() => expect(receipts).toEqual(["history", "follow"]));
    held.resolve();
    expect(journal.mock.calls.map(([notice]) => notice)).toEqual([
      created,
      unfollow,
    ]);
    expect(apply).toHaveBeenCalledTimes(5);
    send({ kind: "activity", generation: 1, notice: intent });
    expect(refreshReadSidebars).toHaveBeenCalledOnce();
    expect(apply).toHaveBeenCalledTimes(5);
    owner.abort();
    hook.unmount();
    send({ kind: "activity", generation: 0, notice: neighboring });
    expect(refreshReadSidebars).toHaveBeenCalledOnce();
    expect(apply).toHaveBeenCalledTimes(5);
  } finally {
    held.resolve();
    owner.abort();
    hook.unmount();
    await observed;
  }
});

test("a replacement socket delivers a post while a retired catalog check waits for a local action", async () => {
  const started = deferred<(packet: unknown) => void>(),
    stopped = deferred<void>();
  const entered = deferred<void>(),
    held = deferred<void>();
  const owner = new AbortController();
  const receipts: string[] = [];
  vi.mocked(invoke).mockImplementation(async (op, args) => {
    if (op === "prepare_channel_observer") return "observer";
    if (op === "run_channel_observer") {
      started.resolve(
        (args as { events: { onmessage(packet: unknown): void } }).events
          .onmessage,
      );
      return stopped.promise;
    }
    if (op === "close_channel_observer") stopped.resolve();
    if (op === "acknowledge_channel_notice")
      receipts.push((args as { receipt: string }).receipt);
  });
  const queue = sidebarReadsFor(owner.signal, "team");
  const action = queue.action(owner.signal, () => held.promise);
  const read = vi.fn(async () => {});
  const observed = accountChannelEvents(7).observeChannelEvents(
    async (notice, delivery) => {
      if (notice.kind === "reconcile") {
        entered.resolve();
        await queue.passive(delivery, read);
      }
    },
    owner.signal,
  );
  try {
    const send = await started.promise;
    send({
      kind: "notice",
      receipt: "old",
      generation: 0,
      notice: { kind: "reconcile" },
    });
    await entered.promise;
    // Let the passive task reach the pending action before losing the socket.
    await Promise.resolve();
    send({ kind: "cancel", receipt: "old" });
    send({ kind: "socket", generation: 0, socket: "replacement" });
    send({ kind: "notice", receipt: "new", generation: 0, notice: created });
    await vi.waitFor(() => expect(receipts).toEqual(["new"]));
    expect(read).not.toHaveBeenCalled();
  } finally {
    held.resolve();
    await action;
    owner.abort();
    await observed;
  }
  expect(read).not.toHaveBeenCalled();
});

test("acknowledged receipts release their observer abort listeners on older WebViews", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any");
  Reflect.deleteProperty(AbortSignal, "any");
  installAbortSignalMethods();
  const owner = new AbortController();
  const add = vi.spyOn(owner.signal, "addEventListener");
  const remove = vi.spyOn(owner.signal, "removeEventListener");
  const started = deferred<(packet: unknown) => void>(),
    stopped = deferred<void>();
  const receipts: string[] = [];
  vi.mocked(invoke).mockImplementation(async (op, args) => {
    if (op === "prepare_channel_observer") return "observer";
    if (op === "run_channel_observer") {
      started.resolve(
        (args as { events: { onmessage(packet: unknown): void } }).events
          .onmessage,
      );
      return stopped.promise;
    }
    if (op === "close_channel_observer") stopped.resolve();
    if (op === "acknowledge_channel_notice")
      receipts.push((args as { receipt: string }).receipt);
  });
  const watching = accountChannelEvents(7).observeChannelEvents(
    async () => {},
    owner.signal,
  );
  try {
    const send = await started.promise;
    const baseline = add.mock.calls.length - remove.mock.calls.length;
    for (const receipt of ["first", "second", "third"]) {
      send({
        kind: "notice",
        generation: 0,
        receipt,
        notice: { kind: "reconcile" },
      });
      await vi.waitFor(() => expect(receipts).toContain(receipt));
      expect(add.mock.calls.length - remove.mock.calls.length).toBe(baseline);
    }
  } finally {
    owner.abort();
    await watching;
    if (descriptor) Object.defineProperty(AbortSignal, "any", descriptor);
    else Reflect.deleteProperty(AbortSignal, "any");
  }
});

test("a replayed reconciliation is acknowledged when the typing writer becomes ready before its receipt", async () => {
  const started = deferred<(packet: unknown) => void>(),
    stopped = deferred<void>();
  const receipts: string[] = [];
  vi.mocked(invoke).mockImplementation(async (op, args) => {
    if (op === "prepare_channel_observer") return "observer";
    if (op === "run_channel_observer") {
      started.resolve(
        (args as { events: { onmessage(packet: unknown): void } }).events
          .onmessage,
      );
      return stopped.promise;
    }
    if (op === "close_channel_observer") stopped.resolve();
    if (op === "acknowledge_channel_notice")
      receipts.push((args as { receipt: string }).receipt);
  });
  const owner = new AbortController();
  const held = deferred<void>();
  const entered = deferred<void>();
  const apply = async (notice: ChannelEventNotice) => {
    if (notice.kind === "reconcile") {
      entered.resolve();
      await held.promise;
    }
  };
  const done = accountChannelEvents(7).observeChannelEvents(
    apply,
    owner.signal,
  );
  try {
    const send = await started.promise;
    send({
      kind: "notice",
      generation: 0,
      receipt: "sync",
      notice: { kind: "reconcile" },
    });
    await entered.promise;
    send({ kind: "socket", generation: 0, socket: "resumed" });
    held.resolve();
    await vi.waitFor(() => expect(receipts).toEqual(["sync"]));
    send({ kind: "notice", generation: 0, receipt: "post", notice: created });
    await vi.waitFor(() => expect(receipts).toEqual(["sync", "post"]));
  } finally {
    held.resolve();
    owner.abort();
    await done;
  }
});

test("a local privacy roster failure is reported and the same subscription delivers the next post", async () => {
  const owner = new AbortController();
  const started = deferred<(packet: unknown) => void>();
  const stopped = deferred<void>();
  const receipts: string[] = [];
  const close = vi.fn(() => stopped.resolve());
  vi.mocked(invoke).mockImplementation(async (op, args) => {
    if (op === "prepare_channel_observer") return "observer";
    if (op === "run_channel_observer") {
      started.resolve(
        (args as { events: { onmessage(packet: unknown): void } }).events
          .onmessage,
      );
      return stopped.promise;
    }
    if (op === "acknowledge_channel_notice")
      receipts.push((args as { receipt: string }).receipt);
    if (op === "close_channel_observer") close();
  });
  const teamId = "t".repeat(26);
  const channelId = "c".repeat(26);
  const report = vi.fn();
  const check = createReadStateChecks(owner.signal, (task) => task(), report);
  const readTeamSidebar = vi
    .fn()
    .mockRejectedValueOnce("history_storage_unavailable");
  const refreshTeamSidebar = vi.fn();
  const apply = vi.fn().mockResolvedValue(undefined);
  const native = accountChannelEvents(7);
  const observe: WorkspaceConnection["observeChannelEvents"] = (
    apply,
    signal,
    socket,
    audience,
    reader,
    channel,
    owner,
  ) =>
    native.observeChannelEvents(
      apply,
      signal,
      socket,
      audience,
      reader,
      owner === "desktop",
      channel && owner === "workspace" ? "workspace" : undefined,
    );
  const account = {
    observeChannelEvents: observe,
    lifetime: owner.signal,
    readTeamSidebar,
    refreshTeamSidebar,
    refreshReadSidebars: vi.fn().mockResolvedValue(undefined),
  } as unknown as WorkspaceConnection;
  const { result, unmount } = renderHook(() =>
    useAccountPostObserver(account, vi.fn(), undefined, {
      preferredTeam: teamId,
      check,
      report,
    }),
  );
  result.current.active.current = {
    signal: owner.signal,
    apply,
    suppressDesktopNotification: () => false,
  };
  try {
    const send = await started.promise;
    send({
      kind: "notice",
      generation: 0,
      receipt: "privacy",
      notice: { kind: "channelPrivacyChanged", teamId, channelId },
    });
    await vi.waitFor(() =>
      expect(report).toHaveBeenCalledExactlyOnceWith(
        "history_storage_unavailable",
      ),
    );
    expect(readTeamSidebar).toHaveBeenCalledExactlyOnceWith(teamId);
    expect(refreshTeamSidebar).not.toHaveBeenCalled();
    send({ kind: "notice", generation: 0, receipt: "post", notice: created });
    await vi.waitFor(() => expect(receipts).toEqual(["privacy", "post"]));
    expect(apply).toHaveBeenCalledWith(
      targetPlatform === "android"
        ? { ...created, activityDelivered: true }
        : created,
      expect.any(AbortSignal),
    );
    expect(close).not.toHaveBeenCalled();
  } finally {
    unmount();
    owner.abort();
  }
});

test.each([403, 404, 503])(
  "denied channel and background team reads (%s) keep the account observer delivering events",
  async (status) => {
    const team = "t".repeat(26),
      channel = "c".repeat(26),
      denied = "d".repeat(26),
      userId = "u".repeat(26);
    const started = deferred<(packet: unknown) => void>();
    const stopped = deferred<void>(),
      release = deferred<void>(),
      retryStarted = deferred<void>(),
      releaseRetry = deferred<void>();
    const releaseRoster = deferred<void>();
    const joined = status === 403 ? [team] : [team, denied];
    const roster = vi
      .spyOn(directory, "loadAccountDirectory")
      .mockImplementation(async () => {
        await releaseRoster.promise;
        return {
          teams: joined.map((id) => ({
            team: { id, name: id, displayName: id, deleteAt: 0 },
            membership: { teamId: id, userId, deleteAt: 0 },
          })),
          preferences: [],
          formattingBarHidden: { post: false, comment: false, edit: false },
          emojiTone: "default",
          recentSchedule: null,
        };
      });
    let storedTeams = [team, denied];
    const acknowledgements: string[] = [];
    vi.mocked(invoke)
      .mockImplementation(async (op, args) => {
        switch (op) {
          case "prepare_channel_observer":
            return "observer";
          case "run_channel_observer":
            started.resolve(
              (args as { events: { onmessage(packet: unknown): void } }).events
                .onmessage,
            );
            return stopped.promise;
          case "close_channel_observer":
            stopped.resolve();
            return;
          case "acknowledge_channel_notice":
            acknowledgements.push((args as { receipt: string }).receipt);
            return true;
          case "read_state_teams":
            return (args as { channels: string[] | null }).channels === null
              ? { [team]: [], [denied]: [] }
              : { [team]: (args as { channels: string[] }).channels };
          case "begin_team_directory_load":
            return 15;
          case "store_team_directory":
            storedTeams = (args as { teams: { id: string }[] }).teams.map(
              (team) => team.id,
            );
            return true;
          case "begin_sidebar_load":
          case "begin_channel_member_load":
            return 1;
          case "store_channel_member_counts": {
            const { data } = args as {
              data: { channelId: string; totals: object };
            };
            return {
              memberOrder: "14",
              totalOrder: "14",
              channel: { ...data, ...data.totals, id: data.channelId },
            };
          }
          case "store_team_sidebar":
            return true;
          case "read_team_sidebar":
            return {
              data: {
                channels: [{ id: "g".repeat(26), kind: "G", mentionCount: 0 }],
              },
              memberOrders: { ["g".repeat(26)]: "42" },
            };
          case "cancel_channel_member_load":
            return;
        }
      })
      .mockResolvedValueOnce(7);
    const total = vi
      .spyOn(ChannelsApi.prototype, "getChannel")
      .mockImplementation(async ({ channelId }) => ({
        id: channelId,
        teamId: team,
        type: "O",
        deleteAt: 0,
        totalMsgCount: 5,
        totalMsgCountRoot: 5,
      }));
    let memberAttempts = 0;
    const member = vi
      .spyOn(ChannelsApi.prototype, "getChannelMember")
      .mockImplementation(async ({ channelId }) => {
        if (channelId === denied && ++memberAttempts === 1) {
          await release.promise;
          throw new ResponseError(new Response(null, { status }));
        }
        if (channelId === denied && memberAttempts === 2) {
          retryStarted.resolve();
          await releaseRetry.promise;
        }
        return {
          userId,
          channelId,
          lastViewedAt: 55,
          mentionCount: 0,
          msgCount: 5,
        };
      });
    let deniedCatalog = true;
    const catalog = vi
      .spyOn(directory, "loadTeamDirectory")
      .mockImplementation(async (_config, _user, id) => {
        if (id === denied && deniedCatalog) {
          deniedCatalog = false;
          throw new ResponseError(new Response(null, { status }));
        }
        return { teamId: id, channels: [], categories: [] };
      });
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      userId,
    );
    const owner = new AbortController();
    const report = vi.fn();
    const visits = channelVisitsFor(account);
    const check = createReadStateChecks(
      owner.signal,
      visits.afterPending,
      report,
      createAccountRosterCheck(
        account.lifetime,
        (signal) => account.refreshJoinedTeams(signal, "passive"),
        report,
      ),
    );
    const publish = vi.fn(),
      following = vi.fn();
    const done = account.observeChannelEvents(async (notice, signal) => {
      if (notice.kind === "ownReadChange" && notice.scope === "channelViews") {
        await visits.afterPending(() =>
          account.refreshReadSidebars(
            team,
            Object.keys(notice.channelTimes),
            signal,
            publish,
            check,
          ),
        );
      } else if (notice.kind === "reconcile") {
        await account.refreshReadSidebars(team, null, signal, publish, check);
      } else following(notice);
    }, owner.signal);
    try {
      const send = await started.promise;
      send({
        kind: "notice",
        receipt: "read",
        generation: 0,
        notice: {
          kind: "ownReadChange",
          scope: "channelViews",
          channelTimes: { [channel]: 55, [denied]: 52 },
        },
      });
      await vi.waitFor(() =>
        expect(publish).toHaveBeenCalledExactlyOnceWith([
          expect.objectContaining({ channelId: channel, order: "14" }),
        ]),
      );
      expect(acknowledgements).toEqual([]);
      release.resolve();
      await vi.waitFor(() => expect(acknowledgements).toEqual(["read"]));
      send({
        kind: "notice",
        generation: 0,
        receipt: "next",
        notice: { kind: "reconcile" },
      });
      await vi.waitFor(() =>
        expect(acknowledgements).toEqual(["read", "next"]),
      );
      expect(catalog.mock.calls.map((call) => call[2])).toEqual([team, denied]);
      expect(roster).toHaveBeenCalledTimes(status === 503 ? 0 : 1);
      const next = {
        kind: "ownReadChange",
        scope: "teamThreads",
        teamId: team,
        timestamp: null,
      };
      send({
        kind: "notice",
        receipt: "after-denial",
        generation: 0,
        notice: next,
      });
      await vi.waitFor(() =>
        expect(acknowledgements).toEqual(["read", "next", "after-denial"]),
      );
      expect(following).toHaveBeenCalledExactlyOnceWith(next);
      releaseRoster.resolve();
      await vi.waitFor(() => expect(storedTeams).toEqual(joined));
      if (status === 503) {
        await retryStarted.promise;
        send({
          kind: "notice",
          receipt: "other-channel",
          generation: 0,
          notice: {
            kind: "ownReadChange",
            scope: "channelViews",
            channelTimes: { [channel]: 56 },
          },
        });
        send({
          kind: "notice",
          receipt: "post",
          generation: 0,
          notice: created,
        });
        await vi.waitFor(() =>
          expect(acknowledgements.slice(-2)).toEqual(["other-channel", "post"]),
        );
        expect(following).toHaveBeenLastCalledWith(created);
        releaseRetry.resolve();
        await vi.waitFor(
          () => {
            expect(publish).toHaveBeenCalledWith([
              expect.objectContaining({ channelId: denied }),
            ]);
            expect(catalog).toHaveBeenCalledTimes(3);
            expect(publish).toHaveBeenCalledWith([
              expect.objectContaining({
                channelId: "g".repeat(26),
                order: "42",
                counts: expect.objectContaining({ mentionCount: 0 }),
              }),
            ]);
          },
          { timeout: 3000 },
        );
        expect(member.mock.calls.map(([request]) => request.channelId)).toEqual(
          [channel, denied, denied, channel],
        );
      }
      expect(report).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalledWith(
        "close_channel_observer",
        expect.anything(),
      );
    } finally {
      releaseRoster.resolve();
      total.mockRestore();
      releaseRetry.resolve();
      release.resolve();
      owner.abort();
      await done;
      await account.close();
    }
  },
);

test.each([false, true])(
  "offline cancels an earlier generation before the next notice (personal reads: %s)",
  async (personal) => {
    const started = deferred<void>(),
      applied = deferred<void>(),
      released = deferred<void>();
    const received = deferred<(packet: unknown) => void>(),
      stopped = deferred<void>();
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "prepare_channel_observer") return "observer";
      if (command === "run_channel_observer") {
        received.resolve(
          (args as { events: { onmessage: (packet: unknown) => void } }).events
            .onmessage,
        );
        return stopped.promise;
      }
      if (command === "close_channel_observer") stopped.resolve();
      if (command === "acknowledge_channel_notice") applied.resolve();
      if (command === "send_channel_typing") return true;
    });
    const owner = new AbortController();
    const attempts: AbortSignal[] = [];
    const notices: ChannelEventNotice[] = [];
    const audienceChanged = vi.fn();
    const apply = async (notice: ChannelEventNotice, signal: AbortSignal) => {
      attempts.push(signal);
      notices.push(notice);
      if (attempts.length === 1) {
        started.resolve();
        await released.promise;
      }
    };
    const { observeChannelEvents: observe, sendTyping } =
      accountChannelEvents(7);
    const socketChanged = vi.fn();
    const done = observe(apply, owner.signal, socketChanged, audienceChanged);
    const send = await received.promise;
    const typing = {
      kind: "typing",
      channelId: "c".repeat(26),
      userId: "u".repeat(26),
      rootId: "r".repeat(26),
      ageMs: 0,
    } satisfies ChannelEventNotice;
    const packet = {
      kind: "notice",
      receipt: "old",
      generation: 0,
      notice: personal
        ? ({
            kind: "ownReadChange",
            scope: "teamThreads",
            teamId: "t".repeat(26),
            timestamp: null,
          } satisfies ChannelEventNotice)
        : typing,
    };
    const nextNotice = personal
      ? ({ kind: "reconcile" } as const)
      : { ...typing, rootId: null, ageMs: 1600 };
    const channel = "a".repeat(26),
      root = "b".repeat(26);
    expect(await sendTyping(channel)).toBe(false);
    send({ kind: "socket", generation: 0, socket: "first-physical-socket" });
    expect(await sendTyping(channel)).toBe(true);
    send({
      ...packet,
      notice: personal ? packet.notice : { ...typing, decodedOffsetMs: 0 },
    });
    await started.promise;
    const audience = {
      kind: "audience",
      generation: 0,
      socket: "first-physical-socket",
      revision: 1,
      change: { kind: "membership", channelId: channel },
    };
    send(audience);
    expect(audienceChanged.mock.calls).toEqual([
      [{ kind: "membership", channelId: channel }],
    ]);
    expect(invoke).not.toHaveBeenCalledWith(
      "acknowledge_channel_notice",
      expect.anything(),
    );
    online.mockReturnValue(false);
    window.dispatchEvent(new Event("offline"));
    expect(await sendTyping(channel, root)).toBe(false);
    expect(attempts[0].aborted).toBe(true);
    online.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    send({ kind: "socket", generation: 0, socket: "late-old-socket" });
    expect(await sendTyping(channel, root)).toBe(false);
    send({ kind: "socket", generation: 2, socket: "second-physical-socket" });
    expect(await sendTyping(channel, root)).toBe(true);
    send(packet);
    send(audience);
    send({ ...audience, generation: 2 });
    expect(audienceChanged).toHaveBeenCalledTimes(1);
    send({
      ...audience,
      generation: 2,
      socket: "second-physical-socket",
      change: { kind: "membership", channelId: channel, own: "left" },
    });
    expect(audienceChanged).toHaveBeenLastCalledWith({
      kind: "membership",
      channelId: channel,
      own: "left",
    });
    send({ ...audience, generation: 2, socket: "second-physical-socket" });
    expect(audienceChanged).toHaveBeenCalledTimes(2);
    const direct = "d".repeat(26);
    expect(await sendTyping(direct, root, null)).toBe(true);
    clock.mockReturnValue(100);
    send({
      ...packet,
      notice: personal ? nextNotice : { ...nextNotice, decodedOffsetMs: 0 },
      receipt: "new",
      generation: 2,
    });
    send({ kind: "cancel", receipt: "old" });
    clock.mockReturnValue(1200);
    released.resolve();
    await applied.promise;
    expect(attempts).toHaveLength(2);
    expect(notices).toEqual([
      packet.notice,
      personal ? nextNotice : { ...nextNotice, ageMs: 2700 },
    ]);
    expect(attempts[1].aborted).toBe(false);
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([cmd]) => cmd === "acknowledge_channel_notice"),
    ).toEqual([
      [
        "acknowledge_channel_notice",
        { rid: 7, observer: "observer", receipt: "new" },
      ],
    ]);
    owner.abort();
    await done;
    expect(socketChanged.mock.calls).toEqual([
      ["first-physical-socket"],
      [null],
      ["second-physical-socket"],
      [null],
    ]);
    expect(await sendTyping(channel, root)).toBe(false);
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([cmd]) => cmd === "send_channel_typing"),
    ).toEqual([
      [
        "send_channel_typing",
        {
          rid: 7,
          socket: "first-physical-socket",
          revision: 0,
          channelId: channel,
          teamId: null,
          rootId: null,
        },
      ],
      [
        "send_channel_typing",
        {
          rid: 7,
          socket: "second-physical-socket",
          revision: 0,
          channelId: channel,
          teamId: null,
          rootId: root,
        },
      ],
      [
        "send_channel_typing",
        {
          rid: 7,
          socket: "second-physical-socket",
          revision: 1,
          channelId: direct,
          teamId: null,
          rootId: root,
        },
      ],
    ]);
    expect(invoke).toHaveBeenCalledWith("close_channel_observer", {
      rid: 7,
      observer: "observer",
    });
  },
);

test("remount waits for a cancelled native preparation to release its subscription", async () => {
  const prepared = deferred<string>(),
    closed = deferred<void>();
  const visits: string[] = [];
  let opens = 0;
  vi.mocked(invoke).mockImplementation(async (command) => {
    visits.push(command);
    if (command === "prepare_channel_observer")
      return ++opens === 1 ? prepared.promise : "second";
    if (command === "close_channel_observer" && opens === 1)
      return closed.promise;
    if (command === "run_channel_observer")
      throw new Error("signed account retired");
  });
  const first = new AbortController(),
    second = new AbortController();
  const { observeChannelEvents: observe } = accountChannelEvents(8);
  const a = observe(async () => undefined, first.signal);
  first.abort();
  const b = observe(async () => undefined, second.signal);
  prepared.resolve("first");
  await vi.waitFor(() =>
    expect(visits).toEqual([
      "prepare_channel_observer",
      "close_channel_observer",
    ]),
  );
  closed.resolve();
  await a;
  await expect(b).rejects.toThrow("signed account retired");
  expect(visits).toEqual([
    "prepare_channel_observer",
    "close_channel_observer",
    "prepare_channel_observer",
    "run_channel_observer",
    "close_channel_observer",
  ]);
});

test("ordered subscribers receive the same receipts with or without early audience observation", async () => {
  const receivers = new Map<number, (packet: unknown) => void>();
  const streams = new Map<number, ReturnType<typeof deferred<void>>>();
  const acknowledged = new Map<number, ReturnType<typeof deferred<void>>>();
  for (const rid of [7, 8]) {
    streams.set(rid, deferred());
    acknowledged.set(rid, deferred());
  }
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    const { rid, events } = args as {
      rid: number;
      events?: { onmessage: (packet: unknown) => void };
    };
    if (command === "prepare_channel_observer") return `${rid}`;
    if (command === "run_channel_observer" && events) {
      receivers.set(rid, events.onmessage);
      return streams.get(rid)?.promise;
    }
    if (command === "acknowledge_channel_notice")
      acknowledged.get(rid)?.resolve();
    if (command === "close_channel_observer") streams.get(rid)?.resolve();
  });
  const owner = new AbortController();
  const onAudience = vi.fn();
  const held = deferred<void>();
  const ordinary: ChannelEventNotice[] = [];
  const withAudience: ChannelEventNotice[] = [];
  const normal = accountChannelEvents(7).observeChannelEvents(
    async (notice) => {
      ordinary.push(notice);
      await held.promise;
    },
    owner.signal,
  );
  const optedIn = accountChannelEvents(8).observeChannelEvents(
    async (notice) => {
      withAudience.push(notice);
      await held.promise;
    },
    owner.signal,
    undefined,
    onAudience,
  );
  try {
    await vi.waitFor(() => expect(receivers.size).toBe(2));
    const departure = {
      kind: "teamDeparture",
      teamId: "t".repeat(26),
      own: true,
    };
    for (const receive of receivers.values()) {
      receive({
        kind: "audience",
        generation: 0,
        socket: null,
        revision: 0,
        change: departure,
      });
      receive({
        kind: "audience",
        generation: 0,
        socket: null,
        revision: 0,
        change: { kind: "policyChanged" },
        policyGeneration: 1,
      });
      receive({
        kind: "audience",
        generation: 1,
        socket: null,
        revision: 0,
        change: departure,
      });
    }
    expect(onAudience.mock.calls).toEqual([
      [departure],
      [{ kind: "policyChanged", policyGeneration: 1 }],
    ]);
    onAudience.mockClear();
    const channelId = "a".repeat(26);
    const posts = { kind: "posts", changes: [] };
    for (const [rid, receive] of receivers) {
      receive({ kind: "socket", generation: 0, socket: `${rid}` });
      receive({
        kind: "notice",
        generation: 0,
        receipt: "post",
        notice: posts,
      });
    }
    await vi.waitFor(() => {
      expect(ordinary).toEqual([posts]);
      expect(withAudience).toEqual([posts]);
    });
    const changes = [
      { kind: "readingPaused" },
      { kind: "membership", channelId, own: "left" },
      { kind: "activeMembersChanged" },
    ];
    for (const [rid, receive] of receivers)
      for (const [index, change] of changes.entries())
        receive({
          kind: "audience",
          generation: 0,
          socket: `${rid}`,
          revision: index + 1,
          change,
        });
    expect(onAudience.mock.calls).toEqual(changes.map((change) => [change]));
    expect(invoke).not.toHaveBeenCalledWith(
      "acknowledge_channel_notice",
      expect.anything(),
    );
    held.resolve();
    await Promise.all([...acknowledged.values()].map(({ promise }) => promise));
    expect(ordinary).toEqual([posts]);
    expect(withAudience).toEqual([posts]);
    expect(onAudience).toHaveBeenCalledTimes(3);
  } finally {
    held.resolve();
    owner.abort();
    await Promise.all([normal, optedIn]);
  }
});

const ipc = vi.mocked(invoke);

type Notice = Extract<ChannelEventNotice, { kind: "ownPostReminderReceipt" }>;
const first: Notice = {
  kind: "ownPostReminderReceipt",
  receiptId: "a".repeat(26),
  channelId: "c".repeat(26),
  postId: "p".repeat(26),
  teamName: "",
  targetTime: 1_817_000_123,
};

test("an obsolete signed policy cannot reopen typing on a new socket or interfere with a new account", async () => {
  vi.spyOn(workspace, "loadWorkspaceConfiguration").mockResolvedValue({
    server: {
      collapsedThreads: "disabled",
      separateUnreads: false,
      nameFormat: "username",
      lockNameFormat: false,
      userStatusesEnabled: true,
      fileUpload: { kind: "disabled" },
    },
    eventAddress: { url: "", securePort: "443" },
    typing: { enabled: true, intervalMs: "0", maxMembers: "200" },
  });
  const receipts = deferred<"sameInstallation">();
  const heldStore = deferred<void>();
  const sockets = new Map<number, (packet: unknown) => void>();
  const streams = new Map<number, () => void>();
  const sends: number[] = [];
  const own = "u".repeat(26);
  let loads = 0;
  ipc.mockImplementation(async (command, args) => {
    const request = args as {
      rid: number;
      load: number;
      userId: string;
      events: { onmessage: (packet: unknown) => void };
    };
    switch (command) {
      case "open_rest_connection":
        return request.userId === own ? 1 : 2;
      case "prepare_channel_observer":
        return String(request.rid);
      case "run_channel_observer":
        return new Promise<void>((end) => {
          streams.set(request.rid, end);
          sockets.set(request.rid, request.events.onmessage);
        });
      case "close_channel_observer":
        streams.get(request.rid)?.();
        return;
      case "close_rest_connection":
        return;
      case "begin_workspace_policy_load":
        return ++loads;
      case "store_workspace_policy":
        if (request.load === 2) {
          heldStore.resolve();
          return receipts.promise;
        }
        return "sameInstallation";
      case "send_channel_typing":
        sends.push(request.rid);
        return true;
      default:
        throw Error(`Unexpected IPC command ${command}`);
    }
  });
  const base = "https://chat.example.test/team";
  const controller = new AbortController();
  const firstAccount = await openAccountRestConnection(base, own);
  const secondAccount = await openAccountRestConnection(base, "v".repeat(26));
  const observe = (account: typeof firstAccount) =>
    account.observeChannelEvents(async () => {}, controller.signal);
  const observations = [observe(firstAccount), observe(secondAccount)];
  const socket = (name: string | null) => ({
    kind: "socket",
    generation: 0,
    socket: name,
  });
  const location = { channelId: "c".repeat(26), rootId: "" };
  try {
    await vi.waitFor(() => expect(sockets.size).toBe(2));
    await firstAccount.refreshWorkspaceServerPolicy();
    const old = firstAccount.refreshWorkspaceServerPolicy();
    await heldStore.promise;
    sockets.get(1)?.(socket("one"));
    sockets.get(1)?.(socket(null));
    sockets.get(1)?.({ ...socket("replacement"), policyGeneration: 1 });
    // The earlier condition was decoded during disconnect but only delivered
    // to JavaScript on the replacement socket.
    sockets.get(1)?.({
      ...socket("one"),
      kind: "audience",
      revision: 1,
      change: { kind: "policyChanged" },
      policyGeneration: 1,
    });
    sockets.get(2)?.(socket("two"));
    await secondAccount.refreshWorkspaceServerPolicy();
    // The old IPC completed before the event; its reply is only arriving now.
    receipts.resolve("sameInstallation");
    await expect(old).resolves.toBe(false);
    expect(firstAccount.composerTyping.enabled()).toBe(false);
    await firstAccount.composerTyping.signal(location, 2);
    await secondAccount.composerTyping.signal(location, 2);
    expect(sends).toEqual([2]);
    await firstAccount.refreshWorkspaceServerPolicy();
    expect(firstAccount.composerTyping.enabled()).toBe(true);
    await firstAccount.composerTyping.signal(location, 2);
    expect(sends).toEqual([2, 1]);
  } finally {
    receipts.resolve("sameInstallation");
    controller.abort();
    await Promise.all(observations);
    await Promise.all([firstAccount.close(), secondAccount.close()]);
  }
});

function fixture() {
  const subscriptions = new Map<
    string,
    { event: (packet: unknown) => void; close: () => void }
  >();
  const acknowledgements: string[] = [];
  let sequence = 0;
  ipc.mockImplementation(async (command, args) => {
    if (command === "prepare_channel_observer") return String(++sequence);
    const options = args as {
      observer: string;
      receipt: string;
      events: { onmessage: (packet: unknown) => void };
    };
    if (command === "run_channel_observer")
      return new Promise<void>((resolve) =>
        subscriptions.set(options.observer, {
          event: options.events.onmessage,
          close: resolve,
        }),
      );
    if (command === "close_channel_observer") {
      subscriptions.get(options.observer)?.close();
      return;
    }
    if (command === "acknowledge_channel_notice") {
      acknowledgements.push(options.receipt);
      return true;
    }
    if (command === "set_channel_observer_active") return;
    throw Error(`Unexpected IPC command ${command}`);
  });
  return {
    acknowledgements,
    packet(value: unknown) {
      subscriptions.get("1")?.event(value);
    },
    replaceQueue() {
      subscriptions.get("1")?.event({
        kind: "audience",
        socket: null,
        revision: 0,
        generation: 0,
        policyGeneration: 1,
        change: { kind: "policyChanged", freshQueue: true },
      });
    },
    async send(
      observer: string,
      receipt: string,
      notice: ChannelEventNotice,
      generation = 0,
    ) {
      await vi.waitFor(() => expect(subscriptions.has(observer)).toBe(true));
      subscriptions.get(observer)?.event({
        kind: "notice",
        notice,
        receipt,
        generation,
      });
    },
  };
}

test("a desktop observer starts hidden and only network changes interrupt it", async () => {
  const native = fixture();
  const controller = new AbortController();
  const visibility = vi.spyOn(document, "visibilityState", "get");
  visibility.mockReturnValue("hidden");
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const reached = deferred<AbortSignal>();
  const retired = deferred<void>();
  const apply = vi.fn(
    async (_notice: ChannelEventNotice, signal: AbortSignal) => {
      if (apply.mock.calls.length !== 2) return;
      reached.resolve(signal);
      await new Promise<void>((done) =>
        signal.addEventListener("abort", () => done(), { once: true }),
      );
      retired.resolve();
    },
  );
  const observed = accountChannelEvents(1).observeChannelEvents(
    apply,
    controller.signal,
  );
  const channel: ChannelEventNotice = {
    kind: "posts",
    changes: [
      {
        kind: "created",
        channelId: "c".repeat(26),
        postId: "p".repeat(26),
        rootId: null,
        audience: { mentioned: true, following: false },
        notification: { channelKind: "O", channelDisplayName: "News" },
      },
    ],
  };
  const thread: ChannelEventNotice = {
    kind: "posts",
    changes: [
      {
        kind: "created",
        channelId: "c".repeat(26),
        postId: "r".repeat(26),
        rootId: "p".repeat(26),
        audience: { mentioned: false, following: true },
        notification: { channelKind: "O", senderName: "@colleague" },
      },
    ],
  };
  try {
    await native.send("1", "hidden-channel", channel);
    expect(ipc).toHaveBeenCalledWith("prepare_channel_observer", {
      rid: 1,
      active: true,
    });
    await vi.waitFor(() =>
      expect(native.acknowledgements).toEqual(["hidden-channel"]),
    );
    await native.send("1", "held-thread", thread);
    const attempt = await reached.promise;
    online.mockReturnValue(false);
    window.dispatchEvent(new Event("offline"));
    expect(attempt.aborted).toBe(true);
    await retired.promise;
    await native.send("1", "still-offline", thread, 1);
    online.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    await native.send("1", "hidden-thread", thread, 2);
    await vi.waitFor(() =>
      expect(native.acknowledgements).toEqual([
        "hidden-channel",
        "hidden-thread",
      ]),
    );
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await native.send("1", "restored", { kind: "reconcile" }, 2);
    await vi.waitFor(() =>
      expect(native.acknowledgements).toEqual([
        "hidden-channel",
        "hidden-thread",
        "restored",
      ]),
    );
    expect(apply.mock.calls.map(([notice]) => notice)).toEqual([
      channel,
      thread,
      thread,
      { kind: "reconcile" },
    ]);
    expect(
      ipc.mock.calls.filter(([cmd]) => cmd === "set_channel_observer_active"),
    ).toEqual([
      [
        "set_channel_observer_active",
        { rid: 1, observer: "1", active: false, generation: 1 },
      ],
      [
        "set_channel_observer_active",
        { rid: 1, observer: "1", active: true, generation: 2 },
      ],
    ]);
  } finally {
    controller.abort();
    await observed;
  }
});

test("an initially hidden mobile observer starts only when its window is visible", async () => {
  platform.mobile = true;
  const native = fixture();
  const controller = new AbortController();
  const visibility = vi.spyOn(document, "visibilityState", "get");
  visibility.mockReturnValue("hidden");
  const apply = vi.fn().mockResolvedValue(undefined);
  const observed = accountChannelEvents(1).observeChannelEvents(
    apply,
    controller.signal,
  );
  try {
    await native.send("1", "hidden", { kind: "reconcile" });
    expect(ipc).toHaveBeenCalledWith("prepare_channel_observer", {
      rid: 1,
      active: false,
    });
    expect(apply).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await native.send("1", "foreground", { kind: "reconcile" }, 1);
    await vi.waitFor(() =>
      expect(native.acknowledgements).toEqual(["foreground"]),
    );
    expect(apply).toHaveBeenCalledOnce();
  } finally {
    controller.abort();
    await observed;
  }
});

test("abandoned applications can replay while a completed reminder is deduplicated per account", async () => {
  const native = fixture();
  const { observeChannelEvents: observe } = accountChannelEvents(1);
  const cancelled = new AbortController();
  let abandonedSignal: AbortSignal | undefined;
  const applying = observe(async (_, signal) => {
    abandonedSignal = signal;
    await new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
  }, cancelled.signal);
  await native.send("1", "abandoned", first);
  await vi.waitFor(() => expect(abandonedSignal).toBeDefined());
  cancelled.abort();
  await applying;
  expect(abandonedSignal?.aborted).toBe(true);
  expect(native.acknowledgements).toEqual([]);

  const replacement = new AbortController();
  const apply = vi.fn().mockResolvedValue(undefined);
  const observed = observe(apply, replacement.signal);
  const second = { ...first, receiptId: "b".repeat(26) };
  try {
    await native.send("2", "replayed", first);
    await vi.waitFor(() =>
      expect(native.acknowledgements).toEqual(["replayed"]),
    );
    await native.send("2", "duplicate", first);
    await native.send("2", "second", second);
    await vi.waitFor(() =>
      expect(native.acknowledgements).toEqual([
        "replayed",
        "duplicate",
        "second",
      ]),
    );
    expect(apply.mock.calls.map(([notice]) => notice)).toEqual([first, second]);
  } finally {
    replacement.abort();
    await observed;
  }

  const peer = new AbortController();
  const peerApply = vi.fn().mockResolvedValue(undefined);
  const peerObserved = accountChannelEvents(2).observeChannelEvents(
    peerApply,
    peer.signal,
  );
  try {
    await native.send("3", "peer", first);
    await vi.waitFor(() => expect(peerApply).toHaveBeenCalledOnce());
  } finally {
    peer.abort();
    await peerObserved;
  }
});

test("a reminder packet from a previous foreground generation is discarded", async () => {
  platform.mobile = true;
  const native = fixture();
  const controller = new AbortController();
  const apply = vi.fn().mockResolvedValue(undefined);
  let visibility = document.visibilityState;
  const before = Object.getOwnPropertyDescriptor(document, "visibilityState");
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
  const observed = accountChannelEvents(1).observeChannelEvents(
    apply,
    controller.signal,
  );
  try {
    await vi.waitFor(() =>
      expect(ipc).toHaveBeenCalledWith(
        "run_channel_observer",
        expect.anything(),
      ),
    );
    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() =>
      expect(ipc).toHaveBeenCalledWith("set_channel_observer_active", {
        rid: 1,
        observer: "1",
        generation: 2,
        active: true,
      }),
    );
    await native.send("1", "previous", first);
    await native.send("1", "current", first, 2);
    await vi.waitFor(() =>
      expect(native.acknowledgements).toEqual(["current"]),
    );
    expect(apply).toHaveBeenCalledOnce();
  } finally {
    controller.abort();
    await observed;
    if (before) Object.defineProperty(document, "visibilityState", before);
    else Reflect.deleteProperty(document, "visibilityState");
  }
});

const created = {
  kind: "posts",
  changes: [
    {
      kind: "created",
      channelId: "c".repeat(26),
      postId: "p".repeat(26),
      rootId: null,
      audience: { mentioned: false, following: false },
      notification: {
        channelKind: "O",
        senderName: "@author",
        image: false,
        otherFile: false,
      },
    },
  ],
} satisfies ChannelEventNotice;

const personal = {
  kind: "personalPost",
  change: "created",
  postId: first.receiptId,
  channelId: first.channelId,
  rootId: null,
  userId: null,
  username: null,
  at: 1_817_000_123_000,
  message: "Only for me",
  attachments: [],
} satisfies ChannelEventNotice;
test.each([
  {
    scene: "personal post",
    notice: personal,
    peerNotice: { ...personal, postId: "b".repeat(26) },
  },
  {
    scene: "reminder receipt",
    notice: first,
    peerNotice: { ...first, receiptId: "b".repeat(26) },
  },
  {
    scene: "post notification",
    notice: created,
    peerNotice: {
      ...created,
      changes: created.changes.map((change) => ({
        ...change,
        postId: "b".repeat(26),
        notification: {
          channelKind: "P" as const,
          senderName: "@reader",
          image: true,
          otherFile: true,
        },
      })),
    },
  },
])(
  "starting account close cancels a held $scene before native close settles",
  ({ notice, peerNotice }) => checkRetiredNotice(notice, peerNotice),
);

async function checkRetiredNotice(
  notice: ChannelEventNotice,
  peerNotice: ChannelEventNotice,
) {
  vi.spyOn(workspace, "loadWorkspaceConfiguration").mockResolvedValue({
    server: {
      collapsedThreads: "disabled",
      separateUnreads: false,
      nameFormat: "username",
      lockNameFormat: false,
      userStatusesEnabled: true,
      fileUpload: { kind: "disabled" },
    },
    eventAddress: { url: "", securePort: "443" },
    typing: { enabled: true, intervalMs: "0", maxMembers: "200" },
  });
  const typingCalls: unknown[] = [];
  const ownSockets = vi.fn();
  const ownAudience = vi.fn();
  const nativeClose = deferred<void>();
  const readStarted = deferred<AbortSignal>();
  const releaseRead = deferred<void>();
  const readFinished = deferred<void>();
  const subscriptions = new Map<
    number,
    {
      send: (packet: unknown) => void;
      stop: () => void;
    }
  >();
  const acknowledgements: [number, string][] = [];
  const ownId = "u".repeat(26);
  const peerId = "v".repeat(26);
  ipc.mockImplementation(async (command, args) => {
    const request = args as {
      rid: number;
      userId: string;
      receipt: string;
      events: { onmessage: (packet: unknown) => void };
    };
    switch (command) {
      case "begin_workspace_policy_load":
        return 1;
      case "store_workspace_policy":
        return "sameInstallation";
      case "send_channel_typing":
        typingCalls.push(args);
        return true;
      case "open_rest_connection":
        return request.userId === ownId ? 1 : 2;
      case "prepare_channel_observer":
        return `observer-${request.rid}`;
      case "run_channel_observer":
        return new Promise<void>((stop) =>
          subscriptions.set(request.rid, {
            send: request.events.onmessage,
            stop,
          }),
        );
      case "close_channel_observer":
        subscriptions.get(request.rid)?.stop();
        return;
      case "close_rest_connection":
        if (request.rid === 1) await nativeClose.promise;
        subscriptions.get(request.rid)?.stop();
        return;
      case "acknowledge_channel_notice":
        acknowledgements.push([request.rid, request.receipt]);
        return true;
      default:
        throw Error(`Unexpected IPC command ${command}`);
    }
  });

  const base = "https://chat.example.test/team";
  const owner = await openAccountRestConnection(base, ownId);
  const peer = await openAccountRestConnection(base, peerId);
  const caller = new AbortController();
  const peerCaller = new AbortController();
  const publish = vi.fn();
  const deliver = owner
    .observeChannelEvents(
      async (_, signal) => {
        readStarted.resolve(signal);
        await releaseRead.promise;
        if (!signal.aborted) publish();
        readFinished.resolve();
      },
      caller.signal,
      ownSockets,
      ownAudience,
    )
    .catch((error: unknown) => error);
  const peerApply = vi.fn().mockResolvedValue(undefined);
  const peerDelivery = peer.observeChannelEvents(peerApply, peerCaller.signal);
  const packet = { kind: "notice", generation: 0, notice };
  let closing: Promise<void> | undefined;
  try {
    await vi.waitFor(() => expect(subscriptions.size).toBe(2));
    await owner.refreshWorkspaceServerPolicy();
    const channelId = "c".repeat(26);
    const location = { channelId, rootId: "" };
    const physicalSocket = {
      kind: "socket",
      socket: "active-socket",
      generation: 0,
    };
    subscriptions.get(1)?.send(physicalSocket);
    const membership = { kind: "membership", channelId };
    subscriptions.get(1)?.send({
      ...physicalSocket,
      kind: "audience",
      revision: 1,
      change: membership,
    });
    expect(ownAudience).toHaveBeenLastCalledWith(membership);
    subscriptions.get(1)?.send({ ...packet, receipt: "retiring" });
    const signal = await readStarted.promise;

    await owner.composerTyping.signal(location, 1, null);
    expect(typingCalls).toEqual([
      expect.objectContaining({
        rid: 1,
        socket: "active-socket",
        revision: 1,
        channelId,
      }),
    ]);
    closing = owner.close();
    expect(ownSockets.mock.calls).toEqual([["active-socket"], [null]]);
    expect(owner.composerTyping.enabled()).toBe(false);
    await owner.composerTyping.signal(location, 1, null);
    expect(typingCalls).toHaveLength(1);
    expect(owner.lifetime.aborted).toBe(true);
    expect(caller.signal.aborted).toBe(false);
    expect(ipc).toHaveBeenCalledWith("close_rest_connection", { rid: 1 });
    subscriptions.get(1)?.send({ ...packet, receipt: "late-old-owner" });
    releaseRead.resolve();
    await readFinished.promise;
    subscriptions
      .get(2)
      ?.send({ ...packet, notice: peerNotice, receipt: "peer" });
    await vi.waitFor(() => expect(peerApply).toHaveBeenCalledOnce());
    expect(peerApply).toHaveBeenCalledWith(peerNotice, expect.any(AbortSignal));

    expect({
      published: publish.mock.calls.length,
      aborted: signal.aborted,
      acknowledgements,
    }).toEqual({
      published: 0,
      aborted: true,
      acknowledgements: [[2, "peer"]],
    });
    expect(peer.lifetime.aborted).toBe(false);
    peerCaller.abort();
    await expect(peerDelivery).resolves.toBeUndefined();
    nativeClose.resolve();
    await closing;
    await expect(deliver).resolves.toBe("cancelled");
  } finally {
    releaseRead.resolve();
    nativeClose.resolve();
    caller.abort();
    peerCaller.abort();
    await Promise.all([
      closing ?? owner.close(),
      peer.close(),
      deliver,
      peerDelivery,
    ]);
  }
}

test.each([true, false])(
  "the signed account observer feeds visible editors (mobile=%s)",
  async (mobile) => {
    platform.mobile = mobile;
    const channelId = "c".repeat(26);
    const rootId = "r".repeat(26);
    const authorId = "p".repeat(26);
    const ready = deferred<(event: unknown) => void>();
    const stopped = deferred<void>();
    const history = deferred<void>();
    const result = {
      server: {
        collapsedThreads: "disabled",
        separateUnreads: false,
        nameFormat: "username",
        lockNameFormat: false,
        userStatusesEnabled: true,
        fileUpload: { kind: "disabled" },
      },
      eventAddress: { url: "", securePort: "443" },
      typing: { enabled: true, intervalMs: "9000", maxMembers: "200" },
    } satisfies Awaited<
      ReturnType<typeof workspace.loadWorkspaceConfiguration>
    >;
    const policy = vi
      .spyOn(workspace, "loadWorkspaceConfiguration")
      .mockResolvedValue(result);
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("visible");
    const acknowledged: string[] = [];
    let observerStart = 0;
    ipc.mockImplementation(async (command, args) => {
      const request = args as {
        receipt: string;
        events: { onmessage: (event: unknown) => void };
      };
      switch (command) {
        case "open_rest_connection":
          return 37;
        case "begin_workspace_policy_load":
          return 1;
        case "store_workspace_policy":
          return "sameInstallation";
        case "prepare_channel_observer":
          return "observer";
        case "run_channel_observer":
          observerStart = performance.now();
          ready.resolve(request.events.onmessage);
          return stopped.promise;
        case "acknowledge_channel_notice":
          acknowledged.push(request.receipt);
          return true;
        case "close_channel_observer":
          stopped.resolve();
          return;
        case "close_rest_connection":
        case "set_channel_observer_active":
          return;
        default:
          throw Error(`Unexpected operation ${command}`);
      }
    });
    const account = await openAccountRestConnection(
      "https://chat.example.test/team",
      "a".repeat(26),
    );
    const control = new AbortController();
    const observing = account.observeChannelEvents(async (notice) => {
      if (notice.kind === "posts") await history.promise;
    }, control.signal);
    const main = account.incomingTyping({ channelId });
    const thread = account.incomingTyping({ channelId, rootId });
    const mainChanged = vi.fn(),
      threadChanged = vi.fn();
    const offMain = main.subscribe(mainChanged),
      offThread = thread.subscribe(threadChanged);
    const send = await ready.promise;
    function socket(value: string | null, generation: number) {
      send({ kind: "socket", socket: value, generation });
    }
    function typing(
      receipt: string,
      root: string | null,
      generation: number,
      ageMs = 0,
      decodedOffsetMs = Math.max(0, performance.now() - observerStart - ageMs),
    ) {
      send({
        kind: "notice",
        receipt,
        generation,
        notice: {
          kind: "typing",
          channelId,
          userId: authorId,
          rootId: root,
          ageMs,
          decodedOffsetMs,
        },
      });
    }
    async function ack(receipt: string) {
      await vi.waitFor(() => expect(acknowledged).toContain(receipt));
    }
    try {
      send({ kind: "reader", active: true, generation: 0 });
      socket("socket1", 0);
      typing("unknown", null, 0);
      await ack("unknown");
      expect(main.snapshot()).toEqual([]);
      expect(mainChanged).not.toHaveBeenCalled();
      await account.refreshWorkspaceServerPolicy();
      typing("expired", rootId, 0, 9000);
      await ack("expired");
      expect(thread.snapshot()).toEqual([]);
      expect(threadChanged).not.toHaveBeenCalled();
      ipc.mockClear();
      typing("main", null, 0);
      await ack("main");
      typing("thread", rootId, 0);
      await ack("thread");
      expect([main.snapshot(), thread.snapshot()]).toEqual([
        [authorId],
        [authorId],
      ]);
      expect(mainChanged).toHaveBeenCalledOnce();
      expect(threadChanged).toHaveBeenCalledOnce();
      send({
        kind: "notice",
        receipt: "posted",
        generation: 0,
        notice: {
          kind: "posts",
          changes: [
            {
              kind: "created",
              channelId,
              rootId,
              postId: "q".repeat(26),
              authorId,
              audience: { mentioned: false, following: false },
            },
          ],
        },
      });
      await vi.waitFor(() => expect(thread.snapshot()).toEqual([]));
      expect(main.snapshot()).toEqual([authorId]);
      expect(acknowledged).not.toContain("posted");
      history.resolve();
      await ack("posted");
      expect(ipc.mock.calls.map(([command]) => command)).toEqual([
        "acknowledge_channel_notice",
        "acknowledge_channel_notice",
        "acknowledge_channel_notice",
      ]);
      expect(policy).toHaveBeenCalledOnce();

      send({ kind: "reader", active: false, generation: 0 });
      socket(null, 0);
      typing("after-eof", rootId, 0);
      await ack("after-eof");
      expect(thread.snapshot()).toEqual([]);
      send({ kind: "reader", active: true, generation: 0 });
      typing("new-socket", null, 0, 100);
      await ack("new-socket");
      socket("replacement", 0);
      expect(main.snapshot()).toEqual([authorId]);

      visibility.mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      expect([main.snapshot(), thread.snapshot()]).toEqual([[], []]);
      if (!mobile) {
        typing("hidden", rootId, 0);
        await ack("hidden");
        expect(thread.snapshot()).toEqual([]);
      }
      const generation = mobile ? 2 : 0;
      visibility.mockReturnValue("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      send({ kind: "reader", active: true, generation });
      socket("socket2", generation);
      vi.spyOn(Date, "now").mockReturnValue(123);
      typing("queued-before-restore", null, generation, 1, 0);
      await ack("queued-before-restore");
      expect(main.snapshot()).toEqual([]);
      typing("stale", null, generation + 1);
      vi.spyOn(Date, "now").mockReturnValue(9_000_000_000_000);
      typing("current", rootId, generation);
      await ack("current");
      expect(acknowledged).not.toContain("stale");
      expect([main.snapshot(), thread.snapshot()]).toEqual([[], [authorId]]);

      const pending =
        deferred<
          Awaited<ReturnType<typeof workspace.loadWorkspaceConfiguration>>
        >();
      policy.mockReturnValueOnce(pending.promise);
      const refreshing = account.refreshWorkspaceServerPolicy();
      try {
        expect(thread.snapshot()).toEqual([]);
        typing("refreshing", null, generation);
        await ack("refreshing");
        expect(main.snapshot()).toEqual([]);
      } finally {
        pending.resolve({
          ...result,
          typing: { ...result.typing, enabled: false },
        });
        await refreshing;
      }
      typing("disabled", rootId, generation);
      await ack("disabled");
      expect(thread.snapshot()).toEqual([]);
    } finally {
      history.resolve();
      offMain();
      offThread();
      control.abort();
      try {
        await observing;
      } finally {
        await account.close();
      }
    }
  },
);

test("an unopened background account confirms the native route before receipts, and verifies a changed policy", async () => {
  vi.useFakeTimers();
  const server = "https://south.test";
  const config = vi
    .spyOn(workspace, "loadWorkspaceConfiguration")
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValue({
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
  const held = deferred<void>();
  let routeAllowed = false;
  let receive: ((packet: unknown) => void) | undefined;
  const listener = { opened: vi.fn(), closed: vi.fn(), notice: vi.fn() };
  const pool = accountEventConnections(listener);
  ipc.mockImplementation(async (op, args) => {
    switch (op) {
      case "get_current_account_id":
        return "u".repeat(26);
      case "open_rest_connection":
        return 7;
      case "begin_workspace_policy_load":
        return 9;
      case "store_workspace_policy":
        routeAllowed = true;
        return "sameInstallation";
      case "prepare_channel_observer":
        return "reader";
      case "run_channel_observer":
        receive = (args as { events: { onmessage(packet: unknown): void } })
          .events.onmessage;
        return held.promise;
      case "close_channel_observer":
        held.resolve();
        return;
      case "history_sync":
        expect(args).toMatchObject({ rid: 7, operation: { kind: "queue" } });
        return { revision: "1", deletions: {} };
      case "cancel_workspace_policy_load":
      case "acknowledge_channel_notice":
      case "close_rest_connection":
        return;
      default:
        throw Error("Unexpected IPC " + op);
    }
  });
  try {
    pool.reconcile(["https://north.test", server], "https://north.test");
    await vi.advanceTimersByTimeAsync(0);
    expect(receive).toBeDefined();
    expect(routeAllowed).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(routeAllowed).toBe(true);
    if (routeAllowed) {
      receive?.({ kind: "socket", generation: 0, socket: "south" });
      receive?.({
        kind: "notice",
        generation: 0,
        receipt: "live",
        notice: created,
      });
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(listener.notice).toHaveBeenCalledOnce();
    expect(ipc).toHaveBeenCalledWith(
      "acknowledge_channel_notice",
      expect.objectContaining({ receipt: "live", rid: 7 }),
    );
    routeAllowed = false;
    receive?.({
      kind: "audience",
      socket: "south",
      generation: 0,
      revision: 1,
      policyGeneration: 1,
      change: { kind: "policyChanged" },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(routeAllowed).toBe(true);
    expect(config).toHaveBeenCalledTimes(3);
  } finally {
    pool.close();
    await vi.advanceTimersByTimeAsync(0);
    vi.useRealTimers();
  }
});

test.each(["edited", "backdated", "deleted", "left", "closed"] as const)(
  "personal handles retire when the post or observer is %s",
  async (transition) => {
    const native = fixture();
    const stop = new AbortController();
    const owner = {
      executeCardAction: vi.fn().mockResolvedValue({ kind: "accepted" }),
    };
    const other = { executeCardAction: vi.fn() };
    let commands: Extract<
      ChannelEventNotice,
      { kind: "personalPost"; change: "created" | "edited" }
    >["commands"];
    const observing = accountChannelEvents(
      1,
      owner.executeCardAction,
    ).observeChannelEvents(async (event) => {
      if (event.kind === "personalPost" && event.change === "created")
        commands = event.commands;
    }, stop.signal);
    try {
      await native.send("1", "initial", {
        ...personal,
        attachments: [{ actions: [{ id: "go", cookie: "private" }] }],
      });
      await vi.waitFor(() => expect(commands).toBeDefined());
      if (transition !== "closed") {
        await native.send(
          "1",
          "change",
          transition === "left"
            ? {
                kind: "ownChannelMembership",
                channelId: personal.channelId,
                change: "left",
              }
            : transition === "deleted"
              ? {
                  kind: "personalPost",
                  change: "deleted",
                  postId: personal.postId,
                }
              : {
                  ...personal,
                  change: "edited",
                  at: personal.at + (transition === "backdated" ? -1 : 1),
                  attachments: [{ actions: [{ id: "go", cookie: "fresh" }] }],
                },
        );
        await vi.waitFor(() =>
          expect(native.acknowledgements).toContain("change"),
        );
      } else stop.abort();
      expect((await commands?.send(owner, "go"))?.kind).toBe("unavailable");
      expect(owner.executeCardAction).not.toHaveBeenCalled();
      expect((await commands?.send(other, "go"))?.kind).toBe("unavailable");
      expect(other.executeCardAction).not.toHaveBeenCalled();
    } finally {
      stop.abort();
      await observing;
    }
  },
);

test("an edit replay keeps a pending personal action until a replacement queue retires it", async () => {
  const native = fixture(),
    stop = new AbortController();
  let finish!: () => void;
  const owner = {
    executeCardAction: vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ kind: "accepted" });
        }),
    ),
  };
  const apply = vi.fn().mockResolvedValue(undefined);
  const observing = accountChannelEvents(
    1,
    owner.executeCardAction,
  ).observeChannelEvents(apply, stop.signal);
  const edit = (cookie = "private") => ({
    ...personal,
    change: "edited" as const,
    attachments: [{ actions: [{ id: "go", cookie }] }],
  });
  try {
    await native.send("1", "initial", personal);
    await native.send("1", "older", edit("earlier"));
    await native.send("1", "edit", edit());
    await vi.waitFor(() => expect(native.acknowledgements).toContain("edit"));
    const handle = apply.mock.calls.at(-1)?.[0].commands;
    const first = handle.send(owner, "go");
    await native.send("1", "older-again", edit("earlier"));
    await native.send("1", "replay", edit());
    await vi.waitFor(() => expect(native.acknowledgements).toContain("replay"));
    finish();
    expect((await first).kind).toBe("accepted");
    expect(apply).toHaveBeenCalledTimes(3);
    const second = handle.send(owner, "go");
    native.replaceQueue();
    finish();
    expect((await second).kind).toBe("unavailable");
    expect((await handle.send(owner, "go")).kind).toBe("unavailable");
    expect(owner.executeCardAction).toHaveBeenCalledTimes(2);
  } finally {
    stop.abort();
    await observing;
  }
});

test.each(["dismiss", "deletion", "roster"] as const)(
  "a replay after %s cannot issue a replacement command",
  async (kind) => {
    const native = fixture(),
      stop = new AbortController(),
      apply = vi.fn().mockResolvedValue(undefined);
    const owner = {
      executeCardAction: vi.fn().mockResolvedValue({ kind: "accepted" }),
    };
    const observing = accountChannelEvents(
      1,
      owner.executeCardAction,
    ).observeChannelEvents(apply, stop.signal);
    const create = () => ({
      ...personal,
      attachments: [{ actions: [{ id: "go", cookie: "token" }] }],
    });
    try {
      await native.send("1", "first", create());
      await vi.waitFor(() =>
        expect(native.acknowledgements).toContain("first"),
      );
      const handle = apply.mock.calls[0][0].commands;
      if (kind === "dismiss") handle.retire();
      else {
        await native.send(
          "1",
          "end",
          kind === "roster"
            ? { kind: "reconcile", joinedTeams: [] }
            : {
                kind: "personalPost",
                change: "deleted",
                postId: personal.postId,
              },
        );
        await vi.waitFor(() =>
          expect(native.acknowledgements).toContain("end"),
        );
      }
      expect((await handle.send(owner, "go")).kind).toBe("unavailable");
      apply.mockClear();
      await native.send("1", "again", create());
      await vi.waitFor(() =>
        expect(native.acknowledgements).toContain("again"),
      );
      expect(apply).not.toHaveBeenCalled();
      expect(owner.executeCardAction).not.toHaveBeenCalled();
    } finally {
      stop.abort();
      await observing;
    }
  },
);

function personalButton() {
  return {
    ...personal,
    attachments: [{ actions: [{ id: "go", cookie: "opaque" }] }],
  };
}

test("a dismissal after observed cancellation survives replay", async () => {
  const native = fixture(),
    stop = new AbortController(),
    held = deferred<void>();
  const owner = { executeCardAction: vi.fn() };
  const apply = vi.fn().mockReturnValueOnce(held.promise);
  const observing = accountChannelEvents(
    1,
    owner.executeCardAction,
  ).observeChannelEvents(apply, stop.signal);
  try {
    await native.send("1", "initial", personalButton());
    await vi.waitFor(() => expect(apply).toHaveBeenCalledOnce());
    apply.mock.calls[0][0].commands.retire();
    native.packet({ kind: "cancel", receipt: "initial" });
    held.resolve();
    await native.send("1", "replay", personalButton());
    await vi.waitFor(() => expect(native.acknowledgements).toContain("replay"));
    expect(apply).toHaveBeenCalledOnce();
  } finally {
    held.resolve();
    stop.abort();
    await observing;
  }
});

test("a replayed departure keeps a later command active", async () => {
  const native = fixture(),
    stop = new AbortController(),
    held = deferred<{ kind: "accepted" }>();
  const owner = { executeCardAction: vi.fn().mockReturnValue(held.promise) },
    apply = vi.fn();
  const observing = accountChannelEvents(
    1,
    owner.executeCardAction,
  ).observeChannelEvents(apply, stop.signal);
  async function batch(suffix: string) {
    await vi.waitFor(() =>
      expect(ipc).toHaveBeenCalledWith(
        "run_channel_observer",
        expect.anything(),
      ),
    );
    native.packet({
      kind: "audience",
      generation: 0,
      socket: null,
      revision: 0,
      membershipId: "queue:7",
      change: { kind: "teamDeparture", teamId: "t".repeat(26), own: true },
    });
    native.packet({
      kind: "notice",
      generation: 0,
      receipt: "left" + suffix,
      membershipId: "queue:7",
      notice: { kind: "reconcile", joinedTeams: [] },
    });
    await vi.waitFor(() =>
      expect(native.acknowledgements).toContain("left" + suffix),
    );
    await native.send("1", suffix, personalButton());
    await vi.waitFor(() => expect(native.acknowledgements).toContain(suffix));
  }
  try {
    await batch("initial");
    const pending = apply.mock.calls[1][0].commands.send(owner, "go");
    await batch("replay");
    held.resolve({ kind: "accepted" });
    expect((await pending).kind).toBe("accepted");
    expect(apply).toHaveBeenCalledTimes(3);
  } finally {
    stop.abort();
    await observing;
  }
});

test.each(["signOut", "leave", "reconcile", "pending", "team"])(
  "the signed connection retires a personal command after %s",
  async (kind) => {
    const native = fixture(),
      stop = new AbortController();
    ipc.mockResolvedValueOnce(4);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "k".repeat(26),
    );
    const apply = vi.fn(),
      observing = account.observeChannelEvents(apply, stop.signal);
    const result = deferred<{ status: string; triggerId: string }>();
    const request = vi
      .spyOn(PostsApi.prototype, "doPostAction")
      .mockReturnValue(result.promise);
    vi.spyOn(membership, "changeOwnMembership").mockResolvedValue({
      kind: "applied",
    });
    try {
      await native.send("1", "signed", personalButton());
      await vi.waitFor(() =>
        expect(native.acknowledgements).toContain("signed"),
      );
      const handle = apply.mock.calls[0][0].commands;
      const pending = handle.send(account, "go");
      expect(request).toHaveBeenCalledOnce();
      if (kind === "signOut") {
        ipc.mockResolvedValueOnce({ status: "signed_out" });
        await account.signOut();
      } else if (kind === "team") {
        await account.changeOwnMembership(
          { kind: "team", id: "t".repeat(26) },
          "leave",
        );
      } else if (kind === "reconcile") {
        vi.spyOn(ownMembership, "readOwnChannelMembership").mockResolvedValue(
          "absent",
        );
        ipc.mockResolvedValueOnce(null);
        expect(
          await account.reconcileChannelMembership(
            "t".repeat(26),
            personal.channelId,
            "absent",
          ),
        ).toBe(true);
      } else {
        if (kind === "pending")
          ipc
            .mockResolvedValueOnce(13)
            .mockRejectedValueOnce("history_storage_unavailable");
        else ipc.mockResolvedValueOnce(null);
        const change = await account.changeOwnMembership(
          { kind: "channel", id: personal.channelId, teamId: "t".repeat(26) },
          "leave",
        );
        if (kind === "pending") {
          expect(change.kind).toBe("localPending");
          ipc.mockResolvedValueOnce(undefined);
          if (change.kind === "localPending") await change.release();
        }
      }
      result.resolve({ status: "OK", triggerId: "r".repeat(26) });
      await expect(pending).resolves.toEqual({ kind: "unavailable" });
      expect((await handle.send(account, "go")).kind).toBe("unavailable");
      expect(request).toHaveBeenCalledOnce();
      if (kind !== "team" && kind !== "signOut") {
        apply.mockClear();
        await native.send("1", "buffered", {
          ...personalButton(),
          postId: "b".repeat(26),
        });
        await vi.waitFor(() =>
          expect(native.acknowledgements).toContain("buffered"),
        );
        expect(apply).not.toHaveBeenCalled();
        ipc.mockResolvedValueOnce(null);
        await account.changeOwnMembership(
          { kind: "channel", id: personal.channelId, teamId: "t".repeat(26) },
          "join",
        );
        await native.send("1", "newer", {
          ...personalButton(),
          postId: "n".repeat(26),
        });
        await vi.waitFor(() =>
          expect(native.acknowledgements).toContain("newer"),
        );
        expect(
          (await apply.mock.calls[0][0].commands.send(account, "go")).kind,
        ).toBe("accepted");
      }
    } finally {
      stop.abort();
      await observing.catch(() => undefined);
      if (kind !== "signOut") {
        ipc.mockResolvedValueOnce(undefined);
        await account.close();
      }
    }
  },
);

test("a cancelled application permits replay until the view consumes a command", async () => {
  const native = fixture(),
    stop = new AbortController(),
    held = deferred<void>();
  const owner = {
    executeCardAction: vi.fn().mockResolvedValue({ kind: "accepted" }),
  };
  const received = vi.fn();
  const apply = vi.fn(async (notice, signal) => {
    await held.promise;
    if (!signal.aborted) received(notice.commands);
  });
  const observing = accountChannelEvents(
    1,
    owner.executeCardAction,
  ).observeChannelEvents(apply, stop.signal);
  try {
    await native.send("1", "initial", personalButton());
    await vi.waitFor(() => expect(apply).toHaveBeenCalledOnce());
    native.packet({ kind: "cancel", receipt: "initial" });
    held.resolve();
    await native.send("1", "again", personalButton());
    await vi.waitFor(() => expect(native.acknowledgements).toContain("again"));
    expect(received).toHaveBeenCalledOnce();
    expect((await received.mock.calls[0][0].send(owner, "go")).kind).toBe(
      "accepted",
    );
    expect((await apply.mock.calls[0][0].commands.send(owner, "go")).kind).toBe(
      "unavailable",
    );
  } finally {
    held.resolve();
    stop.abort();
    await observing;
  }
});

test.each(["channel", "team"])(
  "a buffered command is suppressed until the ordered %s departure",
  async (kind) => {
    const native = fixture(),
      stop = new AbortController();
    const owner = {
        executeCardAction: vi.fn().mockResolvedValue({ kind: "accepted" }),
      },
      apply = vi.fn();
    const observing = accountChannelEvents(
      1,
      owner.executeCardAction,
    ).observeChannelEvents(apply, stop.signal);
    const channelId = personal.channelId;
    try {
      await vi.waitFor(() =>
        expect(ipc).toHaveBeenCalledWith(
          "run_channel_observer",
          expect.anything(),
        ),
      );
      native.packet({
        kind: "audience",
        generation: 0,
        socket: null,
        revision: 0,
        membershipId: "queue:5",
        change:
          kind === "team"
            ? { kind: "teamDeparture", teamId: "t".repeat(26), own: true }
            : { kind: "membership", channelId, own: "left" },
      });
      await native.send("1", "buffered", personalButton());
      await vi.waitFor(() =>
        expect(native.acknowledgements).toContain("buffered"),
      );
      await apply.mock.calls.at(-1)?.[0].commands?.send(owner, "go");
      expect(owner.executeCardAction).not.toHaveBeenCalled();
      await native.send("1", "other", {
        ...personalButton(),
        postId: "o".repeat(26),
        channelId: "x".repeat(26),
      });
      await vi.waitFor(() =>
        expect(native.acknowledgements).toContain("other"),
      );
      const peer = apply.mock.calls.find(
        ([row]) => row.channelId === "x".repeat(26),
      );
      expect(Boolean(peer?.[0].commands)).toBe(kind === "channel");
      native.packet({
        kind: "notice",
        generation: 0,
        receipt: "left",
        membershipId: "queue:5",
        notice:
          kind === "team"
            ? { kind: "reconcile", joinedTeams: [] }
            : { kind: "ownChannelMembership", channelId, change: "left" },
      });
      await vi.waitFor(() => expect(native.acknowledgements).toContain("left"));
      await native.send("1", "next", {
        ...personalButton(),
        postId: "n".repeat(26),
      });
      await vi.waitFor(() => expect(native.acknowledgements).toContain("next"));
      expect(
        (await apply.mock.calls.at(-1)?.[0].commands.send(owner, "go"))?.kind,
      ).toBe("accepted");
    } finally {
      stop.abort();
      await observing;
    }
  },
);

test("dismissal in the store retires the pending result and future sends", async () => {
  const native = fixture(),
    stop = new AbortController(),
    store = privateMessages();
  const result = deferred<{ kind: "accepted" }>(),
    owner = { executeCardAction: vi.fn().mockReturnValue(result.promise) };
  const apply = vi.fn(async (notice) => store.receive(notice));
  const observing = accountChannelEvents(
    1,
    owner.executeCardAction,
  ).observeChannelEvents(apply, stop.signal);
  try {
    await native.send("1", "first", personalButton());
    await vi.waitFor(() => expect(native.acknowledgements).toContain("first"));
    const handle = apply.mock.calls[0][0].commands;
    const pending = handle.send(owner, "go");
    store.read({ channelId: personal.channelId })[0].dismiss?.();
    result.resolve({ kind: "accepted" });
    expect((await pending).kind).toBe("unavailable");
    expect((await handle.send(owner, "go")).kind).toBe("unavailable");
    expect(owner.executeCardAction).toHaveBeenCalledOnce();
  } finally {
    stop.abort();
    await observing;
  }
});

test("an ordered departure cancelled during history still clears replies on replay", async () => {
  const native = fixture(),
    stop = new AbortController(),
    store = privateMessages();
  const held = deferred<void>(),
    started = deferred<void>(),
    channelId = personal.channelId;
  const observing = accountChannelEvents(1).observeChannelEvents(
    async (notice) => {
      if (notice.kind === "personalPost") store.receive(notice);
      if (
        notice.kind === "ownChannelMembership" &&
        notice.change === "left" &&
        !notice.replayedMembership
      )
        store.discardPersonal(channelId);
    },
    stop.signal,
    undefined,
    undefined,
    undefined,
    undefined,
    "workspace",
    {
      online: () => {},
      notice: async (notice) => {
        if (notice.kind === "ownChannelMembership") {
          started.resolve();
          await held.promise;
        }
      },
    },
  );
  const leave = (receipt: string) =>
    native.packet({
      kind: "notice",
      generation: 0,
      receipt,
      membershipId: "queue:5",
      notice: { kind: "ownChannelMembership", channelId, change: "left" },
    });
  try {
    await vi.waitFor(() =>
      expect(ipc).toHaveBeenCalledWith(
        "run_channel_observer",
        expect.anything(),
      ),
    );
    native.packet({
      kind: "audience",
      generation: 0,
      socket: null,
      revision: 0,
      membershipId: "queue:5",
      change: { kind: "membership", channelId, own: "left" },
    });
    await native.send("1", "buffered", personalButton());
    await vi.waitFor(() =>
      expect(native.acknowledgements).toContain("buffered"),
    );
    leave("lost");
    await started.promise;
    native.packet({ kind: "cancel", receipt: "lost" });
    held.resolve();
    leave("again");
    await vi.waitFor(() => expect(native.acknowledgements).toContain("again"));
    expect(store.read({ channelId })).toHaveLength(0);
  } finally {
    held.resolve();
    stop.abort();
    await observing;
  }
});

test.each(["stale join", "superseded absence"])(
  "the signed reply gate ignores a %s",
  async (mode) => {
    const native = fixture(),
      stop = new AbortController(),
      channelId = personal.channelId,
      teamId = "t".repeat(26);
    ipc.mockResolvedValueOnce(4);
    const account = await openAccountRestConnection(
      "https://chat.example.test",
      "q".repeat(26),
    );
    const received = vi.fn();
    const observing = account.observeChannelEvents(async (event) => {
      if (event.kind === "personalPost") received(event);
    }, stop.signal);
    vi.spyOn(membership, "changeOwnMembership").mockResolvedValue({
      kind: "applied",
    });
    async function join(receipt: string, membershipId: string) {
      native.packet({
        kind: "notice",
        generation: 0,
        receipt,
        membershipId,
        notice: {
          kind: "ownChannelMembership",
          channelId,
          teamId,
          change: "joined",
        },
      });
      await vi.waitFor(() =>
        expect(native.acknowledgements).toContain(receipt),
      );
    }
    const target = { kind: "channel" as const, id: channelId, teamId };
    try {
      await vi.waitFor(() =>
        expect(ipc).toHaveBeenCalledWith(
          "run_channel_observer",
          expect.anything(),
        ),
      );
      if (mode === "stale join") {
        await join("joined", "queue:3");
        ipc.mockResolvedValueOnce(null);
        await account.changeOwnMembership(target, "leave");
        await join("old", "queue:3");
        await native.send("1", "buffered", {
          ...personalButton(),
          postId: "b".repeat(26),
        });
        await vi.waitFor(() =>
          expect(native.acknowledgements).toContain("buffered"),
        );
        expect(received).not.toHaveBeenCalled();
        await join("rejoined", "queue:8");
      } else {
        const result = deferred<"absent">();
        const read = vi
          .spyOn(ownMembership, "readOwnChannelMembership")
          .mockReturnValueOnce(result.promise);
        ipc.mockResolvedValueOnce(7);
        const pending = account.reconcileChannelMembership(
          teamId,
          channelId,
          "absent",
        );
        await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
        ipc.mockResolvedValueOnce(null);
        await account.changeOwnMembership(target, "join");
        ipc.mockResolvedValueOnce(false).mockResolvedValueOnce(undefined);
        result.resolve("absent");
        expect(await pending).toBe(false);
      }
      await native.send("1", "new", personalButton());
      await vi.waitFor(() => expect(native.acknowledgements).toContain("new"));
      expect(received).toHaveBeenCalledOnce();
      expect(received.mock.calls[0][0].commands).toBeDefined();
    } finally {
      stop.abort();
      await observing.catch(() => undefined);
      ipc.mockResolvedValueOnce(undefined);
      await account.close();
    }
  },
);
