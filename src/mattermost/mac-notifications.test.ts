// @vitest-environment jsdom
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { afterEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { AccountEventSource } from "./account-event-connections.ts";
import { desktopNotifications } from "./desktop-notifications.ts";
import { macNotificationCenter } from "./mac-notifications.ts";

// This suite exercises the HTML Audio backend. Web Audio has its own Linux tests.
vi.mock("../build-platform.ts", () => ({ targetPlatform: "darwin" }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: vi.fn() }));
afterEach(() => vi.resetAllMocks());

test("a background server updates the Dock, clicks carry its account, and a retired login contributes nothing", async () => {
  const badge = vi.fn().mockResolvedValue(undefined);
  vi.mocked(getCurrentWindow).mockReturnValue({
    setBadgeLabel: badge,
  } as unknown as ReturnType<typeof getCurrentWindow>);
  const show = vi.fn();
  const lookup = vi.fn<(rid: number) => Promise<boolean>>();
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "desktop_has_other_login")
      return (await lookup((args as { rid: number }).rid)) as never;
    if (name === "delivered_mac_posts") return [] as never;
    if (name === "post_mac_notification") await show(args);
    return true as never;
  });
  const a = desktopNotifications("ru", macNotificationCenter);
  const snapshot = vi.fn();
  const unsubscribe = a.observeUnread(snapshot);
  function account(server: string, rid: number, siteName: string) {
    const state = { collapsed: true, mentions: 0, unread: false };
    const owner = new AbortController();
    const connection = {
      rid,
      subscribeDesktopReads: () => () => {},
      lifetime: owner.signal,
      readDesktopUnread: vi.fn(async () => ({ ...state })),
      prepareDesktopPost: vi.fn(async ({ postId }: { postId: string }) => ({
        team: "garden",
        teamId: "t",
        channelId: "c",
        postId,
        rootId: null,
        title: "дежурство",
        siteName,
        body: "упомянули вас",
        force: false,
      })),
    };
    const login = {
      serverUrl: server,
      userId: "u",
      connection,
    } as unknown as AccountEventSource;
    return { login, state, owner, connection };
  }
  const network = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const north = account("https://north.test", 1, "Север"),
    south = account("https://south.test/chat", 2, "Mattermost");
  a.listener.opened(north.login);
  expect(north.connection.readDesktopUnread).not.toHaveBeenCalled();
  expect(south.connection.readDesktopUnread).not.toHaveBeenCalled();
  network.mockRestore();
  window.dispatchEvent(new Event("online"));
  const post = {
    kind: "created",
    channelId: "c",
    postId: "p",
    rootId: null,
    audience: { mentioned: true, following: false },
    notification: {},
  } as const;
  // South’s saved identity matters before its observer opens.
  let failLookup!: (error: string) => void;
  lookup
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          failLookup = reject;
        }),
    )
    .mockResolvedValue(true);
  a.listener.notice(
    north.login,
    { kind: "posts", changes: [{ ...post, postId: "startup" }] },
    north.owner.signal,
  );
  await vi.waitFor(() =>
    expect(lookup).toHaveBeenCalledWith(north.connection.rid),
  );
  expect(show).not.toHaveBeenCalled();
  failLookup("credential_storage_unavailable");
  await vi.waitFor(() =>
    expect(show).toHaveBeenCalledWith(
      expect.objectContaining({
        notice: expect.objectContaining({ title: "Север · дежурство" }),
      }),
    ),
  );
  show.mockClear();
  a.listener.opened(south.login);
  const reading = vi.fn(() => true);
  a.registerReading(north.login.serverUrl, "u", reading);
  await vi.waitFor(() =>
    expect(south.connection.readDesktopUnread).toHaveBeenCalledOnce(),
  );
  south.state.unread = true;
  a.listener.notice(
    south.login,
    { kind: "ownReadChange", scope: "channelViews", channelTimes: {} },
    south.owner.signal,
  );
  a.listener.notice(south.login, { kind: "reconcile" }, south.owner.signal);
  await vi.waitFor(() => expect(badge).toHaveBeenLastCalledWith("•"));
  south.state.mentions = 1;
  a.listener.notice(
    south.login,
    { kind: "posts", changes: [post] },
    south.owner.signal,
  );
  await vi.waitFor(() => expect(show).toHaveBeenCalledOnce());
  expect(badge).toHaveBeenLastCalledWith("1");
  expect(snapshot.mock.lastCall?.[0].get(south.login.serverUrl).mentions).toBe(
    1,
  );
  expect(show.mock.calls[0][0]).toMatchObject({
    rid: 2,
    notice: { postId: "p", title: "south.test/chat · дежурство" },
  });
  expect(reading).not.toHaveBeenCalled();
  a.listener.notice(
    south.login,
    { kind: "posts", changes: [post] },
    south.owner.signal,
  );
  a.listener.notice(
    north.login,
    { kind: "posts", changes: [post] },
    north.owner.signal,
  );
  await vi.waitFor(() => expect(reading).toHaveBeenCalledOnce());
  expect(show).toHaveBeenCalledOnce();
  reading.mockReturnValue(false);
  let finishWrite!: () => void;
  show.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishWrite = resolve;
      }),
  );
  a.listener.notice(
    north.login,
    { kind: "posts", changes: [{ ...post, postId: "named" }] },
    north.owner.signal,
  );
  await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(2));
  expect(show).toHaveBeenLastCalledWith(
    expect.objectContaining({
      rid: 1,
      notice: expect.objectContaining({ title: "Север · дежурство" }),
    }),
  );
  // Logout has removed the saved identity while the second observer still exists.
  let confirmSignOut!: (multiple: boolean) => void;
  lookup.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        confirmSignOut = resolve;
      }),
  );
  a.listener.notice(
    north.login,
    { kind: "posts", changes: [{ ...post, postId: "next" }] },
    north.owner.signal,
  );
  await vi.waitFor(() =>
    expect(north.connection.prepareDesktopPost).toHaveBeenCalledWith(
      expect.objectContaining({ postId: "next" }),
      "ru",
      "post",
      expect.anything(),
    ),
  );
  expect(confirmSignOut).toBeUndefined();
  finishWrite();
  await vi.waitFor(() => expect(confirmSignOut).toBeTypeOf("function"));
  expect(show).toHaveBeenCalledTimes(2);
  confirmSignOut(false);
  await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(3));
  expect(show).toHaveBeenLastCalledWith(
    expect.objectContaining({
      rid: 1,
      notice: expect.objectContaining({ title: "дежурство" }),
    }),
  );
  a.listener.closed(south.login.serverUrl, "u", true);
  expect(snapshot.mock.lastCall?.[0].has(south.login.serverUrl)).toBe(false);

  await vi.waitFor(() => expect(badge).toHaveBeenLastCalledWith(undefined));
  expect(invoke).toHaveBeenCalledWith("clear_mac_notifications", {
    filter: { server: south.login.serverUrl, user: "u" },
  });
  // A silent server-side view becomes visible at the next window activation.
  for (const next of ["1", undefined]) {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    badge.mockClear().mockRejectedValueOnce(new Error("Dock busy"));
    north.state.unread = !!next;
    north.state.mentions = next ? 1 : 0;
    a.windowFocused();
    await vi.waitFor(() =>
      expect(warning).toHaveBeenCalledWith(
        "Could not update the desktop badge",
      ),
    );
    warning.mockRestore();
    const snapshots = snapshot.mock.calls.length;
    a.listener.notice(north.login, { kind: "reconcile" }, north.owner.signal);
    await vi.waitFor(() => expect(badge.mock.calls).toEqual([[next], [next]]));
    expect(snapshot).toHaveBeenCalledTimes(snapshots);
  }
  // A rejected clear must not cancel a newer clear queued after a new mention.
  async function reconcile(mentions: number) {
    north.state.mentions = mentions;
    north.state.unread = mentions > 0;
    a.windowFocused();
    await vi.waitFor(() =>
      expect(
        snapshot.mock.lastCall?.[0].get(north.login.serverUrl).mentions,
      ).toBe(mentions),
    );
  }
  await reconcile(1);
  let rejectClear!: () => void;
  badge.mockClear().mockImplementationOnce(
    () =>
      new Promise<void>((_, reject) => {
        rejectClear = () => reject(new Error("Dock busy"));
      }),
  );
  await reconcile(0);
  await reconcile(1);
  await reconcile(0);
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  rejectClear();
  await vi.waitFor(() => expect(warning).toHaveBeenCalled());
  warning.mockRestore();
  await vi.waitFor(() =>
    expect(badge.mock.calls).toEqual([[undefined], [undefined]]),
  );
  unsubscribe();
  // A slow identity read for the next banner must leave existing North cards removable.
  let finishLookup!: (multiple: boolean) => void;
  lookup.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishLookup = resolve;
      }),
  );
  a.listener.notice(
    north.login,
    { kind: "posts", changes: [{ ...post, postId: "pending" }] },
    north.owner.signal,
  );
  await vi.waitFor(() => expect(finishLookup).toBeTypeOf("function"));
  a.listener.notice(
    north.login,
    { kind: "ownReadChange", scope: "channelViews", channelTimes: { c: 200 } },
    north.owner.signal,
  );
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("clear_mac_notifications", {
      filter: {
        server: north.login.serverUrl,
        user: "u",
        channel: "c",
        through: 200,
        thread: "",
      },
    }),
  );
  a.listener.closed(north.login.serverUrl, "u", true);
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("clear_mac_notifications", {
      filter: { server: north.login.serverUrl, user: "u" },
    }),
  );
  finishLookup(false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(show).toHaveBeenCalledTimes(3);
});

