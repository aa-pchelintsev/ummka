import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { installAbortSignalMethods } from "../device/abort-signal.ts";
import type { ChannelEventNotice } from "../mattermost/account-channel-events.ts";
import { queueLiveReactionReads } from "../mattermost/live-post-reactions.ts";
import type { ReadStateCheck } from "../mattermost/native-rest.ts";
import {
  projectTeamSidebar,
  type StoredTeamSidebar,
} from "../mattermost/team-sidebar.ts";
import { useAccountPostObserver } from "./use-account-post-observer.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

afterEach(cleanup);
type Listener = Parameters<WorkspaceConnection["observeChannelEvents"]>[0];
function latch() {
  let end!: () => void;
  return {
    wait: new Promise<void>((resolve) => {
      end = resolve;
    }),
    end: () => end(),
  };
}
const notice: ChannelEventNotice = { kind: "reconcile" };
const session = vi.fn();
function observer() {
  const observe = vi.fn<WorkspaceConnection["observeChannelEvents"]>(
    async (_apply, signal) =>
      new Promise((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      ),
  );
  const account = {
    observeChannelEvents: observe,
  } as unknown as WorkspaceConnection;
  return { observe, account };
}

test.each<ChannelEventNotice>([
  { kind: "ownChannelMembership", change: "left", channelId: "c".repeat(26) },
  {
    kind: "ownDraftChange",
    change: "upserted",
    channelId: "c".repeat(26),
    rootId: "r".repeat(26),
  },
  {
    kind: "ownScheduledPostChange",
    change: "upserted",
    scheduledPostId: "s".repeat(26),
    channelId: "c".repeat(26),
    rootId: null,
  },
])("$kind does not reach the existing history consumer", async (ignored) => {
  const { observe, account } = observer();
  const { result } = renderHook(() => useAccountPostObserver(account, session));
  const [receive, owner] = observe.mock.calls[0];
  const apply = vi.fn<Listener>().mockResolvedValue();
  result.current.active.current = {
    signal: new AbortController().signal,
    apply,
    suppressDesktopNotification: () => false,
  };
  await receive(ignored, owner);
  expect(apply).not.toHaveBeenCalled();
  await receive(notice, owner);
  expect(apply).toHaveBeenCalledExactlyOnceWith(
    notice,
    expect.any(AbortSignal),
    expect.any(AbortSignal),
  );
});

test("an addressed privacy notice refreshes the known team and publishes its signed type", async () => {
  const { account, observe } = observer();
  const teamId = "t".repeat(26);
  const channelId = "c".repeat(26);
  const userId = "u".repeat(26);
  const sidebar = (type: "O" | "P"): StoredTeamSidebar => ({
    data: projectTeamSidebar({
      teamId,
      channels: [
        {
          channel: {
            id: channelId,
            teamId,
            type,
            name: "review",
            displayName: "Review",
            deleteAt: 0,
          },
          membership: { channelId, userId },
        },
      ],
      categories: [],
    }),
    selectedChannel: channelId,
    selection: { kind: "channel", channelId, version: "version" },
  });
  const typeOnDisk = sidebar("O");
  const typeAfterRead = sidebar("P");
  const readTeamSidebar = vi.fn<WorkspaceConnection["readTeamSidebar"]>();
  readTeamSidebar
    .mockResolvedValueOnce(typeOnDisk)
    .mockResolvedValue(typeAfterRead);
  const refreshTeamSidebar = vi
    .fn<WorkspaceConnection["refreshTeamSidebar"]>()
    .mockResolvedValue(true);
  Object.assign(account, {
    lifetime: new AbortController().signal,
    readTeamSidebar,
    refreshTeamSidebar,
  });
  const publish = vi.fn();
  const view = { begin: vi.fn(() => publish), denied: vi.fn() };
  const check = vi.fn<ReadStateCheck>(async (_scope, read, signal) => {
    await read(signal);
  });
  const state = { preferredTeam: "x".repeat(26), check, report: vi.fn() };
  const { result } = renderHook(() =>
    useAccountPostObserver(account, session, undefined, state),
  );
  result.current.catalog.current = { teamId, view };
  const [receive, delivery] = observe.mock.calls[0];
  await receive({ kind: "channelPrivacyChanged", teamId, channelId }, delivery);
  expect(check).toHaveBeenCalledWith(
    `team/${teamId}/privacy/${channelId}`,
    expect.any(Function),
    expect.any(AbortSignal),
    expect.any(Function),
    "afterChannelWrites",
  );
  expect(refreshTeamSidebar).toHaveBeenCalledExactlyOnceWith(
    teamId,
    expect.any(AbortSignal),
  );
  expect(publish).toHaveBeenCalledExactlyOnceWith(typeAfterRead);
  await receive(
    { kind: "channelPrivacyChanged", teamId, channelId: "z".repeat(26) },
    delivery,
  );
  expect(refreshTeamSidebar).toHaveBeenCalledOnce();
  expect(publish).toHaveBeenCalledOnce();
  const other = { begin: vi.fn(() => vi.fn()), denied: vi.fn() };
  result.current.catalog.current = { teamId: state.preferredTeam, view: other };
  await receive({ kind: "channelPrivacyChanged", teamId, channelId }, delivery);
  expect(refreshTeamSidebar).toHaveBeenCalledTimes(2);
  expect(publish).toHaveBeenCalledOnce();
  expect(other.begin).not.toHaveBeenCalled();
});

test("finished workspace deliveries detach their listener from a mounted target in older WebViews", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any");
  Reflect.deleteProperty(AbortSignal, "any");
  installAbortSignalMethods();
  const { observe, account } = observer();
  const { result, unmount } = renderHook(() =>
    useAccountPostObserver(account, session),
  );
  try {
    const [receive, owner] = observe.mock.calls[0];
    const target = new AbortController().signal;
    const add = vi.spyOn(target, "addEventListener"),
      remove = vi.spyOn(target, "removeEventListener");
    result.current.active.current = {
      signal: target,
      apply: async () => {},
      suppressDesktopNotification: () => false,
    };
    for (let i = 0; i < 8; i++)
      await receive(
        {
          kind: "posts",
          changes: [
            { kind: "edited", channelId: "c", rootId: null, postId: String(i) },
          ],
        },
        owner,
      );
    expect(add).toHaveBeenCalledTimes(8);
    expect(remove).toHaveBeenCalledTimes(8);
  } finally {
    unmount();
    if (descriptor) Object.defineProperty(AbortSignal, "any", descriptor);
    else Reflect.deleteProperty(AbortSignal, "any");
  }
});

