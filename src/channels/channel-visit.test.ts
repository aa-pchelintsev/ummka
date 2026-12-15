import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import {
  channelVisitQueue,
  channelVisitsFor,
  useChannelVisit,
  useVisitedSidebar,
} from "./channel-visit.ts";

test("orders receipt, departure and the next channel when the first server response is late", async () => {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const recordChannelVisit = vi.fn(
    async (_team: string, channel: string | null) => {
      if (channel === "A") await hold;
      return null;
    },
  );
  const a = vi.fn(),
    b = vi.fn();
  const queue = channelVisitQueue({ recordChannelVisit });
  queue.select("team", "A", true, a);
  await vi.waitFor(() =>
    expect(recordChannelVisit).toHaveBeenCalledWith("team", "A"),
  );
  queue.select("team", null, true, a);
  queue.select("team", "B", true, b);
  expect(recordChannelVisit.mock.calls).toEqual([["team", "A"]]);
  release();
  await vi.waitFor(() => expect(b).toHaveBeenCalledTimes(1));
  expect(a).not.toHaveBeenCalled();
  expect(recordChannelVisit.mock.calls).toEqual([
    ["team", "A"],
    ["team", "B"],
  ]);
  queue.select("team", "B", true, b);
  queue.select("team", null, true, a);
  await vi.waitFor(() =>
    expect(recordChannelVisit.mock.calls).toEqual([
      ["team", "A"],
      ["team", "B"],
      ["team", null],
    ]),
  );
});

test("clears the previous active channel on reconnect if the user left it offline", async () => {
  const recordChannelVisit = vi.fn().mockResolvedValue(null);
  const receipt = vi.fn();
  const queue = channelVisitQueue({ recordChannelVisit });
  queue.select("team", "A", true, receipt);
  await vi.waitFor(() => expect(receipt).toHaveBeenCalledTimes(1));
  queue.select("team", "B", false, receipt);
  queue.select("team", null, false, receipt);
  expect(recordChannelVisit.mock.calls).toEqual([["team", "A"]]);
  queue.select("team", null, true, receipt);
  await vi.waitFor(() =>
    expect(recordChannelVisit.mock.calls).toEqual([
      ["team", "A"],
      ["team", null],
    ]),
  );
});

