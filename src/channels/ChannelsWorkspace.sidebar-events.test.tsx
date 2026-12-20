import {
  type Connection,
  deferred,
  inboxRow,
  mount,
  rowActions,
  savingMenu,
} from "./workspace-thread-mount.test-utils.tsx";

// Install the native mocks before importing Tauri.

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import { isAndroid, isMobile } from "../build-platform.ts";
import type { ChannelPostChange } from "../mattermost/channel-post-event.ts";
import {
  channelReadReceipt,
  type TeamSidebar,
} from "../mattermost/team-sidebar.ts";
import { compactScreenMotion } from "./android-screen-motion.test-utils.ts";
import type { OpenEventTarget } from "./use-account-post-observer.ts";
import {
  design,
  foreign,
  general,
  liveReply,
  liveRoot,
  page,
  reply,
  root,
  team,
} from "./workspace-thread.test-utils.ts";
import { liveWorkspace } from "./workspace-thread-actions.test-utils.tsx";

test("rerendering the same conversation does not scan its unchanged channel list", async () => {
  const account = mount(true, true);
  await screen.findByText(root.message);
  const sidebar: TeamSidebar = await account.readTeamSidebar();
  const channels = sidebar.data.channels;
  const find = vi.spyOn(channels, "find");
  const some = vi.spyOn(channels, "some");
  account.setOnline(true);
  expect(find).not.toHaveBeenCalled();
  expect(some).not.toHaveBeenCalled();
});

test("the open event target survives connectivity changes and retires on unmount", async () => {
  const slot: { current: OpenEventTarget | null } = { current: null };
  const account = mount(true, true, { eventSlot: slot });
  await screen.findByText(root.message);
  const target = slot.current;
  if (!target) throw Error("Missing open channel target");
  account.setOnline(false);
  expect(slot.current).toBe(target);
  account.setOnline(true);
  expect(slot.current).toBe(target);
  expect(target.signal.aborted).toBe(false);
  account.unmount();
  expect(target.signal.aborted).toBe(true);
  expect(slot.current).toBeNull();
});

test("a full catalog from a lagging replica cannot clear a group conversation manual unread", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const account = mount(true, true, { accountEvents: true, direct: "G" });
  await screen.findByText(root.message);
  await waitFor(() =>
    expect(account.recordChannelVisit).toHaveBeenCalledWith(
      expect.any(String),
      general,
    ),
  );
  await act(() =>
    account.deliverAccountNotice({
      kind: "channelReadIntent",
      scope: "channelUnread",
      channelId: general,
      postId: root.id,
      lastViewedAt: 299,
      msgCount: 2,
      msgCountRoot: 2,
      mentionCount: 1,
      mentionCountRoot: 1,
      urgentMentionCount: 0,
    }),
  );
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  account.refreshTeamSidebar.mockResolvedValue(true);
  const sidebar: TeamSidebar = await account.readTeamSidebar();
  account.readTeamSidebar.mockResolvedValue({
    ...sidebar,
    memberOrders: { [general]: "40" },
    data: {
      ...sidebar.data,
      channels: sidebar.data.channels.map((channel) => ({
        ...channel,
        lastViewedAt: 301,
      })),
    },
  });
  await act(() => account.deliverAccountNotice({ kind: "reconcile" }));
  await waitFor(() =>
    expect(account.visits.snapshot().get(general)?.counts.lastViewedAt).toBe(
      301,
    ),
  );
  const post = {
    ...root,
    id: "p".repeat(26),
    rootId: null,
    userId: foreign,
    createAt: 400,
    message: "Later group mention",
    messageSource: null,
  };
  account.recordChannelVisit.mockClear();
  await act(() =>
    account.deliverAccountNotice({
      kind: "postActivity",
      post: {
        kind: "created",
        channelId: general,
        rootId: null,
        postId: post.id,
      },
      channelIds: [],
      deletedReply: false,
    }),
  );
  await act(async () =>
    account.notifyChannelHistoryChanged(
      general,
      new AbortController().signal,
      [{ kind: "save", ...post }],
      [post.id],
    ),
  );
  await account.visits.afterPending(async () => {});
  expect(account.recordChannelVisit).not.toHaveBeenCalled();
});

