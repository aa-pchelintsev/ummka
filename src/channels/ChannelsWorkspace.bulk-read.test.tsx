import {
  type Connection,
  deferred,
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
import {
  channelReadReceipt,
  type projectTeamSidebar,
  type TeamSidebar,
} from "../mattermost/team-sidebar.ts";
import {
  design,
  foreign,
  general,
  inboxItem,
  root,
  team,
} from "./workspace-thread.test-utils.ts";

test("bulk thread reading names its scope, handles a lost receipt and only checks on retry", async () => {
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
    throw new TypeError("AbortSignal.timeout is unavailable in this WebView");
  });
  const account = mount(true);
  const post = unreadInbox(account);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  await screen.findByRole("button", { name: /Review this build/ });
  const all = await screen.findByRole("button", {
    name: "Mark all discussions as read",
  });
  fireEvent.click(all);
  const prompt = within(
    await screen.findByRole("dialog", {
      name: "Mark all discussions as read?",
    }),
  );
  expect(
    prompt.getByText(/direct and group messages across all teams/),
  ).toBeTruthy();
  const cancel = prompt.getByRole("button", { name: "Cancel" });
  expect(document.activeElement).toBe(cancel);
  fireEvent.click(cancel);
  expect(document.activeElement).toBe(all);
  expect(account.markTeamThreadsRead).not.toHaveBeenCalled();
  fireEvent.click(all);
  account.markTeamThreadsRead.mockRejectedValueOnce(Error("Lost receipt"));
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "Mark as read",
    }),
  );
  const check = await screen.findByRole("button", {
    name: "Check read status",
  });
  expect(
    screen
      .getByText("Couldn’t confirm the read status.")
      .closest('[role="status"]'),
  ).toBeTruthy();
  expect(account.markTeamThreadsRead).toHaveBeenCalledExactlyOnceWith(
    team.id,
    expect.any(AbortSignal),
  );
  account.readFollowedThreads.mockResolvedValue({
    items: [{ ...inboxItem(post), unreadReplies: 0 }],
    nextBefore: null,
  });
  expect(document.activeElement).toBe(check);
  await act(async () => account.setDirectoryScope({ teamId: foreign }));
  await act(async () => account.setDirectoryScope({ teamId: team.id }));
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  const recovery = await screen.findByRole("button", {
    name: "Check read status",
  });
  const reads = account.readFollowedThreadTotals.mock.calls.length;
  fireEvent.click(recovery);
  await waitFor(() =>
    expect(account.readFollowedThreadTotals.mock.calls.length).toBeGreaterThan(
      reads,
    ),
  );
  await screen.findByRole("button", { name: "Mark all discussions as read" });
  expect(account.markTeamThreadsRead).toHaveBeenCalledTimes(1);
  expect(
    screen
      .getByRole("button", { name: /Review this build/ })
      .closest("[data-unread]"),
  ).toBeNull();
});

test("going offline dismisses the team read prompt without queuing a write", async () => {
  const account = mount(true);
  unreadInbox(account);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  await screen.findByRole("button", { name: /Review this build/ });
  const action = { name: "Mark all discussions as read" };
  fireEvent.click(await screen.findByRole("button", action));
  const prompt = { name: "Mark all discussions as read?" };
  await screen.findByRole("dialog", prompt);
  account.setOnline(false);
  expect(screen.queryByRole("dialog", prompt)).toBeNull();
  expect(screen.getByRole("button", action).getAttribute("aria-disabled")).toBe(
    "true",
  );
  account.setOnline(true);
  expect(screen.queryByRole("dialog", prompt)).toBeNull();
  expect(account.markTeamThreadsRead).not.toHaveBeenCalled();
});