test("a signed visit updates only its visible row until an equally recent catalog arrives", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const channel = {
    id: "A",
    kind: "D",
    name: "a",
    displayName: "A",
    header: "",
    purpose: "",
    deleteAt: 0,
    createAt: 0,
    lastPostAt: 20,
    lastRootPostAt: 20,
    totalMsgCount: 4,
    totalMsgCountRoot: 4,
    lastViewedAt: 0,
    msgCount: 0,
    msgCountRoot: 0,
    mentionCount: 2,
    mentionCountRoot: 2,
    urgentMentionCount: 0,
    muted: false,
  };
  const sidebar: TeamSidebar = {
    selectedChannel: "A",
    memberOrders: { A: "9" },
    data: { channels: [channel, { ...channel, id: "B" }], categories: [] },
  };
  const counts = {
    lastViewedAt: 20,
    msgCount: 4,
    msgCountRoot: 4,
    mentionCount: 0,
    mentionCountRoot: 0,
    urgentMentionCount: 0,
  };
  const manual = {
    recordChannelUnread: vi.fn(),
    readTeamSidebar: vi.fn(),
    checkChannelMember: vi.fn(),
  };
  const account = {
    ...manual,
    recordChannelVisit: vi.fn(async (_team: string, id: string | null) =>
      id ? { channelId: id, order: "10", counts } : null,
    ),
  };
  const foreign = {
    ...manual,
    recordChannelVisit: vi.fn().mockResolvedValue(null),
  };
  const hook = renderHook(
    ({ snapshot, owner }) => {
      useChannelVisit(owner, "team", "A", true, true, () => {}, false);
      return useVisitedSidebar(owner, snapshot);
    },
    { initialProps: { snapshot: sidebar, owner: account } },
  );
  try {
    await act(async () => {});
    expect(hook.result.current?.data.channels[0]).toEqual({
      ...channel,
      ...counts,
    });
    expect(hook.result.current?.data.channels[1]).toBe(
      sidebar.data.channels[1],
    );
    expect(hook.result.current?.data.categories).toBe(sidebar.data.categories);
    const previous = hook.result.current;
    act(() =>
      channelVisitsFor(account).publish({
        channelId: "A",
        order: "9",
        counts: { ...counts, lastViewedAt: 5 },
      }),
    );
    expect(hook.result.current).toBe(previous);
    const fresh = { ...sidebar, memberOrders: { A: "11" } };
    hook.rerender({ snapshot: fresh, owner: account });
    expect(hook.result.current).toBe(fresh);
    const queue = channelVisitsFor(account);
    // A background catalog can be older for the member but newer for the channel.
    act(() =>
      queue.publishMany([
        {
          channelId: "A",
          order: "8",
          counts: { ...counts, lastViewedAt: 5 },
          totals: {
            order: "14",
            counts: { totalMsgCount: 6, totalMsgCountRoot: 5 },
          },
        },
      ]),
    );
    expect(hook.result.current?.data.channels[0]).toEqual({
      ...channel,
      totalMsgCount: 6,
      totalMsgCountRoot: 5,
    });
    act(() =>
      queue.publishMany([
        {
          channelId: "A",
          order: "15",
          counts,
          totals: {
            order: "12",
            counts: { totalMsgCount: 1, totalMsgCountRoot: 1 },
          },
        },
      ]),
    );
    expect(hook.result.current?.data.channels[0]).toEqual({
      ...channel,
      ...counts,
      totalMsgCount: 6,
      totalMsgCountRoot: 5,
    });
    const newTotals = { ...fresh, totalOrders: { A: "16" } };
    hook.rerender({ snapshot: newTotals, owner: account });
    expect(hook.result.current?.data.channels[0]).toEqual({
      ...channel,
      ...counts,
    });
    hook.rerender({ snapshot: sidebar, owner: foreign });
    expect(hook.result.current).toBe(sidebar);
  } finally {
    hook.unmount();
    focus.mockRestore();
  }
});