test("only a fresh event queue checks the held membership in the open channel", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1180);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const account = mount(true, true, { accountEvents: true });
  await screen.findByText(root.message);
  await waitFor(() =>
    expect(account.recordChannelVisit).toHaveBeenCalledWith(team.id, general),
  );
  const [, , socket, audience] = account.observeChannelEvents.mock.calls[0];
  const fresh = (generation: number) =>
    audience?.({
      kind: "policyChanged",
      policyGeneration: generation,
      freshQueue: true,
    });
  await act(async () => fresh(1));
  expect(account.checkChannelMember).not.toHaveBeenCalled();
  const remoteMark = () =>
    account.deliverAccountNotice({
      kind: "channelReadIntent",
      scope: "channelUnread",
      channelId: general,
      postId: root.id,
      lastViewedAt: 299,
      msgCount: 2,
      msgCountRoot: 2,
      mentionCount: 1,
      mentionCountRoot: 1,
      urgentMentionCount: 0,
    });
  await act(remoteMark);
  account.recordChannelVisit.mockClear();
  await act(async () => {
    socket?.(null);
    socket?.("resumed");
    audience?.({ kind: "policyChanged", policyGeneration: 2 });
  });
  expect(account.checkChannelMember).not.toHaveBeenCalled();
  const held = deferred<void>();
  account.checkChannelMember.mockImplementationOnce(
    async (_team, _channel, _signal, primary) => {
      await held.promise;
      primary?.(301);
      return null;
    },
  );
  await act(async () => {
    fresh(3);
    fresh(3);
  });
  expect(account.checkChannelMember).toHaveBeenCalledExactlyOnceWith(
    team.id,
    general,
    expect.any(AbortSignal),
    expect.any(Function),
  );
  await act(remoteMark);
  await act(async () => held.resolve());
  const post = {
    ...root,
    id: "p".repeat(26),
    rootId: null,
    userId: foreign,
    createAt: 400,
    message: "After phone read",
    messageSource: null,
  };
  const publish = (id: string) =>
    act(async () => {
      await account.deliverAccountNotice({
        kind: "postActivity",
        post: { kind: "created", channelId: general, rootId: null, postId: id },
        channelIds: [],
        deletedReply: false,
      });
      account.notifyChannelHistoryChanged(
        general,
        new AbortController().signal,
        [{ kind: "save", ...post, id }],
        [id],
      );
      await account.visits.afterPending(async () => {});
    });
  await publish(post.id);
  expect(account.recordChannelVisit).not.toHaveBeenCalled();
  const phoneRead = deferred<void>();
  account.checkChannelMember.mockImplementationOnce(
    async (_team, _channel, signal, primary) => {
      await phoneRead.promise;
      if (!signal?.aborted) primary?.(301);
      return null; // A simultaneous catalog can supersede the SQLite write.
    },
  );
  await act(async () => fresh(4));
  if (!isMobile) {
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    await screen.findByRole("textbox", { name: "Reply in thread…" });
  }
  await act(async () => phoneRead.resolve());
  expect(account.recordChannelVisit).not.toHaveBeenCalled();
  await publish("q".repeat(26));
  expect(account.recordChannelVisit).toHaveBeenCalledExactlyOnceWith(
    team.id,
    general,
  );
  // Android can replay an already confirmed creation after the observer resumes.
  await publish("q".repeat(26));
  expect(account.recordChannelVisit).toHaveBeenCalledTimes(1);
  await act(async () => fresh(5));
  expect(account.checkChannelMember).toHaveBeenCalledTimes(2);
});

