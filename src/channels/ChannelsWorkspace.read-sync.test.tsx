import {
  type Connection,
  deferred,
  inboxRow,
  mount,
  rowActions,
  savingMenu,
  unreadInbox,
} from "./workspace-thread-mount.test-utils.tsx";

// Install the native mocks before importing Tauri.

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import {
  personalReadReceipts,
  type TeamSidebar,
} from "../mattermost/team-sidebar.ts";
import {
  general,
  inboxItem,
  liveRoot,
  localRoot,
  root,
  team,
} from "./workspace-thread.test-utils.ts";
import { liveWorkspace } from "./workspace-thread-actions.test-utils.tsx";

test("opening Threads joins the acknowledged team read", async () => {
  const account = mount(true, true, { accountEvents: true });
  await screen.findByText(root.message);
  const page =
    deferred<Awaited<ReturnType<Connection["readFollowedThreads"]>>>();
  const read = account.readFollowedThreads
    .mockClear()
    .mockReturnValueOnce(page.promise);
  await act(() =>
    account.deliverAccountNotice({
      kind: "ownReadChange",
      scope: "teamThreads",
      teamId: team.id,
      timestamp: null,
    }),
  );
  const signal = read.mock.calls[0][1];
  fireEvent.click(screen.getByRole("button", { name: /^Threads/ }));
  expect(signal?.aborted).toBe(false);
  await act(async () =>
    page.resolve({
      items: [inboxItem({ ...localRoot(), message: "Signed list" })],
      nextBefore: null,
    }),
  );
  expect(
    await screen.findByRole("button", { name: /Signed list/ }),
  ).toBeTruthy();
  expect(read).toHaveBeenCalledOnce();
});

test.each(["thread", "teamThreads"] as const)(
  "a remote %s read updates a shared DM in another team and preserves an open draft",
  async (scope) => {
    const { account, target } = liveWorkspace();
    const post = unreadInbox(account, true);
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    await screen.findByRole("button", { name: /Review this build/ });
    const signalRead = async (changedTeam: string) => {
      const owner = target();
      await act(async () =>
        owner.apply(
          {
            kind: "ownReadChange",
            ...(scope === "teamThreads"
              ? { scope, teamId: changedTeam, timestamp: null }
              : {
                  scope,
                  teamId: changedTeam,
                  threadId: post.id,
                  channelId: post.channelId,
                  timestamp: 125,
                  unreadReplies: 0,
                  unreadMentions: 0,
                  previousUnreadReplies: 1,
                  previousUnreadMentions: 0,
                }),
          },
          owner.signal,
        ),
      );
    };
    account.readFollowedThreads.mockClear();
    const renamed = { ...post, message: "Signed row after reading elsewhere" };
    account.readFollowedThreads.mockResolvedValue({
      items: [
        { ...inboxItem(renamed), unreadReplies: 0 },
        inboxItem({ ...localRoot(), message: "Local channel still unread" }),
      ],
      nextBefore: null,
    });
    await signalRead("q".repeat(26));
    expect(
      (
        await screen.findByRole("button", {
          name: /Local channel still unread/,
        })
      ).closest("[data-unread]"),
    ).toBeTruthy();
    const updated = await screen.findByRole("button", {
      name: /Signed row after reading elsewhere/,
    });
    expect(updated.closest("[data-unread]")).toBeNull();
    expect(account.readFollowedThreads).toHaveBeenCalledOnce();
    fireEvent.click(updated);
    const pane = await screen.findByRole("complementary", { name: "Thread" });
    const editor = await within(pane).findByRole("textbox", {
      name: "Reply in thread…",
    });
    fireEvent.change(editor, { target: { value: "A draft on this device" } });
    const before = account.markFollowedThreadRead.mock.calls.length;
    await signalRead(team.id);
    expect(screen.getByRole("complementary", { name: "Thread" })).toBe(pane);
    expect(
      within(pane).getByRole("textbox", { name: "Reply in thread…" }),
    ).toHaveProperty("value", "A draft on this device");
    expect(account.markFollowedThreadRead).toHaveBeenCalledTimes(before);
  },
);

test.each([403, 404])(
  "a reconnect denial of the open team (%i) checks its signed roster",
  async (status) => {
    const account = mount(true, true, { accountEvents: true });
    await screen.findByText(root.message);
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    account.refreshTeamSidebar.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status })),
    );
    await act(() => account.deliverAccountNotice({ kind: "reconcile" }));
    expect(account.refreshJoinedTeams).toHaveBeenCalledExactlyOnceWith(
      expect.any(AbortSignal),
      "passive",
    );
    expect(screen.queryByText(root.message)).toBeNull();
    expect(account.refreshJoinedTeams.mock.calls[0][0].aborted).toBe(false);
    account.refreshTeamSidebar.mockResolvedValue(true);
    await act(() => account.deliverAccountNotice({ kind: "reconcile" }));
    expect(await screen.findByText(root.message)).toBeTruthy();
  },
);