test.each(["thread", "team", "root deletion", "archive"] as const)(
  "startup clears delivered replies only through the thread read time, and an in-flight reply obeys a remote %s event",
  async (scope) => {
    const thread = {
      postId: "reply",
      teamId: "t",
      channelId: "c",
      rootId: "r",
    };
    const clear = vi.fn(),
      post = vi.fn();
    vi.mocked(getCurrentWindow).mockReturnValue({
      setBadgeLabel: vi.fn(),
    } as unknown as ReturnType<typeof getCurrentWindow>);
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      if (name === "delivered_mac_posts") return [thread] as never;
      if (name === "clear_mac_notifications") clear(args);
      if (name === "post_mac_notification") post(args);
      return true as never;
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const card = {
      ...thread,
      thread: scope === "root deletion" ? "" : "r",
      postId: "p",
      clearOnReadAt: 190,
      deliveryTeamId: "t",
      force: false,
      title: "reply",
    };
    const connection = {
      rid: 1,
      lifetime: new AbortController().signal,
      subscribeDesktopReads: () => () => {},
      readDesktopUnread: vi.fn(async () => ({
        collapsed: true,
        mentions: 0,
        unread: false,
      })),
      readPostAnchor: vi.fn(async () => ({
        post: {},
        channelId: thread.channelId,
      })),
      readFollowedThreadState: vi.fn(async () => ({ lastViewedAt: 100 })),
      prepareDesktopPost: vi.fn(async () => {
        await held;
        return card;
      }),
    };
    const login = {
      serverUrl: "https://south.test",
      userId: "u",
      connection,
    } as unknown as AccountEventSource;
    const notifications = desktopNotifications("en", macNotificationCenter);
    notifications.listener.opened(login);
    await vi.waitFor(() =>
      expect(clear).toHaveBeenCalledWith({
        filter: {
          server: login.serverUrl,
          user: "u",
          channel: "c",
          thread: "r",
          through: 100,
        },
      }),
    );
    const emit = (event: Parameters<typeof notifications.listener.notice>[1]) =>
      notifications.listener.notice(login, event, connection.lifetime);
    emit({
      kind: "posts",
      changes: [
        {
          kind: "created",
          channelId: "c",
          rootId: "r",
          postId: "p",
          audience: { mentioned: true, following: true },
          notification: {},
        },
      ],
    });
    await vi.waitFor(() =>
      expect(connection.prepareDesktopPost).toHaveBeenCalledOnce(),
    );
    if (scope === "team") {
      connection.readFollowedThreadState.mockResolvedValue({
        lastViewedAt: 200,
      });
      emit({
        kind: "ownReadChange",
        scope: "teamThreads",
        teamId: "another",
        timestamp: null,
      });
    } else if (scope === "archive")
      emit({ kind: "channelStateChanged", channelId: "c", archived: true });
    else if (scope === "root deletion")
      emit({
        kind: "posts",
        changes: [
          { kind: "deleted", channelId: "c", postId: "r", rootId: null },
        ],
      });
    else
      emit({
        kind: "ownReadChange",
        scope: "thread",
        channelId: "c",
        teamId: "t",
        threadId: "r",
        timestamp: 200,
        unreadReplies: 0,
        unreadMentions: 0,
        previousUnreadMentions: 1,
        previousUnreadReplies: 1,
      });
    release();
    await vi.waitFor(() =>
      expect(connection.readDesktopUnread).toHaveBeenCalledTimes(3),
    );
    expect(post).not.toHaveBeenCalled();
    if (scope === "archive")
      expect(clear).toHaveBeenCalledWith({
        filter: { server: login.serverUrl, user: "u", channel: "c" },
      });
    emit({ kind: "channelStateChanged", channelId: "m", archived: false });
    await vi.waitFor(() =>
      expect(connection.readDesktopUnread).toHaveBeenLastCalledWith(
        { channels: ["m"], threads: false },
        expect.any(AbortSignal),
      ),
    );
    expect(clear).not.toHaveBeenCalledWith({
      filter: { server: login.serverUrl, user: "u", channel: "m" },
    });
    notifications.listener.closed(login.serverUrl, login.userId, false);
  },
);