test.each([947, 1180])(
  "a peer mention and an ignored join renew once when the channel is visible at %i px",
  async (width) => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const account = mount(true, true, { accountEvents: true });
    await screen.findByText(root.message);
    await waitFor(() =>
      expect(account.recordChannelVisit).toHaveBeenCalledWith(team.id, general),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const back = await screen.findByRole("button", {
      name: width === 947 ? "Back to channel" : "Close thread",
    });
    account.recordChannelVisit.mockClear();
    const mention = {
      ...root,
      kind: "save" as const,
      messageSource: null,
      id: "p".repeat(26),
      rootId: null,
      userId: foreign,
      type: "",
    };
    const joined = {
      ...mention,
      id: "j".repeat(26),
      type: "system_add_to_channel",
    };
    await act(async () => {
      for (const row of [mention, joined]) {
        await account.deliverAccountNotice({
          kind: "postActivity",
          channelIds: [general],
          deletedReply: false,
          post: {
            kind: "created",
            channelId: general,
            postId: row.id,
            rootId: null,
            visit:
              row === joined
                ? {
                    own: false,
                    type: row.type,
                    fromWebhook: false,
                    addedSelf: false,
                  }
                : undefined,
          },
        });
      }
      await account.visits.afterPending(async () => {});
      expect(account.recordChannelVisit).not.toHaveBeenCalled();
      account.notifyChannelHistoryChanged(
        general,
        new AbortController().signal,
        [mention, joined],
        [mention.id, joined.id],
      );
      await account.visits.afterPending(async () => {});
    });
    if (width === 947) {
      expect(account.recordChannelVisit).not.toHaveBeenCalled();
      fireEvent.click(back);
      await account.visits.afterPending(async () => {});
    }
    expect(account.recordChannelVisit).toHaveBeenCalledExactlyOnceWith(
      team.id,
      general,
    );
  },
);