test("a confirmed team read keeps its account lifetime after switching teams", async () => {
  const account = mount(true);
  unreadInbox(account);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  const held = deferred<void>();
  account.markTeamThreadsRead.mockReturnValueOnce(held.promise);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all discussions as read" }),
  );
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "Mark as read",
    }),
  );
  const signal = account.markTeamThreadsRead.mock.calls[0]?.[1];
  try {
    await act(async () => account.setDirectoryScope({ teamId: foreign }));
    expect(signal?.aborted).toBe(false);
    expect(signal).toBe(account.lifetime);
  } finally {
    await act(async () => held.resolve());
  }
});
test("a category reports partial receipts even if its first readback fails", async () => {
  const account = mount(true, true, {
    unreadCategory: true,
    accountEvents: true,
  });
  const button = await screen.findByRole("button", {
    name: "Actions for Channels",
  });
  const saved: TeamSidebar = await account.readTeamSidebar();
  const channel = saved.data.channels.find((row) => row.id === general);
  if (!channel) throw Error("Missing General in the signed sidebar");
  const memberMark = (order: string) =>
    channelReadReceipt({ channel, memberOrder: order });
  const earlier = deferred<ReturnType<typeof memberMark>>();
  account.recordChannelUnread.mockReturnValueOnce(earlier.promise);
  fireEvent.click(await rowActions(root.message));
  fireEvent.click(
    (await savingMenu()).getByRole("button", { name: "Mark as unread" }),
  );
  await waitFor(() =>
    expect(account.recordChannelUnread).toHaveBeenCalledOnce(),
  );
  fireEvent.click(button);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all as read" }),
  );
  const prompt = within(
    await screen.findByRole("dialog", { name: "Mark this category as read?" }),
  );
  account.recordChannelsRead.mockResolvedValueOnce({
    order: "41",
    times: { [general]: 125 },
  });
  const held = deferred<boolean>();
  account.refreshTeamSidebar.mockReturnValueOnce(held.promise);
  fireEvent.click(prompt.getByRole("button", { name: "Mark read" }));
  expect(account.recordChannelsRead).not.toHaveBeenCalled();
  await act(async () => earlier.resolve(memberMark("40")));
  await screen.findByText("Confirmed 1 of 2 channels.");
  const visibleDesign = screen.getAllByRole("button", {
    name: "Design Unread",
  })[0];
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  account.recordChannelVisit.mockClear();
  try {
    fireEvent.click(visibleDesign);
    await waitFor(() =>
      expect(account.recordChannelVisit).toHaveBeenCalledWith(team.id, design),
    );
  } finally {
    focused.mockRestore();
    await act(async () => held.resolve(false));
  }
  expect(
    screen.queryAllByRole("button", { name: "General Unread" }),
  ).toHaveLength(0);
  account.refreshReadSidebars.mockImplementationOnce(
    async (_team, _ids, _signal, publish) => {
      publish([memberMark("42")]);
    },
  );
  await act(() =>
    account.deliverAccountNotice({
      kind: "ownReadChange",
      scope: "channelUnread",
      channelId: general,
      postId: root.id,
      lastViewedAt: 0,
      msgCount: 0,
      msgCountRoot: 0,
      mentionCount: 0,
      mentionCountRoot: 0,
      urgentMentionCount: 0,
    }),
  );
  expect(
    screen.getAllByRole("button", { name: "General Unread" }).length,
  ).toBeGreaterThan(0);
  fireEvent.click(button);
  const menu = within(await screen.findByRole("dialog", { name: "Channels" }));
  const reads = account.refreshTeamSidebar.mock.calls.length;
  fireEvent.click(await menu.findByRole("button", { name: "Check the list" }));
  await waitFor(() =>
    expect(account.refreshTeamSidebar.mock.calls.length).toBeGreaterThan(reads),
  );
  expect(account.recordChannelsRead).toHaveBeenCalledTimes(1);
});