test("a failed startup snapshot retries without another post and remote bulk reads reconcile delivered personal threads", async () => {
  vi.useFakeTimers();
  try {
    const thread = {
      postId: "reply",
      teamId: "first",
      channelId: "dm",
      rootId: "root",
    };
    const clear = vi.fn(),
      show = vi.fn(),
      badge = vi.fn();
    vi.mocked(getCurrentWindow).mockReturnValue({
      setBadgeLabel: badge,
    } as unknown as ReturnType<typeof getCurrentWindow>);
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      if (name === "delivered_mac_posts") return [thread] as never;
      if (name === "clear_mac_notifications") clear(args);
      if (name === "post_mac_notification") show(args);
      return true as never;
    });
    let count = 1;
    let cached = 0;
    const connection = {
      rid: 4,
      lifetime: new AbortController().signal,
      subscribeDesktopReads: () => () => {},
      readDesktopUnread: vi
        .fn(async (changes: { threads: boolean } | null) => {
          if (!changes || changes.threads) cached = count;
          return { collapsed: true, mentions: cached, unread: cached > 0 };
        })
        .mockRejectedValueOnce("network"),
      readPostAnchor: vi.fn(async () => ({
        post: {},
        channelId: thread.channelId,
      })),
      readFollowedThreadState: vi.fn(async () => ({ lastViewedAt: 50 })),
    };
    const login = {
      serverUrl: "https://read.test",
      userId: "u",
      connection,
    } as unknown as AccountEventSource;
    const a = desktopNotifications("en", macNotificationCenter);
    a.listener.opened(login);
    await vi.advanceTimersByTimeAsync(1000);
    expect(badge).toHaveBeenLastCalledWith("1");
    clear.mockClear();
    count = 0;
    for (const timestamp of [null, 200]) {
      a.listener.notice(
        login,
        {
          kind: "ownReadChange",
          scope: "teamThreads",
          teamId: "another",
          timestamp,
        },
        connection.lifetime,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(clear).toHaveBeenCalledWith({
        filter: {
          server: login.serverUrl,
          user: "u",
          channel: "dm",
          thread: "root",
          through: 50,
        },
      });
      clear.mockClear();
    }
    expect(badge).toHaveBeenLastCalledWith(undefined);
    count = 1;
    a.listener.notice(
      login,
      {
        kind: "ownReadChange",
        scope: "channelUnread",
        channelId: "dm",
        postId: "reply",
        lastViewedAt: 49,
        msgCount: 0,
        msgCountRoot: 0,
        mentionCount: 1,
        mentionCountRoot: 0,
        urgentMentionCount: 0,
      },
      connection.lifetime,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(badge).toHaveBeenLastCalledWith("1");
    count = 0;
    a.listener.notice(
      login,
      {
        kind: "followedThreadsChanged",
        change: "following",
        threadId: "root",
        following: false,
      },
      connection.lifetime,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(badge).toHaveBeenLastCalledWith(undefined);
    count = 1;
    a.listener.notice(
      login,
      { kind: "followedThreadsChanged", change: "updated" },
      connection.lifetime,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(badge).toHaveBeenLastCalledWith("1");
    count = 0;
    a.listener.notice(
      login,
      {
        kind: "posts",
        changes: [
          { kind: "deleted", channelId: "dm", postId: "root", rootId: null },
        ],
      },
      connection.lifetime,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(badge).toHaveBeenLastCalledWith(undefined);
    expect(clear).toHaveBeenCalledWith({
      filter: {
        server: login.serverUrl,
        user: "u",
        channel: "dm",
        root: "root",
      },
    });
    a.listener.audience?.(login, { kind: "activeMembersChanged" });
    await vi.advanceTimersByTimeAsync(0);
    expect(connection.readDesktopUnread).toHaveBeenLastCalledWith(
      { channels: [], threads: false, peers: true },
      expect.any(AbortSignal),
    );
    expect(show).not.toHaveBeenCalled();
    a.listener.closed(login.serverUrl, login.userId, false);
  } finally {
    vi.useRealTimers();
  }
});

test("a server policy change refreshes the Dock and the delivery context before an unfollowed reply", async () => {
  const post = vi.fn(),
    badge = vi.fn();
  vi.mocked(getCurrentWindow).mockReturnValue({
    setBadgeLabel: badge,
  } as unknown as ReturnType<typeof getCurrentWindow>);
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "delivered_mac_posts") return [] as never;
    if (name === "post_mac_notification") post(args);
    return true as never;
  });
  let serverCollapsed = true;
  let snapshotCollapsed = true;
  const connection = {
    rid: 7,
    lifetime: new AbortController().signal,
    subscribeDesktopReads: () => () => {},
    readDesktopUnread: vi.fn(async (changes: unknown) => {
      if (changes === null) snapshotCollapsed = serverCollapsed;
      return { mentions: snapshotCollapsed ? 1 : 2, unread: true };
    }),
    prepareDesktopPost: vi.fn(async () =>
      snapshotCollapsed
        ? "not_following_thread"
        : {
            postId: "p",
            channelId: "c",
            thread: "",
            deliveryTeamId: "t",
            clearOnReadAt: 20,
            title: "Winter",
            force: false,
          },
    ),
  };
  const login = {
    serverUrl: "https://winter.test",
    userId: "u",
    connection,
  } as unknown as AccountEventSource;
  const a = desktopNotifications("en", macNotificationCenter);
  a.listener.opened(login);
  await vi.waitFor(() => expect(badge).toHaveBeenLastCalledWith("1"));
  serverCollapsed = false;
  a.listener.audience?.(login, { kind: "policyChanged", policyGeneration: 2 });
  await vi.waitFor(() => expect(badge).toHaveBeenLastCalledWith("2"));
  a.listener.notice(
    login,
    {
      kind: "posts",
      changes: [
        {
          kind: "created",
          postId: "p",
          channelId: "c",
          rootId: "r",
          audience: { mentioned: false, following: false },
          notification: {},
        },
      ],
    },
    connection.lifetime,
  );
  await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
  a.listener.closed(login.serverUrl, login.userId, false);
});