test("a bot mention in the open channel renews its visit without navigating away", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const account = mount(true, true, { accountEvents: true, second: true });
  const first = await screen.findByText(root.message);
  await waitFor(() =>
    expect(account.recordChannelVisit).toHaveBeenCalledWith(
      expect.any(String),
      general,
    ),
  );
  account.recordChannelVisit.mockClear();
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  const post = { ...liveRoot, audience: { mentioned: true, following: false } };
  const address = (row: ChannelPostChange) => {
    if (row.kind === "edited") return;
    return account.deliverAccountNotice({
      kind: "postActivity",
      channelIds: [],
      deletedReply: false,
      post: {
        kind: row.kind,
        postId: row.postId,
        channelId: row.channelId,
        rootId: row.rootId,
      },
    });
  };
  const publish = (changes: ChannelPostChange[]) =>
    act(async () => {
      for (const change of changes) await address(change);
      await account.deliverAccountNotice({ kind: "posts", changes });
    });
  await publish([{ ...post, channelId: design }, liveReply]);
  expect(account.recordChannelVisit).not.toHaveBeenCalled();
  // The socket has the address, but the replica still serves the previous page.
  await publish([post]);
  expect(account.recordChannelVisit).not.toHaveBeenCalled();
  const feed = first.closest(".timeline-scroll");
  if (!feed) throw Error("Missing open channel timeline");
  Object.defineProperties(feed, {
    clientHeight: { value: 400 },
    scrollHeight: { value: 400 },
  });
  const sidebar: TeamSidebar = await account.readTeamSidebar();
  const channel = sidebar.data.channels.find((row) => row.id === general);
  if (!channel) throw Error("Missing open channel");
  const unread = {
    ...channel,
    totalMsgCount: 11,
    totalMsgCountRoot: 11,
    msgCount: 10,
    msgCountRoot: 10,
    mentionCount: 1,
    mentionCountRoot: 1,
  };
  account.recordChannelVisit.mockResolvedValue(
    channelReadReceipt({
      channel: {
        ...unread,
        msgCount: 11,
        msgCountRoot: 11,
        mentionCount: 0,
        mentionCountRoot: 0,
      },
      memberOrder: "52",
    }),
  );
  const slowSidebar = deferred<void>();
  const published = deferred<void>();
  account.refreshReadSidebars.mockImplementation(
    async (_team, _ids, _signal, commit) => {
      await slowSidebar.promise;
      commit([
        channelReadReceipt({
          channel: unread,
          memberOrder: "50",
          totalOrder: "51",
        }),
      ]);
      published.resolve();
    },
  );
  const message = {
    ...root,
    id: post.postId,
    rootId: null,
    userId: foreign,
    createAt: 300,
    updateAt: 300,
    message: "The bot mentioned you",
    messageSource: null,
  };
  const page = await account.readChannelWindow({
    channelId: general,
    kind: "latest",
    collapsedThreads: true,
    limit: 60,
  });
  if (!page) throw Error("Missing open channel history");
  account.refreshChannelHistory.mockImplementation(async (_query, signal) => {
    account.readChannelWindow.mockResolvedValue({
      ...page,
      posts: [message, ...page.posts],
    });
    account.notifyChannelHistoryChanged(general, signal, [
      { kind: "save", ...message },
    ]);
    return { kind: "applied" };
  });
  // The missing body now arrives on an independent signed refresh with no new posted event.
  await act(() => account.deliverAccountNotice({ kind: "reconcile" }));
  await waitFor(() =>
    expect(account.recordChannelVisit).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      general,
    ),
  );
  await act(async () => {
    slowSidebar.resolve();
    await published.promise;
  });
  const selected = document.querySelector(
    ".sidebar-conversation-row[aria-current]",
  );
  expect(selected?.textContent).toContain("General");
  expect(selected?.hasAttribute("data-unread")).toBe(false);
  await screen.findByText(message.message);
  account.refreshReadSidebars.mockResolvedValue(undefined);
  const remoteMark = {
    scope: "channelUnread" as const,
    channelId: general,
    postId: message.id,
    lastViewedAt: message.createAt - 1,
    msgCount: 10,
    msgCountRoot: 10,
    mentionCount: 1,
    mentionCountRoot: 1,
    urgentMentionCount: 0,
  };
  account.recordChannelVisit.mockClear();
  const savedPage = page;
  async function checkHeldPost(
    id: string,
    text: string,
    duringRead: () => Promise<void>,
  ) {
    const next = {
      ...message,
      id,
      message: text,
      createAt: 350,
      updateAt: 350,
    };
    const entered = deferred<void>();
    const release = deferred<void>();
    account.refreshChannelHistory.mockImplementation(async (_query, signal) => {
      entered.resolve();
      await release.promise;
      account.readChannelWindow.mockResolvedValue({
        ...savedPage,
        posts: [next, message, ...savedPage.posts],
      });
      account.notifyChannelHistoryChanged(
        general,
        signal,
        [{ kind: "save", ...next }],
        [id],
      );
      return { kind: "applied" };
    });
    let receiving!: Promise<void>;
    await act(async () => {
      const arriving = { ...post, postId: id };
      await address(arriving);
      receiving = account.deliverAccountNotice({
        kind: "posts",
        changes: [arriving],
      });
      await entered.promise;
    });
    await act(async () => {
      await duringRead();
      release.resolve();
      await receiving;
    });
    expect(
      account.recordChannelVisit.mock.calls.filter(
        ([, channel]) => channel === general,
      ),
    ).toHaveLength(0);
  }
  const removed = "n".repeat(26);
  await checkHeldPost(removed, "Deleted during history read", async () => {
    await address({
      kind: "deleted",
      channelId: general,
      postId: removed,
      rootId: null,
    });
  });
  await checkHeldPost("o".repeat(26), "After a remote unread", () =>
    account.deliverAccountNotice({ kind: "channelReadIntent", ...remoteMark }),
  );
  await act(() =>
    account.deliverAccountNotice({ kind: "ownReadChange", ...remoteMark }),
  );
  await screen.findByText("After a remote unread");
  expect(
    account.recordChannelVisit.mock.calls.filter(([, id]) => id === general),
  ).toHaveLength(0);
  // The addressed member check can see a later read without a view broadcast.
  account.refreshReadSidebars.mockImplementation(
    async (_team, ids, _signal, commit, _check, _catalog, observation) => {
      if (!ids?.includes(general)) return;
      const mark = channelReadReceipt({
        channel: {
          ...unread,
          lastViewedAt: message.createAt + 1,
          mentionCount: 0,
          mentionCountRoot: 0,
        },
        memberOrder: "60",
      });
      observation?.confirm(mark);
      commit([mark]);
    },
  );
  await act(() =>
    account.deliverAccountNotice({ kind: "ownReadChange", ...remoteMark }),
  );
  const views = () =>
    account.recordChannelVisit.mock.calls.filter(([, id]) => id === general);
  expect(views()).toHaveLength(0);
  const later = {
    ...message,
    id: "p".repeat(26),
    createAt: 400,
    message: "After reading on the other device",
  };
  account.refreshChannelHistory.mockImplementation(async (_query, signal) => {
    account.readChannelWindow.mockResolvedValue({
      ...savedPage,
      posts: [later, message, ...savedPage.posts],
    });
    account.notifyChannelHistoryChanged(
      general,
      signal,
      [{ kind: "save", ...later }],
      [later.id],
    );
    return { kind: "applied" };
  });
  await publish([{ ...post, postId: later.id }]);
  await screen.findByText(later.message);
  await waitFor(() => expect(views()).toHaveLength(1));
  expect(first.isConnected).toBe(true);
});