test("a signed focus read during a bulk POST preserves a remote unread through failed verification", async () => {
  const account = mount(true, true, {
    unreadCategory: true,
    accountEvents: true,
  });
  const button = await screen.findByRole("button", {
    name: "Actions for Channels",
  });
  const sidebar = await account.readTeamSidebar();
  const response =
    deferred<Awaited<ReturnType<Connection["recordChannelsRead"]>>>();
  account.recordChannelsRead.mockReturnValueOnce(response.promise);
  fireEvent.click(button);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all as read" }),
  );
  const prompt = within(
    await screen.findByRole("dialog", { name: "Mark this category as read?" }),
  );
  fireEvent.click(prompt.getByRole("button", { name: "Mark read" }));
  await waitFor(() =>
    expect(account.recordChannelsRead).toHaveBeenCalledOnce(),
  );
  const focused = vi.spyOn(document, "hasFocus");
  try {
    account.refreshTeamSidebar.mockImplementationOnce(async () => {
      account.readTeamSidebar.mockResolvedValue({
        ...sidebar,
        memberOrders: { ...sidebar.memberOrders, [general]: "42" },
        data: {
          ...sidebar.data,
          channels: sidebar.data.channels.map(
            (row: TeamSidebar["data"]["channels"][number]) =>
              row.id === general
                ? {
                    ...row,
                    lastViewedAt: 90,
                    msgCountRoot: (row.totalMsgCountRoot ?? 1) - 1,
                  }
                : row,
          ),
        },
      });
      return true;
    });
    focused.mockReturnValue(false);
    fireEvent(window, new Event("blur"));
    focused.mockReturnValue(true);
    await act(async () => {
      fireEvent(window, new Event("focus"));
    });
    await screen.findAllByRole("button", { name: "General Unread" });
    account.refreshTeamSidebar.mockResolvedValueOnce(false);
    await act(async () =>
      response.resolve({ order: "41", times: { [general]: 125 } }),
    );
    await screen.findByText("Confirmed 1 of 2 channels.");
    fireEvent.click(button);
    const menu = within(
      await screen.findByRole("dialog", { name: "Channels" }),
    );
    await menu.findByRole("button", { name: "Check the list" });
    expect(
      screen.getAllByRole("button", { name: "General Unread" }).length,
    ).toBeGreaterThan(0);
    expect(account.recordChannelsRead).toHaveBeenCalledOnce();
  } finally {
    focused.mockRestore();
  }
});

test("an earlier member GET published during a partial bulk write cannot override its signed receipt", async () => {
  const account = mount(true, true, {
    unreadCategory: true,
    accountEvents: true,
  });
  const button = await screen.findByRole("button", {
    name: "Actions for Channels",
  });
  const saved: TeamSidebar = await account.readTeamSidebar();
  const channel = saved.data.channels.find((row) => row.id === general);
  if (!channel) throw Error("Missing General in the signed sidebar");
  const memberMark = (order: string) =>
    channelReadReceipt({ channel, memberOrder: order });
  const memberRead = deferred<void>();
  const started = deferred<void>();
  account.refreshReadSidebars.mockImplementationOnce(
    async (_team, _ids, _signal, publish) => {
      started.resolve();
      await memberRead.promise;
      publish([memberMark("40")]);
    },
  );
  const delivery = account.deliverAccountNotice({
    kind: "ownReadChange",
    scope: "channelUnread",
    channelId: general,
    postId: root.id,
    lastViewedAt: 0,
    msgCount: 0,
    msgCountRoot: 0,
    mentionCount: 0,
    mentionCountRoot: 0,
    urgentMentionCount: 0,
  });
  await started.promise;
  fireEvent.click(button);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all as read" }),
  );
  const prompt = within(
    await screen.findByRole("dialog", { name: "Mark this category as read?" }),
  );
  const response =
    deferred<Awaited<ReturnType<Connection["recordChannelsRead"]>>>();
  account.recordChannelsRead.mockReturnValueOnce(response.promise);
  account.refreshTeamSidebar.mockResolvedValueOnce(false);
  fireEvent.click(prompt.getByRole("button", { name: "Mark read" }));
  await waitFor(() =>
    expect(account.recordChannelsRead).toHaveBeenCalledOnce(),
  );
  await act(async () => {
    memberRead.resolve();
    await delivery;
  });
  await act(async () =>
    response.resolve({ order: "41", times: { [general]: 125 } }),
  );
  await screen.findByText("Confirmed 1 of 2 channels.");
  expect(
    screen.queryAllByRole("button", { name: "General Unread" }),
  ).toHaveLength(0);
  expect(
    screen.getAllByRole("button", { name: "Design Unread" }).length,
  ).toBeGreaterThan(0);
});