test.each([true, false])(
  "test messages and reminders use the selected sound with app playback permission %s",
  async (appPlayback) => {
    const play = vi.fn(async () => {});
    const urls: string[] = [];
    vi.stubGlobal(
      "Audio",
      class {
        play = play;
        pause() {}
        removeAttribute() {}
        load() {}
        constructor(src: string) {
          urls.push(src);
        }
      },
    );
    const show = vi.fn();
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      if (name === "delivered_mac_posts") return [] as never;
      if (name === "mac_can_play_notification_audio")
        return appPlayback as never;
      if (name === "desktop_has_other_login") return false as never;
      if (name === "post_mac_notification") show(args);
      return true as never;
    });
    const lifetime = new AbortController().signal;
    let sound: string | undefined = "crackle";
    const prepareDesktopPost = vi.fn(
      async ({ postId }: { postId: string }) => ({
        postId,
        channelId: "c",
        rootId: null,
        clearOnReadAt: 100,
        force: postId === "system-test",
        title: "DM",
        sound,
      }),
    );
    const login = {
      serverUrl: "https://north.test",
      userId: "u",
      connection: {
        rid: 1,
        lifetime,
        subscribeDesktopReads: () => () => {},
        prepareDesktopPost,
        readDesktopUnread: async () => ({
          mentions: 0,
          unread: false,
          collapsed: true,
        }),
      },
    } as unknown as AccountEventSource;
    const app = desktopNotifications("en", macNotificationCenter);
    app.listener.opened(login);
    const reading = vi.fn(() => true);
    app.registerReading(login.serverUrl, login.userId, reading);
    const change = (postId: string) =>
      ({
        kind: "created",
        postId,
        channelId: "c",
        rootId: null,
        audience: { mentioned: true, following: false },
        notification: {},
      }) as const;
    const notify = (event: Parameters<typeof app.listener.notice>[1]) =>
      app.listener.notice(login, event, lifetime);
    notify({
      kind: "posts",
      changes: [change("ordinary"), change("system-test")],
    });
    await vi.waitFor(() => expect(show).toHaveBeenCalledOnce());
    expect(show.mock.calls[0][0].notice).toMatchObject({
      postId: "system-test",
      sound: appPlayback ? undefined : "crackle",
    });
    expect(reading).toHaveBeenCalledOnce();
    reading.mockReturnValue(false);
    const repeat = (eventId: string) =>
      notify({
        kind: "persistentNotification",
        eventId,
        change: change("ordinary"),
      });
    const clock = vi
      .spyOn(performance, "now")
      .mockReturnValue(performance.now() + 3100);
    repeat("socket:4");
    repeat("socket:4");
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(2));
    sound = undefined;
    repeat("socket:8");
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(3));
    expect(
      show.mock.calls.slice(1).map(([packet]) => packet.notice.sound),
    ).toEqual([appPlayback ? undefined : "crackle", undefined]);
    expect(urls).toEqual(
      appPlayback ? Array(2).fill("/sounds/notifications/crackle.mp3") : [],
    );
    expect(play).toHaveBeenCalledTimes(appPlayback ? 2 : 0);
    expect(prepareDesktopPost).toHaveBeenLastCalledWith(
      change("ordinary"),
      "en",
      "reminder",
      expect.anything(),
    );
    expect(prepareDesktopPost).toHaveBeenCalledTimes(4);
    clock.mockRestore();
    vi.unstubAllGlobals();
    app.listener.closed(login.serverUrl, login.userId, false);
  },
);