test.each([
  { label: "ordinary post", expected: true },
  { label: "flat reply", collapsed: false, rootPost: false, expected: true },
  { label: "collapsed reply", rootPost: false, expected: false },
  { label: "muted channel", muted: true, expected: false },
  { label: "muted mention", muted: true, mentions: 1, expected: true },
  { label: "direct message", direct: true, expected: true },
])(
  "a new post updates the neighboring sidebar row for $label",
  async ({
    collapsed = true,
    muted,
    rootPost = true,
    mentions = 0,
    direct,
    expected,
  }) => {
    const account = mount(collapsed, true, {
      accountEvents: true,
      second: true,
      mutedDesign: muted,
      directDesign: direct,
    });
    const active = await screen.findByText(root.message);
    const saved: TeamSidebar = await account.readTeamSidebar();
    const row = saved.data.channels.find((r) => r.id === design);
    if (!row) throw Error("Missing neighboring channel");
    const unread = {
      ...row,
      totalMsgCount: 10,
      totalMsgCountRoot: rootPost ? 10 : 9,
      mentionCount: mentions,
      mentionCountRoot: mentions,
      msgCount: 9,
      msgCountRoot: 9,
      lastViewedAt: 50,
    };
    account.refreshReadSidebars.mockImplementation(
      async (_team, ids, _signal, publish) => {
        expect(ids).toEqual([design]);
        publish([
          channelReadReceipt({
            channel: unread,
            memberOrder: "55",
            totalOrder: "55",
          }),
        ]);
      },
    );
    const neighbor = () =>
      document.querySelector<HTMLButtonElement>(
        ".sidebar-conversation-row:not([aria-current])",
      );
    expect(neighbor()?.hasAttribute("data-unread")).toBeFalsy();
    await act(() =>
      account.deliverAccountNotice({
        kind: "posts",
        changes: [{ ...liveRoot, channelId: design }],
      }),
    );
    expect(account.refreshReadSidebars).toHaveBeenCalled();
    const target = neighbor();
    if (!target)
      throw Error("Missing neighboring sidebar row after signed read");
    expect(target.hasAttribute("data-unread")).toBe(expected);
    if (mentions) expect(target.textContent).toContain(String(mentions));
    expect(active.isConnected).toBe(true);
  },
);