test("a category write waits with selected channels but leaves other visits available", async () => {
  const calls: string[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queue = channelVisitQueue({
    async recordChannelVisit(_team, id) {
      calls.push(id ?? "leave");
      return null;
    },
  });
  const preparation = new AbortController();
  const bulk = queue.markChannels(
    ["A"],
    async (dispatched) => {
      dispatched();
      calls.push("bulk");
      await held;
    },
    preparation.signal,
  );
  queue.select("team", "B", true, vi.fn());
  try {
    await vi.waitFor(() => expect(calls).toEqual(["bulk", "B"]));
    preparation.abort();
    queue.select("team", "A", true, vi.fn());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual(["bulk", "B"]);
  } finally {
    release();
    await bulk;
  }
  await vi.waitFor(() => expect(calls).toEqual(["bulk", "B", "A"]));
});

test("selecting a different channel withdraws a visit still waiting for its category", async () => {
  const view = vi.fn().mockResolvedValue(null);
  const queue = channelVisitQueue({ recordChannelVisit: view });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const bulk = queue.markChannels(["A"], () => held);
  queue.select("team", "A", true, vi.fn());
  queue.select("team", "B", true, vi.fn());
  try {
    await vi.waitFor(() =>
      expect(view).toHaveBeenCalledExactlyOnceWith("team", "B"),
    );
  } finally {
    release();
    await bulk;
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(view).toHaveBeenCalledTimes(1);
});

test("a manual unread queued behind its category leaves a different channel visit free", async () => {
  const view = vi.fn().mockResolvedValue(null);
  const queue = channelVisitQueue({ recordChannelVisit: view });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const bulk = queue.markChannels(["A"], () => held);
  const write = vi.fn().mockResolvedValue(undefined);
  const manual = queue.enqueue(write, "A");
  queue.select("team", "B", true, vi.fn());
  try {
    await vi.waitFor(() =>
      expect(view).toHaveBeenCalledExactlyOnceWith("team", "B"),
    );
    expect(write).not.toHaveBeenCalled();
  } finally {
    release();
    await Promise.all([bulk, manual]);
  }
  expect(write).toHaveBeenCalledOnce();
});

test("the confirmed unread on a post survives leaving its channel while the category is writing", async () => {
  const account = {
    recordChannelVisit: vi.fn().mockResolvedValue(null),
    recordChannelUnread: vi.fn().mockResolvedValue(null),
    readTeamSidebar: vi.fn(),
    checkChannelMember: vi.fn(),
  };
  const hook = renderHook(
    ({ channel }) =>
      useChannelVisit(account, "team", channel, true, true, vi.fn(), false),
    { initialProps: { channel: "A" } },
  );
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const bulk = channelVisitsFor(account).markChannels(["A"], () => held);
  let manual: ReturnType<typeof hook.result.current.markUnread> | undefined;
  act(() => {
    manual = hook.result.current.markUnread(
      { id: "post", createAt: 100 },
      true,
    );
  });
  hook.rerender({ channel: "B" });
  expect(account.recordChannelUnread).not.toHaveBeenCalled();
  await act(async () => {
    release();
    await Promise.all([bulk, manual]);
  });
  expect(account.recordChannelUnread).toHaveBeenCalledExactlyOnceWith(
    "team",
    "A",
    "post",
    true,
  );
  expect(hook.result.current.manual).toBeFalsy();
  hook.unmount();
});

function receivedPost(id: string) {
  return { id, kind: "save" as const, type: "", userId: "peer" };
}

test("arrival cannot renew a background, manually unread, or departed channel", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const account = {
    recordChannelVisit: vi.fn().mockResolvedValue(null),
    recordChannelUnread: vi.fn().mockResolvedValue(null),
    readTeamSidebar: vi.fn(),
    checkChannelMember: vi.fn(),
  };
  const hook = renderHook(
    ({ channel }) =>
      useChannelVisit(account, "team", channel, true, true, vi.fn(), false),
    { initialProps: { channel: "A" } },
  );
  try {
    await act(async () => {});
    const original = hook.result.current;
    original.awaitPost("A", "first");
    original.awaitPost("A", "second");
    original.confirmPosts(
      [
        {
          ...receivedPost("second"),
          cachedProjection: true,
        },
      ],
      "me",
    );
    await act(async () => original.confirmPosts([receivedPost("first")], "me"));
    expect(account.recordChannelVisit.mock.calls).toEqual([["team", "A"]]);
    original.confirmPosts([{ id: "second", kind: "remove" }], "me");
    await act(async () =>
      original.confirmPosts([receivedPost("second")], "me"),
    );
    expect(account.recordChannelVisit.mock.calls).toEqual([["team", "A"]]);
    focus.mockReturnValue(false);
    await act(async () => {
      original.awaitPost("A", "post");
      original.confirmPosts([receivedPost("post")], "me");
    });
    expect(account.recordChannelVisit.mock.calls).toEqual([["team", "A"]]);
    focus.mockReturnValue(true);
    await act(async () => {
      const manual = original.markUnread({ id: "post", createAt: 100 }, true);
      original.awaitPost("A", "post");
      original.confirmPosts([receivedPost("post")], "me");
      await manual;
    });
    hook.result.current.awaitPost("A", "post");
    hook.result.current.confirmPosts([receivedPost("post")], "me");
    hook.rerender({ channel: "B" });
    await act(async () => {
      original.awaitPost("A", "post");
      original.confirmPosts([receivedPost("post")], "me");
    });
    expect(account.recordChannelVisit.mock.calls).toEqual([
      ["team", "A"],
      ["team", null],
      ["team", "B"],
    ]);
  } finally {
    hook.unmount();
    focus.mockRestore();
  }
});

test.each([
  "deletion",
  "a newer arrival",
  "collapse with reply",
  "collapse with root",
])("rechecks a confirmed view before dispatch after %s", async (cause) => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  let release!: () => void;
  const first = new Promise<null>((resolve) => {
    release = () => resolve(null);
  });
  const account = {
    recordChannelVisit: vi
      .fn()
      .mockResolvedValue(null)
      .mockReturnValueOnce(first),
    recordChannelUnread: vi.fn(),
    readTeamSidebar: vi.fn(),
    checkChannelMember: vi.fn(),
  };
  const hook = renderHook(
    ({ collapsed }) =>
      useChannelVisit(account, "team", "A", true, true, vi.fn(), collapsed),
    { initialProps: { collapsed: false } },
  );
  try {
    await vi.waitFor(() =>
      expect(account.recordChannelVisit).toHaveBeenCalledOnce(),
    );
    const visit = hook.result.current;
    visit.awaitPost(
      "A",
      "first",
      cause === "collapse with reply" ? "root" : null,
    );
    visit.confirmPosts([receivedPost("first")], "me");
    if (cause === "deletion") visit.cancelPost("A", "first");
    else if (cause === "a newer arrival") visit.awaitPost("A", "newer");
    else hook.rerender({ collapsed: true });
    await act(async () => {
      release();
      await channelVisitsFor(account).afterPending(async () => {});
    });
    expect(account.recordChannelVisit.mock.calls).toEqual(
      cause === "collapse with root"
        ? [
            ["team", "A"],
            ["team", "A"],
          ]
        : [["team", "A"]],
    );
  } finally {
    release();
    hook.unmount();
    focus.mockRestore();
  }
});