test("a read during native submission clears the old card, then a confirmed visit clears the later reminder", async () => {
  const submitted = vi.fn();
  const cleared = vi.fn();
  let release!: () => void;
  const holding = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "delivered_mac_posts") return [] as never;
    if (name === "desktop_has_other_login") return false as never;
    if (name === "clear_mac_notifications") cleared(args);
    if (name === "post_mac_notification") {
      submitted(args);
      if (submitted.mock.calls.length === 1) await holding;
    }
    return true as never;
  });
  const lifetime = new AbortController().signal;
  type Reads = Parameters<
    AccountEventSource["connection"]["subscribeDesktopReads"]
  >[0];
  let notifyRead!: Reads;
  const post = {
    kind: "created",
    channelId: "c",
    postId: "p",
    rootId: null,
    audience: { mentioned: true, following: false },
    notification: {},
  } as const;
  const prepareDesktopPost = vi.fn(async (_post, _locale, reason) => ({
    ...post,
    title: "Urgent",
    force: false,
    createAt: 100,
    clearOnReadAt: reason === "reminder" ? 201 : 100,
  }));
  const login = {
    serverUrl: "https://north.test",
    userId: "u",
    connection: {
      lifetime,
      rid: 1,
      subscribeDesktopReads: (listener: Reads) => {
        notifyRead = listener;
        return () => {};
      },
      prepareDesktopPost,
      readDesktopUnread: async () => ({
        collapsed: true,
        mentions: 0,
        unread: false,
      }),
    },
  } as unknown as AccountEventSource;
  const { listener } = desktopNotifications("en", macNotificationCenter);
  listener.opened(login);
  listener.notice(login, { kind: "posts", changes: [post] }, lifetime);
  await vi.waitFor(() => expect(submitted).toHaveBeenCalledOnce());
  listener.notice(
    login,
    { kind: "ownReadChange", scope: "channelViews", channelTimes: { c: 200 } },
    lifetime,
  );
  listener.notice(
    login,
    { kind: "persistentNotification", eventId: "socket:4", change: post },
    lifetime,
  );
  await vi.waitFor(() => expect(prepareDesktopPost).toHaveBeenCalledTimes(2));
  release();
  await vi.waitFor(() => expect(submitted).toHaveBeenCalledTimes(2));
  expect(submitted.mock.calls[1][0].notice).toMatchObject({
    postId: "p",
    createAt: 100,
    clearOnReadAt: 201,
  });
  expect(cleared).toHaveBeenCalledWith({
    filter: {
      server: login.serverUrl,
      user: "u",
      channel: "c",
      thread: "",
      through: 200,
    },
  });
  notifyRead(["c"], false, { c: 200 });
  await vi.waitFor(() =>
    expect(cleared).toHaveBeenCalledWith({
      filter: {
        server: login.serverUrl,
        user: "u",
        channel: "c",
        thread: "",
        visitedThrough: 200,
      },
    }),
  );
  listener.closed(login.serverUrl, login.userId, false);
});

test.each(["submission", "second Focus check"])(
  "a bulk read during %s withdraws the accepted reply before its sound",
  async (pauseAt) => {
    let release!: () => void;
    const holding = new Promise<void>((resolve) => {
      release = resolve;
    });
    const blocked = vi.fn();
    const clear = vi.fn();
    const play = vi.fn();
    vi.stubGlobal(
      "Audio",
      class {
        play = play;
      },
    );
    let focusChecks = 0;
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      if (name === "delivered_mac_posts") return [] as never;
      if (name === "desktop_has_other_login") return false as never;
      if (name === "clear_mac_notifications") clear(args);
      if (
        (name === "mac_can_play_notification_audio" &&
          ++focusChecks === 2 &&
          pauseAt === "second Focus check") ||
        (name === "post_mac_notification" && pauseAt === "submission")
      ) {
        blocked();
        await holding;
      }
      return true as never;
    });
    const post = {
      kind: "created",
      channelId: "c",
      rootId: "root",
      postId: "reply",
      audience: { mentioned: true, following: false },
      notification: {},
    } as const;
    const lifetime = new AbortController().signal;
    let lastViewedAt = 0;
    const connection = {
      rid: 1,
      lifetime,
      subscribeDesktopReads: () => () => {},
      prepareDesktopPost: async () => ({
        ...post,
        deliveryTeamId: "t",
        title: "Reply",
        clearOnReadAt: 100,
        sound: "bing",
      }),
      readDesktopThreadMode: async () => true,
      readDesktopUnread: async () => ({
        collapsed: true,
        mentions: 0,
        unread: false,
      }),
      readFollowedThreadState: async () => ({ lastViewedAt }),
    };
    const login = {
      serverUrl: "https://read.test",
      userId: "u",
      connection,
    } as unknown as AccountEventSource;
    const { listener } = desktopNotifications("en", macNotificationCenter);
    listener.opened(login);
    try {
      listener.notice(login, { kind: "posts", changes: [post] }, lifetime);
      await vi.waitFor(() => expect(blocked).toHaveBeenCalledOnce());
      lastViewedAt = 200;
      listener.notice(
        login,
        {
          kind: "ownReadChange",
          scope: "teamThreads",
          teamId: "t",
          timestamp: 200,
        },
        lifetime,
      );
      release();
      await vi.waitFor(() =>
        expect(clear).toHaveBeenCalledWith({
          filter: {
            server: login.serverUrl,
            user: "u",
            post: "reply",
            through: 100,
          },
        }),
      );
      expect(play).not.toHaveBeenCalled();
    } finally {
      release();
      listener.closed(login.serverUrl, login.userId, false);
      vi.unstubAllGlobals();
    }
  },
);