test("a stalled category write allows read-only checking while retaining its affected-channel barrier", async () => {
  const account = mount(true, true, {
    unreadCategory: true,
    accountEvents: true,
  });
  const button = await screen.findByRole("button", {
    name: "Actions for Channels",
  });
  fireEvent.click(button);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all as read" }),
  );
  const confirm = within(
    await screen.findByRole("dialog", { name: "Mark this category as read?" }),
  ).getByRole("button", { name: "Mark read" });
  const receipt =
    deferred<Awaited<ReturnType<Connection["recordChannelsRead"]>>>();
  account.recordChannelsRead.mockImplementationOnce((_ids, _signal, sent) => {
    sent?.();
    return receipt.promise;
  });
  vi.useFakeTimers();
  try {
    await act(async () => fireEvent.click(confirm));
    expect(account.recordChannelsRead).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(31_000));
  } finally {
    vi.useRealTimers();
  }
  const later = vi.fn(async () => {});
  const pending = account.visits.enqueue(later, general);
  fireEvent.click(button);
  const menu = within(await screen.findByRole("dialog", { name: "Channels" }));
  const check = await menu.findByRole("button", { name: "Check the list" });
  account.refreshTeamSidebar.mockClear();
  fireEvent.click(check);
  await waitFor(() => expect(account.refreshTeamSidebar).toHaveBeenCalled());
  expect(later).not.toHaveBeenCalled();
  await act(async () => {
    receipt.resolve({ order: "43", times: { [general]: 125 } });
    await pending;
  });
  expect(later).toHaveBeenCalledOnce();
  expect(account.recordChannelsRead).toHaveBeenCalledOnce();
});

test("checking a category that timed out in the queue never dispatches that write later", async () => {
  const account = mount(true, true, {
    unreadCategory: true,
    accountEvents: true,
  });
  const button = await screen.findByRole("button", {
    name: "Actions for Channels",
  });
  const held = deferred<void>();
  const earlier = account.visits.enqueue(() => held.promise, general);
  fireEvent.click(button);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all as read" }),
  );
  const confirm = within(
    await screen.findByRole("dialog", { name: "Mark this category as read?" }),
  ).getByRole("button", { name: "Mark read" });
  vi.useFakeTimers();
  try {
    await act(async () => fireEvent.click(confirm));
    await act(async () => vi.advanceTimersByTimeAsync(31_000));
  } finally {
    vi.useRealTimers();
  }
  fireEvent.click(button);
  const menu = within(await screen.findByRole("dialog", { name: "Channels" }));
  account.refreshTeamSidebar.mockClear();
  fireEvent.click(await menu.findByRole("button", { name: "Check the list" }));
  await waitFor(() => expect(account.refreshTeamSidebar).toHaveBeenCalled());
  fireEvent.click(
    (await screen.findAllByRole("button", { name: /^Design(?: Unread)?$/ }))[0],
  );
  await waitFor(() =>
    expect(account.recordChannelVisit).toHaveBeenCalledWith(team.id, design),
  );
  await act(async () => {
    held.resolve();
    await earlier;
  });
  expect(account.recordChannelsRead).not.toHaveBeenCalled();
});

test("a category receipt supersedes a focus catalog started while the bulk POST is still open", async () => {
  const account = mount(true, true, {
    unreadCategory: true,
    accountEvents: true,
  });
  const button = await screen.findByRole("button", {
    name: "Actions for Channels",
  });
  const saved = await account.readTeamSidebar();
  fireEvent.click(button);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all as read" }),
  );
  const prompt = within(
    await screen.findByRole("dialog", { name: "Mark this category as read?" }),
  );
  const receipt =
    deferred<Awaited<ReturnType<Connection["recordChannelsRead"]>>>();
  account.recordChannelsRead.mockReturnValueOnce(receipt.promise);
  fireEvent.click(prompt.getByRole("button", { name: "Mark read" }));
  await waitFor(() =>
    expect(account.recordChannelsRead).toHaveBeenCalledOnce(),
  );
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  try {
    fireEvent(window, new Event("blur"));
    account.refreshTeamSidebar.mockImplementationOnce(async () => {
      account.readTeamSidebar.mockResolvedValue({
        ...saved,
        memberOrders: { ...saved.memberOrders, [general]: "42" },
      });
      return true;
    });
    focus.mockReturnValue(true);
    await act(async () => fireEvent(window, new Event("focus")));
    account.refreshTeamSidebar.mockResolvedValueOnce(false);
    await act(async () =>
      receipt.resolve({ order: "43", times: { [general]: 125 } }),
    );
    await screen.findByText("Confirmed 1 of 2 channels.");
    expect(
      screen.queryAllByRole("button", { name: "General Unread" }),
    ).toHaveLength(0);
    expect(
      screen.getAllByRole("button", { name: "Design Unread" }).length,
    ).toBeGreaterThan(0);
  } finally {
    focus.mockRestore();
  }
});