test("withdrawing a live renewal preserves the queued user selection", async () => {
  let release!: () => void;
  const hold = new Promise<null>((resolve) => {
    release = () => resolve(null);
  });
  const recordChannelVisit = vi
    .fn()
    .mockReturnValueOnce(hold)
    .mockResolvedValue(null);
  const visits = channelVisitQueue({ recordChannelVisit });
  visits.select("team", "A", true, vi.fn());
  await vi.waitFor(() => expect(recordChannelVisit).toHaveBeenCalledOnce());
  visits.select("team", "B", true, vi.fn());
  let readable = true;
  visits.select("team", "B", true, vi.fn(), () => readable);
  readable = false;
  release();
  await visits.afterPending(async () => {});
  expect(recordChannelVisit.mock.calls).toEqual([
    ["team", "A"],
    ["team", "B"],
  ]);
});

test("signed posts use the account, membership event and webhook origin to renew a visit", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const account = {
    recordChannelVisit: vi.fn().mockResolvedValue(null),
    recordChannelUnread: vi.fn(),
    readTeamSidebar: vi.fn(),
    checkChannelMember: vi.fn(),
  };
  const hook = renderHook(() =>
    useChannelVisit(account, "team", "A", true, true, vi.fn(), false),
  );
  try {
    await act(async () => {});
    const visit = hook.result.current;
    const cases = [
      { userId: "me", type: "", expected: false },
      { userId: "me", type: "", fromWebhook: true, expected: true },
      {
        userId: "peer",
        type: "system_add_to_channel",
        channelEvent: { kind: "member", memberId: "someone" },
        expected: false,
      },
      {
        userId: "peer",
        type: "system_add_to_channel",
        channelEvent: { kind: "member", memberId: "me" },
        expected: true,
      },
      { userId: "me", type: "system_header_change", expected: true },
      { userId: "peer", type: "system_leave_channel", expected: false },
    ];
    for (const [index, row] of cases.entries()) {
      account.recordChannelVisit.mockClear();
      const id = String(index);
      visit.awaitPost("A", id);
      await act(async () =>
        visit.confirmPosts([{ id, kind: "save", ...row }], "me"),
      );
      expect(account.recordChannelVisit).toHaveBeenCalledTimes(
        row.expected ? 1 : 0,
      );
    }
    account.recordChannelVisit.mockClear();
    visit.awaitPost("A", "reply", "root");
    visit.cancelPost("A", "root");
    await act(async () => visit.confirmPosts([receivedPost("reply")], "me"));
    expect(account.recordChannelVisit).not.toHaveBeenCalled();
  } finally {
    hook.unmount();
    focus.mockRestore();
  }
});