test.each(["rejected", "accepted", "second channel opened"])(
  "two accounts submitting system sounds when the first is %s",
  async (outcome) => {
    let finish!: (accepted: boolean) => void;
    const holding = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    const presented = vi.fn();
    const soundPermission = vi.fn();
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      if (name === "delivered_mac_posts") return [] as never;
      if (name === "desktop_has_other_login") return false as never;
      if (name === "mac_can_play_notification_audio") {
        soundPermission();
        return false as never;
      }
      if (name === "post_mac_notification") {
        const { rid, notice } = args as {
          rid: number;
          notice: { sound?: string };
        };
        presented(rid, notice.sound);
        if (rid === 1) return (await holding) as never;
      }
      return true as never;
    });
    const post = {
      kind: "created",
      channelId: "c",
      rootId: null,
      postId: "p",
      audience: { mentioned: true, following: false },
      notification: {},
    } as const;
    const app = desktopNotifications("en", macNotificationCenter);
    function account(rid: number, sound: string) {
      const connection = {
        rid,
        lifetime: new AbortController().signal,
        subscribeDesktopReads: () => () => {},
        prepareDesktopPost: async () => ({
          ...post,
          title: "Message",
          clearOnReadAt: 100,
          sound,
        }),
        readDesktopUnread: async () => ({
          collapsed: true,
          mentions: 0,
          unread: false,
        }),
      };
      const login = {
        serverUrl: `https://server-${rid}.test`,
        userId: "u",
        connection,
      } as unknown as AccountEventSource;
      app.listener.opened(login);
      return login;
    }
    const first = account(1, "bing"),
      second = account(2, "crackle");
    const notify = (login: AccountEventSource) =>
      app.listener.notice(
        login,
        { kind: "posts", changes: [post] },
        login.connection.lifetime,
      );
    try {
      notify(first);
      await vi.waitFor(() => expect(presented).toHaveBeenCalledWith(1, "bing"));
      notify(second);
      await vi.waitFor(() => expect(soundPermission).toHaveBeenCalledTimes(2));
      expect(presented).toHaveBeenCalledTimes(1);
      const reading = vi.fn(() => outcome === "second channel opened");
      app.registerReading(second.serverUrl, second.userId, reading);
      finish(outcome === "accepted");
      await vi.waitFor(() => expect(reading).toHaveBeenCalled());
      const secondSound = outcome === "accepted" ? undefined : "crackle";
      expect(presented.mock.calls).toEqual(
        outcome === "second channel opened"
          ? [[1, "bing"]]
          : [
              [1, "bing"],
              [2, secondSound],
            ],
      );
    } finally {
      finish(false);
      for (const login of [first, second])
        app.listener.closed(login.serverUrl, login.userId, false);
    }
  },
);

test("live posts are checked once even while the Dock snapshot is unavailable", async () => {
  vi.useFakeTimers();
  try {
    let rejectSnapshot!: (reason: Error) => void;
    const pending = new Promise<never>((_, reject) => {
      rejectSnapshot = reject;
    });
    const badge = vi.fn(),
      show = vi.fn();
    vi.mocked(getCurrentWindow).mockReturnValue({
      setBadgeLabel: badge,
    } as unknown as ReturnType<typeof getCurrentWindow>);
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      if (name === "delivered_mac_posts") return [] as never;
      if (name === "post_mac_notification") show(args);
      return true as never;
    });
    let missing = true;
    const connection = {
      rid: 8,
      lifetime: new AbortController().signal,
      subscribeDesktopReads: () => () => {},
      readDesktopUnread: vi
        .fn(async () => ({ mentions: 3, unread: true }))
        .mockReturnValueOnce(pending),
      prepareDesktopPost: vi.fn(async ({ postId }: { postId: string }) => {
        if (postId === "missing" && missing)
          throw Error("Membership unavailable");
        return {
          postId,
          channelId: "c",
          thread: "",
          force: false,
          clearOnReadAt: 100,
          title: postId,
        };
      }),
    };
    const login = {
      serverUrl: "https://live.test",
      userId: "u",
      connection,
    } as unknown as AccountEventSource;
    const app = desktopNotifications("en", macNotificationCenter);
    const receive = (postId: string) =>
      app.listener.notice(
        login,
        {
          kind: "posts",
          changes: [
            {
              kind: "created",
              channelId: "c",
              postId,
              rootId: null,
              audience: { mentioned: true, following: false },
              notification: {},
            },
          ],
        },
        connection.lifetime,
      );
    app.listener.opened(login);
    receive("fresh");
    receive("missing");
    await vi.advanceTimersByTimeAsync(0);
    expect(show).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        notice: expect.objectContaining({ postId: "fresh" }),
      }),
    );
    expect(badge).not.toHaveBeenCalled();
    rejectSnapshot(Error("Thread counts unavailable"));
    missing = false;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(badge).toHaveBeenLastCalledWith("3");
    receive("missing");
    receive("new");
    await vi.advanceTimersByTimeAsync(0);
    expect(connection.prepareDesktopPost).toHaveBeenCalledTimes(3);
    expect(show).toHaveBeenCalledTimes(2);
    expect(show).toHaveBeenLastCalledWith(
      expect.objectContaining({
        notice: expect.objectContaining({ postId: "new" }),
      }),
    );
    app.listener.closed(login.serverUrl, login.userId, false);
  } finally {
    vi.useRealTimers();
  }
});