test("bulk category reading deduplicates members and keeps new mentions after a partial receipt", async () => {
  const account = mount(true, true, { unreadCategory: true });
  const button = await screen.findByRole("button", {
    name: "Actions for Channels",
  });
  fireEvent.click(button);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all as read" }),
  );
  const prompt = within(
    await screen.findByRole("dialog", { name: "Mark this category as read?" }),
  );
  expect(prompt.getByText("Channels")).toBeTruthy();
  const saved = await account.readTeamSidebar();
  account.recordChannelsRead.mockResolvedValueOnce({
    order: "41",
    times: { [general]: 125 },
  });
  account.refreshTeamSidebar.mockImplementationOnce(async () => {
    account.readTeamSidebar.mockResolvedValue({
      ...saved,
      data: {
        ...saved.data,
        channels: saved.data.channels.map(
          (
            room: ReturnType<typeof projectTeamSidebar>["channels"][number],
          ) => ({
            ...room,
            msgCountRoot: room.id === general ? 3 : 0,
            mentionCountRoot: room.id === design ? 1 : 0,
          }),
        ),
      },
    });
    return true;
  });
  fireEvent.click(prompt.getByRole("button", { name: "Mark read" }));
  await screen.findByText("Confirmed 1 of 2 channels.");
  expect(account.recordChannelsRead).toHaveBeenCalledExactlyOnceWith(
    [general, design],
    expect.any(AbortSignal),
    expect.any(Function),
  );
  fireEvent.click(button);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all as read" }),
  );
  fireEvent.click(
    within(
      await screen.findByRole("dialog", {
        name: "Mark this category as read?",
      }),
    ).getByRole("button", { name: "Mark read" }),
  );
  await waitFor(() =>
    expect(account.recordChannelsRead).toHaveBeenLastCalledWith(
      [design],
      expect.any(AbortSignal),
      expect.any(Function),
    ),
  );
});

test("a category confirmation keeps newly unread channels outside the original selection", async () => {
  const account = mount(true, true, {
    unreadCategory: true,
    accountEvents: true,
  });
  const button = await screen.findByRole("button", {
    name: "Actions for Channels",
  });
  const saved = await account.readTeamSidebar();
  const readDesign = {
    ...saved,
    data: {
      ...saved.data,
      channels: saved.data.channels.map(
        (room: ReturnType<typeof projectTeamSidebar>["channels"][number]) =>
          room.id === design
            ? { ...room, msgCountRoot: room.totalMsgCountRoot }
            : room,
      ),
    },
  };
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  async function returnToWindow(sidebar: typeof saved) {
    account.refreshTeamSidebar.mockImplementationOnce(async () => {
      account.readTeamSidebar.mockResolvedValue(sidebar);
      return true;
    });
    focused.mockReturnValue(false);
    fireEvent(window, new Event("blur"));
    focused.mockReturnValue(true);
    await act(async () => {
      fireEvent(window, new Event("focus"));
    });
  }
  try {
    await returnToWindow(readDesign);
    fireEvent.click(button);
    fireEvent.click(
      await screen.findByRole("button", { name: "Mark all as read" }),
    );
    const prompt = within(
      await screen.findByRole("dialog", {
        name: "Mark this category as read?",
      }),
    );
    await returnToWindow(saved);
    const held =
      deferred<Awaited<ReturnType<Connection["recordChannelsRead"]>>>();
    account.recordChannelsRead.mockReturnValueOnce(held.promise);
    fireEvent.click(prompt.getByRole("button", { name: "Mark read" }));
    await waitFor(() =>
      expect(account.recordChannelsRead).toHaveBeenCalledExactlyOnceWith(
        [general],
        expect.any(AbortSignal),
        expect.any(Function),
      ),
    );
    account.refreshReadSidebars.mockClear();
    const readChannel = vi.fn(async (_id: string) => {});
    account.refreshReadSidebars.mockImplementation(
      async (_team, ids, signal, _publish, check) => {
        await Promise.all(
          (ids ?? []).map((id) =>
            check(`channel/${id}`, () => readChannel(id), signal),
          ),
        );
      },
    );
    const delivery = (async () => {
      for (const id of [general, design]) {
        await account.deliverAccountNotice(
          {
            kind: "ownReadChange",
            scope: "channelViews",
            channelTimes: { [id]: 200 },
          },
          new AbortController().signal,
        );
      }
    })();
    try {
      await waitFor(() => expect(readChannel).toHaveBeenCalledWith(design));
      expect(readChannel).not.toHaveBeenCalledWith(general);
    } finally {
      held.resolve({ order: "41", times: { [general]: 125 } });
      await act(async () => {
        await delivery;
      });
      await waitFor(() => expect(readChannel).toHaveBeenCalledWith(general));
    }
  } finally {
    focused.mockRestore();
  }
});