test("a remote manual unread withdraws a failed automatic visit and its old retry", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const account = {
    recordChannelVisit: vi.fn().mockResolvedValue(null),
    recordChannelUnread: vi.fn(),
    readTeamSidebar: vi.fn(),
    checkChannelMember: vi.fn(),
  };
  const hook = renderHook(() =>
    useChannelVisit(account, "team", "A", true, true, vi.fn(), false),
  );
  try {
    await act(async () => {});
    account.recordChannelVisit.mockRejectedValueOnce(new Error("network"));
    await act(async () => {
      hook.result.current.awaitPost("A", "post");
      hook.result.current.confirmPosts([receivedPost("post")], "me");
    });
    const retry = hook.result.current.retry;
    expect(retry).toBeTypeOf("function");
    await act(async () => hook.result.current.remoteUnread("A", 99));
    expect(hook.result.current.retry).toBeNull();
    account.recordChannelVisit.mockClear();
    await act(async () => retry?.());
    expect(account.recordChannelVisit).not.toHaveBeenCalled();
  } finally {
    hook.unmount();
    focus.mockRestore();
  }
});

test.each(["before click", "before dispatch", "no later post"])(
  "a live Retry rechecks its signed post when there is %s",
  async (arrival) => {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const account = {
      recordChannelVisit: vi.fn().mockResolvedValue(null),
      recordChannelUnread: vi.fn(),
      readTeamSidebar: vi.fn(),
      checkChannelMember: vi.fn(),
    };
    const hook = renderHook(() =>
      useChannelVisit(account, "team", "A", true, true, vi.fn(), false),
    );
    try {
      await act(async () => {});
      account.recordChannelVisit.mockRejectedValueOnce(new Error("network"));
      await act(async () => {
        hook.result.current.awaitPost("A", "first");
        hook.result.current.confirmPosts([receivedPost("first")], "me");
      });
      const retry = hook.result.current.retry;
      expect(retry).toBeTypeOf("function");
      account.recordChannelVisit.mockClear();
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const pending = channelVisitsFor(account).enqueue(() => held);
      await act(async () => {
        if (arrival === "before click")
          hook.result.current.awaitPost("A", "later");
        retry?.();
        if (arrival === "before dispatch")
          hook.result.current.awaitPost("A", "later");
        release();
        await pending;
        await channelVisitsFor(account).afterPending(async () => {});
      });
      if (arrival !== "no later post") {
        expect(account.recordChannelVisit).not.toHaveBeenCalled();
        await act(async () =>
          hook.result.current.confirmPosts([receivedPost("later")], "me"),
        );
      }
      expect(account.recordChannelVisit).toHaveBeenCalledExactlyOnceWith(
        "team",
        "A",
      );
    } finally {
      hook.unmount();
      focus.mockRestore();
    }
  },
);

const receipt = (order: string, lastViewedAt: number, channelId = "A") => ({
  channelId,
  order,
  counts: {
    lastViewedAt,
    msgCount: 1,
    msgCountRoot: 1,
    mentionCount: 0,
    mentionCountRoot: 0,
    urgentMentionCount: 0,
  },
});

test.each(["local", "remote"])(
  "covering the channel preserves its %s unread hold",
  async (source) => {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const account = {
      recordChannelVisit: vi.fn().mockResolvedValue(null),
      recordChannelUnread: vi.fn().mockResolvedValue(receipt("20", 99)),
      readTeamSidebar: vi.fn(),
      checkChannelMember: vi.fn(),
    };
    const hook = renderHook(
      ({ visible }) =>
        useChannelVisit(
          account,
          "team",
          "A",
          true,
          true,
          vi.fn(),
          false,
          visible,
        ),
      { initialProps: { visible: true } },
    );
    try {
      await act(async () => {});
      expect(account.recordChannelVisit).toHaveBeenCalledWith("team", "A");
      await act(async () => {
        if (source === "local")
          await hook.result.current.markUnread(
            { id: "marked", createAt: 100 },
            false,
          );
        else hook.result.current.remoteUnread("A", 99);
      });
      account.recordChannelVisit.mockClear();
      hook.rerender({ visible: false });
      hook.rerender({ visible: true });
      await act(async () => {
        hook.result.current.awaitPost("A", "post");
        hook.result.current.confirmPosts([receivedPost("post")], "me");
      });
      if (source === "local")
        expect(hook.result.current.manual).toMatchObject({
          status: "confirmed",
          postId: "marked",
        });
      expect(account.recordChannelVisit).not.toHaveBeenCalled();
    } finally {
      hook.unmount();
      focus.mockRestore();
    }
  },
);