test("personal channel events refresh the signed sidebar even while only the Threads list is open", async () => {
  const account = mount(true, true, { accountEvents: true });
  inboxRow(account);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  await screen.findByRole("button", { name: /Review this build/ });
  const delivery = new AbortController();
  await act(async () =>
    account.deliverAccountNotice(
      {
        kind: "ownReadChange",
        scope: "channelViews",
        channelTimes: { [general]: 125 },
      },
      delivery.signal,
    ),
  );
  expect(account.refreshReadSidebars).toHaveBeenCalledExactlyOnceWith(
    team.id,
    [general],
    expect.any(AbortSignal),
    expect.any(Function),
    expect.any(Function),
    expect.any(Function),
    undefined, // The Threads list has no open channel membership to confirm.
  );
  expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
});

test.each(["finish", "unmount"] as const)(
  "a held Threads refresh releases the DM and coalesces later notices until %s",
  async (end) => {
    const account = mount(true, true, { direct: "D", accountEvents: true });
    await screen.findByText(root.message);
    await screen.findByRole("button", {
      name: /^Threads, unread discussions: 1/,
    });
    const held =
      deferred<Awaited<ReturnType<Connection["readFollowedThreadTotals"]>>>();
    const totals = {
      total: 2,
      totalUnreadThreads: 0,
      totalUnreadMentions: 0,
      totalUnreadUrgentMentions: 0,
    };
    account.readFollowedThreadTotals
      .mockClear()
      .mockReturnValueOnce(held.promise)
      .mockResolvedValue(totals);
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    const activity = {
      kind: "followedThreadsChanged",
      change: "updated",
    } as const;
    const acknowledged = vi.fn();
    try {
      await act(async () => {
        void account.deliverAccountNotice(activity).then(acknowledged);
      });
      await waitFor(() => expect(acknowledged).toHaveBeenCalledOnce());
      await act(() =>
        account.deliverAccountNotice({ kind: "posts", changes: [liveRoot] }),
      );
      expect(account.refreshChannelHistory).toHaveBeenCalled();
      await act(() => account.deliverAccountNotice(activity));
      await act(() => account.deliverAccountNotice(activity));
      expect(account.readFollowedThreadTotals).toHaveBeenCalledTimes(1);
      if (end === "unmount") {
        const signal = account.readFollowedThreadTotals.mock.calls[0][1];
        account.unmount();
        expect(signal?.aborted).toBe(true);
      }
    } finally {
      await act(async () => held.resolve(totals));
    }
    expect(account.readFollowedThreadTotals).toHaveBeenCalledTimes(
      end === "finish" ? 2 : 1,
    );
  },
);

test.each(["thread notice", "reconnect"])(
  "retiring a %s releases the mounted Threads inbox",
  async (kind) => {
    const { account, target } = liveWorkspace();
    const post = unreadInbox(account);
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    await screen.findByRole("button", { name: /Review this build/ });
    const held =
      deferred<Awaited<ReturnType<Connection["readFollowedThreads"]>>>();
    const started = deferred<AbortSignal | undefined>();
    account.readFollowedThreads.mockImplementationOnce(
      async (_query, signal) => {
        started.resolve(signal);
        return held.promise;
      },
    );
    const delivery = new AbortController();
    const done = vi.fn();
    const notice =
      kind === "reconnect"
        ? { kind: "reconcile" as const }
        : {
            kind: "ownReadChange" as const,
            scope: "teamThreads" as const,
            teamId: team.id,
            timestamp: null,
          };
    let pending!: Promise<void>;
    await act(async () => {
      pending = target().apply(notice, delivery.signal).then(done);
    });
    const active = await started.promise;
    try {
      await act(async () => delivery.abort());
      expect(active?.aborted).toBe(true);
      await waitFor(() => expect(done).toHaveBeenCalledOnce());
      await act(async () => target().apply(notice, target().signal));
      expect(
        screen.getByRole("button", { name: /Review this build/ }),
      ).toBeTruthy();
    } finally {
      await act(async () => {
        held.resolve({ items: [inboxItem(post)], nextBefore: null });
        await pending;
      });
    }
  },
);