test("reopening removes deleted cards and preserves unread replies without a thread membership", async () => {
  const posts = [
    "gone-root",
    "unread",
    "gone-reply",
    "unfollowed",
    "freshly-joined",
    "lost-access",
  ].map((postId, i) => ({
    postId,
    teamId: "t",
    channelId: i < 4 ? "c" : postId,
    rootId: i === 2 || i === 3 ? "root" : "",
  }));
  const clear = vi.fn();
  vi.mocked(getCurrentWindow).mockReturnValue({
    setBadgeLabel: vi.fn(),
  } as unknown as ReturnType<typeof getCurrentWindow>);
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "delivered_mac_posts") return posts as never;
    if (name === "clear_mac_notifications") clear(args);
    return true as never;
  });
  const connection = {
    rid: 2,
    lifetime: new AbortController().signal,
    subscribeDesktopReads: () => () => {},
    readDesktopUnread: vi.fn(async () => ({
      collapsed: true,
      mentions: 1,
      unread: true,
      views: { c: 0 },
    })),
    readChannelIdentity: vi.fn(async () => ({ deleteAt: 0 })),
    readPostDestination: vi.fn(async (id: string) => ({
      channel: { id, joined: id === "freshly-joined" },
    })),
    readPostAnchor: vi.fn(async (id: string) => {
      if (id.startsWith("gone"))
        throw new ResponseError(new Response(null, { status: 404 }));
      return { post: {}, channelId: id === "freshly-joined" ? id : "c" };
    }),
    readFollowedThreadState: vi.fn(async () => {
      throw new ResponseError(
        Response.json(
          { id: "app.user.get_thread_membership_for_user.not_found" },
          { status: 404 },
        ),
      );
    }),
  };
  const app = desktopNotifications("en", macNotificationCenter);
  const login = {
    serverUrl: "https://winter.test",
    userId: "u",
    connection,
  } as unknown as AccountEventSource;
  app.listener.opened(login);
  await vi.waitFor(() =>
    expect(connection.readFollowedThreadState).toHaveBeenCalledOnce(),
  );
  app.listener.notice(
    login,
    {
      kind: "ownReadChange",
      scope: "teamThreads",
      teamId: "other",
      timestamp: null,
    },
    connection.lifetime,
  );
  await vi.waitFor(() =>
    expect(connection.readFollowedThreadState).toHaveBeenCalledTimes(2),
  );
  expect(connection.readPostAnchor).toHaveBeenCalledTimes(5);
  expect(
    clear.mock.calls.map(([args]) => args.filter).filter((f) => f.post),
  ).toEqual(
    ["gone-root", "gone-reply", "lost-access"].map((post) => ({
      server: login.serverUrl,
      user: login.userId,
      post,
    })),
  );
  app.listener.closed(login.serverUrl, login.userId, false);
});

test.each([false, true])(
  "same-user retirement preserves fresh cards and honors a queued bulk read (%s)",
  async (readWhileQueued) => {
    let release!: () => void;
    const cleanup = new Promise<void>((resolve) => {
      release = resolve;
    });
    let began = false;
    const cards = new Set<string>();
    vi.mocked(getCurrentWindow).mockReturnValue({
      setBadgeLabel: vi.fn(),
    } as unknown as ReturnType<typeof getCurrentWindow>);
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      if (name === "delivered_mac_posts") return [] as never;
      if (name === "post_mac_notification")
        cards.add((args as { notice: { postId: string } }).notice.postId);
      if (name === "clear_mac_notifications") {
        began = true;
        await cleanup;
        cards.clear();
      }
      return true as never;
    });
    const a = desktopNotifications("en", macNotificationCenter);
    const session = (rid: number) => {
      const connection = {
        rid,
        lifetime: new AbortController().signal,
        subscribeDesktopReads: () => () => {},
        readFollowedThreadState: vi.fn(async () => ({ lastViewedAt: 200 })),
        readDesktopUnread: async () => ({
          collapsed: true,
          mentions: 0,
          unread: false,
        }),
        prepareDesktopPost: vi.fn(async ({ postId }: { postId: string }) => ({
          postId,
          channelId: "c",
          thread: "root",
          rootId: "root",
          deliveryTeamId: "t",
          title: "Test",
          force: false,
          clearOnReadAt: 190,
        })),
      };
      const login = {
        serverUrl: "https://winter.test",
        userId: "u",
        connection,
      } as unknown as AccountEventSource;
      a.listener.opened(login);
      return {
        login,
        connection,
        receive(postId: string) {
          a.listener.notice(
            login,
            {
              kind: "posts",
              changes: [
                {
                  kind: "created",
                  channelId: "c",
                  postId,
                  rootId: "root",
                  audience: { mentioned: true, following: false },
                  notification: {},
                },
              ],
            },
            connection.lifetime,
          );
        },
      };
    };
    const old = session(1);
    old.receive("old");
    await vi.waitFor(() => expect(cards.has("old")).toBe(true));
    a.listener.closed(old.login.serverUrl, old.login.userId, true);
    await vi.waitFor(() => expect(began).toBe(true));
    const next = session(2);
    next.receive("new");
    await vi.waitFor(() =>
      expect(next.connection.prepareDesktopPost).toHaveBeenCalledOnce(),
    );
    expect([...cards]).toEqual(["old"]);
    if (readWhileQueued) {
      a.listener.notice(
        next.login,
        {
          kind: "ownReadChange",
          scope: "teamThreads",
          teamId: "t",
          timestamp: null,
        },
        next.connection.lifetime,
      );
    }
    release();
    if (readWhileQueued) {
      await vi.waitFor(() =>
        expect(next.connection.readFollowedThreadState).toHaveBeenCalledOnce(),
      );
      expect([...cards]).toEqual([]);
      expect(
        vi
          .mocked(invoke)
          .mock.calls.filter(([name]) => name === "post_mac_notification"),
      ).toHaveLength(1);
    } else {
      await vi.waitFor(() => expect([...cards]).toEqual(["new"]));
    }
    a.listener.closed(next.login.serverUrl, next.login.userId, false);
  },
);

test("cold startup removes cards only for a confirmed missing or replaced recipient", async () => {
  const owners = ["gone", "other", "active", "locked"].map((name) => ({
    server: `https://${name}.test`,
    user: "old",
  }));
  const cleared: unknown[] = [];
  let locked = true;
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "delivered_mac_recipients") return owners as never;
    if (name === "get_current_account_id") {
      const url = (args as { serverUrl: string }).serverUrl;
      if (url === owners[3].server) {
        if (locked) throw Error("credential storage unavailable");
        return null as never;
      }
      return (
        url === owners[0].server
          ? null
          : url === owners[1].server
            ? "new"
            : "old"
      ) as never;
    }
    if (name === "clear_mac_notifications")
      cleared.push((args as { filter: unknown }).filter);
    return true as never;
  });
  const a = desktopNotifications("en", macNotificationCenter);
  vi.useFakeTimers();
  try {
    const sweep = a.reconcileRecipients(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(cleared).toEqual(owners.slice(0, 2));
    locked = false;
    await vi.advanceTimersByTimeAsync(1000);
    await sweep;
    expect(cleared).toEqual([owners[0], owners[1], owners[3]]);
  } finally {
    vi.useRealTimers();
  }
});