test("an empty category leaves its bulk command disabled", async () => {
  const account = mount(true);
  fireEvent.click(
    await screen.findByRole("button", { name: "Actions for Channels" }),
  );
  const action = await screen.findByRole("button", {
    name: "Mark all as read",
  });
  expect((action as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(action);
  expect(
    screen.queryByRole("dialog", { name: "Mark this category as read?" }),
  ).toBeNull();
  expect(account.recordChannelsRead).not.toHaveBeenCalled();
});

test("a category with a lost write receipt checks the sidebar without repeating the write", async () => {
  const account = mount(true, true, { unreadCategory: true });
  const origin = await screen.findByRole("button", {
    name: "Actions for Channels",
  });
  fireEvent.click(origin);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark all as read" }),
  );
  account.recordChannelsRead.mockRejectedValueOnce(Error("Lost response"));
  fireEvent.click(
    within(
      await screen.findByRole("dialog", {
        name: "Mark this category as read?",
      }),
    ).getByRole("button", { name: "Mark read" }),
  );
  await screen.findByText("Could not confirm the change.");
  account.refreshTeamSidebar.mockResolvedValueOnce(true);
  fireEvent.click(origin);
  fireEvent.click(
    within(await screen.findByRole("dialog", { name: "Channels" })).getByRole(
      "button",
      { name: "Check the list" },
    ),
  );
  await waitFor(() => expect(account.refreshTeamSidebar).toHaveBeenCalled());
  expect(account.recordChannelsRead).toHaveBeenCalledTimes(1);
});

test("separately grouped unreads are outside the ordinary category command", async () => {
  const account = mount(true, true, {
    unreadCategory: true,
    separateUnreads: true,
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Actions for Channels" }),
  );
  const menu = within(await screen.findByRole("dialog", { name: "Channels" }));
  expect(menu.queryByRole("button", { name: "Mark all as read" })).toBeNull();
  expect(account.recordChannelsRead).not.toHaveBeenCalled();
});

test.each(["offline", "other team"])(
  "a bulk confirmation closes on %s and cannot submit the former scope",
  async (change) => {
    const account = mount(true, true, { unreadCategory: true });
    fireEvent.click(
      await screen.findByRole("button", { name: "Actions for Channels" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Mark all as read" }),
    );
    await screen.findByRole("dialog", { name: "Mark this category as read?" });
    if (change === "offline") {
      await act(async () => account.setOnline(false));
      await act(async () => account.setOnline(true));
    } else {
      await act(async () => account.setDirectoryScope({ teamId: foreign }));
      await act(async () => account.setDirectoryScope({ teamId: team.id }));
    }
    expect(
      screen.queryByRole("dialog", { name: "Mark this category as read?" }),
    ).toBeNull();
    expect(account.recordChannelsRead).not.toHaveBeenCalled();
  },
);