test.each([0, 1])(
  "deleting a reply while another channel is open leaves %i unread threads",
  async (remaining) => {
    const account = mount(true, true, { accountEvents: true });
    const nav = await screen.findByRole("button", {
      name: /^Threads, unread discussions: 1/,
    });
    account.readFollowedThreadTotals.mockResolvedValue({
      total: 2,
      totalUnreadThreads: remaining,
      totalUnreadMentions: 0,
      totalUnreadUrgentMentions: 0,
    });

    await act(() =>
      account.deliverAccountNotice({
        kind: "posts",
        changes: [
          {
            kind: "deleted",
            channelId: design,
            postId: reply.id,
            rootId: root.id,
          },
        ],
      }),
    );
    expect(!!nav.querySelector(".workspace-unread")).toBe(Boolean(remaining));
    expect(account.readFollowedThreads).toHaveBeenCalledTimes(2);
  },
);

test("the neighboring channel shows its first unread count while newer post batches are still arriving", async () => {
  const account = mount(true, true, { accountEvents: true, second: true });
  await screen.findByText(root.message);
  const saved: TeamSidebar = await account.readTeamSidebar();
  const row = saved.data.channels.find((r) => r.id === design);
  if (!row) throw Error("Missing neighboring channel");
  const receipt = channelReadReceipt({
    channel: {
      ...row,
      totalMsgCount: 10,
      totalMsgCountRoot: 10,
      msgCount: 9,
      msgCountRoot: 9,
      lastViewedAt: 50,
    },
    memberOrder: "55",
    totalOrder: "55",
  });
  const first = deferred<void>(),
    trailing = deferred<void>();
  const signals: AbortSignal[] = [];
  account.refreshReadSidebars.mockImplementation(
    async (_team, _ids, delivery, publish, check) => {
      await check(
        `channel/${design}`,
        async (signal) => {
          signals.push(signal);
          await (signals.length === 1 ? first : trailing).promise;
          signal.throwIfAborted();
          publish([receipt]);
        },
        delivery,
      );
    },
  );
  const post = () =>
    act(() =>
      account.deliverAccountNotice({
        kind: "posts",
        changes: [{ ...liveRoot, channelId: design }],
      }),
    );
  try {
    await post();
    await waitFor(() => expect(signals).toHaveLength(1));
    for (let i = 0; i < 8; i++) await post();
    expect(signals[0].aborted).toBe(false);
    await act(async () => first.resolve());
    await waitFor(() =>
      expect(
        document
          .querySelector(".sidebar-conversation-row:not([aria-current])")
          ?.hasAttribute("data-unread"),
      ).toBe(true),
    );
    await waitFor(() => expect(signals).toHaveLength(2));
  } finally {
    await act(async () => {
      first.resolve();
      trailing.resolve();
    });
  }
});

test.runIf(isAndroid)(
  "a member count update preserves the transition into channel info",
  async () => {
    const motion = compactScreenMotion();
    const cancel = vi.fn();
    motion.mockImplementation(() => cancel);
    const account = mount(true);
    const count = deferred<number>();
    account.readChannelMemberCount.mockReturnValue(count.promise);
    const info = await screen.findByRole("button", { name: "Channel info" });
    fireEvent.click(info);
    const pane = await screen.findByRole("complementary", {
      name: "About this channel",
    });
    expect(motion).toHaveBeenLastCalledWith(pane, "forward");
    cancel.mockClear();
    await act(async () => count.resolve(23));
    expect(account.readChannelMemberCount).toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  },
);

test("a compact thread covers its channel timeline for live sidebar marks", async () => {
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("innerHeight", 844);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  compactScreenMotion();
  const account = mount(true, true, { accountEvents: true });
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  await screen.findByRole("complementary", { name: "Thread" });
  expect(
    document.querySelector(".channels-panes")?.getAttribute("data-page"),
  ).toBe("thread");
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  account.refreshReadSidebars.mockClear();
  await act(() =>
    account.deliverAccountNotice({
      kind: "posts",
      changes: [{ ...liveRoot, channelId: general }],
    }),
  );
  expect(account.refreshReadSidebars.mock.calls.map((args) => args[1])).toEqual(
    [[general]],
  );
});