test("the sixth post in a burst skips individual notification even if the first five were ineligible", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(getCurrentWindow).mockReturnValue({
      setBadgeLabel: vi.fn(),
    } as unknown as ReturnType<typeof getCurrentWindow>);
    vi.mocked(invoke).mockImplementation(
      async (name) => (name === "delivered_mac_posts" ? [] : true) as never,
    );
    const connection = {
      rid: 1,
      lifetime: new AbortController().signal,
      subscribeDesktopReads: () => () => {},
      readDesktopUnread: async () => ({
        collapsed: true,
        mentions: 0,
        unread: false,
      }),
      prepareDesktopPost: vi.fn(async ({ postId }: { postId: string }) =>
        postId.startsWith("mention")
          ? {
              postId,
              channelId: "c",
              title: "Mention",
              clearOnReadAt: 1,
              thread: "",
              force: false,
            }
          : "not_mentioned",
      ),
    };
    const observer = desktopNotifications("en", macNotificationCenter);
    const account = {
      serverUrl: "https://burst.test",
      userId: "u",
      connection,
    } as unknown as AccountEventSource;
    observer.listener.opened(account);
    const send = (ids: string[]) =>
      observer.listener.notice(
        account,
        {
          kind: "posts",
          changes: ids.map((postId) => ({
            kind: "created",
            channelId: "c",
            rootId: null,
            postId,
            audience: {
              mentioned: postId.startsWith("mention"),
              following: false,
            },
            notification: { shouldAck: postId.startsWith("mention") },
          })),
        },
        connection.lifetime,
      );
    send(["one", "two", "three", "four", "five", "mention-in-burst"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(connection.prepareDesktopPost).toHaveBeenCalledTimes(5);
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([cmd]) => cmd === "post_mac_notification"),
    ).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(101);
    send(["mention-after-pause"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenCalledWith(
      "post_mac_notification",
      expect.objectContaining({
        notice: expect.objectContaining({ postId: "mention-after-pause" }),
      }),
    );
    const receipts = vi
      .mocked(invoke)
      .mock.calls.filter(([cmd]) => cmd === "report_post_notification")
      .map(([, args]) => args);
    expect(receipts).toEqual([
      {
        rid: 1,
        postId: "mention-in-burst",
        status: "not_sent",
        reason: "too_many_posts",
      },
      { rid: 1, postId: "mention-after-pause", status: "success" },
    ]);
    observer.listener.closed(account.serverUrl, account.userId, false);
  } finally {
    vi.useRealTimers();
  }
});

test("flat history clears previously threaded replies through the channel read time", async () => {
  const cutoff = 200;
  let collapsed = true;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let prepared!: () => void;
  const preparing = new Promise<void>((resolve) => {
    prepared = resolve;
  });
  const posted: string[] = [];
  const clears = vi.fn();
  const thread = { postId: "old", teamId: "t", channelId: "c", rootId: "r" };
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "delivered_mac_posts") return [thread] as never;
    if (name === "clear_mac_notifications") clears(args);
    if (name === "post_mac_notification")
      posted.push((args as { notice: { postId: string } }).notice.postId);
    return true as never;
  });
  const connection = {
    rid: 1,
    lifetime: new AbortController().signal,
    subscribeDesktopReads: () => () => {},
    readDesktopThreadMode: vi.fn(async () => collapsed),
    prepareDesktopPost: vi.fn(
      async ({ postId, channelId }: { postId: string; channelId: string }) => {
        await preparing;
        return {
          postId,
          channelId,
          rootId: "r",
          clearOnReadAt: postId === "newer" ? 210 : 190,
          force: postId === "forced",
          title: postId,
        };
      },
    ),
    readDesktopUnread: async (change: unknown) => {
      if (!change && !collapsed) await held;
      return {
        collapsed,
        mentions: 0,
        unread: false,
        ...(!change && { views: { c: 100 } }),
      };
    },
    readPostAnchor: async () => ({ post: {}, channelId: "c" }),
    readFollowedThreadState: vi.fn(async () => ({ lastViewedAt: 0 })),
  };
  const server = "https://south.test",
    user = "u";
  const login = {
    serverUrl: server,
    userId: user,
    connection,
  } as unknown as AccountEventSource;
  const { listener } = desktopNotifications("en", macNotificationCenter);
  listener.opened(login);
  await vi.waitFor(() =>
    expect(connection.readFollowedThreadState).toHaveBeenCalledOnce(),
  );
  expect(clears).toHaveBeenCalledWith({
    filter: { server, user, views: { c: 100 }, thread: "" },
  });
  collapsed = false;
  listener.notice(login, { kind: "threadModeChanged" }, connection.lifetime);
  listener.notice(
    login,
    {
      kind: "posts",
      changes: ["read", "newer", "forced", "unrelated"].map((postId) => ({
        kind: "created",
        channelId: postId === "unrelated" ? "other" : "c",
        postId,
        rootId: "r",
        audience: { mentioned: true, following: false },
        notification: {},
      })),
    },
    connection.lifetime,
  );
  await vi.waitFor(() =>
    expect(connection.prepareDesktopPost).toHaveBeenCalledTimes(4),
  );
  listener.notice(
    login,
    {
      kind: "ownReadChange",
      scope: "channelViews",
      channelTimes: { c: cutoff },
    },
    connection.lifetime,
  );
  prepared();
  await vi.waitFor(() =>
    expect([...posted].sort()).toEqual(["forced", "newer", "unrelated"]),
  );
  expect(connection.readDesktopThreadMode).toHaveBeenCalledOnce();
  release();
  await vi.waitFor(() =>
    expect(clears).toHaveBeenCalledWith({
      filter: { server, user, views: { c: cutoff } },
    }),
  );
  expect(connection.readFollowedThreadState).toHaveBeenCalledOnce();
  listener.closed(server, user, false);
});