test("a held background catalog allows a manual unread write in the open channel", async () => {
  const account = mount(true, true, { accountEvents: true });
  const button = await rowActions(root.message);
  const entered = deferred<void>();
  const held = deferred<void>();
  account.refreshReadSidebars.mockImplementationOnce(async () => {
    entered.resolve();
    await held.promise;
  });
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  account.recordChannelUnread.mockResolvedValue(null);

  let pending!: Promise<void>;
  await act(async () => {
    pending = account.deliverAccountNotice({ kind: "reconcile" });
  });
  await entered.promise;
  try {
    fireEvent.click(button);
    fireEvent.click(
      (await savingMenu()).getByRole("button", { name: "Mark as unread" }),
    );
    await waitFor(() =>
      expect(account.recordChannelUnread).toHaveBeenCalledExactlyOnceWith(
        team.id,
        general,
        root.id,
        true,
      ),
    );
  } finally {
    await act(async () => {
      held.resolve();
      await pending;
    });
  }
});

test("the open DM accepts current member and message counts from a later background catalog", async () => {
  const account = mount(true, true, { direct: "D", accountEvents: true });
  await screen.findByText(root.message);
  const saved: TeamSidebar = await account.readTeamSidebar();
  function snapshot(order: string, total: number, mentions: number) {
    return {
      ...saved,
      memberOrders: { [general]: order },
      totalOrders: { [general]: order },
      data: {
        ...saved.data,
        channels: saved.data.channels.map((room) =>
          room.id === general
            ? {
                ...room,
                msgCount: 3,
                msgCountRoot: 3,
                totalMsgCount: total,
                totalMsgCountRoot: total,
                mentionCount: mentions,
                mentionCountRoot: mentions,
              }
            : room,
        ),
      },
    };
  }
  account.readTeamSidebar.mockResolvedValue(snapshot("41", 3, 1));
  account.refreshTeamSidebar.mockResolvedValue(true);
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  const background = deferred<void>();
  account.refreshReadSidebars.mockImplementationOnce(async (...args) => {
    const [, , , publish] = args;
    await account.reconcileMountedCatalog(...args);
    await background.promise;
    publish(personalReadReceipts(snapshot("42", 4, 0)));
  });
  let done!: Promise<void>;
  await act(async () => {
    done = account.deliverAccountNotice({ kind: "reconcile" });
  });
  try {
    expect(
      await screen.findByRole("button", { name: "Direct message Mentions: 1" }),
    ).toBeTruthy();
  } finally {
    await act(async () => {
      background.resolve();
      await done;
    });
  }
  expect(
    screen.queryByRole("button", { name: "Direct message Mentions: 1" }),
  ).toBeNull();
  const row = screen.getByRole("button", { name: /^Direct message/ });
  expect(row.getAttribute("data-unread")).toBe("true");
  expect(screen.getByText(root.message)).toBeTruthy();
});

test("returning to Threads reads signed state once even without a socket notice", async () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { account } = liveWorkspace();
  const post = unreadInbox(account);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  await screen.findByRole("button", { name: /Review this build/ });
  account.readFollowedThreads.mockClear();
  account.refreshTeamSidebar.mockClear();
  focused.mockReturnValue(false);
  fireEvent(window, new Event("blur"));
  account.readFollowedThreads.mockResolvedValue({
    items: [{ ...inboxItem(post), unreadReplies: 0 }],
    nextBefore: null,
  });
  const locate = () =>
    screen.getByRole("button", { name: /Review this build/ });
  expect(locate().closest("[data-unread]")).toBeTruthy();
  focused.mockReturnValue(true);
  fireEvent(window, new Event("focus"));
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(locate().closest("[data-unread]")).toBeNull());
  expect(account.readFollowedThreads).toHaveBeenCalledOnce();
  expect(account.refreshTeamSidebar).toHaveBeenCalledOnce();
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
});

test.each([403, 404])(
  "reconnect commits an accessible team's counters after a %i withdraws the open team's panel",
  async (status) => {
    const account = mount(true, true, { accountEvents: true });
    await screen.findByText(root.message);
    const started = deferred<void>(),
      held = deferred<void>();
    const commit = vi.fn();
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    account.refreshTeamSidebar.mockImplementationOnce(async () => {
      await started.promise;
      throw new ResponseError(new Response(null, { status }));
    });
    account.refreshReadSidebars.mockImplementationOnce(async (...args) => {
      const visible = account.reconcileMountedCatalog(...args);
      started.resolve();
      await held.promise;
      args[2].throwIfAborted();
      commit();
      await visible;
    });
    let done!: Promise<void>;
    await act(async () => {
      done = account.deliverAccountNotice({ kind: "reconcile" });
    });
    try {
      await waitFor(() =>
        expect(account.refreshJoinedTeams).toHaveBeenCalledOnce(),
      );
      expect(screen.queryByText(root.message)).toBeNull();
      expect(commit).not.toHaveBeenCalled();
    } finally {
      await act(async () => {
        held.resolve();
        await done;
      });
    }
    expect(commit).toHaveBeenCalledOnce();
    expect(account.refreshReadSidebars).toHaveBeenCalledOnce();
  },
);