test("leaving the target cancels reaction confirmation after its receipt finishes", async () => {
  vi.useFakeTimers();
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any");
  Reflect.deleteProperty(AbortSignal, "any");
  installAbortSignalMethods();
  const { observe, account } = observer();
  const { result, unmount } = renderHook(() =>
    useAccountPostObserver(account, session),
  );
  try {
    const [receive, owner] = observe.mock.calls[0];
    const target = new AbortController();
    const read = vi.fn().mockResolvedValue(true);
    const queue = queueLiveReactionReads(read, owner);
    result.current.active.current = {
      signal: target.signal,
      apply: async (n, scope) => {
        if (n.kind === "reactions") queue(n.addresses, scope, true);
      },
      suppressDesktopNotification: () => false,
    };
    const reaction = {
      kind: "reactions",
      addresses: [{ channelId: "c", postId: "p" }],
    } as const;
    await receive({ ...reaction, addresses: [...reaction.addresses] }, owner);
    target.abort();
    await vi.advanceTimersByTimeAsync(40);
    expect(read).not.toHaveBeenCalled();
  } finally {
    unmount();
    if (descriptor) Object.defineProperty(AbortSignal, "any", descriptor);
    else Reflect.deleteProperty(AbortSignal, "any");
    vi.useRealTimers();
  }
});

test("delivery waits for the first real write and the next batch starts only after it finishes", async () => {
  const { observe, account } = observer();
  const { result, unmount } = renderHook(() =>
    useAccountPostObserver(account, session),
  );
  const [receive, owner] = observe.mock.calls[0];
  const slow = latch(),
    handled = vi
      .fn<Listener>()
      .mockImplementationOnce(async () => slow.wait)
      .mockResolvedValue();
  result.current.active.current = {
    signal: new AbortController().signal,
    apply: handled,
    suppressDesktopNotification: () => false,
  };
  let confirmed = 0;
  const delivery = (async () => {
    await receive(notice, owner);
    confirmed++;
    await receive(notice, owner);
    confirmed++;
  })();
  await Promise.resolve();
  expect(handled).toHaveBeenCalledOnce();
  expect(confirmed).toBe(0);
  slow.end();
  await delivery;
  expect(confirmed).toBe(2);
  expect(handled).toHaveBeenCalledTimes(2);
  expect(observe).toHaveBeenCalledOnce();
  unmount();
  expect(owner.aborted).toBe(true);
});
test.each([
  { kind: "followedThreadsChanged", change: "updated" },
  {
    kind: "followedThreadsChanged",
    change: "following",
    threadId: "root",
    following: false,
  },
  {
    kind: "ownReadChange",
    scope: "channelViews",
    channelTimes: { ["c".repeat(26)]: 120 },
  },
] as const)(
  "a personal $kind reaches the active workspace without a post notice",
  async (change) => {
    const { account, observe } = observer();
    const { result } = renderHook(() =>
      useAccountPostObserver(account, session),
    );
    const [receive, owner] = observe.mock.calls[0];
    const apply = vi.fn<Listener>().mockResolvedValue();
    result.current.active.current = {
      signal: new AbortController().signal,
      suppressDesktopNotification: () => false,
      apply,
    };
    await receive(change, owner);
    expect(apply).toHaveBeenCalledExactlyOnceWith(
      change,
      expect.any(AbortSignal),
      expect.any(AbortSignal),
    );
  },
);