test("only a later confirmed view of the same channel releases its remote manual unread", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const account = {
    recordChannelVisit: vi.fn().mockResolvedValue(null),
    recordChannelUnread: vi.fn(),
    readTeamSidebar: vi.fn(),
    checkChannelMember: vi.fn(),
  };
  const hook = renderHook(() =>
    useChannelVisit(account, "team", "A", true, true, vi.fn(), false),
  );
  try {
    await act(async () => {});
    await act(async () => hook.result.current.remoteUnread("A", 99));
    account.recordChannelVisit.mockClear();
    await act(async () => {
      hook.result.current.remoteViews({ B: 200, A: 90 });
      hook.result.current.awaitPost("A", "post");
      hook.result.current.confirmPosts([receivedPost("post")], "me");
    });
    expect(account.recordChannelVisit).not.toHaveBeenCalled();
    await act(async () => hook.result.current.remoteViews({ A: 150 }));
    expect(account.recordChannelVisit).not.toHaveBeenCalled();
    await act(async () => {
      hook.result.current.awaitPost("A", "post");
      hook.result.current.confirmPosts([receivedPost("post")], "me");
    });
    expect(account.recordChannelVisit).toHaveBeenCalledExactlyOnceWith(
      "team",
      "A",
    );
  } finally {
    hook.unmount();
    focus.mockRestore();
  }
});

test("only a fresh member read started after the current manual mark releases it", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const account = {
    recordChannelVisit: vi.fn().mockResolvedValue(null),
    recordChannelUnread: vi.fn(),
    readTeamSidebar: vi.fn(),
    checkChannelMember: vi.fn(),
  };
  const hook = renderHook(() =>
    useChannelVisit(account, "team", "A", true, true, vi.fn(), false),
  );
  const visit = hook.result.current;
  const post = () =>
    act(async () => {
      visit.awaitPost("A", "post");
      visit.confirmPosts([receivedPost("post")], "me");
    });
  try {
    await act(async () => {});
    const before = visit.beginMemberRead();
    await act(async () => visit.remoteUnread("A", 99));
    const replaced = visit.beginMemberRead();
    await act(async () => visit.remoteUnread("A", 99));
    account.recordChannelVisit.mockClear();
    before?.confirm(receipt("20", 150));
    replaced?.confirm(receipt("21", 150));
    channelVisitsFor(account).publish(receipt("22", 99));
    visit.beginMemberRead()?.confirm(receipt("22", 99));
    visit.beginMemberRead()?.confirm(receipt("23", 150, "B"));
    visit.beginMemberRead()?.confirm(receipt("21", 150));
    await post();
    expect(account.recordChannelVisit).not.toHaveBeenCalled();
    visit.beginMemberRead()?.confirm(receipt("24", 150));
    await act(async () => {});
    expect(account.recordChannelVisit).not.toHaveBeenCalled();
    await post();
    expect(account.recordChannelVisit).toHaveBeenCalledExactlyOnceWith(
      "team",
      "A",
    );
  } finally {
    hook.unmount();
    focus.mockRestore();
  }
});

test("a manual mark follows a pending view and departure, before the next channel view", async () => {
  const calls: string[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queue = channelVisitQueue({
    async recordChannelVisit(_team, id) {
      calls.push(id ?? "leave");
      if (id === "A") await held;
      return null;
    },
  });
  const receipt = vi.fn();
  queue.select("team", "A", true, receipt);
  await vi.waitFor(() => expect(calls).toEqual(["A"]));
  queue.select("team", null, true, receipt);
  const mark = queue.enqueue(async () => {
    calls.push("mark-A");
  });
  release();
  await mark;
  queue.select("team", "B", true, receipt);
  await vi.waitFor(() => expect(calls).toEqual(["A", "leave", "mark-A", "B"]));
  await expect(
    queue.enqueue(async () => {
      throw Error("lost");
    }),
  ).rejects.toThrow("lost");
  await expect(queue.enqueue(async () => "ready")).resolves.toBe("ready");
});