test("marking a reply unread confirms the open bell before any follow echo", async () => {
  const { account, openThread, target } = liveWorkspace();
  account.readThreadPage.mockResolvedValue({
    ...page,
    root: { ...root, isFollowing: true },
  });
  const panel = await openThread();
  const pane = within(panel);
  const bell = await pane.findByRole("button", {
    name: "Follow thread",
    pressed: true,
  });
  const owner = target();
  await act(() =>
    owner.apply(
      {
        kind: "followedThreadsChanged",
        change: "following",
        threadId: root.id,
        following: false,
      },
      owner.signal,
    ),
  );
  expect(bell.getAttribute("aria-pressed")).toBe("false");
  account.markThreadUnreadFromPost.mockResolvedValue({
    id: root.id,
    lastViewedAt: reply.createAt - 1,
    unreadReplies: 1,
    unreadMentions: 0,
  });
  fireEvent.click(await rowActions(reply.message, panel));
  fireEvent.click(
    (await savingMenu()).getByRole("button", { name: "Mark as unread" }),
  );
  await pane.findByRole("separator", { name: "Unread replies" });
  expect(bell.getAttribute("aria-pressed")).toBe("true");
  expect(account.setThreadFollowing).not.toHaveBeenCalled();
});

test("a remote unfollow during a delayed manual unread receipt keeps the server's subscription", async () => {
  const { account, openThread, target } = liveWorkspace();
  account.readThreadPage.mockResolvedValue({
    ...page,
    root: { ...root, isFollowing: true },
  });
  const held =
    deferred<Awaited<ReturnType<Connection["markThreadUnreadFromPost"]>>>();
  account.markThreadUnreadFromPost.mockReturnValueOnce(held.promise);
  const panel = await openThread();
  const pane = within(panel);
  const bell = await pane.findByRole("button", {
    name: "Follow thread",
    pressed: true,
  });
  fireEvent.click(await rowActions(reply.message, panel));
  fireEvent.click(
    (await savingMenu()).getByRole("button", { name: "Mark as unread" }),
  );
  await waitFor(() =>
    expect(account.markThreadUnreadFromPost).toHaveBeenCalledOnce(),
  );
  const owner = target();
  await act(() =>
    owner.apply(
      {
        kind: "followedThreadsChanged",
        change: "following",
        threadId: root.id,
        following: false,
      },
      owner.signal,
    ),
  );
  expect(bell.getAttribute("aria-pressed")).toBe("false");
  account.readThreadPage
    .mockClear()
    .mockResolvedValue({ ...page, root: { ...root, isFollowing: false } });
  await act(async () =>
    held.resolve({
      id: root.id,
      lastViewedAt: reply.createAt - 1,
      unreadReplies: 1,
      unreadMentions: 0,
    }),
  );
  await pane.findByRole("separator", { name: "Unread replies" });
  expect(bell.getAttribute("aria-pressed")).toBe("false");
  expect(
    account.readThreadPage.mock.calls.filter(([scope]) => scope.perPage === 1),
  ).toHaveLength(1);
  expect(account.setThreadFollowing).not.toHaveBeenCalled();
});

test("the sidebar receives root posts in the channel of an open Global Threads discussion", async () => {
  const account = mount(true, true, { accountEvents: true });
  const source = inboxRow(account);
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Review this build/ }),
  );
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  await waitFor(() => expect(account.readThreadPage).toHaveBeenCalled());
  account.refreshReadSidebars.mockClear();
  const [, , , , , historyChannel] = account.observeChannelEvents.mock.calls[0];
  expect(historyChannel?.()).toBe(source.channelId);
  await act(() =>
    account.deliverAccountNotice({
      kind: "posts",
      changes: [{ ...liveRoot, channelId: source.channelId }],
    }),
  );
  expect(account.refreshReadSidebars.mock.calls.map((args) => args[1])).toEqual(
    [[source.channelId]],
  );
  expect(pane.isConnected).toBe(true);
});