test("a navigation cancellation rechecks the new target with a fresh signal without reconnecting", async () => {
  const { account, observe } = observer();
  const { result } = renderHook(() => useAccountPostObserver(account, session));
  const [receive, owner] = observe.mock.calls[0];
  const old = new AbortController(),
    current = vi.fn<Listener>().mockResolvedValue();
  result.current.active.current = {
    signal: old.signal,
    suppressDesktopNotification: () => false,
    apply: async (_, signal) =>
      await new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      ),
  };
  const receipt = receive(notice, owner);
  result.current.active.current = {
    signal: new AbortController().signal,
    apply: current,
    suppressDesktopNotification: () => false,
  };
  old.abort();
  await receipt;
  expect(current).toHaveBeenCalledOnce();
  expect(current.mock.calls[0][1].aborted).toBe(false);
  expect(observe).toHaveBeenCalledOnce();
});
test("a signed count starts before history finishes and survives navigation without a duplicate read", async () => {
  const { account, observe } = observer();
  const refresh = vi.fn().mockResolvedValue(undefined);
  Object.assign(account, { refreshReadSidebars: refresh });
  const state = { preferredTeam: "team", check: vi.fn(), report: vi.fn() };
  const { result } = renderHook(() =>
    useAccountPostObserver(account, session, undefined, state),
  );
  const [receive, owner] = observe.mock.calls[0];
  const old = new AbortController();
  const entered = latch();
  result.current.active.current = {
    channelId: "A",
    signal: old.signal,
    suppressDesktopNotification: () => false,
    apply: async (_, signal) => {
      entered.end();
      await new Promise<void>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      );
    },
  };
  const receipt = receive(
    {
      kind: "posts",
      changes: [
        {
          kind: "created",
          channelId: "A",
          rootId: null,
          postId: "p",
          audience: { mentioned: null, following: null },
          notification: {},
        },
      ],
    },
    owner,
  );
  await entered.wait;
  expect(refresh.mock.calls.map((call) => call[1])).toEqual([["A"]]);
  result.current.active.current = {
    channelId: "B",
    signal: new AbortController().signal,
    suppressDesktopNotification: () => false,
    apply: vi.fn().mockResolvedValue(undefined),
  };
  old.abort();
  await receipt;
  expect(refresh.mock.calls.map((call) => call[1])).toEqual([["A"]]);
});
test("pooled activity refreshes the channel once even if its filtered history arrives later", async () => {
  const { account, observe } = observer();
  const refresh = vi.fn().mockResolvedValue(undefined);
  Object.assign(account, { refreshReadSidebars: refresh });
  const state = { preferredTeam: "team", check: vi.fn(), report: vi.fn() };
  const { result } = renderHook(() =>
    useAccountPostObserver(account, session, undefined, state),
  );
  const [receive, owner] = observe.mock.calls[0];
  const apply = vi.fn<Listener>().mockResolvedValue();
  result.current.active.current = {
    channelId: "A",
    signal: owner,
    suppressDesktopNotification: () => false,
    apply,
  };
  await receive(
    { kind: "postActivity", channelIds: ["A"], deletedReply: false },
    owner,
  );
  expect(refresh.mock.calls.map((call) => call[1])).toEqual([["A"]]);
  expect(apply).not.toHaveBeenCalled();
  const history = {
    kind: "posts",
    activityDelivered: true,
    changes: [
      {
        kind: "created",
        channelId: "A",
        rootId: null,
        postId: "p",
        audience: { mentioned: null, following: null },
        notification: {},
      },
      { kind: "deleted", channelId: "A", rootId: "root", postId: "reply" },
    ],
  } satisfies ChannelEventNotice;
  await receive(history, owner);
  expect(refresh).toHaveBeenCalledOnce();
  expect(apply).toHaveBeenCalledExactlyOnceWith(
    history,
    expect.any(AbortSignal),
    expect.any(AbortSignal),
  );
});
test("a cancelled attempt rejects instead of acknowledging and account replacement aborts only its own observer", async () => {
  const first = observer(),
    second = observer();
  const { result, rerender } = renderHook(
    ({ account }) => useAccountPostObserver(account, session),
    { initialProps: { account: first.account } },
  );
  const [receive, owner] = first.observe.mock.calls[0],
    attempt = new AbortController(),
    gate = latch();
  result.current.active.current = {
    signal: new AbortController().signal,
    apply: () => gate.wait,
    suppressDesktopNotification: () => false,
  };
  const receipt = receive(notice, attempt.signal);
  attempt.abort();
  gate.end();
  await expect(receipt).rejects.toMatchObject({ name: "AbortError" });
  rerender({ account: second.account });
  expect(owner.aborted).toBe(true);
  expect(second.observe.mock.calls[0][1].aborted).toBe(false);
});
test.each(["reading retry", "online"] as const)(
  "a failed observer resumes once on %s",
  async (action) => {
    const { observe, account } = observer();
    observe.mockRejectedValueOnce(new Error("connection failed"));
    const { result } = renderHook(() =>
      useAccountPostObserver(account, session),
    );
    await act(async () => {});
    act(() => {
      const resume =
        action === "online"
          ? () => window.dispatchEvent(new Event("online"))
          : result.current.retry;
      resume();
      resume();
    });
    expect(observe).toHaveBeenCalledTimes(2);
    expect(observe.mock.calls[1][1]).toBe(observe.mock.calls[0][1]);
  },
);