test.each(["channel", "Threads"])(
  "remote subscription changes update only the matching open bell from %s",
  async (entry) => {
    const { account, openThread, target } = liveWorkspace();
    const source = entry === "Threads" ? inboxRow(account) : root;
    account.readFollowedThreadState.mockResolvedValue({
      id: source.id,
      following: true,
      lastViewedAt: 200,
      unreadReplies: 0,
      unreadMentions: 0,
    });
    account.readThreadPage.mockResolvedValue({
      ...page,
      root: {
        ...source,
        rootId: "",
        messageSource: undefined,
        isFollowing: true,
      },
      replies: [{ ...reply, rootId: source.id, channelId: source.channelId }],
    });
    if (entry === "Threads") {
      fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
      fireEvent.click(
        await screen.findByRole("button", { name: /Review this build/ }),
      );
    }
    const pane = within(
      entry === "channel"
        ? await openThread()
        : await screen.findByRole("complementary", { name: "Thread" }),
    );
    const bell = await pane.findByRole("button", {
      name: "Follow thread",
      pressed: true,
    });
    async function remote(threadId: string, following: boolean) {
      const owner = target();
      await act(() =>
        owner.apply(
          {
            kind: "followedThreadsChanged",
            change: "following",
            threadId,
            following,
          },
          owner.signal,
        ),
      );
    }
    await remote(reply.id, false);
    expect(bell.getAttribute("aria-pressed")).toBe("true");
    account.readFollowedThreads.mockResolvedValue({
      items: [],
      nextBefore: null,
    });
    await remote(source.id, false);
    expect(bell.getAttribute("aria-pressed")).toBe("false");
    await remote(source.id, true);
    expect(bell.getAttribute("aria-pressed")).toBe("true");
    expect(account.setThreadFollowing).not.toHaveBeenCalled();
  },
);

test("a direct conversation stays open while a followed reply updates the Threads navigation", async () => {
  const eventSlot: { current: OpenEventTarget | null } = { current: null };
  const account = mount(true, true, { direct: "D", eventSlot });
  const counts = {
    total: 2,
    totalUnreadThreads: 0,
    totalUnreadMentions: 0,
    totalUnreadUrgentMentions: 0,
  };
  account.readFollowedThreadTotals.mockResolvedValue(counts);
  const channel = await screen.findByText(root.message);
  const nav = await screen.findByRole("button", { name: "Threads" });
  expect(nav.querySelector(".workspace-unread")).toBeNull();
  account.readFollowedThreadTotals.mockResolvedValue({
    ...counts,
    totalUnreadThreads: 1,
  });
  async function updated() {
    const owner = eventSlot.current;
    if (!owner) throw Error("Missing mounted conversation");
    await act(async () =>
      owner.apply(
        { kind: "followedThreadsChanged", change: "updated" },
        owner.signal,
      ),
    );
  }
  await updated();
  expect(nav.querySelector(".workspace-unread")).toBeTruthy();
  await updated();
  expect(nav.getAttribute("aria-label")).toMatch(/: 1$/);
  account.readFollowedThreadTotals.mockResolvedValue({
    ...counts,
    totalUnreadThreads: 1,
    totalUnreadMentions: 2,
  });
  await updated();
  expect(nav.querySelector(".workspace-count")?.textContent).toBe("2");
  account.readFollowedThreadTotals.mockResolvedValue(counts);
  await updated();
  expect(nav.getAttribute("aria-label")).toBe("Threads");
  expect(channel.isConnected).toBe(true);
  expect(account.readFollowedThreads).toHaveBeenCalledTimes(5);
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
});
