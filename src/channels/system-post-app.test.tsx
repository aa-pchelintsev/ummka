import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FetchError, ResponseError } from "../../vendor/mattermost/index.js";
import { App } from "../App.tsx";
import {
  isAndroid,
  isMobile,
  targetPlatform,
  usesMacOSOverlay,
} from "../build-platform.ts";
import { measureFeedbackSafeArea } from "../controls/feedback-notice.test-utils.ts";
import { tooltipText } from "../controls/tooltip-text.test-utils.ts";
import { stubPlayback } from "../device/notification-playback.test-utils.ts";
import { sessionText } from "../entry/session-text.ts";
import { useSystemPermalink } from "../entry/use-system-permalink.tsx";
import type { PendingPost } from "../mattermost/account-delivery.ts";
import {
  cancelBrowserSignIn,
  signInWithBrowser,
} from "../mattermost/browser-sign-in.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { inspectInstallation } from "../mattermost/inspect-installation.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { PostObservationSuperseded } from "../mattermost/message-anchors.ts";
import {
  getCurrentAccountId,
  openAccountRestConnection,
} from "../mattermost/native-rest.ts";
import { outgoingRowState } from "../mattermost/outgoing-row-state.ts";
import { presentPasswordSignIn } from "../mattermost/password-sign-in";
import * as profileTimezone from "../mattermost/profile-timezone.ts";
import { preparePermalinkQuotes } from "../mattermost/saved-permalink-quotes.ts";
import { createDirectoryReadQueue } from "../mattermost/sidebar-read-queue";
import {
  type SidebarPreferences,
  sidebarPreferences,
  workspaceServerPolicy,
} from "../mattermost/workspace-preferences.ts";
import {
  design,
  fixture,
  home,
  other,
  reply,
  root,
  summer,
  user,
  winter,
} from "./navigation-app.test-utils.tsx";
import { createPublishedReadingHistory } from "./published-reading-history.ts";
import { workspaceFeedbackDuration } from "./WorkspaceFeedback.tsx";

vi.mock("../entry/use-system-permalink.tsx", { spy: true });

vi.mock("./published-reading-history.ts", async (actual) => {
  const module =
    await actual<typeof import("./published-reading-history.ts")>();
  return {
    ...module,
    createPublishedReadingHistory: vi.fn(module.createPublishedReadingHistory),
  };
});

let nativeBack: (() => void) | undefined;
vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async (pressed: () => void) => {
    nativeBack = pressed;
    return {
      unregister: () => {
        if (nativeBack === pressed) nativeBack = undefined;
      },
    };
  }),
}));
function pressBack() {
  if (process.env.TAURI_ENV_PLATFORM === "android") {
    expect(nativeBack).toBeTypeOf("function");
    act(() => nativeBack?.());
  } else fireEvent.keyDown(document.body, { key: "Escape" });
}

vi.mock("../mattermost/device-launch.ts", () => ({
  getDeviceLaunchContext: vi.fn(),
}));
vi.mock("../mattermost/native-rest.ts", () => ({
  openAccountRestConnection: vi.fn(),
  getCurrentAccountId: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(),
}));
vi.mock("../mattermost/inspect-installation.ts", async (original) => ({
  ...(await original<typeof import("../mattermost/inspect-installation.ts")>()),
  inspectInstallation: vi.fn(),
}));
vi.mock("../mattermost/password-sign-in", () => ({
  presentPasswordSignIn: vi.fn(),
  dismissPasswordSignIn: vi.fn(),
}));
vi.mock("../mattermost/browser-sign-in.ts", async (original) => ({
  ...(await original<typeof import("../mattermost/browser-sign-in.ts")>()),
  cancelBrowserSignIn: vi.fn(),
  signInWithBrowser: vi.fn(),
}));

const base = "https://example.test",
  nested = base + "/install",
  otherUser = "z".repeat(26);
const href = (id: string, server = base) => server + "/_redirect/pl/" + id;
const namedHref = (id: string, team: string, channel = "design") =>
  `${base}/${team}/channels/${channel}/${id}`;
const foreign = "https://outside.example.test/private/path";
const unsupported = `${base}/winter/threads/${"s".repeat(26)}`;
type QueueItem = {
  id: string;
  href: string;
  recipient?: { serverUrl: string; userId: string };
};
let queue: QueueItem[],
  acks: { id: string; row: string | undefined; thread: boolean }[],
  wake: (() => void) | undefined,
  visible: boolean,
  selected: string,
  saved: string[],
  sessions: Map<string, string>;
function enqueue(id: string, url: string) {
  queue.push({ id, href: url });
  wake?.();
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function holdSystemInbox() {
  const inbox = deferred();
  const native = vi.mocked(invoke);
  const originalInvoke = native.getMockImplementation();
  if (!originalInvoke) throw Error("Missing system-link fixture");
  native.mockImplementation(async (command, args) => {
    if (command === "pending_channels_link") await inbox.promise;
    return originalInvoke(command, args);
  });
  return inbox;
}
async function waitForPostActions() {
  await screen.findByText(
    /The linked message is waiting/,
    {},
    { timeout: 4000 },
  );
}
function closeLink() {
  fireEvent.click(screen.getByRole("button", { name: "Don’t open this link" }));
}
function boot(options: Parameters<typeof fixture>[0] = {}) {
  const setup = fixture({
    ...options,
    launch: async () =>
      sessions.has(selected)
        ? {
            status: "ready",
            serverUrl: selected,
            userId: sessions.get(selected) as string,
            installations: saved,
          }
        : {
            status: "sign_in_required",
            serverUrl: selected,
            installations: saved,
          },
  });
  const peer = {
    ...setup.account,
    rid: 10,
    lifetime: new AbortController().signal,
  };
  type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
  vi.mocked(openAccountRestConnection).mockImplementation(
    async (url) =>
      (url === nested ? peer : setup.account) as unknown as Connection,
  );
  return setup;
}
function namedPostDestination(teamId: string, name: string) {
  return {
    kind: "channel",
    team: { id: teamId, name, displayName: name },
    channel: {
      id: design,
      name: "design",
      displayName: "Design",
      type: "O",
      archived: false,
      membership: "member",
    },
  } as const;
}
function namedPost(options?: Parameters<typeof boot>[0]) {
  const setup = boot(options);
  const name = options?.cross ? "summer" : "winter";
  const destination = namedPostDestination(setup.targetInfo.team.id, name);
  setup.account.resolveConversationIdentifier.mockResolvedValue({
    kind: "channel-name",
    name: destination.channel.name,
  });
  setup.account.readNamedChannelDestination.mockResolvedValue(destination);
  return { ...setup, destination, name };
}
beforeEach(() => {
  queue = [];
  acks = [];
  wake = undefined;
  visible = true;
  selected = base;
  saved = [base, nested];
  sessions = new Map([
    [base, user],
    [nested, otherUser],
  ]);
  vi.mocked(getCurrentAccountId).mockImplementation(
    async (url) => sessions.get(url) ?? null,
  );
  vi.mocked(listen).mockImplementation(async (event, handler) => {
    if (event !== "channels-link-available") return () => {};
    const notify = () => handler({ event, id: 1, payload: undefined });
    wake = notify;
    return () => {
      if (wake === notify) wake = undefined;
    };
  });
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "read_desktop_window_chrome")
      return { mode: "windowed", revision: 1 };
    if (cmd === "delivered_mac_recipients") return [];
    if (cmd === "list_installations") return [...saved];
    if (cmd === "read_installation_selection")
      return { selected, installations: [...saved] };
    if (cmd === "select_installation" || cmd === "connect_installation") {
      selected = (args as { serverUrl: string }).serverUrl;
      return;
    }
    if (cmd === "pending_channels_link") {
      const head = queue[0];
      return head ? { ...head, waiting: queue.length - 1 } : null;
    }
    if (cmd === "acknowledge_channels_link") {
      const { id } = args as { id: string };
      expect(id).toBe(queue[0]?.id);
      const el = document.activeElement as HTMLElement;
      acks.push({
        id,
        row: el.closest<HTMLElement>("[data-post-id]")?.dataset.postId,
        thread: !!el.closest(".thread-feed"),
      });
      queue.shift();
      return true;
    }
    throw Error("unexpected native operation " + cmd);
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (
        this.matches(
          ".channels-bar, .channels-pane-head, .context-panel-header, .panel-heading",
        )
      )
        return new DOMRect();
      return this.dataset.postId
        ? new DOMRect(0, visible ? 20 : 550, 400, 45)
        : new DOMRect(0, 0, 400, 500);
    },
  );
});
afterEach(() => vi.restoreAllMocks());
test("cold root waits until the focused row enters the actual viewport; the next warm reply is acknowledged inside its thread", async () => {
  visible = false;
  queue.push({ id: "1", href: href(root.id) });
  const { account } = boot();
  await waitFor(() =>
    expect((document.activeElement as HTMLElement).dataset.postId).toBe(
      root.id,
    ),
  );
  fireEvent.scroll(document.activeElement as Element);
  await act(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  expect(acks).toEqual([]);
  expect(
    account.readChannelWindow.mock.calls.some(([q]) => q.kind === "latest"),
  ).toBe(false);
  act(() => {
    enqueue("2", href(reply.id));
    enqueue("3", href(reply.id));
  });
  expect(account.readPostAnchor).toHaveBeenCalledTimes(1);
  visible = true;
  fireEvent.scroll(document.activeElement as Element);
  const expected = [
    { id: "1", row: root.id, thread: false },
    { id: "2", row: reply.id, thread: true },
    { id: "3", row: reply.id, thread: true },
  ];
  // The native queue starts the next navigation only after acknowledging its head.
  for (const [index, receipt] of expected.entries()) {
    await waitFor(() => expect(acks[index]).toEqual(receipt));
  }
  expect(acks).toEqual(expected);
  expect(screen.queryByRole("button", { name: /back to results/i })).toBeNull();
  expect(account.readPostAnchor.mock.calls.map(([id]) => id)).toEqual([
    root.id,
    reply.id,
    reply.id,
  ]);
});
const hasBackgroundAccounts =
  targetPlatform === "darwin" || targetPlatform === "linux";

test.each([false, true])(
  "cold link switches accounts and releases connections at the platform boundary (resolved before switch: %s)",
  async (beforeSwitch) => {
    const releaseInbox = holdSystemInbox();
    const releaseOld = deferred();
    queue.push({ id: "cold-switch", href: href(root.id, nested) });
    const { account, view } = boot();
    const open = vi.mocked(openAccountRestConnection);
    type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
    const unused = {
      ...account,
      readJoinedTeams: vi.fn(),
      refreshJoinedTeams: vi.fn(),
      readChannelWindow: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    };
    open.mockImplementation(async (url) => {
      if (url === base) {
        await releaseOld.promise;
        return unused as unknown as Connection;
      }
      expect(url).toBe(nested);
      return account as unknown as Connection;
    });
    await act(async () => {});
    expect(open).toHaveBeenCalledExactlyOnceWith(base, user);
    if (beforeSwitch) await act(async () => releaseOld.resolve());
    expect(account.readJoinedTeams).not.toHaveBeenCalled();
    expect(unused.readJoinedTeams).not.toHaveBeenCalled();
    expect(unused.close).not.toHaveBeenCalled();
    await act(async () => releaseInbox.resolve());
    await waitFor(() =>
      expect(acks).toEqual([
        { id: "cold-switch", row: root.id, thread: false },
      ]),
    );
    expect(open.mock.calls).toEqual([
      [base, user],
      [nested, otherUser],
    ]);
    if (!beforeSwitch) {
      expect(unused.close).not.toHaveBeenCalled();
      await act(async () => releaseOld.resolve());
    }
    expect(unused.close).toHaveBeenCalledTimes(hasBackgroundAccounts ? 0 : 1);
    expect(unused.readJoinedTeams).not.toHaveBeenCalled();
    expect(unused.refreshJoinedTeams).not.toHaveBeenCalled();
    expect(unused.readChannelWindow).not.toHaveBeenCalled();
    expect(account.close).not.toHaveBeenCalled();
    view.unmount();
    expect(unused.close).toHaveBeenCalledOnce();
  },
);

test.each([
  "already queued",
  "arrives during preparation",
  "same account",
] as const)(
  "cold link uses the correct saved connection (%s)",
  async (timing) => {
    const inbox = holdSystemInbox();
    const slowRead = deferred();
    const delivery = "cold-link-under-lock";
    const destination = timing === "same account" ? base : nested;
    if (destination === base) saved = [base];
    if (timing !== "arrives during preparation")
      queue.push({ id: delivery, href: href(root.id, destination) });
    const { account, view } = boot();
    const lookup = vi.mocked(getCurrentAccountId);
    const originalLookup = lookup.getMockImplementation();
    if (!originalLookup) throw Error("Missing account lookup");
    const open = vi.mocked(openAccountRestConnection);
    type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
    const discarded = {
      ...account,
      close: vi.fn().mockResolvedValue(undefined),
    };
    const reopen = { ...account, close: vi.fn().mockResolvedValue(undefined) };
    let held = false,
      openedB = 0;
    lookup.mockImplementation(async (serverUrl) => {
      if (held && serverUrl === base) await slowRead.promise;
      return originalLookup(serverUrl);
    });
    open.mockImplementation(async (serverUrl) => {
      if (serverUrl === base) {
        held = true;
        await slowRead.promise;
        held = false;
        return (timing === "same account"
          ? account
          : discarded) as unknown as Connection;
      }
      if (serverUrl === nested) {
        if (++openedB > 1) return reopen as unknown as Connection;
      }
      return account as unknown as Connection;
    });
    try {
      await act(async () => {});
      if (timing === "arrives during preparation") {
        expect(held).toBe(true);
        await act(() => enqueue(delivery, href(root.id, destination)));
      }
      await act(async () => inbox.resolve());
      if (timing === "same account") {
        expect(held).toBe(true);
        expect(acks).toEqual([]);
        await act(async () => slowRead.resolve());
      }
      await waitFor(() =>
        expect(acks).toEqual([{ id: delivery, row: root.id, thread: false }]),
      );
      if (timing === "same account") {
        expect(open.mock.calls).toEqual([[base, user]]);
      } else {
        expect(open.mock.calls).toEqual([
          [base, user],
          [nested, otherUser],
        ]);
      }
      expect(discarded.close).not.toHaveBeenCalled();
      view.unmount();
      await act(async () => slowRead.resolve());
      expect(discarded.close).toHaveBeenCalledTimes(
        timing === "same account" ? 0 : 1,
      );
      expect(account.close).toHaveBeenCalledTimes(1);
      if (timing !== "same account") {
        render(<App language="en" />);
        await waitFor(() => expect(openedB).toBe(2));
        expect(open.mock.calls.filter(([url]) => url === nested)).toEqual([
          [nested, otherUser],
          [nested, otherUser],
        ]);
        expect(reopen.close).not.toHaveBeenCalled();
        expect(discarded.close).toHaveBeenCalledOnce();
      }
    } finally {
      await act(async () => slowRead.resolve());
    }
  },
);

test.each(["ready peer", "signed-out peer", "old lookup failed"])(
  "a cold link opens a peer already selected by another process (%s)",
  async (outcome) => {
    const inbox = holdSystemInbox();
    const lookupStarted = deferred();
    const releaseLookup = deferred();
    const delivery = "peer-selected-during-account-lookup";
    queue.push({ id: delivery, href: href(root.id, nested) });
    vi.mocked(getCurrentAccountId).mockImplementation(async (url) => {
      if (url === base) {
        lookupStarted.resolve();
        await releaseLookup.promise;
        if (outcome === "old lookup failed")
          throw "credential_storage_unavailable";
      }
      return sessions.get(url) ?? null;
    });
    const { getDeviceLaunchContext } = await vi.importActual<
      typeof import("../mattermost/device-launch.ts")
    >("../mattermost/device-launch.ts");
    const { account } = fixture({ launch: getDeviceLaunchContext });
    const open = vi.mocked(openAccountRestConnection);
    try {
      await lookupStarted.promise;
      if (hasBackgroundAccounts)
        await waitFor(() =>
          expect(open).toHaveBeenCalledExactlyOnceWith(nested, otherUser),
        );
      else expect(open).not.toHaveBeenCalled();
      selected = nested;
      if (outcome === "old lookup failed")
        await act(async () => releaseLookup.resolve());
      if (outcome === "signed-out peer") {
        sessions.delete(nested);
        vi.mocked(inspectInstallation).mockResolvedValueOnce({
          serverUrl: nested,
          siteName: "Peer installation",
          version: "10.10.1",
          passwordIdentifiers: [],
          ssoProviders: ["gitlab"],
          guestMagicLink: false,
        });
      }
      await act(async () => inbox.resolve());
      if (outcome === "signed-out peer") {
        await screen.findByRole("heading", {
          name: "Sign in to open the message",
        });
        expect(inspectInstallation).toHaveBeenCalledExactlyOnceWith(
          nested,
          expect.any(AbortSignal),
        );
        expect(acks).toEqual([]);
      } else {
        await waitFor(() =>
          expect(acks).toEqual([{ id: delivery, row: root.id, thread: false }]),
        );
        expect(open).toHaveBeenCalledExactlyOnceWith(nested, otherUser);
      }
      expect(
        vi
          .mocked(invoke)
          .mock.calls.some(([cmd]) => cmd === "select_installation"),
      ).toBe(false);
    } finally {
      await act(async () => releaseLookup.resolve());
    }
    expect(open.mock.calls.filter(([url]) => url === nested)).toEqual(
      outcome === "signed-out peer" && !hasBackgroundAccounts
        ? []
        : [[nested, otherUser]],
    );
    expect(open.mock.calls.filter(([url]) => url === base)).toEqual(
      hasBackgroundAccounts && outcome !== "old lookup failed"
        ? [[base, user]]
        : [],
    );
    expect(account.close).toHaveBeenCalledTimes(
      hasBackgroundAccounts && outcome === "signed-out peer" ? 1 : 0,
    );
  },
);

test.each(["replaced user", "replaced twice", "same user on another server"])(
  "a cold link rechecks the prepared account (%s)",
  async (change) => {
    const inbox = holdSystemInbox();
    const replacedAgain = change === "replaced twice";
    const changedServer = change === "same user on another server";
    const latestServer = changedServer ? nested : base;
    if (!changedServer) saved = [base];
    const latestUser = changedServer
      ? user
      : replacedAgain
        ? "x".repeat(26)
        : otherUser;
    const delivery = "cold-link-after-account-replacement";
    queue.push({ id: delivery, href: href(root.id, latestServer) });
    const { getDeviceLaunchContext } = await vi.importActual<
      typeof import("../mattermost/device-launch.ts")
    >("../mattermost/device-launch.ts");
    const readLaunch = vi.fn(getDeviceLaunchContext);
    const { account } = fixture({ launch: readLaunch });
    const retired = {
      ...account,
      close: vi.fn().mockResolvedValue(undefined),
      readJoinedTeams: vi.fn().mockRejectedValue({
        code: "installation_account_conflict",
      }),
    };
    vi.mocked(getCurrentAccountId).mockImplementation(async (url) => {
      const saved = sessions.get(url) ?? null;
      if (replacedAgain && url === base && saved === otherUser)
        sessions.set(base, latestUser);
      return saved;
    });
    const open = vi.mocked(openAccountRestConnection);
    type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
    const oldPeer = { ...account, close: vi.fn().mockResolvedValue(undefined) };
    open.mockImplementation(async (url, id) => {
      if (url === nested && id === otherUser)
        return oldPeer as unknown as Connection;
      return (url === base && id === user
        ? retired
        : account) as unknown as Connection;
    });
    await waitFor(() => expect(open).toHaveBeenCalledWith(base, user));
    expect(retired.readJoinedTeams).not.toHaveBeenCalled();
    expect(acks).toEqual([]);
    if (changedServer) {
      sessions.set(nested, user);
      selected = nested;
    } else sessions.set(base, otherUser);
    await act(async () => inbox.resolve());

    expect(retired.readJoinedTeams).not.toHaveBeenCalled();
    const peerCalls =
      changedServer && hasBackgroundAccounts ? [[nested, otherUser]] : [];
    expect(open.mock.calls).toEqual([
      ...peerCalls,
      [base, user],
      [latestServer, latestUser],
    ]);
    expect(retired.close).toHaveBeenCalledTimes(
      changedServer && hasBackgroundAccounts ? 0 : 1,
    );
    if (replacedAgain) {
      const notice = await screen.findByRole("complementary", {
        name: "Message link",
      });
      await within(notice).findByText("The linked message is waiting.");
      expect(account.readPostAnchor).not.toHaveBeenCalled();
      expect(acks).toEqual([]);
      visible = false;
      fireEvent.click(
        within(notice).getByRole("button", { name: "Try again" }),
      );
      await waitForPostActions();
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(acks).toEqual([]);
      const row = document.querySelector<HTMLElement>(
        `[data-post-id="${root.id}"]`,
      );
      if (!row) throw Error("Missing replacement login destination");
      visible = true;
      fireEvent.scroll(row);
    }
    await waitFor(() =>
      expect(acks).toEqual([{ id: delivery, row: root.id, thread: false }]),
    );
    expect(readLaunch).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledTimes(2 + peerCalls.length);
    expect(oldPeer.close).toHaveBeenCalledTimes(peerCalls.length);
    expect(
      vi
        .mocked(invoke)
        .mock.calls.some(([cmd]) => cmd === "select_installation"),
    ).toBe(false);
    expect(account.close).not.toHaveBeenCalled();
  },
);

test("a cold link survives the retirement of a rotated credential for the same account", async () => {
  const inbox = holdSystemInbox();
  saved = [base];
  const delivery = "cold-link-after-credential-rotation";
  queue.push({ id: delivery, href: href(root.id) });
  const { account } = boot();
  const retired = {
    ...account,
    close: vi.fn().mockResolvedValue(undefined),
    readJoinedTeams: vi.fn().mockRejectedValue("session_unavailable"),
  };
  const open = vi.mocked(openAccountRestConnection);
  type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
  open.mockResolvedValueOnce(retired as unknown as Connection);
  await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(base, user));
  expect(retired.readJoinedTeams).not.toHaveBeenCalled();
  await act(async () => inbox.resolve());
  await waitFor(() =>
    expect(acks).toEqual([{ id: delivery, row: root.id, thread: false }]),
  );
  expect(open.mock.calls).toEqual([
    [base, user],
    [base, user],
  ]);
  expect(retired.readJoinedTeams).toHaveBeenCalledOnce();
  expect(retired.close).toHaveBeenCalledOnce();
  expect(account.close).not.toHaveBeenCalled();
});

test("a cold link stays pending when the history bind retires the captured user after link resolution", async () => {
  const inbox = holdSystemInbox();
  const selectionStarted = deferred();
  const releaseSelection = deferred();
  const native = vi.mocked(invoke);
  const originalInvoke = native.getMockImplementation();
  if (!originalInvoke) throw Error("Missing system-link fixture");
  let selections = 0;
  native.mockImplementation(async (command, args) => {
    if (command === "read_installation_selection" && ++selections === 2) {
      selectionStarted.resolve();
      await releaseSelection.promise;
    }
    return originalInvoke(command, args);
  });
  saved = [base];
  const delivery = "cold-link-after-history-retirement";
  queue.push({ id: delivery, href: href(root.id) });
  const { getDeviceLaunchContext } = await vi.importActual<
    typeof import("../mattermost/device-launch.ts")
  >("../mattermost/device-launch.ts");
  const { account } = fixture({ launch: getDeviceLaunchContext });
  const retired = {
    ...account,
    close: vi.fn().mockResolvedValue(undefined),
    readJoinedTeams: vi.fn().mockRejectedValue("session_unavailable"),
  };
  const open = vi.mocked(openAccountRestConnection);
  type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
  open.mockResolvedValueOnce(retired as unknown as Connection);
  await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(base, user));
  await act(async () => inbox.resolve());
  await selectionStarted.promise;
  sessions.set(base, otherUser);
  await act(async () => releaseSelection.resolve());

  const notice = await screen.findByRole("complementary", {
    name: "Message link",
  });
  await within(notice).findByText("The linked message is waiting.");
  expect(open.mock.calls).toEqual([
    [base, user],
    [base, otherUser],
  ]);
  expect(retired.readJoinedTeams).toHaveBeenCalledOnce();
  expect(retired.close).toHaveBeenCalledOnce();
  expect(account.readPostAnchor).not.toHaveBeenCalled();
  expect(acks).toEqual([]);

  fireEvent.click(within(notice).getByRole("button", { name: "Try again" }));
  await waitFor(() =>
    expect(acks).toEqual([{ id: delivery, row: root.id, thread: false }]),
  );
  expect(open).toHaveBeenCalledTimes(2);
  expect(account.close).not.toHaveBeenCalled();
});

test.each([
  { stage: "selection", outcome: "signed destination" },
  { stage: "user", outcome: "signed destination" },
  { stage: "selection", outcome: "sign-in" },
  { stage: "user", outcome: "manual retry" },
])(
  "a cold link rechecks a failed $stage read for a $outcome",
  async ({ stage, outcome }) => {
    const inbox = holdSystemInbox();
    const failed = deferred();
    const native = vi.mocked(invoke);
    const originalInvoke = native.getMockImplementation();
    if (!originalInvoke) throw Error("Missing system-link fixture");
    let selections = 0;
    native.mockImplementation(async (command, args) => {
      if (command === "read_installation_selection") {
        selections++;
        if (stage === "selection" && selections === 1) {
          failed.resolve();
          throw "credential_storage_unavailable";
        }
        if (outcome === "manual retry" && selections === 3)
          throw "credential_storage_unavailable";
      }
      return originalInvoke(command, args);
    });
    let users = 0;
    vi.mocked(getCurrentAccountId).mockImplementation(async (url) => {
      if (stage === "user" && ++users === 1) {
        failed.resolve();
        throw "credential_storage_unavailable";
      }
      return sessions.get(url) ?? null;
    });
    saved = [base];
    const delivery = "cold-link-after-speculative-read-failure";
    queue.push({ id: delivery, href: href(root.id) });
    const { getDeviceLaunchContext } = await vi.importActual<
      typeof import("../mattermost/device-launch.ts")
    >("../mattermost/device-launch.ts");
    const readLaunch = vi.fn(getDeviceLaunchContext);
    fixture({ launch: readLaunch });
    await act(async () => failed.promise);
    if (outcome === "sign-in") {
      sessions.delete(base);
      vi.mocked(inspectInstallation).mockResolvedValueOnce({
        serverUrl: base,
        siteName: "Fixture installation",
        version: "10.10.1",
        passwordIdentifiers: [],
        ssoProviders: ["gitlab"],
        guestMagicLink: false,
      });
    }
    await act(async () => inbox.resolve());

    if (outcome === "sign-in") {
      await screen.findByRole("heading", {
        name: "Sign in to open the message",
      });
      expect(acks).toEqual([]);
      expect(openAccountRestConnection).not.toHaveBeenCalled();
      expect(readLaunch).toHaveBeenCalledTimes(2);
      return;
    }
    if (outcome === "manual retry") {
      expect((await screen.findByRole("alert")).textContent).toBe(
        targetPlatform === "linux"
          ? sessionText.en.keyring
          : sessionText.en.storage,
      );
      expect(acks).toEqual([]);
      expect(openAccountRestConnection).not.toHaveBeenCalled();
      expect(readLaunch).toHaveBeenCalledTimes(2);
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    }
    await waitFor(() =>
      expect(acks).toEqual([{ id: delivery, row: root.id, thread: false }]),
    );
    expect(openAccountRestConnection).toHaveBeenCalledExactlyOnceWith(
      base,
      user,
    );
    expect(readLaunch).toHaveBeenCalledTimes(
      outcome === "manual retry" ? 3 : 2,
    );
  },
);

test("archive requires the open team's joined channel and is revoked by a denied confirmation read", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { account } = namedPost({ cross: true });
  const readSidebar = account.readTeamSidebar.getMockImplementation();
  const selectTeam = account.selectJoinedTeam.getMockImplementation();
  if (!readSidebar || !selectTeam) throw Error("Fixture team access required");
  const visit = deferred();
  const viewed = deferred();
  account.recordChannelVisit.mockImplementation(
    async (_team: string, channel: string | null) => {
      if (channel !== design) return null;
      viewed.resolve();
      await visit.promise;
      return {
        channelId: channel,
        order: "12",
        counts: {
          lastViewedAt: 21,
          msgCount: 7,
          msgCountRoot: 4,
          mentionCount: 0,
          mentionCountRoot: 0,
          urgentMentionCount: 0,
        },
      };
    },
  );
  const joined = deferred();
  const reading = deferred();
  let enteredSummer = false;
  account.selectJoinedTeam.mockImplementation(async (id) => {
    enteredSummer = id === summer;
    return selectTeam(id);
  });
  account.readTeamSidebar.mockImplementation(async (id) => {
    if (enteredSummer && id === summer) {
      reading.resolve();
      await joined.promise;
    }
    return readSidebar(id);
  });
  account.readSavedTeamRoles.mockResolvedValue({
    systemRoles: "",
    definitions: [
      {
        name: "writer",
        permissions: [
          "create_post",
          "read_channel_content",
          "delete_public_channel",
        ],
      },
    ],
  });
  await screen.findByRole("textbox", { name: "Message #Home…" });
  act(() => enqueue("archive-handoff", namedHref(root.id, "summer")));
  const heading = await screen.findByRole("heading", {
    name: "Design",
    level: 1,
  });
  await reading.promise;
  const menuTrigger = within(heading).getByRole("button");
  fireEvent.click(menuTrigger);
  const archive = { name: "Archive channel" };
  expect(
    within(screen.getByRole("menu")).queryByRole("menuitem", archive),
  ).toBeNull();
  expect(account.changeTeamChannelArchive).not.toHaveBeenCalled();
  await act(async () => joined.resolve());
  await viewed.promise;
  fireEvent.click(await screen.findByRole("menuitem", archive));
  const first = await screen.findByRole("dialog", {
    name: "Archive channel “Design”?",
  });
  fireEvent.click(within(first).getByRole("button", { name: "Cancel" }));
  expect(document.activeElement).toBe(menuTrigger);
  expect(account.changeTeamChannelArchive).not.toHaveBeenCalled();
  fireEvent.click(menuTrigger);
  fireEvent.click(await screen.findByRole("menuitem", archive));
  const dialog = await screen.findByRole("dialog", {
    name: "Archive channel “Design”?",
  });
  expect(document.activeElement).toBe(
    within(dialog).getByRole("button", { name: "Cancel" }),
  );

  const checking = deferred();
  const deny = deferred();
  account.changeTeamChannelArchive.mockResolvedValue({
    kind: "applied",
    channelId: design,
  });
  account.refreshTeamSidebar.mockImplementation(async () => {
    checking.resolve();
    await deny.promise;
    throw new ResponseError(new Response(null, { status: 403 }));
  });
  const confirm = within(dialog).getByRole("button", { name: "Archive" });
  fireEvent.click(confirm);
  await checking.promise;
  await within(dialog).findByText("Checking the channel…");
  expect(confirm.getAttribute("aria-disabled")).toBe("true");
  expect(screen.queryByText("The channel is archived.")).toBeNull();
  const beforeVisitReceipt = account.refreshTeamSidebar.mock.calls.length;
  await act(async () => visit.resolve());
  expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(beforeVisitReceipt);
  expect(within(dialog).queryByText("Checking the channel…")).toBeTruthy();
  await act(async () => deny.resolve());
  await screen.findByText(
    "The channel is unavailable. Couldn’t confirm the change.",
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(heading.isConnected).toBe(false);
  expect(account.changeTeamChannelArchive).toHaveBeenCalledExactlyOnceWith(
    { teamId: summer, channelId: design },
    "archive",
    expect.any(AbortSignal),
  );
});

for (const surface of ["channel", "thread"] as const) {
  test.each([
    ["focus", 480],
    ["focus inline link", 1400],
    ["horizontal swipe before reveal", 480],
    ["diagonal swipe before reveal inside code", 480],
    ["diagonal wheel before reveal inside code", 480],
    ["diagonal wheel then reveal inside code", 480],
    ["diagonal wheel down then reveal inside code", 480],
    ["diagonal swipe then reveal inside code", 480],
    ["diagonal swipe then reveal", 480],
    ["diagonal wheel after native movement to top", 0],
    ["diagonal wheel after native movement down to bottom", 1700],
    ["diagonal wheel to top", 0],
    ["diagonal wheel down to bottom", 1700],
    ["diagonal wheel after small reveal inside code", 480],
    ["diagonal wheel after equal reveal inside code", 480],
    ["Ctrl+Home", 0],
    ["Ctrl+End", 1700],
    ["diagonal wheel down before reveal inside code", 480],
    ["diagonal wheel after native movement inside code", 1290],
    ["trackpad pinch", 480],
    ["touch pinch", 480],
    ["horizontal swipe", 480],
    ["horizontal wheel", 480],
    ["diagonal wheel after native movement", 1290],
    ["diagonal wheel before scroll", 1290],
    ["diagonal wheel after scroll", 1290],
    ["diagonal swipe before scroll", 1290],
    ["diagonal swipe after scroll", 1290],
    ["diagonal wheel inside code", 480],
    ["diagonal swipe inside code", 480],
    ["wheel", 1400],
    ["swipe", 1400],
  ] as const)(
    `a system permalink centers after cards fold at 125% zoom in ${surface} with %s`,
    async (gesture, expected) => {
      const post = surface === "thread" ? reply : root;
      // Sibling cards apply their measured height between focus and paint.
      let top = 1400;
      const requestFrame = window.requestAnimationFrame.bind(window);
      vi.spyOn(window, "requestAnimationFrame").mockImplementation(
        (callback) => {
          // Input must run before the browser starts the placement callback.
          // A running frame can no longer be cancelled.
          requestFrame(() => {
            const active = document.activeElement;
            if (
              top === 1400 &&
              active instanceof HTMLElement &&
              active.dataset.postId === post.id
            ) {
              const pane = active.closest<HTMLElement>(selector);
              if (!pane) throw Error("Missing permalink viewport");
              Object.defineProperties(pane, {
                clientHeight: { value: 300 },
                scrollHeight: { value: 2000 },
              });
              const edge = gesture.endsWith("to top")
                ? 0
                : gesture.endsWith("to bottom")
                  ? 1700
                  : undefined;
              pane.scrollTop =
                edge === 0
                  ? 60
                  : edge === 1700
                    ? 1640
                    : gesture.includes("then reveal")
                      ? 0
                      : top;
              if (!gesture.includes("before reveal")) fireEvent.scroll(pane);
              top = 600;
              if (gesture.startsWith("Ctrl+")) {
                fireEvent.keyDown(active, {
                  ctrlKey: true,
                  key: gesture.slice(5),
                });
                pane.scrollTop = gesture === "Ctrl+Home" ? 0 : 1700;
                fireEvent.scroll(pane);
              }
              if (gesture === "focus inline link") {
                const link = active.appendChild(document.createElement("a"));
                link.href = "#inline";
                link.focus({ preventScroll: true });
              }
              if (gesture === "trackpad pinch" || gesture === "wheel")
                fireEvent.wheel(pane, {
                  ctrlKey: gesture === "trackpad pinch",
                  deltaY: -120,
                });
              if (gesture.startsWith("diagonal")) {
                const code = gesture.endsWith("inside code")
                  ? active.appendChild(document.createElement("pre"))
                  : undefined;
                if (code) {
                  Object.defineProperties(code, {
                    clientWidth: { value: 150 },
                    scrollWidth: { value: 500 },
                  });
                  code.style.overflowX = "auto";
                }
                const target = code ?? active;
                if (gesture.includes("after native movement"))
                  pane.scrollTop = edge ?? 1290;
                if (gesture.includes("small reveal")) pane.scrollTop = 1340;
                if (gesture.includes("equal reveal")) pane.scrollTop = 1290;
                if (gesture.includes("swipe")) {
                  fireEvent.touchStart(target, {
                    touches: [{ clientX: 160, clientY: 100 }],
                  });
                  fireEvent.touchMove(target, {
                    touches: [{ clientX: 50, clientY: 205 }],
                  });
                } else
                  fireEvent.wheel(target, {
                    cancelable: !gesture.includes("after native movement"),
                    // A 110 px local scroll at 125% takes 137.5 wheel pixels.
                    deltaX: 135 * zoom,
                    deltaY: (gesture.includes("down") ? 110 : -110) * zoom,
                  });
                if (code) {
                  code.scrollLeft = 135;
                  fireEvent.scroll(code);
                  code.remove();
                } else {
                  pane.scrollTop = edge ?? 1290;
                  if (gesture.endsWith("after scroll")) fireEvent.scroll(pane);
                }
              }
              if (gesture.startsWith("horizontal")) {
                const code = active.appendChild(document.createElement("pre"));
                if (gesture === "horizontal wheel")
                  fireEvent.wheel(code, { deltaX: 130 });
                else {
                  fireEvent.touchStart(code, {
                    touches: [{ clientX: 160, clientY: 100 }],
                  });
                  fireEvent.touchMove(code, {
                    touches: [{ clientX: 30, clientY: 100 }],
                  });
                  fireEvent.touchMove(code, {
                    touches: [{ clientX: 25, clientY: 165 }],
                  });
                }
                code.scrollLeft = 130;
                fireEvent.scroll(code);
                code.remove();
              }
              if (gesture.includes("then reveal"))
                pane.scrollTop =
                  gesture.includes("down") || gesture.includes("swipe")
                    ? 110
                    : 1400;
              if (gesture.includes("reveal")) fireEvent.scroll(pane);
              if (gesture === "touch pinch" || gesture === "swipe") {
                fireEvent.pointerDown(pane, {
                  pointerType: "touch",
                  clientX: 50,
                });
                const touches = [{ clientX: 50, clientY: 100 }];
                if (gesture === "touch pinch")
                  touches.push({ clientX: 100, clientY: 150 });
                fireEvent.touchStart(pane, { touches });
                fireEvent.touchMove(pane, {
                  touches: touches.map((point, index) => ({
                    ...point,
                    clientY: index ? 200 : 50,
                  })),
                });
              }
            }
          });
          return requestFrame(callback);
        },
      );
      const zoom = 1.25;
      const selector =
        surface === "thread" ? ".thread-feed" : ".timeline-scroll";
      const geometry = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
      const original = geometry.getMockImplementation();
      if (!original) throw Error("Missing viewport fixture");
      geometry.mockImplementation(function (this: HTMLElement) {
        if (this.matches(selector)) {
          Object.defineProperty(this, "currentCSSZoom", {
            value: zoom,
            configurable: true,
          });
          return new DOMRect(0, 50, 400 * zoom, 300 * zoom);
        }
        const pane = this.closest<HTMLElement>(selector);
        if (pane && this.getAttribute("data-post-id") === post.id)
          return new DOMRect(
            0,
            50 + (top - pane.scrollTop) * zoom,
            400 * zoom,
            60 * zoom,
          );
        return original.call(this);
      });
      queue.push({ id: "zoomed", href: href(post.id) });
      boot();
      await waitFor(() => expect(top).toBe(600));
      const row = document.querySelector<HTMLElement>(
        `${selector} [data-post-id="${post.id}"]`,
      );
      const pane = row?.closest<HTMLElement>(selector);
      if (!row || !pane) throw Error("Missing permalink viewport");
      if (gesture === "focus inline link")
        expect(document.activeElement).toBe(
          row.querySelector('a[href="#inline"]'),
        );
      else expect(document.activeElement).toBe(row);
      await new Promise(requestAnimationFrame);
      expect(pane.scrollTop).toBe(expected);
      if (expected !== 480) return;
      const frame = pane.getBoundingClientRect(),
        box = row.getBoundingClientRect();
      expect(box.top + box.height / 2).toBe(frame.top + frame.height / 2);
    },
  );
}
test("a cold named post opens in its team and a warm named reply is delivered inside its thread", async () => {
  visible = false;
  queue.push({ id: "root", href: namedHref(root.id, "summer") });
  const { account } = namedPost({ cross: true });
  await waitFor(() =>
    expect((document.activeElement as HTMLElement).dataset.postId).toBe(
      root.id,
    ),
  );
  expect(account.selectJoinedTeam).toHaveBeenCalledExactlyOnceWith(summer);
  expect(account.selectSidebarChannel).toHaveBeenCalledExactlyOnceWith(
    summer,
    design,
  );
  expect(account.readNamedChannelDestination).toHaveBeenCalledExactlyOnceWith(
    "summer",
    "design",
    expect.any(AbortSignal),
  );
  expect(account.readChannelWindow.mock.calls.map(([q]) => q.kind)).toEqual([
    "around",
  ]);
  expect(acks).toEqual([]);
  act(() => enqueue("reply", namedHref(reply.id, "summer")));
  visible = true;
  fireEvent.scroll(document.activeElement as Element);
  await waitFor(() =>
    expect(acks).toEqual([
      { id: "root", row: root.id, thread: false },
      { id: "reply", row: reply.id, thread: true },
    ]),
  );
  expect(account.readNamedChannelDestination).toHaveBeenCalledTimes(2);
  expect(account.readPostAnchor.mock.calls.map(([id]) => id)).toEqual([
    root.id,
    reply.id,
  ]);
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
});

test.each([
  "channel ID",
  "team ID",
  "channel kind",
  "lost channel membership",
  "lost team membership",
  "absent named membership",
] as const)(
  "a scoped post with %s mismatch keeps the source and does not read its text",
  async (mismatch) => {
    const { account, targetInfo, destination, name } = namedPost({
      cross: true,
    });
    const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Home…",
    });
    const initialDraft = draft.value;
    const channel = {
      ...targetInfo.channel,
      ...(mismatch === "channel ID" && { id: other }),
      ...(mismatch === "channel kind" && { kind: "P" as const }),
      ...(mismatch === "lost channel membership" && { joined: false }),
    };
    const team = {
      ...targetInfo.team,
      ...(mismatch === "team ID" && { id: winter }),
      ...(mismatch === "lost team membership" && { joined: false }),
    };
    account.readPostDestination.mockResolvedValueOnce({
      postId: reply.id,
      channel,
      team,
    });
    if (mismatch === "absent named membership")
      account.readNamedChannelDestination.mockResolvedValueOnce({
        ...destination,
        channel: { ...destination.channel, membership: "absent" },
      });
    act(() => enqueue("refused", namedHref(reply.id, name)));
    const outcome = await screen.findByRole("dialog");
    expect(within(outcome).getByText(/Message unavailable/)).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Message #Home…" })).toBe(draft);
    expect(draft.value).toBe(initialDraft);
    expect(account.readPostDestination).toHaveBeenCalledOnce();
    expect(account.readPostAnchor).not.toHaveBeenCalled();
    expect(account.readThreadPage).not.toHaveBeenCalled();
    expect(account.selectJoinedTeam).not.toHaveBeenCalled();
    expect(account.selectSidebarChannel).not.toHaveBeenCalled();
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
    expect(acks).toEqual([]);
    fireEvent.click(
      within(outcome).getByRole("button", {
        name: "Close",
        description: /may not have access/,
      }),
    );
    await waitFor(() =>
      expect(acks).toEqual([{ id: "refused", row: undefined, thread: false }]),
    );
  },
);

test("a cached named-channel collision is scoped to the link's team", async () => {
  const { account, name } = namedPost({ cross: true, homeName: design });
  await screen.findByRole("textbox", { name: "Message #Home…" });
  account.resolveConversationIdentifier.mockResolvedValueOnce({
    kind: "channel-id",
    id: design,
    name: "design",
    teamId: summer,
  });
  act(() => enqueue("root", namedHref(root.id, name, design)));
  await waitFor(() => expect(acks.at(-1)?.row).toBe(root.id));
  expect(account.resolveConversationIdentifier).toHaveBeenCalledWith(
    expect.objectContaining({ team: name, identifier: design }),
    undefined,
    expect.any(AbortSignal),
  );
  expect(account.selectJoinedTeam).toHaveBeenCalledExactlyOnceWith(summer);
});

test("the same team's known channel name takes precedence over a different channel's ID", async () => {
  const { account, destination } = namedPost({ homeName: design });
  await screen.findByRole("textbox", { name: "Message #Home…" });
  account.resolveConversationIdentifier.mockResolvedValueOnce({
    kind: "channel-name",
    name: design,
  });
  account.readNamedChannelDestination.mockResolvedValueOnce({
    ...destination,
    channel: { ...destination.channel, id: home, name: design },
  });
  act(() => enqueue("collision", namedHref(root.id, "winter", design)));
  await screen.findByText(/Message unavailable/);
  expect(account.resolveConversationIdentifier).toHaveBeenCalledWith(
    expect.objectContaining({ team: "winter", identifier: design }),
    { serverUrl: base, userId: user, team: "winter", name: design, kind: "O" },
    expect.any(AbortSignal),
  );
  expect(account.readNamedChannelDestination).toHaveBeenCalledWith(
    "winter",
    design,
    expect.any(AbortSignal),
  );
  expect(account.readPostAnchor).not.toHaveBeenCalled();
});

test("a named destination takes priority over the channel's warm latest window", async () => {
  const { account } = namedPost();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  await openSyntheticDesign();
  await screen.findByRole("textbox", { name: "Message #Design…" });
  await waitFor(() =>
    expect(account.readChannelWindow).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "latest", channelId: design }),
      { signal: expect.any(AbortSignal) },
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: /^(# )?Home$/ }));
  await screen.findByRole("textbox", { name: "Message #Home…" });
  account.readChannelWindow.mockClear();
  act(() => enqueue("focused", namedHref(root.id, "winter")));
  await waitFor(() =>
    expect(acks).toEqual([{ id: "focused", row: root.id, thread: false }]),
  );
  const addressed = account.readChannelWindow.mock.calls
    .map(([q]) => q)
    .filter(({ channelId }) => channelId === design);
  expect(addressed).toEqual([
    expect.objectContaining({ kind: "around", postId: root.id }),
  ]);
});
test("a flat reply received in the foreground switches to its actual team and focuses its exact row", async () => {
  const { account } = boot({ collapsed: false, cross: true });
  await screen.findByRole("textbox", { name: "Message #Home…" });
  act(() => enqueue("1", href(reply.id)));
  await waitFor(() =>
    expect(acks).toEqual([{ id: "1", row: reply.id, thread: false }]),
  );
  expect(account.selectJoinedTeam).toHaveBeenCalledWith(summer);
});
test("selects only the deepest saved address and its own current user", async () => {
  const { account } = boot();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  act(() => enqueue("1", href(root.id, nested)));
  await waitFor(() => expect(acks[0]?.row).toBe(root.id));
  expect(selected).toBe(nested);
  expect(vi.mocked(openAccountRestConnection).mock.calls).toEqual([
    [base, user],
    [nested, otherUser],
  ]);
  expect(account.readPostDestination).toHaveBeenCalledTimes(1);
});
test("unknown, malformed and recognized unsupported addresses each wait for dismissal without post reads", async () => {
  for (const [i, url] of [
    "https://unknown.test/_redirect/pl/" + root.id,
    base + "/unsupported",
    base + "/winter/threads",
    href(root.id),
  ].entries())
    queue.push({ id: String(i), href: url });
  const { account } = boot();
  for (let index = 0; index < 3; index++) {
    await screen.findByText(
      index === 2 ? /type of system link/ : /does not match/,
    );
    expect(account.readPostDestination).not.toHaveBeenCalled();
    closeLink();
    await waitFor(() => expect(acks).toHaveLength(index + 1));
  }
  await waitFor(() => expect(acks.at(-1)?.row).toBe(root.id));
});

test("the cold entry shows the count for its own head and closing keeps the address and restores focus", async () => {
  saved = [];
  queue.push(
    { id: "A", href: foreign },
    { id: "B", href: foreign },
    { id: "C", href: foreign },
  );
  const { account } = fixture({
    launch: async () => ({ status: "first_launch" }),
  });
  const address = await screen.findByRole<HTMLInputElement>("textbox", {
    name: "Server address",
  });
  const firstAction = isMobile
    ? screen.getByRole("heading", { name: "Connect your Mattermost server" })
    : address;
  expect(address.value).toBe("");
  expect(document.activeElement).toBe(firstAction);
  expect(
    within(screen.getByRole("status")).getByText("This link can’t be opened"),
  ).toBeTruthy();
  expect(screen.getByText(/2 more links are waiting/)).toBeTruthy();
  expect(screen.getByRole("main").textContent).not.toContain(foreign);

  fireEvent.change(address, {
    target: { value: "manually.example.test/mattermost" },
  });
  const close = () =>
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
  close();
  await screen.findByText(/One more link is waiting/);
  expect(screen.queryByText(/2 more links are waiting/)).toBeNull();
  expect(document.activeElement).toBe(firstAction);
  expect(address.value).toBe("manually.example.test/mattermost");
  close();
  await screen.findByText("This link can’t be opened");
  expect(screen.queryByText(/more links? (?:are|is) waiting/)).toBeNull();
  expect(acks.map(({ id }) => id)).toEqual(["A", "B"]);
  close();
  await waitFor(() =>
    expect(acks.map(({ id }) => id)).toEqual(["A", "B", "C"]),
  );
  expect(inspectInstallation).not.toHaveBeenCalled();
  expect(signInWithBrowser).not.toHaveBeenCalled();
  expect(account.readPostDestination).not.toHaveBeenCalled();
});

test.each([false, true])(
  "a warm link appears once on the current methods screen (added from a saved server: %s)",
  async (fromSaved) => {
    sessions.clear();
    saved = fromSaved ? [base] : [];
    const target = fromSaved ? nested : base;
    fixture({
      launch: async () =>
        saved.length
          ? {
              status: "sign_in_required",
              serverUrl: selected,
              installations: saved,
            }
          : { status: "first_launch" },
    });
    vi.mocked(inspectInstallation).mockImplementation(async (serverUrl) => {
      if (!saved.includes(serverUrl)) saved.push(serverUrl);
      return {
        serverUrl,
        siteName: "Winter",
        version: "10.10.1",
        passwordIdentifiers: ["email"],
        ssoProviders: ["gitlab"],
        guestMagicLink: false,
      };
    });
    if (fromSaved) {
      fireEvent.click(
        await screen.findByRole("button", { name: "Another server" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Add server" }));
    }
    const field = await screen.findByRole("textbox", {
      name: "Server address",
    });
    fireEvent.change(field, { target: { value: target } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const method = { name: targetPlatform === "linux" ? "Email" : "GitLab" };
    const button = await screen.findByRole("button", method);
    act(() => enqueue("warm", href(root.id, target)));
    await screen.findByRole("heading", { name: "Sign in to open the message" });
    expect(
      screen.queryByRole("complementary", { name: "Message link" }),
    ).toBeNull();
    expect(screen.getByRole("button", method)).toBe(button);
    expect(acks).toEqual([]);
    if (fromSaved) {
      fireEvent.click(screen.getByRole("button", { name: "Another server" }));
      fireEvent.click(screen.getByRole("button", { name: "Add server" }));
      fireEvent.change(
        screen.getByRole("textbox", { name: "Server address" }),
        { target: { value: "unsaved.example.test" } },
      );
      pressBack();
      fireEvent.click(screen.getByRole("button", { name: "Back to sign-in" }));
      await screen.findByRole("heading", {
        name: "Sign in to open the message",
      });
    }
    const beforeDismiss = screen.getByRole("button", method);
    closeLink();
    await screen.findByRole("heading", {
      name: "How would you like to sign in?",
    });
    expect(screen.getByRole("button", method)).toBe(beforeDismiss);
    fireEvent.click(
      screen.getByRole("button", { name: "Change server address" }),
    );
    expect(
      screen.getByRole<HTMLInputElement>("textbox", { name: "Server address" })
        .value,
    ).toBe(target);
    if (fromSaved) {
      pressBack();
      await screen.findByRole("heading", { name: "Servers on this device" });
    }
    await waitFor(() => expect(acks.map(({ id }) => id)).toEqual(["warm"]));
  },
);

test("a warm outcome preserves typing and an address error, then leaves after successful connection", async () => {
  saved = [];
  fixture({
    launch: async () =>
      vi
        .mocked(invoke)
        .mock.calls.some(([command]) => command === "connect_installation")
        ? { status: "sign_in_required", serverUrl: base, installations: [base] }
        : { status: "first_launch" },
  });
  const profile = {
    serverUrl: base,
    siteName: "Winter",
    version: "10.10.1",
    passwordIdentifiers: [],
    ssoProviders: ["gitlab" as const],
    guestMagicLink: false,
  };
  vi.mocked(inspectInstallation)
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 404 })),
    )
    .mockResolvedValueOnce(profile);
  const field = await screen.findByRole<HTMLInputElement>("textbox", {
    name: "Server address",
  });
  field.focus();
  fireEvent.change(field, { target: { value: "example.test" } });
  act(() => enqueue("A", foreign));
  await screen.findByText("This link can’t be opened");
  expect(field.value).toBe("example.test");
  expect(document.activeElement).toBe(field);
  expect(inspectInstallation).not.toHaveBeenCalled();
  const submit = () =>
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  submit();
  await screen.findByRole("alert");
  expect(screen.getByText("This link can’t be opened")).toBeTruthy();
  expect(acks).toEqual([]);
  submit();
  await screen.findByRole("heading", {
    name: "How would you like to sign in?",
  });
  await waitFor(() => expect(acks.map(({ id }) => id)).toEqual(["A"]));
  expect(screen.queryByText("This link can’t be opened")).toBeNull();
  expect(
    vi
      .mocked(invoke)
      .mock.calls.filter(([command]) => command === "connect_installation"),
  ).toEqual([["connect_installation", { serverUrl: base }]]);
});

test.skipIf(targetPlatform === "linux")(
  "the known outcome remains through browser wait and cancellation and leaves on successful sign-in",
  async () => {
    sessions.delete(base);
    queue.push({ id: "A", href: unsupported });
    vi.mocked(inspectInstallation).mockResolvedValueOnce({
      serverUrl: base,
      siteName: "Winter",
      version: "10.10.1",
      passwordIdentifiers: [],
      ssoProviders: ["gitlab"],
      guestMagicLink: false,
    });
    let rejectBrowser!: (error: unknown) => void;
    vi.mocked(signInWithBrowser)
      .mockImplementationOnce(
        (_url, _provider, started) =>
          new Promise((_resolve, reject) => {
            rejectBrowser = reject;
            started("pending-sign-in");
          }),
      )
      .mockImplementationOnce(async () => {
        sessions.set(base, user);
        return user;
      });
    vi.mocked(cancelBrowserSignIn).mockImplementationOnce(async () => {
      rejectBrowser({ kind: "browser", cause: "cancelled" });
      return true;
    });

    const { account } = boot();
    const provider = { name: "Sign in with GitLab" };
    const action = await screen.findByRole("button", provider);
    const server = screen.getByRole("heading", { name: "Sign in again" });
    expect(document.activeElement).toBe(isMobile ? server : action);
    const outcome = screen
      .getByText("Ummka can’t open this type of link yet")
      .closest('[role="status"]');
    expect(outcome?.textContent).toContain("a thread list on “Winter”");
    expect(outcome?.textContent).not.toContain(unsupported);
    expect(signInWithBrowser).not.toHaveBeenCalled();

    fireEvent.click(action);
    const browser = screen.getByRole("heading", {
      name: "Continue in your browser",
    });
    expect(document.activeElement).toBe(browser);
    act(() => enqueue("B", foreign));
    await screen.findByText(/One more link is waiting/);
    expect(document.activeElement).toBe(browser);
    expect(acks).toEqual([]);

    pressBack();
    const returned = await screen.findByRole("button", provider);
    expect(screen.getByText(/One more link is waiting/)).toBeTruthy();
    expect(acks).toEqual([]);
    fireEvent.click(returned);
    await screen.findByRole("button", { name: "Don’t open this link" });
    expect(screen.queryByRole("button", { name: /^Close$/u })).toBeNull();
    expect(screen.queryByText(/One more link is waiting/)).toBeNull();
    expect(acks.map(({ id }) => id)).toEqual(["A"]);
    expect(account.readPostDestination).not.toHaveBeenCalled();
    closeLink();
    await waitFor(() => expect(acks.map(({ id }) => id)).toEqual(["A", "B"]));
  },
);

test("confirming a connection leaves a delivery that has not been shown for the next form", async () => {
  saved = [];
  let confirmConnection: (() => void) | undefined;
  fixture({
    launch: async () => {
      if (
        !vi
          .mocked(invoke)
          .mock.calls.some(([command]) => command === "connect_installation")
      )
        return { status: "first_launch" };
      return await new Promise((resolve) => {
        confirmConnection = () =>
          resolve({
            status: "sign_in_required",
            serverUrl: base,
            installations: [base],
          });
      });
    },
  });
  vi.mocked(inspectInstallation).mockResolvedValueOnce({
    serverUrl: base,
    siteName: "Winter",
    version: "10.10.1",
    passwordIdentifiers: [],
    ssoProviders: ["gitlab"],
    guestMagicLink: false,
  });
  const field = await screen.findByRole("textbox", { name: "Server address" });
  fireEvent.change(field, { target: { value: "example.test" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(confirmConnection).toBeDefined());
  await act(async () => {
    enqueue("A", foreign);
    // Resolve the synthetic native reads before React commits the resulting notice.
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(screen.queryByText("This link can’t be opened")).toBeNull();
    confirmConnection?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
  await screen.findByRole("heading", {
    name: "How would you like to sign in?",
  });
  expect(screen.getByText("You’re still signing in to “Winter”.")).toBeTruthy();
  expect(acks).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(acks.map(({ id }) => id)).toEqual(["A"]));
});
test("retention or deletion leaves the head until the explanation is closed", async () => {
  queue.push({ id: "1", href: href(root.id) });
  const { account } = boot();
  account.readPostAnchor.mockRejectedValueOnce(
    new ResponseError(
      new Response(null, {
        status: 403,
        headers: { "first-inaccessible-post-time": "1" },
      }),
    ),
  );
  const dialog = within(await screen.findByRole("dialog"));
  const explanation = dialog.getByRole("region", { name: "Open message" });
  expect(explanation.contains(dialog.getByRole("alert"))).toBe(true);
  expect(explanation.tabIndex).toBe(0);
  expect(dialog.getByRole("alert").textContent).toMatch(/available history/);
  expect(acks).toHaveLength(0);
  expect(screen.queryByText(root.message)).toBeNull();
  fireEvent.click(
    dialog.getByRole("button", {
      name: "Close",
      description: /available history/,
    }),
  );
  await waitFor(() => expect(queue).toHaveLength(0));
});
test.each([null, winter])(
  "Back dismisses system membership consent with initial team %s",
  async (initialTeam) => {
    queue.push({ id: "1", href: href(root.id) });
    const { account, targetInfo } = boot({ initialTeam });
    let deliverDestination!: () => void;
    account.readPostDestination.mockImplementation(
      () =>
        new Promise((resolve) => {
          deliverDestination = () =>
            resolve({
              ...targetInfo,
              channel: { ...targetInfo.channel, kind: "P", joined: false },
            });
        }),
    );
    await waitFor(() =>
      expect(account.readPostDestination).toHaveBeenCalledOnce(),
    );
    // Flush the Back subscription with the update that opens the dialog.
    await act(async () => deliverDestination());
    expect(
      screen.getByRole("dialog", { name: "Join the private channel?" }),
    ).toBeTruthy();
    expect(acks).toEqual([]);
    pressBack();
    await waitFor(() => expect(queue).toHaveLength(0));
    expect(acks).toEqual([{ id: "1", row: undefined, thread: false }]);
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
  },
);

test("a seeded reply is not acknowledged before the thread history check completes", async () => {
  queue.push({ id: "1", href: href(reply.id) });
  const { account } = boot();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  account.readThreadPage.mockImplementation(async () => {
    await pending;
    return { kind: "inaccessible", firstInaccessiblePostTime: 1 };
  });
  await waitFor(() =>
    expect((document.activeElement as HTMLElement).dataset.postId).toBe(
      reply.id,
    ),
  );
  await act(async () => {
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
  });
  expect(acks).toHaveLength(0);
  await act(async () => release());
  await screen.findByText(/outside the available history/);
  expect(acks).toHaveLength(0);
  closeLink();
  await waitFor(() => expect(queue).toHaveLength(0));
});

test.each(["up", "down", "both"])(
  "a system reply still needs a signed thread page when %s fails",
  async (failedDirection) => {
    queue.push({ id: "linked-reply", href: href(reply.id) });
    const { account } = boot();
    const readThreadPage = account.readThreadPage.getMockImplementation();
    if (!readThreadPage) throw Error("Missing thread history fixture");
    const release = deferred();
    account.readThreadPage.mockImplementation(async (query) => {
      await release.promise;
      if (query.direction === failedDirection || failedDirection === "both")
        throw Error("Thread page unavailable");
      return readThreadPage(query);
    });

    // Separate cold app startup from the signed reply and focus handoff.
    await waitFor(() => expect(account.readThreadPage).toHaveBeenCalled());
    expect(acks).toEqual([]);
    await act(async () => release.resolve());

    if (failedDirection === "both") {
      await screen.findByText(/Couldn’t open the linked message/);
      expect(acks).toEqual([]);
    } else {
      await waitFor(() =>
        expect(acks).toEqual([
          { id: "linked-reply", row: reply.id, thread: true },
        ]),
      );
      const thread = within(
        screen.getByRole("complementary", { name: "Thread" }),
      );
      const edge = failedDirection === "up" ? "earlier" : "later";
      expect(
        thread.getByRole("button", {
          name: new RegExp(`load ${edge} replies.*Try again`, "i"),
        }),
      ).toBeTruthy();
    }
  },
);

test("a desktop banner releases the queue when its visible reply loses focus during history verification", async () => {
  const { account } = publishedConversation("Source message");
  const readThreadPage = account.readThreadPage.getMockImplementation();
  if (!readThreadPage) throw Error("Missing thread history fixture");
  const held = deferred();
  account.readThreadPage.mockImplementation(async (query) => {
    await held.promise;
    return readThreadPage(query);
  });
  const nativeFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  act(() => {
    queue.push({
      id: "first",
      href: href(reply.id),
      recipient: { serverUrl: base, userId: user },
    });
    wake?.();
  });
  await waitFor(() => {
    expect(account.readThreadPage).toHaveBeenCalled();
    expect((document.activeElement as HTMLElement).dataset.postId).toBe(
      reply.id,
    );
  });
  const editor = await screen.findByRole("textbox", {
    name: "Reply in thread…",
  });
  act(() => editor.focus());
  nativeFocus.mockReturnValue(true);
  fireEvent.focus(window);
  await act(
    async () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
  );
  expect(acks).toEqual([]);
  expect(document.activeElement).toBe(editor);
  act(() => enqueue("next", href(root.id)));
  await act(async () => held.resolve());
  await waitFor(() =>
    expect(acks).toEqual([
      { id: "first", row: undefined, thread: false },
      { id: "next", row: root.id, thread: false },
    ]),
  );
  expect(screen.queryByText(/The linked message is waiting/)).toBeNull();
});

test("opening another timeline thread during a reply history check lets the next link proceed", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account, source } = publishedConversation("Another timeline thread");
  await openSyntheticDesign();
  const alternateOpener = () => {
    const row = document.querySelector<HTMLElement>(
      `[data-post-id="${source.id}"]`,
    );
    if (!row) throw Error("Missing the alternate thread");
    return within(row).getByRole("button", { name: "Open thread" });
  };
  await waitFor(alternateOpener);
  const readThreadPage = account.readThreadPage.getMockImplementation();
  if (!readThreadPage) throw Error("Missing thread history fixture");
  let releaseHistory: (() => void) | undefined;
  account.readThreadPage.mockImplementation(async (query) => {
    if (query.rootId === root.id) {
      await new Promise<void>((resolve) => {
        releaseHistory = resolve;
      });
      return readThreadPage(query);
    }
    return {
      kind: "page",
      root: { ...source, messageSource: undefined, rootId: "", deleteAt: 0 },
      replies: [],
      next: null,
    };
  });
  const nativeFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  act(() => enqueue("first", href(reply.id)));
  await waitFor(() => expect(releaseHistory).toBeTypeOf("function"));
  fireEvent.click(await waitFor(alternateOpener));
  await act(async () => releaseHistory?.());
  act(() => enqueue("next", href(root.id)));
  nativeFocus.mockReturnValue(true);
  fireEvent.focus(window);
  await waitForPostActions();
  expect(acks).toEqual([]);
  expect(account.readPostDestination.mock.calls.map(([id]) => id)).toEqual([
    reply.id,
  ]);
  closeLink();
  await waitFor(() =>
    expect(acks.map(({ id }) => id)).toEqual(["first", "next"]),
  );
  expect(acks[1]?.row).toBe(root.id);
});

test("losing the position before acknowledging a system post offers an explicit retry", async () => {
  visible = false;
  queue.push({ id: "1", href: href(root.id) });
  const { account } = boot();
  await waitFor(() =>
    expect((document.activeElement as HTMLElement).dataset.postId).toBe(
      root.id,
    ),
  );
  const pane = (document.activeElement as HTMLElement).closest(
    ".timeline-scroll",
  );
  if (!pane) throw Error("Expected a channel timeline");
  // Lose the established offscreen position before the system acknowledges it.
  await waitFor(() => expect(pane.scrollTop).toBeGreaterThan(0));
  Object.defineProperties(pane, {
    clientHeight: { value: 500 },
    scrollHeight: { value: 1200 },
  });
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  visible = true;
  account.readChannelWindow.mockResolvedValue(null);
  act(() => account.notifyChannelHistoryChanged(design));
  await screen.findByText(/Couldn’t open the linked message/);
  expect(acks).toHaveLength(0);
  closeLink();
  await waitFor(() => expect(queue).toHaveLength(0));
});

test.each(["Cancel", "Close", "the native cancel event"] as const)(
  "declining private membership with %s dismisses just this delivery and preserves its old draft",
  async (action) => {
    queue.push({ id: "1", href: href(root.id) });
    const { account, targetInfo } = boot();
    account.readPostDestination.mockResolvedValue({
      ...targetInfo,
      channel: { ...targetInfo.channel, kind: "P", joined: false },
    });
    const dialog = await screen.findByRole("dialog", {
      name: "Join the private channel?",
    });
    expect(acks).toHaveLength(0);
    if (action === "the native cancel event")
      fireEvent(dialog, new Event("cancel", { cancelable: true }));
    else fireEvent.click(within(dialog).getByRole("button", { name: action }));
    await waitFor(() => expect(queue).toHaveLength(0));
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
    expect(
      (
        await screen.findByRole<HTMLTextAreaElement>("textbox", {
          name: "Message #Home…",
        })
      ).value,
    ).toBe("Original unfinished draft");
  },
);

test("a device launch error lets the user release the queued link", async () => {
  queue.push({ id: "launch", href: href(root.id) });
  const { account } = fixture({
    launch: async () => {
      throw new Error("Unavailable startup storage");
    },
  });
  await screen.findByRole("alert");
  const decline = screen.getByRole("button", {
    name: "Don’t open this link",
  });
  expect(account.readPostDestination).not.toHaveBeenCalled();
  fireEvent.click(decline);
  await waitFor(() => expect(acks.map(({ id }) => id)).toEqual(["launch"]));
});

test("a routed cold link can be declined while the device account is still loading", async () => {
  queue.push({ id: "first", href: href(reply.id) });
  const held = deferred();
  const launch = vi.fn(async () => {
    await held.promise;
    return {
      status: "ready" as const,
      serverUrl: base,
      userId: user,
      installations: saved,
    };
  });
  const { account } = fixture({ launch });
  await waitFor(() =>
    expect(
      vi.mocked(useSystemPermalink).mock.results.at(-1)?.value.request
        ?.deliveryId,
    ).toBe("first"),
  );
  expect(launch).toHaveBeenCalledOnce();
  expect(screen.getByText("Opening Ummka…")).toBeTruthy();
  act(() => enqueue("next", href(root.id)));
  closeLink();
  await waitFor(() =>
    expect(
      vi.mocked(useSystemPermalink).mock.results.at(-1)?.value.request
        ?.deliveryId,
    ).toBe("next"),
  );
  expect(acks.map(({ id }) => id)).toEqual(["first"]);
  expect(account.readPostDestination).not.toHaveBeenCalled();
  await act(async () => held.resolve());
  await waitFor(() =>
    expect(acks.map(({ id }) => id)).toEqual(["first", "next"]),
  );
  expect(acks[1]?.row).toBe(root.id);
});

test("a failed launch after changing servers presents one decline", async () => {
  saved.push(nested);
  sessions.set(nested, user);
  fixture({
    launch: async () => {
      if (selected === nested)
        throw Error("Unavailable storage on the linked server");
      return {
        status: "ready",
        serverUrl: base,
        userId: user,
        installations: saved,
      };
    },
  });
  await screen.findByRole("textbox", { name: "Message #Home…" });
  act(() => enqueue("another", href(reply.id, nested)));
  await screen.findByText(/Couldn’t read or save this device’s account data/);
  expect(selected).toBe(nested);
  expect(
    screen.getAllByRole("button", { name: "Don’t open this link" }),
  ).toHaveLength(1);
  closeLink();
  await waitFor(() => expect(acks.map(({ id }) => id)).toEqual(["another"]));
});

test("a startup directory error lets a user decline the queued link", async () => {
  queue.push({ id: "first", href: href(root.id) });
  const { account } = boot();
  account.readJoinedTeams.mockRejectedValueOnce(
    new TypeError("directory offline"),
  );
  await screen.findByRole("alert");
  expect(account.readPostDestination).not.toHaveBeenCalled();
  closeLink();
  await waitFor(() => expect(acks.map(({ id }) => id)).toEqual(["first"]));
});

test.each([
  "empty directory",
  "no selected team",
  "cached teams refreshing",
  "team directory loading",
] as const)(
  "startup with $0 lets a pending lookup release the next link",
  async (state) => {
    queue.push({ id: "first", href: href(root.id) });
    const { account } = boot({ initialTeam: null });
    if (state === "empty directory")
      account.readJoinedTeams.mockResolvedValue({
        teams: [],
        selectedTeam: null,
      });
    if (state === "cached teams refreshing") {
      account.refreshJoinedTeams.mockImplementationOnce(
        () => new Promise<never>(() => undefined),
      );
    }
    if (state === "team directory loading") {
      account.readJoinedTeams.mockImplementationOnce(
        () => new Promise<never>(() => undefined),
      );
    }
    account.readPostDestination.mockImplementationOnce(
      () => new Promise<never>(() => undefined),
    );
    if (state === "cached teams refreshing")
      await waitFor(() =>
        expect(account.refreshJoinedTeams).toHaveBeenCalledOnce(),
      );
    if (state === "empty directory") {
      await screen.findByText(
        "You haven’t joined any teams on this server yet.",
      );
    } else {
      await screen.findByRole("heading", { name: "Choose a team" });
      expect(
        screen.queryByText("You haven’t joined any teams on this server yet."),
      ).toBeNull();
    }
    const decline = await screen.findByRole("button", {
      name: "Don’t open this link",
    });
    if (state === "team directory loading") {
      expect(account.readJoinedTeams).toHaveBeenCalledOnce();
      await waitFor(() =>
        expect(
          vi.mocked(useSystemPermalink).mock.results.at(-1)?.value.request
            ?.deliveryId,
        ).toBe("first"),
      );
    } else {
      await waitFor(() =>
        expect(account.readPostDestination).toHaveBeenCalledOnce(),
      );
    }
    act(() => enqueue("next", href(reply.id)));
    expect(acks).toEqual([]);
    fireEvent.click(decline);
    if (state === "team directory loading") {
      await waitFor(() =>
        expect(
          vi.mocked(useSystemPermalink).mock.results.at(-1)?.value.request
            ?.deliveryId,
        ).toBe("next"),
      );
      expect(account.readPostDestination).not.toHaveBeenCalled();
    } else {
      await waitFor(() =>
        expect(
          account.readPostDestination.mock.calls.map(([id]) => id),
        ).toEqual([root.id, reply.id]),
      );
    }
    expect(acks[0]?.id).toBe("first");
  },
);

test.skipIf(isMobile).each(["system", "published"] as const)(
  "copy feedback gets space while a %s link error is open",
  async (source) => {
    const user = userEvent.setup();
    const { account } = boot();
    const cached = account.readChannelWindow.getMockImplementation();
    account.readChannelWindow.mockImplementation(async (request) => ({
      ...(await cached?.(request)),
      posts: [
        {
          ...root,
          channelId: home,
          message:
            source === "published"
              ? `[Open Threads](${unsupported})`
              : root.message,
        },
      ],
      firstInaccessiblePostTime: 0,
      newer: { kind: "end" },
      older: { kind: "end" },
    }));
    const opener = await screen.findAllByRole("button", {
      name: /^Message actions/,
    });
    const viewport = document.documentElement;
    const height = vi
      .spyOn(viewport, "clientHeight", "get")
      .mockReturnValue(1600);
    if (source === "published") {
      fireEvent.click(
        await screen.findByRole("link", { name: "Open Threads" }),
      );
      await screen.findByText("This type of link is not supported yet.");
    } else {
      account.readPostDestination.mockRejectedValueOnce(
        new TypeError("offline"),
      );
      act(() => enqueue("failed", href(root.id)));
      await screen.findByText(/Couldn’t open the linked message/);
    }
    measureFeedbackSafeArea();
    const notice = document.querySelector(
      ".workspace-feedback[data-actionable]",
    );
    if (!notice) throw Error("Missing link feedback");
    Object.defineProperty(notice, "scrollHeight", { value: 80 });
    fireEvent.click(opener[0]);
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    const result = await screen.findByText("Message link copied.");
    expect(
      result.closest(".workspace-feedback")?.getAttribute("data-shown"),
    ).toBe("true");
    await waitFor(() => {
      expect(
        viewport.style.getPropertyValue("--actionable-feedback-offset"),
      ).toBe("504px");
      expect(
        viewport.style.getPropertyValue("--actionable-feedback-brief-space"),
      ).toBe("504px");
    });
    expect(viewport.hasAttribute("data-actionable-feedback")).toBe(false);
    const composer = document.querySelector(".channels-panes .draft-wrap");
    const confirmation = result.closest(".workspace-feedback");
    if (!composer || !confirmation)
      throw Error("Missing the composer or its feedback");
    Object.defineProperty(notice, "getBoundingClientRect", {
      value: () => new DOMRect(16, 8, 358, 64),
    });
    Object.defineProperty(composer, "getBoundingClientRect", {
      value: () => new DOMRect(12, 88, 366, 235),
    });
    Object.defineProperty(confirmation, "getBoundingClientRect", {
      value: () => new DOMRect(110, 288, 170, 31),
    });
    height.mockReturnValue(335);
    fireEvent.scroll(screen.getByRole("region", { name: "Channel messages" }));
    expect(viewport.hasAttribute("data-paired-feedback")).toBe(true);
    expect(
      viewport.style.getPropertyValue("--actionable-feedback-brief-space"),
    ).toBe("0px");
    const bottom =
      335 -
      Number.parseFloat(viewport.style.getPropertyValue("--feedback-inset"));
    expect(bottom).toBeLessThan(composer.getBoundingClientRect().top);
    expect(
      screen.getByRole("button", { name: "Don’t open this link" }),
    ).toBeTruthy();
    if (source === "system")
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    closeLink();
    expect(
      document.documentElement.style.getPropertyValue(
        "--actionable-feedback-offset",
      ),
    ).toBe("");
    expect(
      viewport.style.getPropertyValue("--actionable-feedback-brief-space"),
    ).toBe("");
    expect(viewport.hasAttribute("data-paired-feedback")).toBe(false);
    expect(screen.getByText("Message link copied.")).toBe(result);
  },
);

test("link recovery clears a compact reply composer opened from the timeline", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: true }),
  );
  const { account } = publishedConversation("Ordinary channel message");
  account.readStoredCommandCatalog.mockResolvedValue(
    ["header", "health", "hello", "helm", "help", "here"].map((trigger) => ({
      trigger,
      autoComplete: true,
    })),
  );
  await openSyntheticDesign();
  const post = await waitFor(() => {
    const row = document.querySelector<HTMLElement>(
      `[data-post-id="${root.id}"]`,
    );
    if (!row) throw Error("Missing timeline post");
    return row;
  });
  fireEvent.click(
    await within(post).findByRole("button", { name: "Open thread" }),
  );
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  account.readPostDestination.mockRejectedValueOnce(new TypeError("offline"));
  act(() => enqueue("failed", href(root.id)));
  await screen.findByText(/Couldn’t open the linked message/);
  expect(
    document.documentElement.hasAttribute("data-actionable-feedback"),
  ).toBe(false);
  fireEvent.change(draft, { target: { value: "Keep typing a reply" } });
  expect(draft.value).toBe("Keep typing a reply");
  const editor = draft.closest(".draft-box");
  const viewport = draft.closest(".channels-pane-body");
  if (!editor || !viewport) throw Error("Missing reply layout");
  Object.defineProperty(viewport, "getBoundingClientRect", {
    value: () => new DOMRect(0, 100, 390, 105),
  });
  let editorTop = 144;
  Object.defineProperty(editor, "getBoundingClientRect", {
    value: () => new DOMRect(12, editorTop, 366, 60),
  });
  act(() => draft.focus());
  fireEvent.change(draft, { target: { value: "/he" } });
  const commands = await screen.findByRole("listbox", {
    name: "Composer suggestions",
  });
  expect(commands.style.getPropertyValue("--draft-command-space")).toBe("60px");
  expect(commands.style.getPropertyValue("--draft-command-shift")).toBe("20px");
  editorTop = 260;
  fireEvent.scroll(viewport);
  expect(commands.style.getPropertyValue("--draft-command-space")).toBe(
    "105px",
  );
  expect(commands.style.getPropertyValue("--draft-command-shift")).toBe(
    "-51px",
  );
  editorTop = 78;
  fireEvent.scroll(viewport);
  expect(commands.style.getPropertyValue("--draft-command-shift")).toBe("86px");
  const options = within(commands).getAllByRole("option");
  expect(options).toHaveLength(6);
  fireEvent.click(options[5]);
  expect(draft.value).toBe("/here ");
  fireEvent.change(draft, { target: { value: "/nope" } });
  const validation = await screen.findByText("Command “/nope” was not found.", {
    selector: ".draft-command-missing span",
  });
  const hint = validation.closest<HTMLElement>(".draft-command-popup");
  expect(hint?.style.getPropertyValue("--draft-command-space")).toBe("60px");
  expect(hint?.style.getPropertyValue("--draft-command-shift")).toBe("86px");
  expect(acks).toEqual([]);
  closeLink();
  await waitFor(() => expect(acks.map(({ id }) => id)).toEqual(["failed"]));
});

test("link recovery keeps compact channel command options inside a scrolled workspace", async () => {
  const { account } = boot();
  account.readStoredCommandCatalog.mockResolvedValue(
    ["header", "health", "hello", "helm", "help", "here"].map((trigger) => ({
      trigger,
      autoComplete: true,
    })),
  );
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Home…",
  });
  const editor = draft.closest(".draft-box");
  const conversation = draft.closest(".channels-conversation");
  const panes = draft.closest(".channels-panes");
  const history = conversation?.querySelector(".channels-conversation-body");
  if (!editor || !conversation || !panes || !history)
    throw Error("Missing channel layout");
  let offset = 0;
  Object.defineProperty(panes, "getBoundingClientRect", {
    value: () => new DOMRect(0, 46, 390, 278),
  });
  Object.defineProperty(conversation, "getBoundingClientRect", {
    value: () => new DOMRect(0, 46 - offset, 390, 378),
  });
  Object.defineProperty(history, "getBoundingClientRect", {
    value: () => new DOMRect(0, 100 - offset, 390, 20),
  });
  Object.defineProperty(editor, "getBoundingClientRect", {
    value: () => new DOMRect(12, 120 - offset, 366, 260),
  });
  account.readPostDestination.mockRejectedValueOnce(new TypeError("offline"));
  act(() => enqueue("failed", href(root.id)));
  await screen.findByText(/Couldn’t open the linked message/);
  act(() => draft.focus());
  fireEvent.change(draft, { target: { value: "/he" } });
  const commands = await screen.findByRole("listbox", {
    name: "Composer suggestions",
  });
  offset = 100;
  fireEvent.scroll(panes);
  expect(commands.style.getPropertyValue("--draft-command-space")).toBe("60px");
  expect(commands.style.getPropertyValue("--draft-command-shift")).toBe("90px");
  const options = within(commands).getAllByRole("option");
  expect(options).toHaveLength(6);
  fireEvent.click(options[0]);
  expect(draft.value).toBe("/header ");
  expect(acks).toEqual([]);
  closeLink();
  await waitFor(() => expect(acks.map(({ id }) => id)).toEqual(["failed"]));
});

test("a permalink waits for preferences despite a failed sidebar refresh", async () => {
  queue.push({ id: "room", href: href(root.id) });
  const { account } = boot();
  const readSettings = account.readWorkspaceSettings.getMockImplementation();
  if (!readSettings) throw Error("Missing workspace settings fixture");
  let releaseSettings: (() => void) | undefined;
  account.readWorkspaceSettings.mockImplementation(async () => {
    await new Promise<void>((resolve) => {
      releaseSettings = resolve;
    });
    return readSettings();
  });
  account.refreshTeamSidebar.mockRejectedValue(
    new TypeError("sidebar offline"),
  );
  await waitFor(() => {
    expect(releaseSettings).toBeTypeOf("function");
    expect(account.refreshTeamSidebar).toHaveBeenCalled();
    expect(account.readPostAnchor).toHaveBeenCalled();
  });
  await act(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  expect(
    screen.queryByRole("complementary", { name: "Message link" }),
  ).toBeNull();
  expect(acks).toEqual([]);
  await act(async () => releaseSettings?.());
  await waitFor(() => expect(acks[0]?.row).toBe(root.id));
});

test("a workspace settings failure lets the pending permalink queue advance", async () => {
  queue.push({ id: "first", href: href(root.id) });
  const { account } = boot();
  account.readWorkspaceSettings.mockRejectedValue(
    new TypeError("storage unavailable"),
  );
  await screen.findByText(/Couldn’t open the linked message/);
  expect(account.readPostDestination.mock.calls.map(([id]) => id)).toEqual([
    root.id,
  ]);
  act(() => enqueue("next", href(reply.id)));
  expect(acks).toEqual([]);
  closeLink();
  await waitFor(() =>
    expect(account.readPostDestination.mock.calls.map(([id]) => id)).toEqual([
      root.id,
      reply.id,
    ]),
  );
  expect(acks.map(({ id }) => id)).toEqual(["first"]);
});

test("cached network failure requires an explicit retry", async () => {
  queue.push({ id: "1", href: href(root.id) });
  const { account } = boot();
  account.readPostDestination.mockRejectedValueOnce(new TypeError("offline"));
  await screen.findByText(/Couldn’t open the linked message/);
  expect(acks).toEqual([]);
  expect(account.readPostAnchor).not.toHaveBeenCalled();
  fireEvent.click(
    within(
      screen.getByRole("complementary", { name: "Message link" }),
    ).getByRole("button", { name: "Try again" }),
  );
  await waitFor(() => expect(acks[0]?.row).toBe(root.id));
  expect(account.readPostAnchor).toHaveBeenCalledTimes(1);
});
test("a post with an authoritative team opens before a first team has been selected", async () => {
  queue.push({ id: "1", href: href(root.id) });
  const { account } = boot({ initialTeam: null, cross: true });
  await waitFor(() => expect(acks[0]?.row).toBe(root.id));
  expect(account.selectJoinedTeam).toHaveBeenCalledWith(summer);
});
test("a direct post keeps its delivery until the user chooses a team", async () => {
  queue.push({ id: "1", href: href(root.id) });
  const { account } = boot({ initialTeam: null, direct: true });
  account.readPostDestination.mockResolvedValue({
    postId: root.id,
    channel: { id: design, kind: "D", displayName: "", joined: true },
    team: null,
  });
  const button = await screen.findByRole("button", { name: "Winter" });
  expect(acks).toEqual([]);
  expect(account.readPostAnchor).not.toHaveBeenCalled();
  fireEvent.click(button);
  await waitFor(() => expect(acks[0]?.row).toBe(root.id));
  expect(account.selectJoinedTeam).toHaveBeenCalledWith(winter);
});
test("missing retained installation never routes to its parent", async () => {
  queue.push({ id: "1", href: href(root.id, nested) });
  vi.mocked(getCurrentAccountId).mockImplementationOnce(async () => {
    saved = [base];
    return otherUser;
  });
  const { account } = boot();
  await screen.findByText(/message is unavailable/i);
  expect(account.readPostAnchor).not.toHaveBeenCalled();
  expect(selected).toBe(base);
  closeLink();
  await waitFor(() => expect(queue).toHaveLength(0));
});
test("a pending post read stays silent and lets the next same URL complete in order", async () => {
  queue.push(
    { id: "1", href: href(root.id) },
    { id: "2", href: href(root.id) },
  );
  const { account, targetInfo } = boot();
  let release!: (value: typeof targetInfo) => void;
  account.readPostDestination.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await waitFor(() =>
    expect(account.readPostDestination).toHaveBeenCalledOnce(),
  );
  expect(
    screen.queryByRole("complementary", { name: "Message link" }),
  ).toBeNull();
  expect(acks).toEqual([]);
  await act(async () => release(targetInfo));
  await waitFor(() =>
    expect(acks.map(({ id, row }) => [id, row])).toEqual([
      ["1", root.id],
      ["2", root.id],
    ]),
  );
});
test.skipIf(targetPlatform === "linux")(
  "a saved server with a pending link keeps sign-in and dismissal in the same card",
  async () => {
    saved = [base];
    sessions.delete(base);
    queue.push({ id: "1", href: href(root.id) });
    vi.mocked(inspectInstallation).mockResolvedValueOnce({
      serverUrl: base,
      siteName: "Winter",
      version: "10.10.1",
      passwordIdentifiers: [],
      ssoProviders: ["gitlab"],
      guestMagicLink: false,
    });
    let cancelBrowser!: (error: unknown) => void;
    vi.mocked(signInWithBrowser).mockImplementationOnce(
      (_url, _provider, started) =>
        new Promise((_resolve, reject) => {
          cancelBrowser = reject;
          started("browser-fixture");
        }),
    );
    vi.mocked(cancelBrowserSignIn).mockImplementationOnce(async () => {
      cancelBrowser({ kind: "browser", cause: "cancelled" });
      return true;
    });
    const { account } = boot();
    const linkTitle = await screen.findByRole("heading", {
      name: "Sign in to open the message",
    });
    const form = within(screen.getByRole("main"));
    const linkedProvider = () =>
      form.getByRole("button", { name: "Sign in with GitLab" });
    expect(form.getByText(new URL(base).host)).toBeTruthy();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Change server address" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Another server" })).toBeNull();
    expect(document.activeElement).toBe(
      isMobile ? linkTitle : linkedProvider(),
    );

    fireEvent.click(linkedProvider());
    expect(signInWithBrowser).toHaveBeenCalledWith(
      base,
      "gitlab",
      expect.any(Function),
      "en",
    );
    expect(document.activeElement).toBe(
      form.getByRole("heading", { name: "Continue in your browser" }),
    );
    fireEvent.click(form.getByRole("button", { name: "Cancel sign-in" }));
    await form.findByText("Sign-in canceled");
    const canceled = within(form.getByRole("status"));
    expect(canceled.getByText("Sign-in canceled")).toBeTruthy();
    expect(
      canceled.getByText("The message will still open when you sign in."),
    ).toBeTruthy();
    expect(cancelBrowserSignIn).toHaveBeenCalledWith("browser-fixture");
    expect(acks).toEqual([]);
    expect(account.readPostDestination).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(
      isMobile
        ? form.getByRole("heading", { name: "Sign in to open the message" })
        : linkedProvider(),
    );

    fireEvent.click(form.getByRole("button", { name: "Don’t open this link" }));
    await waitFor(() => expect(acks.map((entry) => entry.id)).toEqual(["1"]));
    const regularHeading = form.getByRole("heading", { name: "Sign in again" });
    expect(document.activeElement).toBe(
      isMobile ? regularHeading : linkedProvider(),
    );
    expect(
      screen.queryByRole("button", { name: "Change server address" }),
    ).toBeNull();
    expect(form.getByRole("button", { name: "Another server" })).toBeTruthy();
    expect(
      form.queryByText("The message will still open when you sign in."),
    ).toBeNull();
    expect(selected).toBe(base);
  },
);

const desktopPassword = targetPlatform === "linux";
const signInButton = {
  name: desktopPassword ? "Email" : "Sign in with GitLab",
};
function acceptCurrentLogin(installation: string, userId: string) {
  function signedIn() {
    sessions.set(installation, userId);
    return userId;
  }
  if (desktopPassword) {
    vi.mocked(presentPasswordSignIn).mockImplementationOnce(async () => ({
      status: "signed_in",
      user_id: signedIn(),
      keyboard_navigation: false,
    }));
  } else {
    vi.mocked(signInWithBrowser).mockImplementationOnce(
      async (_url, _provider, started) => {
        started("signed-link-fixture");
        return signedIn();
      },
    );
  }
}
function signInForPendingPost(options: Parameters<typeof boot>[0] = {}) {
  sessions.delete(base);
  queue.push({ id: "first", href: href(root.id) });
  vi.mocked(inspectInstallation).mockResolvedValue({
    serverUrl: base,
    siteName: "Winter",
    version: "10.10.1",
    passwordIdentifiers: desktopPassword ? ["email"] : [],
    ssoProviders: ["gitlab"],
    guestMagicLink: false,
  });
  acceptCurrentLogin(base, user);
  return boot(options);
}

async function openSignInForPost() {
  const provider = await screen.findByRole("button", signInButton);
  fireEvent.click(provider);
  return screen.findByRole("heading", { name: "Opening the message" });
}

test("successful linked sign-in shows one stage until the exact post can open", async () => {
  const { account, targetInfo } = signInForPendingPost({ initialTeam: winter });
  let release!: (value: typeof targetInfo) => void;
  account.readPostDestination.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const heading = await openSignInForPost();
  await waitFor(() => expect(release).toBeTypeOf("function"));
  expect(document.activeElement).toBe(heading);
  expect(screen.getByRole("status").textContent).toBe("Waiting for the server");
  expect(screen.getByText(tooltipText(base)).textContent).toBe("example.test");
  expect(screen.getByText("Winter")).toBeTruthy();
  expect(
    document.querySelector(".workspace-feedback[data-actionable]"),
  ).toBeNull();
  expect(screen.queryByRole("heading", { name: "Choose a team" })).toBeNull();
  expect(account.readPostAnchor).not.toHaveBeenCalled();
  expect(acks).toEqual([]);
  await act(async () => release(targetInfo));
  await waitFor(() =>
    expect(acks).toEqual([{ id: "first", row: root.id, thread: false }]),
  );
  expect(
    screen.queryByRole("heading", { name: "Opening the message" }),
  ).toBeNull();
});

test("dismissing a signed opening preserves sign-in, discards its late reply and allows the next delivery", async () => {
  const { account, targetInfo } = signInForPendingPost({ initialTeam: null });
  let release!: (value: typeof targetInfo) => void;
  account.readPostDestination.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await openSignInForPost();
  await waitFor(() => expect(release).toBeTypeOf("function"));
  fireEvent.click(screen.getByRole("button", { name: "Don’t open this link" }));
  await screen.findByRole("heading", { name: "Choose a team" });
  expect(sessions.get(base)).toBe(user);
  await act(async () => release(targetInfo));
  expect(account.readPostAnchor).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(acks).toEqual([{ id: "first", row: undefined, thread: false }]),
  );
  act(() => enqueue("next", href(reply.id)));
  await waitFor(() => expect(acks.at(-1)?.row).toBe(reply.id));
  expect(acks.map(({ id }) => id)).toEqual(["first", "next"]);
  expect(
    desktopPassword ? presentPasswordSignIn : signInWithBrowser,
  ).toHaveBeenCalledOnce();
});

test("offline startup keeps the outbox read when the selected channel history arrives first", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const { account } = boot();
  const history = deferred();
  const first = deferred();
  const later = deferred();
  const pending: PendingPost = {
    sequence: 1,
    pendingId: "saved-outgoing",
    channelId: home,
    rootId: null,
    message: "Send not confirmed before shutdown",
    createdAt: 456,
    previousLogin: false,
    confirmedPostId: null,
    attempt: 1,
    files: [],
    refusal: null,
  };
  account.readChannelWindow.mockImplementation(async () => {
    await history.promise;
    return {
      posts: [
        { ...root, channelId: home, message: "Published before shutdown" },
      ],
      newer: { kind: "end" },
      older: { kind: "end" },
      firstInaccessiblePostTime: 0,
    };
  });
  account.readPendingPosts
    .mockImplementationOnce(async () => {
      await first.promise;
      return [pending];
    })
    .mockImplementation(async () => {
      await later.promise;
      return [pending];
    });
  Object.assign(account, {
    getOutgoingPostState: (post: PendingPost) =>
      outgoingRowState(post, undefined, false),
  });
  await waitFor(() => expect(account.readPendingPosts).toHaveBeenCalledOnce());
  await act(async () => history.resolve());
  expect(screen.getByText("Published before shutdown")).toBeTruthy();
  expect(
    screen.getByRole("region", { name: "Channel messages" }).dataset.latest,
  ).toBe("true");

  await act(async () => first.resolve());
  expect(
    screen.getByText(pending.message).closest("article")?.dataset.postId,
  ).toBe(pending.pendingId);
  expect(account.readPendingPosts).toHaveBeenCalledOnce();
  expect(account.refreshChannelHistory).not.toHaveBeenCalled();
});

test("offline signed opening retries the same pending delivery only after the user acts", async () => {
  let online = true;
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  const { account, targetInfo } = signInForPendingPost();
  let release!: (value: typeof targetInfo) => void;
  account.readPostDestination.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await openSignInForPost();
  await waitFor(() => expect(release).toBeTypeOf("function"));
  online = false;
  act(() => window.dispatchEvent(new Event("offline")));
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(document.activeElement).toBe(
    isMobile
      ? screen.getByRole("heading", { name: "Opening the message" })
      : retry,
  );
  expect(screen.getByRole("alert").textContent).toContain("You’re offline.");
  expect(
    screen.getByRole("button", { name: "Don’t open this link" }),
  ).toBeTruthy();
  expect(acks).toEqual([]);
  online = true;
  act(() => window.dispatchEvent(new Event("online")));
  await act(async () => release(targetInfo));
  expect(account.readPostDestination).toHaveBeenCalledTimes(1);
  expect(account.readPostAnchor).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await waitFor(() =>
    expect(acks).toEqual([{ id: "first", row: root.id, thread: false }]),
  );
  expect(
    account.readPostDestination.mock.calls.map(([postId]) => postId),
  ).toEqual([root.id, root.id]);
  expect(
    desktopPassword ? presentPasswordSignIn : signInWithBrowser,
  ).toHaveBeenCalledOnce();
});

test("changing accounts while opening a signed link prevents the old response from opening a post", async () => {
  const { account, targetInfo } = signInForPendingPost({ initialTeam: null });
  let release!: (value: typeof targetInfo) => void;
  let retire!: (cause: unknown) => void;
  account.readPostDestination.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  account.readSavedProfiles.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        retire = reject;
      }),
  );
  await openSignInForPost();
  await waitFor(() => expect(release).toBeTypeOf("function"));
  sessions.set(base, otherUser);
  await act(async () => retire("session_unavailable"));
  await screen.findByText(/linked message is waiting/);
  expect(openAccountRestConnection).toHaveBeenLastCalledWith(base, otherUser);
  await act(async () => release(targetInfo));
  expect(account.readPostAnchor).not.toHaveBeenCalled();
  expect(acks).toEqual([]);
});

test.each(["retry", "decline"] as const)(
  "a signed link shows a confirmed private join and never writes it again on %s",
  async (action) => {
    const { account, targetInfo } = signInForPendingPost();
    const pending = {
      ...targetInfo,
      channel: { ...targetInfo.channel, kind: "P" as const, joined: false },
    };
    account.readPostDestination
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(pending);
    const loaded = account.readChannelWindow.getMockImplementation();
    account.readChannelWindow.mockResolvedValue(null);
    account.refreshChannelHistory.mockRejectedValue(new TypeError("offline"));
    await openSignInForPost();
    fireEvent.click(
      await screen.findByRole("button", { name: "Join and open" }),
    );
    await screen.findByText("The message couldn’t open");
    expect(screen.getByRole("alert").textContent).toContain(
      "You joined the channel.",
    );
    expect(acks).toEqual([]);
    expect(account.changeOwnMembership).toHaveBeenCalledOnce();
    if (action === "retry") {
      const attempts = account.readPostDestination.mock.calls.length;
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await waitFor(() =>
        expect(account.readPostDestination).toHaveBeenCalledTimes(attempts + 1),
      );
      await screen.findByText("The message couldn’t open");
      expect(
        screen
          .getByRole("alert")
          .textContent?.match(/You joined the channel\./gu),
      ).toEqual(["You joined the channel."]);
      expect(account.changeOwnMembership).toHaveBeenCalledOnce();
      if (!loaded) throw Error("Missing history fixture");
      account.readChannelWindow.mockImplementation(loaded);
      account.refreshChannelHistory.mockResolvedValue(true);
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await waitFor(() =>
        expect(acks).toEqual([{ id: "first", row: root.id, thread: false }]),
      );
      account.readPostDestination.mockRejectedValueOnce("network");
      act(() => enqueue("next", href(reply.id)));
      const nextFailure = await screen.findByText(
        /Couldn’t open the linked message/,
      );
      expect(nextFailure.textContent).not.toContain("You joined the channel.");
      expect(acks.map(({ id }) => id)).toEqual(["first"]);
    } else {
      fireEvent.click(
        screen.getByRole("button", { name: "Don’t open this link" }),
      );
      await waitFor(() =>
        expect(acks).toEqual([{ id: "first", row: undefined, thread: false }]),
      );
      expect(sessions.get(base)).toBe(user);
    }
    expect(account.changeOwnMembership).toHaveBeenCalledOnce();
  },
);

test.each([false, true])(
  "declining a signed DM’s required team chooser releases its scope (%s)",
  async (queued) => {
    const { account, targetInfo } = signInForPendingPost({
      direct: true,
      initialTeam: null,
    });
    const direct = {
      postId: root.id,
      channel: {
        id: design,
        kind: "D" as const,
        displayName: "",
        joined: true,
      },
      team: null,
    };
    let release!: (value: typeof direct) => void;
    account.readPostDestination.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await openSignInForPost();
    await waitFor(() => expect(release).toBeTypeOf("function"));
    await act(async () => release(direct));
    await screen.findByRole("button", { name: "Summer" });
    expect(acks).toEqual([]);
    expect(account.readPostAnchor).not.toHaveBeenCalled();
    let next!: (value: typeof targetInfo) => void;
    if (queued) {
      account.readPostDestination.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            next = resolve;
          }),
      );
      act(() => enqueue("next", href(reply.id)));
    }
    fireEvent.click(
      screen.getByRole("button", { name: "Don’t open this link" }),
    );
    await waitFor(() =>
      expect(acks).toEqual([{ id: "first", row: undefined, thread: false }]),
    );
    expect(account.selectJoinedTeam).not.toHaveBeenCalled();
    if (queued) {
      await waitFor(() => expect(next).toBeTypeOf("function"));
      expect(screen.queryByRole("button", { name: "Summer" })).toBeNull();
      await act(async () =>
        next({
          ...targetInfo,
          postId: reply.id,
          team: { id: winter, kind: "O", displayName: "Winter", joined: true },
        }),
      );
      await waitFor(() => expect(acks.at(-1)?.row).toBe(reply.id));
      expect(acks.map(({ id }) => id)).toEqual(["first", "next"]);
    } else {
      expect(document.querySelector(".entry-first-team-options")).toBeTruthy();
    }
  },
);
test.skipIf(targetPlatform === "linux")(
  "cancelled SSO keeps the head until authentication on that installation",
  async () => {
    sessions.delete(nested);
    queue.push({ id: "1", href: href(root.id, nested) });
    vi.mocked(inspectInstallation).mockImplementation(async (serverUrl) => ({
      serverUrl,
      siteName: "Nested",
      version: "10.10.1",
      passwordIdentifiers: [],
      ssoProviders: ["gitlab"],
      guestMagicLink: false,
    }));
    vi.mocked(signInWithBrowser)
      .mockRejectedValueOnce({ kind: "browser", cause: "cancelled" })
      .mockImplementationOnce(async () => {
        sessions.set(nested, otherUser);
        return otherUser;
      });
    const { account } = boot();
    const linkedProvider = { name: "Sign in with GitLab" };
    fireEvent.click(await screen.findByRole("button", linkedProvider));
    await screen.findByRole("button", linkedProvider);
    expect(acks).toEqual([]);
    expect(account.readPostDestination).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", linkedProvider));
    await waitFor(() => expect(acks[0]?.row).toBe(root.id));
    expect(account.readPostAnchor).toHaveBeenCalledTimes(1);
    expect(vi.mocked(openAccountRestConnection)).toHaveBeenCalledWith(
      nested,
      otherUser,
    );
  },
);

test("choosing a neighboring installation leaves the original target pending until explicit continuation", async () => {
  sessions.delete(nested);
  queue.push({ id: "1", href: href(root.id, nested) });
  vi.mocked(inspectInstallation).mockImplementation(async (serverUrl) => ({
    serverUrl,
    siteName: "Fixture",
    version: "10.10.1",
    passwordIdentifiers: desktopPassword ? ["email"] : [],
    ssoProviders: ["gitlab"],
    guestMagicLink: false,
  }));
  acceptCurrentLogin(nested, otherUser);
  const { account } = boot();
  fireEvent.click(
    await screen.findByRole("button", { name: "Another server" }),
  );
  expect(
    screen.getByRole("heading", { name: "Servers on this device" }),
  ).toBeTruthy();
  const current = screen.getByRole("button", { current: true });
  expect(within(current).getByText(tooltipText(nested))).toBeTruthy();
  const neighbor = screen.getByText(tooltipText(base)).closest("button");
  if (!neighbor) throw Error("Missing saved installation");
  fireEvent.click(neighbor);
  await screen.findByRole("textbox", { name: "Message #Home…" });
  expect(invoke).toHaveBeenCalledWith("select_installation", {
    serverUrl: base,
  });
  expect(invoke).not.toHaveBeenCalledWith(
    "connect_installation",
    expect.anything(),
  );
  expect(acks).toEqual([]);
  expect(account.readPostAnchor).not.toHaveBeenCalled();
  fireEvent.click(
    within(
      screen.getByRole("complementary", { name: "Message link" }),
    ).getByRole("button", { name: "Try again" }),
  );
  fireEvent.click(await screen.findByRole("button", signInButton));
  await waitFor(() => expect(acks[0]?.row).toBe(root.id));
  expect(account.readPostDestination).toHaveBeenCalledTimes(1);
});

test("Back returns from the empty add form and the saved-server list with focus restored", async () => {
  sessions.delete(base);
  queue.push({ id: "1", href: href(root.id) });
  vi.mocked(inspectInstallation).mockResolvedValueOnce({
    serverUrl: base,
    siteName: "Fixture",
    version: "10.10.1",
    passwordIdentifiers: [],
    ssoProviders: ["gitlab"],
    guestMagicLink: false,
  });
  boot();
  const open = { name: "Another server" };
  const add = { name: "Add server" };
  fireEvent.click(await screen.findByRole("button", open));
  const title = screen.getByRole("heading", { name: "Servers on this device" });
  const current = screen.getByRole("button", { current: true });
  expect(document.activeElement).toBe(isMobile ? title : current);
  fireEvent.click(current);
  expect(document.activeElement).toBe(screen.getByRole("button", open));
  fireEvent.click(screen.getByRole("button", open));
  fireEvent.click(screen.getByRole("button", add));
  const address = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Server address",
  });
  expect(address.value).toBe("");
  expect(document.activeElement).toBe(
    isMobile
      ? screen.getByRole("heading", { name: "Connect your Mattermost server" })
      : address,
  );
  pressBack();
  expect(document.activeElement).toBe(screen.getByRole("button", add));
  pressBack();
  expect(document.activeElement).toBe(screen.getByRole("button", open));
  expect(vi.mocked(inspectInstallation)).toHaveBeenCalledTimes(1);
  expect(invoke).not.toHaveBeenCalledWith(
    "select_installation",
    expect.anything(),
  );
  expect(acks).toEqual([]);
});

test("a failed saved-server choice leaves the picker and pending link available", async () => {
  sessions.delete(base);
  queue.push({ id: "1", href: href(root.id) });
  vi.mocked(inspectInstallation).mockResolvedValueOnce({
    serverUrl: base,
    siteName: "Fixture",
    version: "10.10.1",
    passwordIdentifiers: [],
    ssoProviders: ["gitlab"],
    guestMagicLink: false,
  });
  const native = vi.mocked(invoke).getMockImplementation();
  if (!native) throw Error("Missing registry fixture");
  let rejectSelection!: () => void;
  let choices = 0;
  vi.mocked(invoke).mockImplementation(async (command, args, options) => {
    if (command === "select_installation") {
      choices++;
      await new Promise<void>((_resolve, reject) => {
        rejectSelection = () => reject("storage_unavailable");
      });
    }
    return native(command, args, options);
  });
  const { account } = boot();
  fireEvent.click(
    await screen.findByRole("button", { name: "Another server" }),
  );
  const neighbor = screen.getByText(tooltipText(nested)).closest("button");
  if (!neighbor) throw Error("Missing saved installation");
  fireEvent.click(neighbor);
  fireEvent.click(neighbor);
  fireEvent.click(screen.getByRole("button", { name: "Add server" }));
  pressBack();
  await waitFor(() => expect(rejectSelection).toBeTypeOf("function"));
  await act(async () => rejectSelection());
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /switch servers/,
  );
  expect(choices).toBe(1);
  expect(selected).toBe(base);
  expect(acks).toEqual([]);
  expect(account.readPostDestination).not.toHaveBeenCalled();
  pressBack();
  expect(
    screen.getByRole("heading", { name: "Sign in to open the message" }),
  ).toBeTruthy();
});
test("Add server submits through the existing address form without consuming the link", async () => {
  sessions.delete(base);
  queue.push({ id: "1", href: href(root.id) });
  vi.mocked(inspectInstallation).mockImplementation(async (serverUrl) => ({
    serverUrl,
    siteName: "Fixture",
    version: "10.10.1",
    passwordIdentifiers: [],
    ssoProviders: ["gitlab"],
    guestMagicLink: false,
  }));
  const { account } = boot();
  fireEvent.click(
    await screen.findByRole("button", { name: "Another server" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Add server" }));
  const third = `${base}/third`;
  fireEvent.change(screen.getByRole("textbox", { name: "Server address" }), {
    target: { value: third },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByText(
    targetPlatform === "linux"
      ? "Not yet available in Ummka for Linux"
      : "Sign in with GitLab",
  );
  expect(selected).toBe(third);
  expect(invoke).toHaveBeenCalledWith("connect_installation", {
    serverUrl: third,
  });
  expect(invoke).not.toHaveBeenCalledWith(
    "select_installation",
    expect.anything(),
  );
  expect(
    screen.queryByRole("heading", { name: "Sign in to open the message" }),
  ).toBeNull();
  expect(acks).toEqual([]);
  expect(account.readPostDestination).not.toHaveBeenCalled();
});

test("replacing the current user before resolution pauses until the new account explicitly resumes", async () => {
  queue.push({ id: "1", href: href(root.id) });
  vi.mocked(getCurrentAccountId).mockImplementationOnce(async () => {
    sessions.set(base, otherUser);
    return user;
  });
  const { account } = boot();
  const retry = await waitFor(() =>
    within(
      screen.getByRole("complementary", { name: "Message link" }),
    ).getByRole("button", { name: "Try again" }),
  );
  expect(account.readPostDestination).not.toHaveBeenCalled();
  expect(acks).toEqual([]);
  fireEvent.click(retry);
  await waitFor(() => expect(acks[0]?.row).toBe(root.id));
  expect(openAccountRestConnection).toHaveBeenCalledWith(base, otherUser);
});
test.each(["channel", "thread"] as const)(
  "a confirmed private membership stays visible when the linked %s cannot be displayed",
  async (target) => {
    visible = false;
    const post = target === "channel" ? root : reply;
    queue.push({ id: "1", href: href(post.id) });
    const { account, targetInfo } = boot();
    const pending = {
      ...targetInfo,
      postId: post.id,
      channel: { ...targetInfo.channel, kind: "P" as const, joined: false },
    };
    account.readPostDestination
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(pending);
    if (target === "channel") {
      account.readChannelWindow.mockResolvedValue(null);
      account.refreshChannelHistory.mockRejectedValue(new TypeError("offline"));
    } else {
      account.readThreadPage.mockResolvedValue({
        kind: "inaccessible",
        firstInaccessiblePostTime: 1,
      });
    }
    fireEvent.click(
      await screen.findByRole("button", { name: "Join and open" }),
    );
    const reason =
      target === "channel"
        ? /Couldn’t open the linked message/
        : /outside the available history/;
    const notice = await screen.findByText(reason);
    expect(notice.textContent).toContain("You joined the channel.");
    expect(account.changeOwnMembership).toHaveBeenCalledOnce();
    expect(acks).toEqual([]);
    closeLink();
    await waitFor(() => expect(acks.map((ack) => ack.id)).toEqual(["1"]));
  },
);
test("reloading a WebView with an invisible private post rechecks membership without submitting the join twice", async () => {
  visible = false;
  queue.push({ id: "1", href: href(root.id) });
  const first = boot();
  const pending = {
    ...first.targetInfo,
    channel: { ...first.targetInfo.channel, kind: "P" as const, joined: false },
  };
  first.account.readPostDestination
    .mockResolvedValueOnce(pending)
    .mockResolvedValueOnce(pending);
  fireEvent.click(await screen.findByRole("button", { name: "Join and open" }));
  await waitFor(() =>
    expect((document.activeElement as HTMLElement).dataset.postId).toBe(
      root.id,
    ),
  );
  expect(acks).toEqual([]);
  expect(first.account.changeOwnMembership).toHaveBeenCalledOnce();
  first.view.unmount();
  visible = true;
  const second = boot();
  await waitFor(() => expect(acks[0]?.row).toBe(root.id));
  expect(second.account.readPostDestination).toHaveBeenCalledOnce();
  expect(second.account.changeOwnMembership).not.toHaveBeenCalled();
});
test("a failed listener registration can be retried without a delivery ID or dismissal", async () => {
  queue.push({ id: "1", href: href(root.id) });
  vi.mocked(listen).mockRejectedValueOnce(Error("unavailable"));
  boot();
  const notice = within(
    await screen.findByRole("complementary", { name: "Message link" }),
  );
  expect(
    notice.queryByRole("button", { name: "Don’t open this link" }),
  ).toBeNull();
  fireEvent.click(notice.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(acks[0]?.row).toBe(root.id));
});

function delayFirstTeamSelection(
  account: ReturnType<typeof fixture>["account"],
) {
  const write = account.selectJoinedTeam.getMockImplementation();
  if (!write) throw Error("Missing team storage fixture");
  let release!: () => void;
  const selection = new Promise<void>((resolve) => {
    release = resolve;
  });
  account.selectJoinedTeam.mockImplementationOnce(async (team) => {
    await selection;
    return write(team);
  });
  return release;
}
test("a link received during a manual team selection reaches its post in the chosen team", async () => {
  const { account } = boot({ cross: true });
  const release = delayFirstTeamSelection(account);
  fireEvent.click(
    await screen.findByRole("button", { name: /Team menu, Winter/i }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
  fireEvent.click(await screen.findByRole("button", { name: "Summer" }));
  await waitFor(() =>
    expect(account.selectJoinedTeam).toHaveBeenCalledWith(summer),
  );
  act(() => enqueue("1", href(root.id)));
  await waitFor(() => expect(getCurrentAccountId).toHaveBeenCalledWith(base));
  expect(
    screen.queryByRole("complementary", { name: "Message link" }),
  ).toBeNull();
  expect(acks).toEqual([]);
  await act(async () => release());
  await waitFor(() =>
    expect(acks).toEqual([{ id: "1", row: root.id, thread: false }]),
  );
  expect(account.selectJoinedTeam.mock.calls).toEqual([[summer]]);
  expect(
    screen.getByRole("button", { name: /Team menu, Summer/i }),
  ).toBeTruthy();
});
test("a link waits silently for team persistence before the next post returns to its own team", async () => {
  const { account, targetInfo } = boot({ cross: true });
  await screen.findByRole("textbox", { name: "Message #Home…" });
  const release = delayFirstTeamSelection(account);
  const next = {
    ...root,
    id: "j".repeat(26),
    channelId: home,
    message: "Second link in Winter",
  };
  const destination = account.readPostDestination.getMockImplementation(),
    anchor = account.readPostAnchor.getMockImplementation(),
    window = account.readChannelWindow.getMockImplementation();
  if (!destination || !anchor || !window)
    throw Error("Missing post navigation fixtures");
  account.readPostDestination.mockImplementation(async (id, signal) =>
    id === next.id
      ? {
          postId: next.id,
          team: { ...targetInfo.team, id: winter, displayName: "Winter" },
          channel: { ...targetInfo.channel, id: home, displayName: "Home" },
        }
      : destination(id, signal),
  );
  account.readPostAnchor.mockImplementation(async (id, signal) =>
    id === next.id
      ? { postId: id, post: next, channelId: home, rootId: null }
      : anchor(id, signal),
  );
  account.readChannelWindow.mockImplementation(async (q) =>
    q.kind === "around" && q.postId === next.id
      ? {
          posts: [next],
          older: { kind: "end" },
          newer: { kind: "end" },
          firstInaccessiblePostTime: 0,
        }
      : window(q),
  );
  act(() => {
    enqueue("1", href(root.id));
    enqueue("2", href(next.id));
  });
  await waitFor(() =>
    expect(account.selectJoinedTeam).toHaveBeenCalledWith(summer),
  );
  expect(
    screen.queryByRole("complementary", { name: "Message link" }),
  ).toBeNull();
  expect(acks).toEqual([]);
  await act(async () => release());
  await waitFor(() =>
    expect(acks).toEqual([
      { id: "1", row: root.id, thread: false },
      { id: "2", row: next.id, thread: false },
    ]),
  );
  expect(account.selectJoinedTeam.mock.calls).toEqual([[summer], [winter]]);
  expect(await account.readJoinedTeams()).toMatchObject({
    selectedTeam: winter,
  });
  expect(screen.queryByText(root.message)).toBeNull();
});

test("dismissing an in-flight installation switch waits for its commit before the next link chooses its own server", async () => {
  const { account } = boot();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  const standard = vi.mocked(invoke).getMockImplementation();
  if (!standard) throw Error("missing native fixture");
  let release!: () => void;
  vi.mocked(invoke).mockImplementation(async (command, args, options) => {
    if (
      command === "select_installation" &&
      (args as { serverUrl: string }).serverUrl === nested
    )
      await new Promise<void>((done) => {
        release = done;
      });
    return standard(command, args, options);
  });
  act(() => {
    enqueue("1", href(reply.id, nested));
    enqueue("2", href(root.id));
  });
  await waitFor(() => expect(release).toBeTypeOf("function"));
  closeLink();
  expect(acks).toEqual([]);
  expect(account.readPostDestination).not.toHaveBeenCalled();
  await act(async () => release());
  await waitFor(() => expect(acks.at(-1)?.row).toBe(root.id));
  expect(selected).toBe(base);
  expect(acks.map((row) => row.id)).toEqual(["1", "2"]);
  expect(account.readPostDestination.mock.calls.map(([id]) => id)).toEqual([
    root.id,
  ]);
});

test("a hidden WebView can lay out and focus the root, but only confirms it after the window becomes visible", async () => {
  const visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("hidden");
  queue.push({ id: "1", href: href(root.id) });
  boot();
  await waitFor(() =>
    expect((document.activeElement as HTMLElement).dataset.postId).toBe(
      root.id,
    ),
  );
  await act(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  expect(acks).toEqual([]);
  visibility.mockReturnValue("visible");
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(acks[0]?.row).toBe(root.id));
});

test("hidden scrolls and a stale visible notification never acknowledge a row before visibility returns", async () => {
  const visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("hidden");
  queue.push(
    { id: "1", href: href(root.id) },
    { id: "2", href: href(reply.id) },
  );
  boot();
  await waitFor(() =>
    expect((document.activeElement as HTMLElement).dataset.postId).toBe(
      root.id,
    ),
  );
  const frames = vi.spyOn(window, "requestAnimationFrame");
  fireEvent.scroll(document.activeElement as Element);
  fireEvent.scroll(document.activeElement as Element);
  fireEvent(document, new Event("visibilitychange"));
  expect(frames).not.toHaveBeenCalled();
  expect(acks).toEqual([]);
  expect(
    screen.queryByRole("complementary", { name: "Message link" }),
  ).toBeNull();
  visibility.mockReturnValue("visible");
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() =>
    expect(acks).toEqual([
      { id: "1", row: root.id, thread: false },
      { id: "2", row: reply.id, thread: true },
    ]),
  );
});

test("a modal prevents confirmation only until the target is uncovered", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account } = publishedConversation("Source message");
  await openSyntheticDesign();
  await screen.findByText("Source message");
  const ready = deferred();
  const readChannelWindow = account.readChannelWindow.getMockImplementation();
  if (!readChannelWindow) throw Error("Missing channel window fixture");
  let held = false;
  account.readChannelWindow.mockImplementation(async (query) => {
    if (!held && query.kind === "around" && query.postId === root.id) {
      held = true;
      await ready.promise;
    }
    return readChannelWindow(query);
  });
  const blockedFocus = vi.fn();
  const focus = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
    this: HTMLElement,
    options,
  ) {
    if (
      this.dataset.postId === root.id &&
      document.querySelector("dialog[open]")
    ) {
      blockedFocus();
      return;
    }
    focus.call(this, options);
  });
  act(() => enqueue("first", href(root.id)));
  await waitFor(() => expect(held).toBe(true));
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  // The dialog loads on demand. Keep its import outside the DOM query deadline.
  await act(async () => {
    await import("./WorkspaceSettings.tsx");
  });
  const appearance = await screen.findByRole("dialog", { name: "Settings" });
  await act(async () => ready.resolve());
  await waitFor(() => expect(blockedFocus).toHaveBeenCalled());
  expect(acks).toEqual([]);
  act(() => enqueue("next", href(reply.id)));
  fireEvent(appearance, new Event("cancel", { cancelable: true }));
  await waitFor(() =>
    expect(acks.map(({ id }) => id)).toEqual(["first", "next"]),
  );
  expect(acks[1]?.row).toBe(reply.id);
});

test("a focused reply only confirms after it enters the outer workspace scroller", async () => {
  const nativeFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  queue.push({ id: "reply", href: href(reply.id) });
  boot();
  await waitFor(() =>
    expect((document.activeElement as HTMLElement).dataset.postId).toBe(
      reply.id,
    ),
  );
  const workspace = document.activeElement?.closest(".channels-panes");
  if (!workspace) throw Error("Missing workspace scroller");
  let clipped = true;
  Object.defineProperty(workspace, "getBoundingClientRect", {
    value: () => new DOMRect(0, clipped ? 90 : 0, 400, 500),
  });
  nativeFocus.mockReturnValue(true);
  fireEvent.focus(window);
  fireEvent.scroll(workspace);
  await act(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  expect(acks).toEqual([]);
  clipped = false;
  fireEvent.scroll(workspace);
  await waitFor(() =>
    expect(acks).toEqual([{ id: "reply", row: reply.id, thread: true }]),
  );
});

test("a visible window waits for native input focus even with its destination already selected", async () => {
  const nativeFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  queue.push({ id: "1", href: href(root.id) });
  boot();
  await waitFor(() =>
    expect((document.activeElement as HTMLElement).dataset.postId).toBe(
      root.id,
    ),
  );
  const frames = vi.spyOn(window, "requestAnimationFrame");
  fireEvent.scroll(document.activeElement as Element);
  expect(frames).not.toHaveBeenCalled();
  expect(acks).toEqual([]);
  nativeFocus.mockReturnValue(true);
  fireEvent(window, new Event("focus"));
  await waitFor(() =>
    expect(acks).toEqual([{ id: "1", row: root.id, thread: false }]),
  );
});

test.each(["composer", "body"] as const)(
  "a visible system destination for %s does not reclaim focus on activation",
  async (nextFocus) => {
    const nativeFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    queue.push({ id: "first", href: href(root.id) });
    boot();
    await waitFor(() =>
      expect((document.activeElement as HTMLElement).dataset.postId).toBe(
        root.id,
      ),
    );
    const composer = screen.getByRole("textbox", { name: "Message #Design…" });
    if (nextFocus === "composer") act(() => composer.focus());
    else act(() => (document.activeElement as HTMLElement).blur());
    nativeFocus.mockReturnValue(true);
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(acks.map(({ id }) => id)).toEqual(["first"]));
    expect(document.activeElement).toBe(
      nextFocus === "composer" ? composer : document.body,
    );
    expect(screen.queryByText(/The linked message is waiting/)).toBeNull();
  },
);

test("a desktop banner in another account offers retry after losing the visible row before activation", async () => {
  const nativeFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  queue.push({
    id: "other",
    href: href(root.id, nested),
    recipient: { serverUrl: nested, userId: otherUser },
  });
  boot();
  await waitFor(() =>
    expect((document.activeElement as HTMLElement).dataset.postId).toBe(
      root.id,
    ),
  );
  expect(selected).toBe(nested);
  visible = false;
  nativeFocus.mockReturnValue(true);
  fireEvent.focus(window);
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(acks).toEqual([]);
  visible = true;
  fireEvent.click(retry);
  await waitFor(() => expect(acks.map(({ id }) => id)).toEqual(["other"]));
});

function holdFirstRegistryRead() {
  const native = vi.mocked(invoke);
  const original = native.getMockImplementation();
  if (!original) throw Error("Missing installation fixture");
  const started = deferred();
  const held = deferred();
  let first = true;
  native.mockImplementation(async (command, args, options) => {
    if (first && command === "list_installations") {
      first = false;
      started.resolve();
      await held.promise;
    }
    return original(command, args, options);
  });
  return { started, held };
}

test.each([
  "channel",
  "other server",
  "other user",
  "overlap",
  "recorded",
  "post",
] as const)(
  "an unresolved route only offers timed post actions for this account (%s)",
  async (kind) => {
    const { account } = boot();
    await screen.findByRole("textbox", { name: "Message #Home…" });
    const { started } = holdFirstRegistryRead();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => {
        queue.push({
          id: "test",
          href:
            kind === "channel"
              ? base + "/winter/channels/design"
              : kind === "overlap" || kind === "recorded"
                ? `${nested}/messages/pl/${reply.id}`
                : href(reply.id, kind === "other server" ? nested : base),
          ...(kind === "recorded" && {
            recipient: { serverUrl: base, userId: user },
          }),
          ...(kind === "other user" && {
            recipient: { serverUrl: base, userId: otherUser },
          }),
        });
        wake?.();
        await started.promise;
      });
      await act(async () => vi.advanceTimersByTimeAsync(3000));
      expect(Boolean(screen.queryByText(/The linked message is waiting/))).toBe(
        kind === "post" || kind === "recorded",
      );
      expect(acks).toEqual([]);
      expect(account.readPostDestination).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  },
);

test.each(["desktop banner", "other account post", "channel"])(
  "only the current desktop banner can be dismissed during a pending manual server choice (%s)",
  async (kind) => {
    const { account } = namedPost();
    await screen.findByRole("textbox", { name: "Message #Home…" });
    const held = deferred();
    const started = deferred();
    const original = vi.mocked(invoke).getMockImplementation();
    if (!original) throw Error("Missing registry fixture");
    vi.mocked(invoke).mockImplementation(async (command, args, options) => {
      if (command === "select_installation") {
        started.resolve();
        await held.promise;
      }
      return original(command, args, options);
    });
    const inbox = vi.mocked(useSystemPermalink).mock.results.at(-1)?.value;
    if (!inbox) throw Error("Missing saved-server picker");
    const selection = inbox.selectSaved(nested);
    await started.promise;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => {
        if (kind !== "desktop banner") {
          enqueue(
            "incoming",
            kind === "channel"
              ? `${nested}/winter/channels/design`
              : href(root.id, nested),
          );
          return;
        }
        queue.push({
          id: "banner",
          href: href(root.id),
          recipient: { serverUrl: base, userId: user },
        });
        wake?.();
      });
      await act(async () => vi.advanceTimersByTimeAsync(3000));
      if (kind === "desktop banner") {
        expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
        await act(async () => closeLink());
        expect(acks.map(({ id }) => id)).toEqual(["banner"]);
      } else {
        expect(
          screen.queryByRole("button", { name: "Don’t open this link" }),
        ).toBeNull();
        expect(acks).toEqual([]);
      }
      expect(selected).toBe(base);
    } finally {
      vi.useRealTimers();
    }
    await act(async () => {
      held.resolve();
      await selection;
    });
    expect(selected).toBe(nested);
    if (kind !== "desktop banner") {
      await waitFor(() =>
        expect(acks.map(({ id }) => id)).toEqual(["incoming"]),
      );
    }
    if (kind !== "other account post")
      expect(account.readPostDestination).not.toHaveBeenCalled();
  },
);

test("an unresolved route lets a published link finish first", async () => {
  const { account } = publishedConversation(`[Open reply](${href(reply.id)})`);
  await openSyntheticDesign();
  const link = await screen.findByRole("link", { name: "Open reply" });
  const { started, held } = holdFirstRegistryRead();
  await act(async () => {
    enqueue("incoming", href(root.id));
    await started.promise;
  });
  fireEvent.click(link);
  await waitForPublishedReceipt(reply.id);
  expect(acks).toEqual([]);
  await act(async () => held.resolve());
  await waitFor(() => expect(acks.map(({ id }) => id)).toEqual(["incoming"]));
  expect(account.readPostDestination.mock.calls.map(([id]) => id)).toEqual([
    reply.id,
    root.id,
  ]);
});

test.each(["retry", "decline"])(
  "a desktop banner offers %s behind a published link without cancelling it",
  async (decision) => {
    const { account } = publishedConversation(
      `[Open reply](${href(reply.id)})`,
    );
    await openSyntheticDesign();
    const held = deferred();
    const read = account.readPostDestination.getMockImplementation();
    if (!read) throw Error("Missing destination fixture");
    account.readPostDestination.mockImplementationOnce(async (id) => {
      await held.promise;
      return read(id);
    });
    fireEvent.click(await screen.findByRole("link", { name: "Open reply" }));
    await waitFor(() =>
      expect(account.readPostDestination).toHaveBeenCalledOnce(),
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => {
        queue.push({
          id: "banner",
          href: href(root.id),
          recipient: { serverUrl: base, userId: user },
        });
        enqueue("next", href(reply.id));
      });
      await act(async () => vi.advanceTimersByTimeAsync(2999));
      expect(screen.queryByText(/The linked message is waiting/)).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(1));
      const retry = screen.getByRole("button", { name: "Try again" });
      expect(acks).toEqual([]);
      if (decision === "retry") {
        await act(async () => fireEvent.click(retry));
        expect(screen.queryByText(/The linked message is waiting/)).toBeNull();
        await act(async () => vi.advanceTimersByTimeAsync(3000));
      }
      await act(async () => closeLink());
      expect(acks.map(({ id }) => id)).toEqual(["banner"]);
      expect(account.readPostDestination).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
    await act(async () => held.resolve());
    await waitFor(() =>
      expect(acks.map(({ id }) => id)).toEqual(["banner", "next"]),
    );
    expect(account.readPostDestination.mock.calls.map(([id]) => id)).toEqual([
      reply.id,
      reply.id,
    ]);
  },
);

test("when a published link fails its actions cannot dismiss the waiting desktop banner", async () => {
  const { account } = publishedConversation(`[Open reply](${href(reply.id)})`);
  await openSyntheticDesign();
  const held = deferred();
  account.readPostDestination.mockImplementationOnce(async () => {
    await held.promise;
    throw new TypeError("Published lookup failed");
  });
  fireEvent.click(await screen.findByRole("link", { name: "Open reply" }));
  await waitFor(() =>
    expect(account.readPostDestination).toHaveBeenCalledOnce(),
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await act(async () => {
      queue.push({
        id: "banner",
        href: href(root.id),
        recipient: { serverUrl: base, userId: user },
      });
      enqueue("next", href(reply.id));
    });
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(screen.getByText(/The linked message is waiting/)).toBeTruthy();
    await act(async () => held.resolve());
    expect(screen.getByText(/Couldn’t open the linked message/)).toBeTruthy();
    expect(screen.queryByText(/The linked message is waiting/)).toBeNull();
    expect(acks).toEqual([]);
    visible = false;
    await act(async () => closeLink());
    expect(screen.getByText(/The linked message is waiting/)).toBeTruthy();
    expect(account.readPostDestination.mock.calls.map(([id]) => id)).toEqual([
      reply.id,
      root.id,
    ]);
    expect(acks).toEqual([]);
    visible = true;
    await act(async () => closeLink());
  } finally {
    vi.useRealTimers();
  }
  await waitFor(() =>
    expect(acks.map(({ id }) => id)).toEqual(["banner", "next"]),
  );
  expect(acks[1]?.row).toBe(reply.id);
});

test("a reply waits for its clipping frame to grow after verification", async () => {
  const observers = new Map<Element, Set<() => void>>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {}
      trigger = () => this.callback([], this);
      observe(element: Element) {
        const callbacks = observers.get(element) ?? new Set();
        callbacks.add(this.trigger);
        observers.set(element, callbacks);
      }
      unobserve(element: Element) {
        observers.get(element)?.delete(this.trigger);
      }
      disconnect() {
        for (const callbacks of observers.values())
          callbacks.delete(this.trigger);
      }
    },
  );
  const { account } = publishedConversation("Source message");
  const held = deferred();
  const read = account.readThreadPage.getMockImplementation();
  if (!read) throw Error("Missing thread history fixture");
  account.readThreadPage.mockImplementation(async (query) => {
    await held.promise;
    return read(query);
  });
  act(() => enqueue("clipped", href(reply.id)));
  const editor = await screen.findByRole("textbox", {
    name: "Reply in thread…",
  });
  const frame = document
    .querySelector(".thread-feed")
    ?.closest(".timeline-frame");
  if (!frame) throw Error("Missing clipping frame");
  let height = 15;
  Object.defineProperty(frame, "getBoundingClientRect", {
    value: () => new DOMRect(0, 0, 400, height),
  });
  act(() => editor.focus());
  await act(async () => held.resolve());
  await act(
    async () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  expect(acks).toEqual([]);
  height = 500;
  act(() => {
    for (const callback of observers.get(frame) ?? []) callback();
  });
  await waitFor(() => expect(acks.map(({ id }) => id)).toEqual(["clipped"]));
  expect(document.activeElement).toBe(editor);
});

test.each(["decline", "retry"])(
  "a desktop banner offers %s before routing finishes and ignores late registry reads",
  async (decision) => {
    const { account } = boot();
    await screen.findByRole("textbox", { name: "Message #Home…" });
    const { started, held } = holdFirstRegistryRead();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => {
        queue.push({
          id: "first",
          href: href(reply.id),
          recipient: { serverUrl: base, userId: user },
        });
        enqueue("next", href(root.id));
        await started.promise;
      });
      await act(async () => vi.advanceTimersByTimeAsync(2999));
      expect(screen.queryByText(/The linked message is waiting/)).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(screen.getByText(/The linked message is waiting/)).toBeTruthy();
      expect(account.readPostDestination).not.toHaveBeenCalled();
      expect(acks).toEqual([]);
      const retry = screen.getByRole("button", { name: "Try again" });
      if (decision === "decline") closeLink();
      else fireEvent.click(retry);
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() =>
      expect(acks.map(({ id }) => id)).toEqual(["first", "next"]),
    );
    expect(acks[1]?.row).toBe(root.id);
    await act(async () => held.resolve());
    expect(account.readPostDestination.mock.calls.map(([id]) => id)).toEqual(
      decision === "retry" ? [reply.id, root.id] : [root.id],
    );
    expect(screen.queryByText(/The linked message is waiting/)).toBeNull();
  },
);

test.each(["held", "released", "other account"] as const)(
  "a desktop banner counts the installation check toward its deadline (%s)",
  async (check) => {
    const serverUrl = check === "other account" ? nested : base;
    const { account } = boot();
    await screen.findByRole("textbox", { name: "Message #Home…" });
    const native = vi.mocked(invoke);
    const original = native.getMockImplementation();
    if (!original) throw Error("Missing installation fixture");
    const held = deferred();
    const started = deferred();
    native.mockImplementation(async (command, args, options) => {
      if (command === "read_installation_selection") {
        started.resolve();
        await held.promise;
      }
      return original(command, args, options);
    });
    visible = false;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => {
        queue.push({
          id: "registry",
          href: href(root.id, serverUrl),
          recipient: {
            serverUrl,
            userId: serverUrl === base ? user : otherUser,
          },
        });
        wake?.();
        await started.promise;
      });
      await act(async () => vi.advanceTimersByTimeAsync(2500));
      if (check === "released") await act(async () => held.resolve());
      await act(async () => vi.advanceTimersByTimeAsync(499));
      expect(screen.queryByText(/The linked message is waiting/)).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(Boolean(screen.queryByText(/The linked message is waiting/))).toBe(
        serverUrl === base,
      );
      expect(Boolean(screen.queryByRole("button", { name: "Try again" }))).toBe(
        serverUrl === base,
      );
      expect(acks).toEqual([]);
      closeLink();
      await act(async () => held.resolve());
      expect(acks.map(({ id }) => id)).toEqual(["registry"]);
      expect(account.readPostDestination).toHaveBeenCalledTimes(
        check === "released" ? 1 : 0,
      );
    } finally {
      vi.useRealTimers();
    }
  },
);

test("a system post waits three seconds off screen and clears its actions on visibility", async () => {
  visible = false;
  const { account } = boot();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    act(() => enqueue("slow", href(root.id)));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    const row = document.querySelector<HTMLElement>(
      `[data-post-id="${root.id}"]`,
    );
    if (!row) throw Error("Missing destination row");
    act(() => row.blur());
    await act(async () => vi.advanceTimersByTimeAsync(2999));
    expect(screen.queryByText(/The linked message is waiting/)).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByText(/The linked message is waiting/)).toBeTruthy();
    expect(acks).toEqual([]);
    visible = true;
    fireEvent.scroll(row);
    await act(
      async () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    expect(acks.map(({ id }) => id)).toEqual(["slow"]);
    expect(screen.queryByText(/The linked message is waiting/)).toBeNull();
    expect(account.readPostDestination).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test.each(["cold", "warm"] as const)(
  "a $0 link to another server can be declined during the installation read",
  async (start) => {
    saved.push(nested);
    sessions.set(nested, user);
    if (start === "cold")
      queue.push({ id: "another", href: href(reply.id, nested) });
    boot();
    if (start === "warm")
      await screen.findByRole("textbox", { name: "Message #Home…" });
    const held = deferred();
    const started = deferred();
    const native = vi.mocked(invoke);
    const original = native.getMockImplementation();
    if (!original) throw Error("Missing installation fixture");
    let reads = 0;
    native.mockImplementation(async (command, args, options) => {
      if (command === "read_installation_selection" && ++reads === 1) {
        started.resolve();
        await held.promise;
      }
      return original(command, args, options);
    });
    if (start === "warm") act(() => enqueue("another", href(reply.id, nested)));
    await act(async () => started.promise);
    act(() => enqueue("current", href(root.id)));
    const notice = await screen.findByRole("complementary", {
      name: "Message link",
    });
    expect(within(notice).getByText(nested)).toBeTruthy();
    expect(acks).toEqual([]);
    closeLink();
    await waitFor(() =>
      expect(acks.map(({ id }) => id)).toEqual(["another", "current"]),
    );
    expect(acks[1]?.row).toBe(root.id);
    await act(async () => held.resolve());
    expect(selected).toBe(base);
  },
);

test.each(["installation read", "destination lookup"] as const)(
  "retrying a same-account link leaves decline available during the $0",
  async (stage) => {
    const { account } = boot();
    await screen.findByRole("textbox", { name: "Message #Home…" });
    account.readPostDestination.mockRejectedValueOnce(new TypeError("offline"));
    act(() => enqueue("first", href(reply.id)));
    await screen.findByText(/Couldn’t open the linked message/);
    const held = deferred();
    let started = false;
    const native = vi.mocked(invoke);
    const original = native.getMockImplementation();
    if (!original) throw Error("Missing installation fixture");
    if (stage === "installation read") {
      let reads = 0;
      native.mockImplementation(async (command, args, options) => {
        if (command === "read_installation_selection" && ++reads === 1) {
          started = true;
          await held.promise;
        }
        return original(command, args, options);
      });
    } else {
      const readDestination =
        account.readPostDestination.getMockImplementation();
      if (!readDestination) throw Error("Missing destination fixture");
      account.readPostDestination.mockImplementationOnce(async (id) => {
        started = true;
        await held.promise;
        return readDestination(id);
      });
    }
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(started).toBe(true));
    act(() => enqueue("next", href(root.id)));
    expect(account.readPostDestination.mock.calls.map(([id]) => id)).toEqual([
      reply.id,
      ...(stage === "destination lookup" ? [reply.id] : []),
    ]);
    expect(acks).toEqual([]);
    expect(screen.queryByText(/The linked message is waiting/)).toBeNull();
    await waitForPostActions();
    closeLink();
    await waitFor(() =>
      expect(acks.map(({ id }) => id)).toEqual(["first", "next"]),
    );
    expect(acks[1]?.row).toBe(root.id);
    await act(async () => held.resolve());
    expect(selected).toBe(base);
  },
);

test("the team chooser offers one decline while retrying the pending lookup", async () => {
  queue.push({ id: "first", href: href(reply.id) });
  const { account } = boot({ initialTeam: null });
  account.readPostDestination.mockRejectedValueOnce(new TypeError("offline"));
  const retry = await waitFor(() =>
    within(
      screen.getByRole("complementary", { name: "Message link" }),
    ).getByRole("button", { name: "Try again" }),
  );
  account.readPostDestination.mockImplementationOnce(
    () => new Promise<never>(() => undefined),
  );
  fireEvent.click(retry);
  await waitFor(() =>
    expect(account.readPostDestination).toHaveBeenCalledTimes(2),
  );
  expect(
    screen.getAllByRole("button", { name: "Don’t open this link" }),
  ).toHaveLength(1);
  closeLink();
  await waitFor(() => expect(acks.map(({ id }) => id)).toEqual(["first"]));
});

test("a manual server choice wins an earlier native link selection and keeps the delivery for explicit resume", async () => {
  const manual = "https://neighbor.example.test";
  saved.push(manual);
  sessions.delete(base);
  sessions.set(manual, user);
  vi.mocked(inspectInstallation).mockImplementation(async (serverUrl) => ({
    serverUrl,
    siteName: "Fixture",
    version: "10.10.1",
    passwordIdentifiers: [],
    ssoProviders: ["gitlab"],
    guestMagicLink: false,
  }));
  const native = vi.mocked(invoke).getMockImplementation();
  if (!native) throw Error("missing native fixture");
  const writes: string[] = [];
  let releaseSelection: (() => void) | undefined;
  vi.mocked(invoke).mockImplementation(async (command, args, options) => {
    if (command === "select_installation" && !releaseSelection) {
      await new Promise<void>((resolve) => {
        releaseSelection = resolve;
      });
    }
    const result = await native(command, args, options);
    if (command === "select_installation" || command === "connect_installation")
      writes.push(selected);
    return result;
  });
  const { account } = boot();
  await screen.findByText(
    targetPlatform === "linux"
      ? "Not yet available in Ummka for Linux"
      : "Sign in with GitLab",
  );
  act(() => enqueue("1", href(reply.id, nested)));
  await waitFor(() => expect(releaseSelection).toBeTypeOf("function"));
  fireEvent.click(screen.getByRole("button", { name: "Another server" }));
  fireEvent.click(screen.getByRole("button", { name: "Add server" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Server address" }), {
    target: { value: manual },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() =>
    expect(vi.mocked(inspectInstallation).mock.calls.at(-1)?.[0]).toBe(manual),
  );
  await act(async () => releaseSelection?.());
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes).toEqual([nested, manual]);
  await screen.findByRole("textbox", { name: "Message #Home…" });
  expect(selected).toBe(manual);
  expect(acks).toEqual([]);
  expect(account.readPostDestination).not.toHaveBeenCalled();
  fireEvent.click(
    within(
      screen.getByRole("complementary", { name: "Message link" }),
    ).getByRole("button", { name: "Try again" }),
  );
  await waitFor(() =>
    expect(acks).toEqual([{ id: "1", row: reply.id, thread: true }]),
  );
  expect(selected).toBe(nested);
  expect(writes).toEqual([nested, manual, nested]);
});

test("a fresh system delivery to the same saved post owns navigation", async () => {
  boot();
  fireEvent.click(
    await screen.findByRole("button", { name: "Saved messages" }),
  );
  const panel = await screen.findByRole("complementary", {
    name: "Saved messages",
  });
  fireEvent.click(
    await within(panel).findByRole("button", { name: /Saved root preview/ }),
  );
  expect(
    await screen.findByRole("button", { name: "Back to saved messages" }),
  ).toBeTruthy();
  act(() => enqueue("1", href(root.id)));
  await waitFor(() =>
    expect(acks).toEqual([{ id: "1", row: root.id, thread: false }]),
  );
  expect(
    screen.queryByRole("button", { name: "Back to saved messages" }),
  ).toBeNull();
});

const savedPanel = () =>
  screen.findByRole("complementary", { name: "Saved messages" });
const savedReturn = () =>
  screen.findByRole("button", {
    name: "Back to saved messages in team “Winter”",
  });
function focusedSavedPost(id: string, feed = ".thread-feed") {
  return waitFor(() => {
    const post = document.querySelector(`${feed} [data-post-id="${id}"]`);
    expect(post).not.toBeNull();
    expect(document.activeElement).toBe(post);
  });
}
async function visitSavedReply() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Saved messages" }),
  );
  const row = await within(await savedPanel()).findByRole("button", {
    name: /Saved reply preview/,
  });
  fireEvent.click(row);
  await focusedSavedPost(reply.id);
  await savedReturn();
}

test("cross-team saved reply returns to the same ID in a fresh list and keeps the original draft", async () => {
  const { account } = boot({ cross: true });
  account.readChannelIdentity.mockResolvedValue({
    id: design,
    kind: "O",
    teamId: summer,
    name: "design",
    displayName: "Design",
    deleteAt: 0,
  });
  await visitSavedReply();
  const returnButton = await savedReturn();
  expect(screen.queryByRole("button", { name: "Next in list" })).toBeNull();
  expect(screen.getByText("Team “Winter”")).toBeTruthy();
  const before = account.readSavedPosts.mock.calls.length;
  account.readPreferences.mockResolvedValueOnce({
    ids: new Set([root.id, reply.id]),
    upperBound: 61,
  });
  account.readSavedPostsAtOffset.mockResolvedValueOnce({
    items: [
      {
        id: reply.id,
        channelId: design,
        rootId: root.id,
        message: "Fresh saved reply",
        cards: [],
        createAt: 123,
      },
    ],
    firstInaccessiblePostTime: 0,
  });
  let fresh: (() => void) | undefined;
  account.readSavedPosts.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        fresh = () =>
          resolve({
            items: [
              { id: root.id, channelId: design, createAt: 999, cards: [] },
            ],
            firstInaccessiblePostTime: 0,
          });
      }),
  );
  fireEvent.click(returnButton);
  const pane = within(await savedPanel());
  await waitFor(() => expect(fresh).toBeTypeOf("function"));
  expect(pane.queryByText("Saved reply preview")).toBeNull();
  expect(account.readSavedPosts).toHaveBeenCalledTimes(before + 1);
  await act(async () => fresh?.());
  const returned = await pane.findByRole("button", {
    name: /Fresh saved reply/,
  });
  expect(returned.getAttribute("aria-current")).toBe("true");
  expect(document.activeElement).toBe(returned);
  expect(account.readSavedPostsAtOffset).toHaveBeenCalledExactlyOnceWith(
    { kind: "all" },
    60,
    expect.any(AbortSignal),
  );
  expect(account.selectJoinedTeam.mock.calls).toEqual([[summer], [winter]]);
  expect(account.selectSidebarChannel).toHaveBeenLastCalledWith(winter, home);
  if (isMobile) pressBack();
  await waitFor(() =>
    expect(
      (
        screen.getByRole("textbox", {
          name: "Message #Home…",
        }) as HTMLTextAreaElement
      ).value,
    ).toBe("Original unfinished draft"),
  );
});

test("manual channel and team changes abandon the particular row and reopen the last saved surface", async () => {
  const { account } = boot({ cross: true });
  await visitSavedReply();
  fireEvent.click(screen.getByRole("button", { name: /^(# )?Other$/ }));
  await screen.findByRole("textbox", { name: "Message #Other…" });
  expect(
    screen.queryByRole("button", { name: /back to saved messages/i }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Team menu, Summer" }));
  fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Teams and servers" })).getByRole(
      "button",
      { name: "Winter" },
    ),
  );
  const pane = await savedPanel();
  await within(pane).findByRole("button", { name: /Saved reply preview/ });
  expect(pane.querySelector("[aria-current]")).toBeNull();
  expect(account.readSavedPosts).toHaveBeenCalledTimes(2);
});

function revokeWinter(account: ReturnType<typeof fixture>["account"]) {
  const joined = account.readJoinedTeams.getMockImplementation();
  account.readJoinedTeams.mockImplementation(async () => {
    const directory = await joined?.();
    if (!directory) throw new Error("Missing fixture directory");
    return {
      ...directory,
      teams: directory.teams.filter(({ id }) => id !== winter),
    };
  });
}

test.each(["activated", "return bar", "draft"] as const)(
  "a revoked source team removes return and announces it with focus at %s",
  async (focused) => {
    const { account } = boot({ cross: true });
    await visitSavedReply();
    const post = document.activeElement as HTMLElement;
    vi.spyOn(post, "getClientRects").mockReturnValue([
      post.getBoundingClientRect(),
    ] as unknown as DOMRectList);
    const back = await savedReturn();
    const draft = await screen.findByDisplayValue("Unfinished reply");
    (focused === "draft" ? draft : back).focus();
    revokeWinter(account);
    if (focused === "activated") fireEvent.click(back);
    else act(() => window.dispatchEvent(new Event("online")));
    const notice = await screen.findByText(
      "You were removed from team “Winter”. You can’t return to saved messages.",
    );
    expect(notice.closest("[role=status]")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(account.selectJoinedTeam.mock.calls).toEqual([[summer]]);
    expect(account.readSavedPosts).toHaveBeenCalledTimes(1);
    expect(screen.getByDisplayValue("Unfinished reply")).toBe(draft);
    expect(screen.getByText(reply.message).closest("article")).toBe(post);
    expect(back.isConnected).toBe(false);
    expect(document.activeElement).toBe(focused === "draft" ? draft : post);
  },
);

test("a confirmed account refresh updates the open clock when return loses the source team", async () => {
  const { account, publishWorkspacePreferences, view } = boot({ cross: true });
  await visitSavedReply();
  const post = screen.getByText(reply.message).closest("article");
  const clock = post?.querySelector("time");
  if (!clock?.dateTime) throw Error("Missing real opened post time");
  const after = new Intl.DateTimeFormat("en", {
    hour: "numeric",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(clock.dateTime));
  expect(clock.textContent).not.toBe(after);
  const back = await savedReturn();
  const settings = await account.readWorkspaceSettings();
  const initial = account.refreshJoinedTeams.mock.calls.length;
  account.refreshJoinedTeams.mockImplementationOnce(async () => {
    account.readWorkspaceSettings.mockResolvedValue({
      ...settings,
      preferences: {
        ...settings.preferences,
        display: { useMilitaryTime: true, oneClickReactionsEnabled: false },
      },
    });
    publishWorkspacePreferences();
    return true;
  });
  revokeWinter(account);
  fireEvent.click(back);
  await screen.findByText(
    "You were removed from team “Winter”. You can’t return to saved messages.",
  );
  expect(account.refreshJoinedTeams.mock.calls.length).toBe(initial + 1);
  expect(account.selectJoinedTeam.mock.calls).toEqual([[summer]]);
  expect(screen.getByText(reply.message).closest("article")).toBe(post);
  await waitFor(() => expect(clock.textContent).toBe(after));
  view.unmount();
  const reads = account.readWorkspaceSettings.mock.calls.length;
  act(publishWorkspacePreferences);
  expect(account.readWorkspaceSettings).toHaveBeenCalledTimes(reads);
});

test("a refused destination team leaves its previous channel untouched", async () => {
  const { account } = boot({ cross: true });
  fireEvent.click(
    await screen.findByRole("button", { name: "Saved messages" }),
  );
  const row = await within(await savedPanel()).findByRole("button", {
    name: /Saved reply preview/,
  });
  account.selectJoinedTeam.mockResolvedValueOnce(false);
  fireEvent.click(row);
  await screen.findByText("Couldn’t open the message. Try again.");
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  expect((await account.readTeamSidebar(summer))?.selectedChannel).toBe(other);
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "OK" }),
  );
  expect(document.activeElement).toBe(row);
  fireEvent.click(row);
  await focusedSavedPost(reply.id);
  await savedReturn();
  expect(account.selectSidebarChannel).toHaveBeenCalledExactlyOnceWith(
    summer,
    design,
  );
});

test.each(["teams", "sidebar", "after refusal"] as const)(
  "a missing %s snapshot leaves the saved return available for retry",
  async (missing) => {
    const { account } = boot({ cross: true });
    await visitSavedReply();
    if (missing === "teams")
      account.readJoinedTeams.mockResolvedValueOnce(null);
    if (missing === "sidebar")
      account.readTeamSidebar.mockResolvedValueOnce(null);
    if (missing === "after refusal")
      account.selectJoinedTeam.mockImplementationOnce(async () => {
        account.readJoinedTeams.mockResolvedValueOnce(null);
        return false;
      });

    fireEvent.click(await savedReturn());
    await screen.findByText("Couldn’t return to saved messages. Try again.");
    expect(account.readSavedPosts).toHaveBeenCalledTimes(1);
    expect(account.selectSidebarChannel.mock.calls).toEqual([[summer, design]]);
    expect((await account.readJoinedTeams())?.selectedTeam).toBe(summer);
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByRole("button", { name: "OK" }));
    const retry = await savedReturn();
    expect(document.activeElement).toBe(retry);

    fireEvent.click(retry);
    const row = await within(await savedPanel()).findByRole("button", {
      name: /Saved reply preview/,
    });
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(account.readSavedPosts).toHaveBeenCalledTimes(2);
  },
);

test("an open channel receives the account clock after a confirmed directory refresh", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const { account, publishWorkspacePreferences } = boot();
  account.refreshJoinedTeams.mockRejectedValueOnce("network");
  const initialSettings = account.readWorkspaceSettings.getMockImplementation();
  if (!initialSettings) throw Error("Missing workspace settings fixture");
  const fresh = sidebarPreferences(user, []);
  const { display: _unknown, ...legacy } = fresh;
  let preferences: SidebarPreferences = legacy;
  account.readWorkspaceSettings.mockImplementation(async () => ({
    ...(await initialSettings()),
    preferences,
  }));

  const at = new Date(2026, 10, 25, 15, 5).getTime();
  account.readChannelWindow.mockResolvedValue({
    posts: [
      { ...root, channelId: home, createAt: at, updateAt: at },
      {
        ...reply,
        channelId: home,
        createAt: at + 60_000,
        updateAt: at + 60_000,
      },
    ],
    older: { kind: "end" },
    newer: { kind: "end" },
    firstInaccessiblePostTime: 0,
  });
  const post = await screen.findByText(root.message);
  const clock = post.closest("article")?.querySelector("time");
  expect(clock?.textContent).toMatch(/^3:05/u);
  expect(account.refreshJoinedTeams).toHaveBeenCalledOnce();

  account.refreshJoinedTeams.mockImplementationOnce(async () => {
    preferences = {
      ...fresh,
      display: { useMilitaryTime: true, oneClickReactionsEnabled: false },
    };
    publishWorkspacePreferences();
    return true;
  });
  online.mockReturnValue(true);
  act(() => window.dispatchEvent(new Event("online")));
  await waitFor(() => expect(clock?.textContent).toBe("15:05"));
  expect(account.refreshJoinedTeams).toHaveBeenCalledTimes(2);
  expect(
    screen.getByText(root.message).closest("article")?.querySelector("time"),
  ).toBe(clock);
});

test("going offline during return keeps its provenance available after reconnect", async () => {
  const { account } = boot({ cross: true });
  await visitSavedReply();
  let release: (() => void) | undefined;
  let signal: AbortSignal | undefined;
  account.refreshJoinedTeams.mockImplementationOnce(
    (active?: AbortSignal) =>
      new Promise((resolve) => {
        signal = active;
        release = () => resolve(true);
      }),
  );
  fireEvent.click(await savedReturn());
  expect(signal?.aborted).toBe(false);
  const online = vi.spyOn(navigator, "onLine", "get");
  online.mockReturnValue(false);
  act(() => window.dispatchEvent(new Event("offline")));
  expect(signal?.aborted).toBe(true);
  expect(((await savedReturn()) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => release?.());
  expect(account.selectJoinedTeam.mock.calls).toEqual([[summer]]);

  online.mockReturnValue(true);
  act(() => window.dispatchEvent(new Event("online")));
  fireEvent.click(await savedReturn());
  const row = await within(await savedPanel()).findByRole("button", {
    name: /Saved reply preview/,
  });
  expect(document.activeElement).toBe(row);
});

test.each(["absent", "forbidden"] as const)(
  "a joined source team reopens its fresh saved list when the original channel is %s",
  async (channelAccess) => {
    const { account } = boot({ cross: true });
    await visitSavedReply();
    if (channelAccess === "forbidden") {
      account.refreshTeamSidebar.mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 403 })),
      );
    } else {
      const readSidebar = account.readTeamSidebar.getMockImplementation();
      if (!readSidebar) throw Error("Fixture sidebar required");
      account.readTeamSidebar.mockImplementation(async (id) => {
        const sidebar = await readSidebar(id);
        if (id !== winter || !sidebar) return sidebar;
        return {
          selectedChannel: null,
          selection: { kind: "initial", version: sidebar.selection.version },
          data: {
            ...sidebar.data,
            channels: sidebar.data.channels.filter(({ id }) => id !== home),
          },
        };
      });
    }
    account.readDraft.mockClear();
    fireEvent.click(await savedReturn());
    const row = await within(await savedPanel()).findByRole("button", {
      name: /Saved reply preview/,
    });
    expect(document.activeElement).toBe(row);
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(account.readSavedPosts).toHaveBeenCalledTimes(2);
    expect(account.selectSidebarChannel.mock.calls).toEqual([[summer, design]]);
    expect(screen.queryByRole("dialog")).toBeNull();
    pressBack();
    await screen.findByRole("textbox", { name: "Message #Third channel…" });
    expect(
      account.readDraft.mock.calls.some(
        ([address]) => address.channelId === home,
      ),
    ).toBe(false);
  },
);

test.each(["rejected", "storage error"] as const)(
  "a %s channel write uses standard failure handling after the team return",
  async (failure) => {
    const { account } = boot({ cross: true });
    await visitSavedReply();
    // Another view left a newer ordinary channel selection in the source team.
    await account.selectSidebarChannel(winter, other);
    account.selectSidebarChannel.mockClear();
    if (failure === "rejected")
      account.selectSidebarChannel.mockResolvedValueOnce(null);
    else
      account.selectSidebarChannel.mockRejectedValueOnce(
        Error("Fixture sidebar storage error"),
      );
    account.readChannelWindow.mockClear();

    fireEvent.click(await savedReturn());
    const returned = await within(await savedPanel()).findByRole("button", {
      name: /Saved reply preview/,
    });
    expect(returned.getAttribute("aria-current")).toBe("true");
    await screen.findByText("Couldn’t save the selected channel.");
    expect(account.selectSidebarChannel.mock.calls).toEqual([[winter, home]]);
    expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(
      other,
    );
    pressBack();
    await screen.findByRole("textbox", { name: "Message #Third channel…" });
    expect(
      account.readChannelWindow.mock.calls.some(
        ([read]) => read.channelId === home,
      ),
    ).toBe(false);
  },
);

test("a failed channel write finishing after manual navigation leaves the latest channel selected on re-entry", async () => {
  const { account } = boot({ cross: true });
  await visitSavedReply();
  let finish: (() => void) | undefined;
  account.selectSidebarChannel.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(null);
      }),
  );
  fireEvent.click(await savedReturn());
  await savedPanel();
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  fireEvent.click(screen.getByRole("button", { name: "Third channel" }));
  await screen.findByRole("textbox", { name: "Message #Third channel…" });
  await act(async () => finish?.());
  await waitFor(() =>
    expect(account.selectSidebarChannel).toHaveBeenLastCalledWith(
      winter,
      other,
    ),
  );
  expect(screen.queryByText("Couldn’t save the selected channel.")).toBeNull();
  async function switchTeam(from: string, to: string) {
    fireEvent.click(screen.getByRole("button", { name: `Team menu, ${from}` }));
    fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: "Teams and servers" }),
      ).getByRole("button", { name: to }),
    );
  }
  await switchTeam("Winter", "Summer");
  await screen.findByRole("button", { name: "Team menu, Summer" });
  await switchTeam("Summer", "Winter");
  await screen.findByRole("textbox", { name: "Message #Third channel…" });
  expect(
    screen.queryByRole("complementary", { name: "Saved messages" }),
  ).toBeNull();
  expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(other);
});

test("a system link to the same reply cancels a held saved return and keeps the newer destination", async () => {
  const { account } = boot({ cross: true });
  await visitSavedReply();
  let resume: (() => void) | undefined;
  account.refreshJoinedTeams.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resume = () => resolve(true);
      }),
  );
  fireEvent.click(await savedReturn());
  expect(resume).toBeTypeOf("function");
  act(() => enqueue("1", href(reply.id)));
  await waitFor(() =>
    expect(acks).toEqual([{ id: "1", row: reply.id, thread: true }]),
  );
  await act(async () => resume?.());
  expect(account.selectJoinedTeam.mock.calls).toEqual([[summer]]);
  expect(account.readSavedPosts).toHaveBeenCalledTimes(1);
  expect(
    screen.queryByRole("button", { name: /back to saved messages/i }),
  ).toBeNull();
});

test("changing installations retires a held saved return with the old account", async () => {
  const { account } = boot({ cross: true });
  await visitSavedReply();
  let release: (() => void) | undefined;
  let oldSignal: AbortSignal | undefined;
  account.refreshJoinedTeams.mockImplementationOnce(
    (signal?: AbortSignal) =>
      new Promise((resolve) => {
        oldSignal = signal;
        release = () => resolve(true);
      }),
  );
  fireEvent.click(await savedReturn());
  expect(oldSignal?.aborted).toBe(false);
  act(() => enqueue("1", href(reply.id, nested)));
  await waitFor(() =>
    expect(acks).toEqual([{ id: "1", row: reply.id, thread: true }]),
  );
  expect(oldSignal?.aborted).toBe(true);
  await act(async () => release?.());
  expect(vi.mocked(openAccountRestConnection).mock.calls).toEqual([
    [base, user],
    [nested, otherUser],
  ]);
  expect(account.readSavedPosts).toHaveBeenCalledTimes(1);
  expect(account.selectJoinedTeam.mock.calls).toEqual([[summer]]);
  expect(
    screen.queryByRole("button", { name: /back to saved messages/i }),
  ).toBeNull();
});

test("a late saved team write cannot replace the manually selected channel", async () => {
  const { account } = boot({ cross: true });
  await visitSavedReply();
  const selectTeam = account.selectJoinedTeam.getMockImplementation();
  let finish: (() => void) | undefined;
  account.selectJoinedTeam.mockImplementationOnce(
    (team) =>
      new Promise((resolve) => {
        finish = () => resolve(selectTeam?.(team) ?? false);
      }),
  );
  fireEvent.click(await savedReturn());
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  fireEvent.click(screen.getByRole("button", { name: /^(# )?Other$/ }));
  await screen.findByRole("textbox", { name: "Message #Other…" });
  await act(async () => finish?.());
  await waitFor(() =>
    expect(account.selectSidebarChannel).toHaveBeenLastCalledWith(
      summer,
      other,
    ),
  );
  expect(account.selectJoinedTeam.mock.calls).toEqual([
    [summer],
    [winter],
    [summer],
  ]);
  expect((await account.readJoinedTeams())?.selectedTeam).toBe(summer);
  expect(account.selectSidebarChannel.mock.calls).toEqual([
    [summer, design],
    [summer, other],
  ]);
  expect(account.readSavedPosts).toHaveBeenCalledTimes(1);
});

test("stepping from a local saved post opens the cross-team reply and does not substitute a removed row on return", async () => {
  const { account, targetInfo } = boot({ cross: true });
  const local = { ...root, id: "l".repeat(26), channelId: home };
  const readWindow = account.readChannelWindow.getMockImplementation();
  if (!readWindow) throw new Error("Missing channel fixture");
  account.readChannelWindow.mockImplementation(async (read) => {
    const page = await readWindow(read);
    return page && read.kind === "around" && read.postId === local.id
      ? { ...page, posts: [local] }
      : page;
  });
  account.readPostDestination.mockResolvedValueOnce({
    postId: local.id,
    channel: { ...targetInfo.channel, id: home, displayName: "Home" },
    team: { ...targetInfo.team, id: winter, displayName: "Winter" },
  });
  account.readPostAnchor.mockResolvedValueOnce({
    postId: local.id,
    channelId: home,
    rootId: null,
    post: local,
  });
  account.readSavedPosts.mockResolvedValueOnce({
    items: [
      {
        id: local.id,
        channelId: home,
        createAt: 999,
        message: "Local saved post",
        cards: [],
      },
      {
        id: reply.id,
        channelId: design,
        rootId: root.id,
        createAt: 123,
        cards: [],
      },
    ],
    firstInaccessiblePostTime: 0,
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Saved messages" }),
  );
  fireEvent.click(
    await within(await savedPanel()).findByRole("button", {
      name: /Local saved post/,
    }),
  );
  await screen.findByText("1 of 2");
  await focusedSavedPost(local.id, ".channels-conversation .timeline-scroll");
  const keyboard = userEvent.setup();
  const next = usesMacOSOverlay ? "{Meta>}g{/Meta}" : "{Control>}g{/Control}";
  await keyboard.keyboard(next);
  await focusedSavedPost(reply.id);
  await savedReturn();
  expect(account.readPostAnchor.mock.calls.map(([id]) => id)).toEqual([
    local.id,
    reply.id,
  ]);
  await keyboard.keyboard(next);
  await screen.findByText(/The list is in team “Winter”/);
  expect(account.readPostAnchor).toHaveBeenCalledTimes(2);
  account.readSavedPosts.mockResolvedValueOnce({
    items: [
      {
        id: local.id,
        channelId: home,
        message: "Remaining local saved post",
        cards: [],
      },
    ],
    firstInaccessiblePostTime: 0,
  });
  account.readPreferences.mockResolvedValueOnce({
    ids: new Set([local.id]),
    upperBound: 1,
  });
  fireEvent.click(await savedReturn());
  const pane = await savedPanel();
  const previous = await within(pane).findByRole("button", {
    name: /Remaining local saved post/,
  });
  const removed = await within(pane).findByText(
    "This message is no longer saved",
  );
  expect(pane.querySelector("[aria-current]")).toBeNull();
  expect(document.activeElement).toBe(previous);
  expect(removed.getAttribute("role")).toBe("status");
  let completeRemoval: (() => void) | undefined;
  account.writeSavedPost.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        completeRemoval = resolve;
      }),
  );
  const regions = Array.from(pane.querySelectorAll('[role="status"]'));
  fireEvent.click(
    within(pane).getByRole("button", { name: "Remove from saved" }),
  );
  expect(regions).toContain(
    await within(pane).findByText("Removing from saved…"),
  );
  expect(
    within(pane).queryByText("This message is no longer saved"),
  ).toBeNull();
  await act(async () => completeRemoval?.());
  await waitFor(() => expect(previous.isConnected).toBe(false));

  account.readSavedPosts.mockResolvedValueOnce({
    items: [
      {
        id: local.id,
        channelId: home,
        message: "Another client saved it again",
        cards: [],
      },
    ],
    firstInaccessiblePostTime: 0,
  });
  fireEvent.click(
    within(pane).getByRole("button", { name: "Close collection" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Saved messages" }));
  const reopened = await savedPanel();
  await within(reopened).findByText("Saved messages updated");
  await within(reopened).findByRole("button", {
    name: /Another client saved it again/,
  });
  expect(
    within(reopened).queryByText("This message is no longer saved"),
  ).toBeNull();
});

test("returning after removal focuses the fresh row at the old index after the full list is known", async () => {
  const { account } = boot({ cross: true });
  const older = {
    id: root.id,
    channelId: design,
    message: "Older saved post",
    cards: [],
    createAt: 123,
  };
  const newer = {
    id: "n".repeat(26),
    channelId: home,
    message: "Newer saved post",
    cards: [],
    createAt: 999,
  };
  account.readSavedPosts.mockResolvedValueOnce({
    items: [
      newer,
      {
        id: reply.id,
        channelId: design,
        rootId: root.id,
        message: "Saved reply preview",
        cards: [],
        createAt: 345,
      },
      older,
    ],
    firstInaccessiblePostTime: 0,
  });
  await visitSavedReply();
  account.readPreferences.mockResolvedValueOnce({
    ids: new Set([older.id, newer.id]),
    upperBound: 1201,
  });
  account.readSavedPosts.mockResolvedValueOnce({
    items: [newer],
    firstInaccessiblePostTime: 0,
  });
  let finish: (() => void) | undefined;
  account.readSavedPostsAtOffset
    .mockRejectedValueOnce(new TypeError("Fixture unavailable page"))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ items: [older], firstInaccessiblePostTime: 0 });
        }),
    );
  fireEvent.click(await savedReturn());
  const pane = await savedPanel();
  const retry = await within(pane).findByRole("button", {
    name: "Retry loading earlier saved messages",
  });
  expect(
    within(pane).queryByText("This message is no longer saved"),
  ).toBeNull();
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  expect(
    within(pane).queryByText("This message is no longer saved"),
  ).toBeNull();
  await act(async () => finish?.());
  const next = within(pane).getByRole("button", { name: /Older saved post/ });
  expect(document.activeElement).toBe(next);
  expect(pane.querySelector("[aria-current]")).toBeNull();
  expect(
    within(pane).getByText("This message is no longer saved"),
  ).toBeTruthy();
  expect(
    account.readSavedPostsAtOffset.mock.calls.map(([, offset]) => offset),
  ).toEqual([60, 60]);
  expect(account.readPreferences).toHaveBeenLastCalledWith(
    expect.any(AbortSignal),
  );
});

test("a still-flagged but inaccessible post does not report a removed bookmark", async () => {
  const { account } = boot({ cross: true });
  await visitSavedReply();
  account.readPreferences.mockResolvedValueOnce({
    ids: new Set([root.id, reply.id]),
    upperBound: 2,
  });
  account.readSavedPosts.mockResolvedValueOnce({
    items: [
      {
        id: root.id,
        channelId: design,
        message: "Only visible saved post",
        cards: [],
      },
    ],
    firstInaccessiblePostTime: 0,
  });
  fireEvent.click(await savedReturn());
  const pane = await savedPanel();
  await within(pane).findByRole("button", { name: /Only visible saved post/ });
  expect(
    within(pane).queryByText("This message is no longer saved"),
  ).toBeNull();
  expect(document.activeElement).toBe(
    within(pane).getByRole("heading", { name: "Saved messages" }),
  );
  expect(pane.querySelector("[aria-current]")).toBeNull();
});

test("a concurrently returned saved row takes precedence over an absent flag snapshot", async () => {
  const { account } = boot({ cross: true });
  await visitSavedReply();
  account.readPreferences.mockResolvedValueOnce({
    ids: new Set([root.id]),
    upperBound: 1201,
  });
  fireEvent.click(await savedReturn());
  const pane = await savedPanel();
  const exact = await within(pane).findByRole("button", {
    name: /Saved reply preview/,
  });
  expect(document.activeElement).toBe(exact);
  expect(exact.getAttribute("aria-current")).toBe("true");
  expect(
    within(pane).queryByText("This message is no longer saved"),
  ).toBeNull();
  expect(account.readSavedPostsAtOffset).not.toHaveBeenCalled();
});

test("manual reopening clears the previous return target and the next cross-team visit checks its own ID", async () => {
  const { account } = boot({ cross: true });
  await visitSavedReply();
  fireEvent.click(await savedReturn());
  const firstReturn = await savedPanel();
  const replyRow = await within(firstReturn).findByRole("button", {
    name: /Saved reply preview/,
  });
  expect(replyRow.getAttribute("aria-current")).toBe("true");
  expect(account.readPreferences).toHaveBeenLastCalledWith(
    expect.any(AbortSignal),
  );

  pressBack();
  expect(firstReturn.isConnected).toBe(false);
  const before = account.readPreferences.mock.calls.length;
  fireEvent.click(
    await screen.findByRole("button", { name: "Saved messages" }),
  );
  const reopened = await savedPanel();
  const rootLink = await within(reopened).findByRole("button", {
    name: /Saved root preview/,
  });
  expect(reopened.querySelector("[aria-current]")).toBeNull();
  await waitFor(() =>
    expect(account.readPreferences).toHaveBeenCalledTimes(before + 1),
  );
  expect(account.readPreferences).toHaveBeenLastCalledWith(
    expect.any(AbortSignal),
  );

  fireEvent.click(rootLink);
  await screen.findByText(root.message);
  fireEvent.click(await savedReturn());
  const secondReturn = await savedPanel();
  const rootRow = await within(secondReturn).findByRole("button", {
    name: /Saved root preview/,
  });
  expect(rootRow.getAttribute("aria-current")).toBe("true");
  expect(secondReturn).not.toBe(firstReturn);
  expect(account.readPreferences).toHaveBeenLastCalledWith(
    expect.any(AbortSignal),
  );
});

test("returning after removal of the only saved item focuses the empty heading", async () => {
  const { account } = boot({ cross: true });
  await visitSavedReply();
  account.readSavedPosts.mockResolvedValueOnce({
    items: [],
    firstInaccessiblePostTime: 0,
  });
  account.readPreferences.mockResolvedValueOnce({
    ids: new Set(),
    upperBound: 0,
  });
  fireEvent.click(await savedReturn());
  const pane = within(await savedPanel());
  const empty = await pane.findByRole("heading", { name: "No saved messages" });
  expect(document.activeElement).toBe(empty);
  expect(pane.queryByText("This message is no longer saved")).toBeNull();
});

test.each(["consecutive", "interrupted"] as const)(
  "published links share the delivery gate for %s navigation",
  async (scenario) => {
    const { account } = boot();
    const source = {
      ...root,
      id: "v".repeat(26),
      channelId: home,
      message: `[Open reply](${href(reply.id)})`,
    };
    const linkedReply = { ...reply, message: `[Open root](${href(root.id)})` };
    account.readChannelWindow.mockImplementation(async (q) => ({
      posts:
        q.kind === "latest" && q.channelId === home
          ? [source]
          : q.kind === "around"
            ? [q.postId === root.id ? root : linkedReply]
            : [],
      newer: { kind: "end" },
      older: { kind: "end" },
      firstInaccessiblePostTime: 0,
    }));
    account.readPostAnchor.mockImplementation(async (postId) => ({
      postId,
      rootId: postId === reply.id ? root.id : null,
      channelId: design,
      post: postId === reply.id ? linkedReply : root,
    }));
    account.readThreadPage.mockResolvedValue({
      kind: "page",
      root: { ...root, messageSource: undefined, rootId: "", deleteAt: 0 },
      replies: [{ ...linkedReply, messageSource: undefined, deleteAt: 0 }],
      next: null,
    });
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    fireEvent.click(await screen.findByRole("link", { name: "Open reply" }));
    const toRoot = await screen.findByRole("link", { name: "Open root" });
    expect(toRoot.closest(".thread-feed")).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(toRoot.closest("[data-post-id]")),
    );
    if (scenario === "interrupted") {
      act(() => (document.activeElement as HTMLElement).blur());
      act(() => enqueue("next", href(root.id)));
      hasFocus.mockReturnValue(true);
      fireEvent(window, new Event("focus"));
      await screen.findByText(/The linked message is waiting/);
      expect(account.readPostAnchor.mock.calls.map(([id]) => id)).toEqual([
        reply.id,
      ]);
      expect(acks).toEqual([]);
      closeLink();
      await waitFor(() =>
        expect(acks).toEqual([{ id: "next", row: root.id, thread: false }]),
      );
      return;
    }
    // The visible destination can be activated before the next focused-frame receipt.
    hasFocus.mockReturnValue(true);
    fireEvent.click(toRoot);
    await waitFor(() => {
      expect((document.activeElement as HTMLElement).dataset.postId).toBe(
        root.id,
      );
      expect(document.activeElement?.closest(".thread-feed")).toBeNull();
    });
    expect(account.readPostAnchor.mock.calls.map(([id]) => id)).toEqual([
      reply.id,
      root.id,
    ]);
    expect(acks).toEqual([]);
  },
);

test.each(["timeline", "message menu"] as const)(
  "channel and thread timestamps navigate from the %s to the exact published message",
  async (source) => {
    if (source === "message menu")
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: query.includes("pointer: coarse"),
      }));
    const { account } = boot();
    const question = { ...root, channelId: home, message: "Timestamp source" };
    const first = {
      ...reply,
      channelId: home,
      rootId: root.id,
      displayPriority: "standard" as const,
      aiAttribution: { kind: "none" as const },
    };
    const grouped = {
      ...first,
      id: "y".repeat(26),
      message: "Timestamp continuation",
      createAt: first.createAt + 1,
      updateAt: first.updateAt + 1,
    };
    account.readPostDestination.mockImplementation(async (postId) => ({
      postId,
      channel: {
        id: home,
        displayName: "Town Square",
        kind: "O",
        joined: true,
      },
      team: { id: winter, displayName: "Winter", kind: "O", joined: true },
    }));
    account.readChannelWindow.mockResolvedValue({
      posts: [question],
      newer: { kind: "end" },
      older: { kind: "end" },
      firstInaccessiblePostTime: 0,
    });
    account.readPostAnchor.mockImplementation(async (postId) => ({
      postId,
      rootId: postId === question.id ? null : question.id,
      channelId: home,
      post: postId === question.id ? question : grouped,
    }));
    account.readThreadPage.mockResolvedValue({
      kind: "page",
      root: { ...question, messageSource: undefined, rootId: "", deleteAt: 0 },
      replies: [grouped, first].map((post) => ({
        ...post,
        messageSource: undefined,
        rootId: root.id,
        deleteAt: 0,
      })),
      next: null,
    });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const row = (await screen.findByText(question.message)).closest("article");
    if (!row) throw Error("Missing the channel message");
    const clock = within(row).getByRole("link");
    expect(clock.getAttribute("href")).toBe(href(question.id));
    clock.focus();
    await userEvent.keyboard("{Enter}");
    await waitForPublishedReceipt(question.id);

    const focused = document.activeElement;
    if (!(focused instanceof HTMLElement))
      throw Error("Missing the focused post");
    fireEvent.click(
      within(focused).getByRole("button", { name: /Open thread/ }),
    );
    const groupedRow = (await screen.findByText(grouped.message)).closest(
      "article",
    );
    if (!groupedRow) throw Error("Missing the continuation");
    const groupedClock = within(groupedRow).getByRole("link");
    if (!isAndroid)
      expect(groupedClock.closest(".timeline-continuation-time")).toBeTruthy();
    expect(groupedClock.getAttribute("href")).toBe(href(grouped.id));
    if (source === "message menu") {
      await userEvent.click(
        within(groupedRow).getByRole("button", { name: /^Message actions/ }),
      );
      const menu = await screen.findByRole("dialog", {
        name: "Message actions",
      });
      const byline = menu.querySelector<HTMLElement>(".post-actions-byline");
      if (!byline) throw Error("Missing the message menu byline");
      await userEvent.click(within(byline).getByRole("link"));
      expect(menu.isConnected).toBe(false);
    } else {
      await userEvent.click(groupedClock);
    }
    await waitForPublishedReceipt(grouped.id);
    expect(document.activeElement?.closest(".thread-feed")).toBeTruthy();
    expect(account.readPostAnchor.mock.calls.map(([id]) => id)).toEqual([
      question.id,
      grouped.id,
    ]);
    const back = await observedReadingHistory().prepareReturn(
      new AbortController().signal,
    );
    expect(back).toMatchObject({
      kind: "ready",
      origin: { channelId: home, rootId: root.id, postId: grouped.id },
    });
  },
);

test("a focused published link in the incoming destination allows its visible OS receipt and then opens the link", async () => {
  const nativeFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  queue.push({ id: "1", href: href(root.id) });
  const { account } = boot();
  const linkedRoot = { ...root, message: `[Open reply](${href(reply.id)})` };
  account.readChannelWindow.mockImplementation(async (q) => ({
    posts: q.kind === "around" ? [linkedRoot] : [],
    newer: { kind: "end" },
    older: { kind: "end" },
    firstInaccessiblePostTime: 0,
  }));
  account.readPostAnchor.mockImplementation(async (postId) => ({
    postId,
    rootId: postId === reply.id ? root.id : null,
    channelId: design,
    post: postId === reply.id ? reply : linkedRoot,
  }));

  const link = await screen.findByRole("link", { name: "Open reply" });
  await waitFor(() =>
    expect(document.activeElement).toBe(link.closest("[data-post-id]")),
  );
  await userEvent.setup().click(link);
  expect(document.activeElement).toBe(link);
  expect(acks).toEqual([]);
  expect(account.readPostAnchor.mock.calls.map(([id]) => id)).toEqual([
    root.id,
  ]);

  Object.defineProperty(link, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(0, 550, 50, 20),
  });
  visible = false;
  nativeFocus.mockReturnValue(true);
  fireEvent(window, new Event("focus"));
  await act(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  expect(acks).toEqual([]);
  // The message has entered the viewport. Its nested link is still below it.
  visible = true;
  fireEvent.scroll(link);
  await waitFor(() => {
    expect(acks).toEqual([{ id: "1", row: root.id, thread: false }]);
    expect(document.activeElement?.closest(".thread-feed")).toBeTruthy();
    expect((document.activeElement as HTMLElement).dataset.postId).toBe(
      reply.id,
    );
  });
  expect(account.readPostAnchor.mock.calls.map(([id]) => id)).toEqual([
    root.id,
    reply.id,
  ]);
  expect(queue).toEqual([]);
});

const originPost = { ...root, id: "v".repeat(26), message: "Original source" };
function publishedConversation(first: string, cross = false) {
  const { account, targetInfo, view } = boot({ cross });
  const source = {
    ...originPost,
    channelId: cross ? home : design,
    message: first,
  };
  if (cross) {
    account.readPostDestination.mockImplementation(async (id) =>
      id === source.id
        ? {
            postId: id,
            channel: { ...targetInfo.channel, id: home, displayName: "Home" },
            team: { ...targetInfo.team, id: winter, displayName: "Winter" },
          }
        : { ...targetInfo, postId: id },
    );
  }
  const next = {
    ...reply,
    message: `[Continue to the root](${href(root.id)})`,
  };
  const posts = new Map([source, next, root].map((post) => [post.id, post]));
  account.readPostAnchor.mockImplementation(async (id) => {
    const post = posts.get(id);
    if (!post) throw new ResponseError(new Response(null, { status: 404 }));
    return { postId: id, rootId: post.rootId, channelId: post.channelId, post };
  });
  account.readChannelWindow.mockImplementation(async ({ channelId }) => ({
    posts: [source, root].filter((post) => post.channelId === channelId),
    newer: { kind: "end" },
    older: { kind: "end" },
    firstInaccessiblePostTime: 0,
  }));
  account.readThreadPage.mockResolvedValue({
    kind: "page",
    root: { ...root, messageSource: undefined, rootId: "", deleteAt: 0 },
    replies: [{ ...next, messageSource: undefined, deleteAt: 0 }],
    next: null,
  });
  return { account, targetInfo, view, source };
}
function observedReadingHistory() {
  const history = vi
    .mocked(createPublishedReadingHistory)
    .mock.results.at(-1)?.value;
  if (!history)
    throw new Error("Missing reading history for the active account");
  return history;
}
async function openSyntheticDesign() {
  fireEvent.click(await screen.findByRole("button", { name: /^(# )?Design$/ }));
}
async function waitForPublishedReceipt(id: string) {
  await waitFor(() => {
    expect((document.activeElement as HTMLElement).dataset.postId).toBe(id);
    const latest = vi.mocked(useSystemPermalink).mock.results.at(-1);
    expect(latest?.type).toBe("return");
    expect(latest?.value?.request).toBeUndefined();
  });
}

test("successive published links remember the exact channel and thread origins in reverse order", async () => {
  const sourceHref = href(reply.id);
  const { account } = publishedConversation(
    `[First copy](${sourceHref}) [Second copy](${sourceHref})`,
  );
  await openSyntheticDesign();
  const second = await screen.findByRole("link", { name: "Second copy" });
  const history = observedReadingHistory();
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  act(() => {
    fireEvent.click(second);
    fireEvent.click(second);
  });
  const continuation = await screen.findByRole("link", {
    name: "Continue to the root",
  });
  await waitFor(() =>
    expect(document.activeElement).toBe(continuation.closest("article")),
  );
  expect(history.hasPrevious()).toBe(false);
  expect(account.readPostAnchor.mock.calls.map(([id]) => id)).toEqual([
    reply.id,
  ]);
  hasFocus.mockReturnValue(true);
  continuation.focus();
  fireEvent.click(continuation);
  await waitForPublishedReceipt(root.id);
  const { signal } = new AbortController();
  const thread = await history.prepareReturn(signal);
  expect(thread.kind).toBe("ready");
  if (thread.kind !== "ready") throw new Error("Thread origin unavailable");
  expect(thread.origin).toMatchObject({
    teamId: winter,
    channelId: design,
    rootId: root.id,
    postId: reply.id,
    link: { href: href(root.id), occurrence: 0 },
    reading: { anchors: [{ id: reply.id, offset: 20, published: true }] },
  });
  expect(thread.post.id).toBe(reply.id);
  expect(thread.commit()).toBe(true);
  expect(thread.commit()).toBe(false);
  const channel = await history.prepareReturn(signal);
  expect(channel.kind).toBe("ready");
  if (channel.kind !== "ready") throw new Error("Channel origin unavailable");
  expect(channel.origin).toMatchObject({
    teamId: winter,
    channelId: design,
    rootId: null,
    postId: originPost.id,
    link: { href: sourceHref, occurrence: 1 },
    reading: { anchors: [{ id: originPost.id, offset: 20, published: true }] },
  });
  expect(channel.commit()).toBe(true);
  expect(await history.prepareReturn(signal)).toEqual({ kind: "empty" });
  expect(acks).toEqual([]);
});

const readingBack = () =>
  screen.findByRole("button", { name: /^Back to link/ });

test.each(["already focused", "still loading"] as const)(
  "opening a pinned post while a system destination is %s lets the next link proceed",
  async (position) => {
    const { account, source } = publishedConversation("Pinned source");
    account.readPinnedChannelPosts.mockResolvedValue({
      items: [
        {
          id: source.id,
          channelId: source.channelId,
          message: source.message,
          cards: [],
        },
      ],
      firstInaccessiblePostTime: 0,
    });
    await openSyntheticDesign();
    const nativeFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    let releaseRead: (() => void) | undefined;
    if (position === "still loading") {
      const readChannelWindow =
        account.readChannelWindow.getMockImplementation();
      if (!readChannelWindow) throw Error("Missing channel window fixture");
      account.readChannelWindow.mockImplementation(async (query) => {
        if (!releaseRead && query.kind === "around" && query.postId === root.id)
          await new Promise<void>((resolve) => {
            releaseRead = resolve;
          });
        return readChannelWindow(query);
      });
    }
    act(() => enqueue("first", href(root.id)));
    if (position === "already focused") {
      await waitFor(() =>
        expect((document.activeElement as HTMLElement).dataset.postId).toBe(
          root.id,
        ),
      );
    } else {
      await waitFor(() => expect(releaseRead).toBeTypeOf("function"));
    }
    fireEvent.click(
      await screen.findByRole("button", { name: "Channel info" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Pinned messages" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Pinned source/ }),
    );
    await waitFor(() =>
      expect((document.activeElement as HTMLElement).dataset.postId).toBe(
        source.id,
      ),
    );
    await act(async () => releaseRead?.());
    act(() => enqueue("next", href(reply.id)));
    nativeFocus.mockReturnValue(true);
    fireEvent.focus(window);
    await waitForPostActions();
    expect(acks).toEqual([]);
    expect(
      account.readPostDestination.mock.calls.map(([id]) => id),
    ).not.toContain(reply.id);
    closeLink();
    await waitFor(() =>
      expect(acks.map(({ id }) => id)).toEqual(["first", "next"]),
    );
    expect(acks[1]?.row).toBe(reply.id);
  },
);

test("returning to a link in a pinned post keeps a single action back to its row", async () => {
  const { account, source } = publishedConversation(
    `[Open reply](${href(reply.id)})`,
  );
  account.readPinnedChannelPosts.mockResolvedValue({
    items: [
      {
        id: source.id,
        channelId: source.channelId,
        message: source.message,
        cards: [],
      },
    ],
    firstInaccessiblePostTime: 0,
  });
  await openSyntheticDesign();
  fireEvent.click(await screen.findByRole("button", { name: "Channel info" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Pinned messages" }),
  );
  const pinnedRow = () => screen.findByRole("button", { name: /Open reply/ });
  fireEvent.click(await pinnedRow());
  await waitForPublishedReceipt(source.id);
  const firstBack = await screen.findByRole("button", {
    name: "Back to pinned messages",
  });
  const firstBar = firstBack.closest<HTMLElement>(".collection-result-steps");
  if (!firstBar) throw Error("Missing initial Pins traversal bar");
  const steps = within(firstBar);
  expect(steps.getByText("1 of 1", { exact: true })).toBeTruthy();
  expect(
    steps.getByRole("button", { name: "Previous in list" }),
  ).toHaveProperty("disabled", true);
  expect(steps.getByRole("button", { name: "Next in list" })).toHaveProperty(
    "disabled",
    true,
  );
  const sourceLink = () => screen.getByRole("link", { name: "Open reply" });
  fireEvent.click(sourceLink());
  await waitForPublishedReceipt(reply.id);
  fireEvent.click(await readingBack());
  await waitFor(() => expect(document.activeElement).toBe(sourceLink()));

  const back = await screen.findByRole("button", {
    name: "Back to pinned messages",
  });
  const bar = back.closest<HTMLElement>(".collection-result-steps");
  if (!bar) throw Error("Missing shared return bar for Pins");
  expect(within(bar).getAllByRole("button")).toEqual([back]);
  fireEvent.click(back);
  const restored = await pinnedRow();
  await waitFor(() => expect(document.activeElement).toBe(restored));
});

test.each(["published", "system"] as const)(
  "Back to link cannot use its previous source while a %s destination awaits acknowledgement",
  async (kind) => {
    const { account } = publishedConversation(
      `[Start reading](${href(reply.id)})`,
    );
    await openSyntheticDesign();
    fireEvent.click(await screen.findByRole("link", { name: "Start reading" }));
    await waitForPublishedReceipt(reply.id);
    expect((await readingBack()).getAttribute("aria-disabled")).toBeNull();

    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    if (kind === "published") {
      fireEvent.click(
        screen.getByRole("link", { name: "Continue to the root" }),
      );
    } else enqueue("1", href(root.id));
    await waitFor(() =>
      expect((document.activeElement as HTMLElement).dataset.postId).toBe(
        root.id,
      ),
    );
    const back = await readingBack();
    expect(back.getAttribute("aria-disabled")).toBe("true");
    expect(back.tabIndex).toBe(-1);
    expect(fireEvent.pointerDown(back)).toBe(false);
    const reads = account.readPostDestination.mock.calls.length;
    await act(async () => {
      fireEvent.click(back);
      if (usesMacOSOverlay)
        fireEvent.keyDown(window, { metaKey: true, code: "BracketLeft" });
      else if (process.env.TAURI_ENV_PLATFORM === "android") nativeBack?.();
      else fireEvent.keyDown(window, { altKey: true, key: "ArrowLeft" });
    });
    expect(account.readPostDestination).toHaveBeenCalledTimes(reads);
    expect(acks).toEqual([]);

    focus.mockReturnValue(true);
    fireEvent(window, new Event("focus"));
    await waitForPublishedReceipt(root.id);
    if (kind === "system")
      await waitFor(() =>
        expect(acks).toEqual([{ id: "1", row: root.id, thread: false }]),
      );
    const ready = await readingBack();
    expect(ready.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(ready);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("link", {
          name: kind === "published" ? "Continue to the root" : "Start reading",
        }),
      ),
    );
  },
);

test.each([false, true])(
  "settings follow platform composer behavior and server link previews %s",
  async (linkPreviewsEnabled) => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const { account } = publishedConversation("Settings availability");
    Object.assign(account, {
      readOwnNotificationSettings: vi
        .fn()
        .mockResolvedValue({ desktop: "mention" }),
    });
    const settings = await account.readWorkspaceSettings();
    account.readWorkspaceSettings.mockResolvedValue({
      ...settings,
      server: {
        ...settings.server,
        linkPreviewsEnabled,
        emojiPickerEnabled: linkPreviewsEnabled,
      },
    });
    await openSyntheticDesign();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    const findSection = (name: string) =>
      dialog.queryByRole("tab", { name }) ??
      dialog.queryByRole("button", { name });
    expect(Boolean(findSection("Messages"))).toBe(!isMobile);
    const display = findSection("Display");
    if (!display) throw Error("Missing Display");
    fireEvent.click(display);
    await dialog.findByText("People and time");
    const clickToReply = dialog.queryByRole<HTMLInputElement>("checkbox", {
      name: "Open threads by clicking a message",
    });
    expect(clickToReply?.checked).toBe(isMobile ? undefined : true);
    expect(Boolean(dialog.queryByRole("button", { name: /^Images / }))).toBe(
      !isMobile,
    );

    expect(
      Boolean(
        dialog.queryByRole("checkbox", { name: "Recent reactions on hover" }),
      ),
    ).toBe(!isMobile && linkPreviewsEnabled);
    expect(
      Boolean(dialog.queryByRole("checkbox", { name: "Link previews" })),
    ).toBe(linkPreviewsEnabled);
  },
);

test("the saved click-to-reply preference applies to the desktop message gesture", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account } = publishedConversation("Click settings message");
  const settings = await account.readWorkspaceSettings();
  const set = (clickToReply: boolean) =>
    account.readWorkspaceSettings.mockResolvedValue({
      ...settings,
      preferences: {
        ...settings.preferences,
        display: { ...settings.preferences.display, clickToReply },
      },
    });
  const write = vi.fn(async (setting: { value: boolean }) => {
    set(setting.value);
    return true;
  });
  Object.assign(account, { updateAccountDisplaySetting: write });
  if (isMobile) set(false);
  await openSyntheticDesign();
  const message = () => screen.getByText("Click settings message");
  await screen.findByText("Click settings message");
  const open = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    fireEvent.click(
      dialog.queryByRole("tab", { name: "Display" }) ??
        dialog.getByRole("button", { name: "Display" }),
    );
    return dialog;
  };
  const name = "Open threads by clicking a message";
  const closeThread = () =>
    screen.queryByRole("button", { name: "Close thread" });
  async function tap(target: HTMLElement) {
    const hit = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
    Object.defineProperty(document, "elementFromPoint", {
      value: () => target,
      configurable: true,
    });
    try {
      await userEvent.setup().pointer({ keys: "[TouchA]", target });
    } finally {
      if (hit) Object.defineProperty(document, "elementFromPoint", hit);
      else Reflect.deleteProperty(document, "elementFromPoint");
    }
  }
  const dialog = await open();
  if (isMobile) {
    expect(dialog.queryByRole("checkbox", { name })).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    await tap(message());
    await screen.findByRole("button", { name: "Close thread" });
    expect(write).not.toHaveBeenCalled();
    return;
  }
  const toggle = dialog.getByRole<HTMLInputElement>("checkbox", { name });
  expect(toggle.checked).toBe(true);
  fireEvent.click(toggle);
  await dialog.findByText(`Saved “${name}”.`);
  expect(write).toHaveBeenLastCalledWith(
    { kind: "clickToReply", value: false },
    expect.any(AbortSignal),
  );
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  fireEvent.click(message(), { detail: 1 });
  expect(closeThread()).toBeNull();
  await tap(message());
  expect(closeThread()).toBeNull();
  const row = message().closest("article");
  if (!row) throw Error("Missing message row");
  const replyButton = within(row).getByRole("button", { name: /Open thread/ });
  replyButton.focus();
  await userEvent.setup().keyboard("{Enter}");
  fireEvent.click(await screen.findByRole("button", { name: "Close thread" }));

  const reopened = await open();
  const saved = reopened.getByRole<HTMLInputElement>("checkbox", { name });
  expect(saved.checked).toBe(false);
  fireEvent.click(saved);
  await reopened.findByText(`Saved “${name}”.`);
  expect(write).toHaveBeenLastCalledWith(
    { kind: "clickToReply", value: true },
    expect.any(AbortSignal),
  );
  fireEvent.click(reopened.getByRole("button", { name: "Close" }));
  fireEvent.click(message(), { detail: 1 });
  await screen.findByRole("button", { name: "Close thread" });
});

test.each([
  [
    "restored team",
    "false",
    "Asia/Vladivostok",
    "UTC",
    "9:45 AM",
    "Thursday, July 2",
    "Vladivostok",
  ],
  [
    "chosen team",
    "false",
    "Asia/Vladivostok",
    "UTC",
    "9:45 AM",
    "Thursday, July 2",
    "Vladivostok",
  ],
  [
    "unavailable manual zone",
    "false",
    "Mars/Olympus",
    "Asia/Vladivostok",
    "11:45 PM",
    "Wednesday, July 1",
    "Select a time zone",
  ],
  [
    "automatic profile",
    "true",
    "UTC",
    "Asia/Vladivostok",
    "9:45 AM",
    "Thursday, July 2",
    "Automatic · Vladivostok",
  ],
] as const)(
  "cold offline history and Display use the prepared own profile for %s",
  async (entry, useAutomaticTimezone, manualTimezone, deviceZone, clock, day, selection) => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    vi.spyOn(profileTimezone, "deviceTimezone").mockReturnValue(deviceZone);
    const { account } = boot({
      initialTeam: entry === "chosen team" ? null : winter,
    });
    const pending = deferred();
    const profile = channelProfile({
      id: user,
      username: "reader",
      timezone: {
        useAutomaticTimezone,
        automaticTimezone: "UTC",
        manualTimezone,
      },
    });
    account.readSavedProfiles.mockImplementation(async ({ ids }) => {
      if (!ids.includes(user)) return { profiles: {}, usernames: {} };
      await pending.promise;
      return { profiles: { [user]: profile }, usernames: { reader: user } };
    });
    const midnight = {
      ...root,
      channelId: home,
      createAt: Date.UTC(2026, 6, 1, 23, 45),
      message: "First offline midnight post",
    };
    account.readChannelWindow.mockResolvedValue({
      posts: [midnight],
      newer: { kind: "end" },
      older: { kind: "end" },
      firstInaccessiblePostTime: 0,
    });
    if (entry === "chosen team")
      fireEvent.click(await screen.findByRole("button", { name: "Winter" }));
    await waitFor(() =>
      expect(account.readSavedProfiles).toHaveBeenCalledWith({
        ids: [user],
        usernames: [],
      }),
    );
    expect(screen.queryByText(midnight.message)).toBeNull();
    await act(async () => pending.resolve());
    const row = (await screen.findByText(midnight.message)).closest("article");
    expect(row?.querySelector("time")?.textContent).toBe(clock);
    expect(screen.getByText(day)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    fireEvent.click(
      dialog.queryByRole("tab", { name: "Display" }) ??
        dialog.getByRole("button", { name: "Display" }),
    );
    const picker = dialog.getByRole("button", {
      name: `Time zone ${selection}`,
    });
    expect(picker.getAttribute("aria-disabled")).toBe("true");
  },
);

test.each([
  ["channel", "message"],
  ["channel", "link"],
  ["channel", "timestamp"],
  ["channel", "quote"],
  ["channel", "reply count"],
  ["channel", "editor"],
  ["thread", "message"],
  ["thread", "link"],
  ["thread", "timestamp"],
  ["thread", "quote"],
  ["thread", "editor"],
] as const)(
  "a foreground time zone refresh keeps focus in a regrouped %s %s",
  async (surface, target) => {
    const { account } = boot();
    let timeZone = "UTC";
    const refresh = vi.fn(async () => ({
      selection: timeZone,
      manualZone: timeZone,
      timeZone,
    }));
    Object.assign(account, { refreshAccountDisplayTimezone: refresh });
    const label = "Focused midnight message";
    let midnight: LocalPost = {
      ...(surface === "channel" ? root : reply),
      message:
        target === "link" ? `[${label}](https://example.test/guide)` : label,
      createAt: Date.UTC(2026, 6, 1, 23, 45),
    };
    if (target === "reply count")
      midnight.threadSummary = {
        replyCount: 1,
        lastReplyAt: midnight.createAt,
        participantIds: [],
      };
    if (target === "editor") {
      const settings = await account.readWorkspaceSettings();
      account.readWorkspaceSettings.mockResolvedValue({
        ...settings,
        server: { ...settings.server, postEditLimitSeconds: "-1" },
      });
      account.readSavedTeamRoles.mockResolvedValue({
        systemRoles: "",
        definitions: [
          {
            name: "writer",
            permissions: ["create_post", "read_channel_content", "edit_post"],
          },
        ],
      });
      account.readPostAnchor.mockResolvedValue({
        postId: midnight.id,
        channelId: midnight.channelId,
        rootId: midnight.rootId,
        post: midnight,
      });
    }
    if (target === "quote") {
      const source = {
        ...root,
        id: "q".repeat(26),
        createAt: midnight.createAt,
      };
      const author = channelProfile({ id: user, username: "reader" });
      midnight = {
        ...midnight,
        cards: [
          {
            fields: [],
            linkPreview: {
              kind: "permalink",
              postId: source.id,
              channelId: design,
              team: "winter",
              channelName: "design",
              channelType: "O",
            },
          },
        ],
      };
      Object.assign(account, {
        prepareOpeningPosts: (
          rows: LocalPost[],
          _signal: AbortSignal,
          isCurrent?: () => boolean,
        ) =>
          preparePermalinkQuotes(
            rows,
            async () => [source],
            async () => () => author,
            () => ({ guard: () => () => true, finish: () => {} }),
            isCurrent,
          ),
        readPermalinkPost: vi.fn().mockResolvedValue(source),
      });
      account.readSavedProfiles.mockResolvedValue({
        profiles: { [user]: author },
        usernames: { reader: user },
      });
    }
    account.readChannelWindow.mockImplementation(async ({ channelId }) => ({
      posts:
        channelId === design ? [surface === "channel" ? midnight : root] : [],
      newer: { kind: "end" },
      older: { kind: "end" },
      firstInaccessiblePostTime: 0,
    }));
    account.readThreadPage.mockResolvedValue({
      kind: "page",
      root: { ...root, messageSource: undefined, rootId: "", deleteAt: 0 },
      replies: [
        { ...midnight, messageSource: undefined, rootId: root.id, deleteAt: 0 },
      ],
      next: null,
    });
    await openSyntheticDesign();
    if (surface === "thread")
      fireEvent.click(
        await screen.findByRole("button", { name: "Open thread" }),
      );
    const row = (await screen.findByText(label)).closest("article");
    const pane = row?.closest<HTMLElement>(".thread-feed, .timeline-scroll");
    if (!row || !pane) throw Error("Missing message timeline");
    vi.spyOn(pane, "clientHeight", "get").mockReturnValue(500);
    const history = within(pane);
    expect(history.getByText("Wednesday, July 1")).toBeTruthy();
    const draft = "Keep the edited selection";
    if (target === "editor") {
      fireEvent.click(
        await within(row).findByRole("button", { name: /Message actions/ }),
      );
      const menu = within(
        await screen.findByRole("dialog", { name: "Message actions" }),
      );
      fireEvent.click(await menu.findByRole("button", { name: "Edit" }));
      const editor = await history.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Edit message",
      });
      fireEvent.change(editor, { target: { value: draft } });
      editor.setSelectionRange(2, 9, "backward");
    }
    function focusedTarget(article: HTMLElement) {
      if (target === "link")
        return within(article).getByRole("link", { name: label });
      if (target === "timestamp")
        return article.querySelector<HTMLElement>(
          "time .message-metadata-link",
        );
      if (target === "quote")
        return article.querySelector<HTMLElement>(".message-quote a");
      if (target === "reply count")
        return within(article).getByRole("button", {
          name: /Open thread, 1 reply/,
        });
      if (target === "editor")
        return within(article).getByRole<HTMLTextAreaElement>("textbox", {
          name: "Edit message",
        });
      return article;
    }
    const first = await waitFor(() => {
      const element = focusedTarget(row);
      if (!element) throw Error("Missing focus target");
      return element;
    });
    first.focus();
    expect(document.activeElement).toBe(first);
    timeZone = "Asia/Vladivostok";
    await act(async () => window.dispatchEvent(new Event("focus")));
    await history.findByText("Thursday, July 2");
    const currentRow = pane.querySelector<HTMLElement>(
      `article[data-post-id="${midnight.id}"]`,
    );
    if (!currentRow) throw Error("Missing regrouped message");
    const current = focusedTarget(currentRow);
    expect(current).toBeTruthy();
    expect(document.activeElement).toBe(current);
    if (current instanceof HTMLTextAreaElement) {
      expect(current.value).toBe(draft);
      expect([
        current.selectionStart,
        current.selectionEnd,
        current.selectionDirection,
      ]).toEqual([2, 9, "backward"]);
    } else {
      expect(currentRow.querySelector("time")?.textContent).toBe("9:45 AM");
    }
  },
);

test("date suggestions use the signed search zone while the display profile is loading", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-07-01T23:45:00Z"));
    vi.spyOn(profileTimezone, "deviceTimezone").mockReturnValue("UTC");
    const { account } = boot();
    const display = vi.fn(() => new Promise<never>(() => {}));
    Object.assign(account, { refreshAccountDisplayTimezone: display });
    account.readSearchTimezone.mockResolvedValue("Asia/Vladivostok");
    fireEvent.click(await screen.findByRole("button", { name: "Search" }));
    const form = within(await screen.findByRole("dialog"));
    const field = form.getByRole<HTMLInputElement>("combobox");
    fireEvent.change(field, { target: { value: "on:" } });
    const first = (await form.findAllByRole("option"))[0];
    expect(first.textContent).toContain("2026-07-02");
    expect(display).toHaveBeenCalledOnce();
    fireEvent.click(first);
    fireEvent.click(form.getByRole("button", { name: "Search" }));
    await waitFor(() =>
      expect(account.readPostSearchPage).toHaveBeenCalledWith(
        expect.objectContaining({
          terms: "on:2026-07-02",
          timeZoneOffsetSeconds: 36000,
        }),
        expect.any(AbortSignal),
      ),
    );
  } finally {
    vi.useRealTimers();
  }
});

test.each(["missing display block", "failed settings read"] as const)(
  "Display can save a signed time zone with %s",
  async (unavailable) => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const { account } = boot();
    if (unavailable === "failed settings read") {
      account.readWorkspaceSettings.mockRejectedValue(
        new TypeError("storage unavailable"),
      );
    } else {
      const settings = await account.readWorkspaceSettings();
      account.readWorkspaceSettings.mockResolvedValue({
        ...settings,
        preferences: { ...settings.preferences, display: undefined },
      });
    }
    let timeZone = "Asia/Vladivostok";
    const refresh = vi.fn(async () => ({
      selection: timeZone,
      manualZone: timeZone,
      timeZone,
    }));
    const write = vi.fn(async (selection: string) => {
      timeZone = selection;
    });
    Object.assign(account, {
      refreshAccountDisplayTimezone: refresh,
      updateAccountDisplayTimezone: write,
    });
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    fireEvent.click(
      dialog.queryByRole("tab", { name: "Display" }) ??
        dialog.getByRole("button", { name: "Display" }),
    );
    await dialog.findByText("Some account settings haven’t loaded yet.");
    const picker = await dialog.findByRole("button", {
      name: "Time zone Vladivostok",
    });
    expect(picker.hasAttribute("aria-disabled")).toBe(false);
    fireEvent.click(picker);
    const list = within(
      await screen.findByRole("listbox", { name: "Time zone" }),
    );
    fireEvent.click(list.getByRole("option", { name: "Berlin" }));
    expect(
      await dialog.findByRole("button", { name: "Time zone Berlin" }),
    ).toBe(picker);
    expect(write).toHaveBeenCalledWith(
      "Europe/Berlin",
      expect.any(AbortSignal),
    );
  },
);

test("Display offers a retry when the pending time zone read fails", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account } = publishedConversation("Time zone example");
  let refuseRead!: () => void;
  const pending = new Promise<never>((_, reject) => {
    refuseRead = () =>
      reject(new ResponseError(new Response(null, { status: 503 })));
  });
  const refresh = vi.fn().mockReturnValueOnce(pending).mockResolvedValue({
    selection: "Asia/Vladivostok",
    manualZone: "Asia/Vladivostok",
    timeZone: "Asia/Vladivostok",
  });
  Object.assign(account, { refreshAccountDisplayTimezone: refresh });
  await openSyntheticDesign();
  expect(refresh).toHaveBeenCalledOnce();
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Settings" }),
  );
  fireEvent.click(
    dialog.queryByRole("tab", { name: "Display" }) ??
      dialog.getByRole("button", { name: "Display" }),
  );
  expect(
    dialog
      .getByRole("button", { name: "Time zone —" })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  const pendingAnnouncements = dialog.getAllByRole("status");
  expect(dialog.queryByRole("button", { name: "Retry" })).toBeNull();
  await act(async () => refuseRead());
  const failure = await dialog.findByText("Couldn’t load the time zone.");
  expect(pendingAnnouncements).toContain(failure);
  expect(failure.getAttribute("aria-live")).toBe("polite");
  const retry = dialog.getByRole("button", { name: "Retry" });
  retry.focus();
  expect(document.activeElement).toBe(retry);
  await userEvent.setup().keyboard("{Enter}");
  const picker = await dialog.findByRole("button", {
    name: "Time zone Vladivostok",
  });
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(picker.hasAttribute("aria-disabled")).toBe(false);
});

test("the time zone list retries separately, searches server choices and keeps an absent saved zone", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account } = publishedConversation("Time zone list");
  let timeZone = "Europe/Madrid";
  const write = vi.fn(async (zone: string) => {
    timeZone = zone;
  });
  const catalog = deferred();
  const read = vi
    .fn()
    .mockImplementationOnce(async () => {
      await catalog.promise;
      throw new Error("network");
    })
    .mockResolvedValue([
      "Asia/Kathmandu",
      "America/New_York",
      "Mars/Olympus",
      "Asia/Kathmandu",
      "+03:00",
    ]);
  Object.assign(account, {
    readSupportedTimezones: read,
    refreshAccountDisplayTimezone: async () => ({
      selection: timeZone,
      manualZone: timeZone,
      timeZone,
    }),
    updateAccountDisplayTimezone: write,
  });
  await openSyntheticDesign();
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Settings" }),
  );
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(
    dialog.queryByRole("tab", { name: "Display" }) ??
      dialog.getByRole("button", { name: "Display" }),
  );
  const announcements = dialog.getAllByRole("status");
  const picker = await dialog.findByRole("button", {
    name: "Time zone Madrid",
  });
  const loading = await dialog.findByText("Loading time zones…");
  expect(picker.getAttribute("aria-disabled")).toBe("true");
  expect(picker.getAttribute("aria-describedby")).toBe(loading.id);
  catalog.resolve();
  const error = await dialog.findByText(
    "Couldn’t load the list of time zones.",
  );
  expect(announcements).toContain(error);
  expect(error).toBe(loading);
  expect(error.getAttribute("aria-live")).toBe("polite");
  expect(picker.getAttribute("aria-describedby")).toBe(error.id);
  expect(picker.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(dialog.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(picker.hasAttribute("aria-disabled")).toBe(false));
  expect(picker.hasAttribute("aria-describedby")).toBe(false);
  expect(loading.textContent).toBe("");
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-03-08T06:30:00Z"));
    fireEvent.click(picker);
    const search = screen.getByRole("combobox", {
      name: "City, time zone or UTC",
    });
    const list = within(screen.getByRole("listbox", { name: "Time zone" }));
    expect(list.getAllByRole("option")).toHaveLength(3);
    expect(list.queryByRole("option", { name: "Madrid" })).toBeNull();
    const filter = (value: string) =>
      fireEvent.change(search, { target: { value } });
    fireEvent.keyDown(search, { key: "Enter", repeat: true });
    expect(write).not.toHaveBeenCalled();
    filter("UTC-5");
    list.getByRole("option", { name: "New York" });
    filter("UTC+5:45");
    expect(
      list.getByRole("option", { name: "Kathmandu" }).textContent,
    ).toContain("Asia/Kathmandu");
    filter("unknown");
    screen.getByText("No results");
    fireEvent.keyDown(search, { key: "Enter" });
    expect(write).not.toHaveBeenCalled();
    filter("AMERICA/NEW_YORK");
    fireEvent.keyDown(search, { key: "Escape" });
    expect(document.activeElement).toBe(picker);
    expect(write).not.toHaveBeenCalled();
    vi.setSystemTime(new Date("2026-03-08T07:30:00Z"));
    fireEvent.click(picker);
    expect((search as HTMLInputElement).value).toBe("");
    filter("UTC-4");
    list.getByRole("option", { name: "New York" });
    filter("new york");
    fireEvent.keyDown(search, { key: "Enter" });
  } finally {
    vi.useRealTimers();
  }
  await dialog.findByRole("button", { name: "Time zone New York" });
  expect(write).toHaveBeenCalledWith(
    "America/New_York",
    expect.any(AbortSignal),
  );
  expect(read).toHaveBeenCalledTimes(2);
});

test("the timezone picker keeps the old message clock until a signed read confirms the change", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account } = publishedConversation("Time zone example");
  let timeZone = "Asia/Kathmandu";
  const readback = deferred();
  const refresh = vi.fn(async () => {
    if (timeZone === "Asia/Vladivostok") await readback.promise;
    return { selection: timeZone, manualZone: timeZone, timeZone };
  });
  const write = vi
    .fn(async (value: string) => {
      timeZone = value;
    })
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
  Object.assign(account, {
    refreshAccountDisplayTimezone: refresh,
    updateAccountDisplayTimezone: write,
  });
  await openSyntheticDesign();
  const message = await screen.findByText("Time zone example");
  const clock = () =>
    message.closest("article")?.querySelector("time")?.textContent;
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Design…",
  });
  fireEvent.input(draft, { target: { value: "Keep my draft" } });
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Settings" }),
  );
  fireEvent.click(
    dialog.queryByRole("tab", { name: "Display" }) ??
      dialog.getByRole("button", { name: "Display" }),
  );
  const zone = await dialog.findByRole("button", {
    name: "Time zone Kathmandu",
  });
  const before = clock();
  expect(before).toBeTruthy();
  async function choose() {
    fireEvent.click(zone);
    const list = within(
      await screen.findByRole("listbox", { name: "Time zone" }),
    );
    fireEvent.click(list.getByRole("option", { name: "Vladivostok" }));
  }
  await choose();
  await dialog.findByText("Couldn’t save “Time zone”.");
  expect(clock()).toBe(before);
  await choose();
  await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
  expect(clock()).toBe(before);
  expect(zone.getAttribute("aria-disabled")).toBe("true");
  await act(async () => readback.resolve());
  await dialog.findByText("Saved “Time zone”.");
  expect(dialog.getByRole("button", { name: "Time zone Vladivostok" })).toBe(
    zone,
  );
  expect(document.activeElement).toBe(zone);
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  expect(await screen.findByText("Time zone example")).toBe(message);
  expect(clock()).not.toBe(before);
  expect(draft.value).toBe("Keep my draft");
});

test("the unsupported account display language uses English until the user explicitly saves a language", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account, view } = publishedConversation("Release ready");
  let locale = "es";
  const refresh = vi.fn(async () => locale);
  const write = vi.fn(async (value: string) => {
    locale = value;
    return locale;
  });
  write.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  Object.assign(account, {
    readCachedAccountDisplayLanguage: vi.fn(async () => locale),
    refreshAccountDisplayLanguage: refresh,
    updateAccountDisplayLanguage: write,
  });
  view.rerender(<App language="ru" />);
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  await waitFor(() => expect(document.documentElement.lang).toBe("en"));
  await openSyntheticDesign();
  const draft = "Keep the current draft";
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Design…",
  });
  fireEvent.input(field, {
    target: { value: draft },
  });
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const settingsDialog = within(
    await screen.findByRole("dialog", { name: "Settings" }),
  );
  const displayTab = settingsDialog.queryByRole("tab", { name: "Display" });
  fireEvent.click(
    displayTab ?? settingsDialog.getByRole("button", { name: "Display" }),
  );
  const unsupported = "Language Español (not supported)";
  const explanation = /using English for the interface and dates/u;
  expect(settingsDialog.getByText(explanation)).toBeTruthy();
  expect(write).not.toHaveBeenCalled();

  async function select(current: string, value: string) {
    const trigger = settingsDialog.getByRole("button", {
      name: current,
    });
    await waitFor(() =>
      expect(trigger.getAttribute("aria-disabled")).toBeNull(),
    );
    fireEvent.click(trigger);
    const list = within(
      await screen.findByRole("listbox", { name: "Language" }),
    );
    fireEvent.click(list.getByRole("option", { name: value }));
  }
  await select(unsupported, "English");
  await settingsDialog.findByText("Couldn’t save “Language”.");
  expect(
    settingsDialog.getByRole("button", { name: unsupported }),
  ).toBeTruthy();
  expect(locale).toBe("es");
  await select(unsupported, "English");
  const savedNotice = await settingsDialog.findByText("Saved “Language”.");
  expect(savedNotice.getAttribute("role")).toBe("status");
  expect(savedNotice.classList.contains("settings-result")).toBe(true);
  expect(settingsDialog.queryByText(explanation)).toBeNull();
  expect(write).toHaveBeenLastCalledWith("en", expect.any(AbortSignal));
  expect(document.documentElement.lang).toBe("en");

  await select("Language English", "Русский");
  await waitFor(() => expect(document.documentElement.lang).toBe("ru"));
  const russian = within(
    await screen.findByRole("dialog", {
      name: /^(Настройки|Отображение)$/u,
    }),
  );
  expect(russian.getByRole("button", { name: "Язык Русский" })).toBeTruthy();
  fireEvent.click(russian.getByRole("button", { name: "Закрыть" }));
  expect(field.isConnected).toBe(true);
  expect(field.value).toBe(draft);
});

test.each(["en", "es"])(
  "limits the display language to the server list %s",
  async (available) => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const { account, view } = publishedConversation("Release ready");
    const settings = await account.readWorkspaceSettings();
    account.readWorkspaceSettings.mockResolvedValue({
      ...settings,
      server: workspaceServerPolicy({ AvailableLocales: available }, {}),
    });
    account.refreshAccountDisplayLanguage.mockResolvedValue("ru");
    const write = vi.fn(async () => "en");
    Object.assign(account, { updateAccountDisplayLanguage: write });
    view.rerender(<App language="ru" />);
    await openSyntheticDesign();
    await waitFor(() => expect(document.documentElement.lang).toBe("en"));
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    fireEvent.click(
      dialog.queryByRole("tab", { name: "Display" }) ??
        dialog.getByRole("button", { name: "Display" }),
    );
    const restricted = "Русский (unavailable on this server)";
    const trigger = dialog.getByRole("button", {
      name: `Language ${restricted}`,
    });
    expect(
      dialog.getByText(/account language isn’t available on this server/u),
    ).toBeTruthy();
    expect(write).not.toHaveBeenCalled();
    if (available === "es") {
      expect(trigger.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(trigger);
      expect(dialog.getByText(/No languages supported by Ummka/u)).toBeTruthy();
      expect(screen.queryByRole("listbox", { name: "Language" })).toBeNull();
      return;
    }
    await waitFor(() =>
      expect(trigger.getAttribute("aria-disabled")).toBeNull(),
    );
    fireEvent.click(trigger);
    const list = within(
      await screen.findByRole("listbox", { name: "Language" }),
    );
    expect(
      list
        .getByRole("option", { name: /^Русский/u })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(list.getAllByRole("option")).toHaveLength(2);
    fireEvent.click(list.getByRole("option", { name: "English" }));
    await dialog.findByRole("button", { name: "Language English" });
    expect(write).toHaveBeenCalledExactlyOnceWith(
      "en",
      expect.any(AbortSignal),
    );
  },
);

test("the language selector waits for a signed server policy after loading older account settings", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account } = publishedConversation("Release ready");
  const previous = await account.readWorkspaceSettings();
  let confirmPolicy!: () => void;
  const confirmation = new Promise<void>((resolve) => {
    confirmPolicy = resolve;
  });
  account.refreshWorkspaceServerPolicy.mockImplementation(async () => {
    await confirmation;
    account.readWorkspaceSettings.mockResolvedValue({
      ...previous,
      server: workspaceServerPolicy({ AvailableLocales: "en" }, {}),
    });
    return true;
  });
  const write = vi.fn(async () => "ru");
  Object.assign(account, { updateAccountDisplayLanguage: write });
  await openSyntheticDesign();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Settings" }),
  );
  fireEvent.click(
    dialog.queryByRole("tab", { name: "Display" }) ??
      dialog.getByRole("button", { name: "Display" }),
  );
  const trigger = await dialog.findByRole("button", {
    name: "Language English",
  });
  expect(trigger.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(trigger);
  expect(screen.queryByRole("listbox", { name: "Language" })).toBeNull();
  expect(write).not.toHaveBeenCalled();

  await act(async () => confirmPolicy());
  await waitFor(() => expect(trigger.getAttribute("aria-disabled")).toBeNull());
  fireEvent.click(trigger);
  const list = within(await screen.findByRole("listbox", { name: "Language" }));
  expect(list.getAllByRole("option")).toHaveLength(1);
  expect(list.getByRole("option", { name: "English" })).toBeTruthy();
});

test("a language save can be checked and acknowledged in the active team", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account } = publishedConversation("Release ready", true);
  let finishWrite!: () => void;
  const heldWrite = new Promise<void>((resolve) => {
    finishWrite = resolve;
  });
  const write = vi.fn(async () => {
    await heldWrite;
    account.refreshAccountDisplayLanguage
      .mockRejectedValueOnce(Error("Temporary read failure"))
      .mockResolvedValue("ru");
    throw Error("Write reply lost");
  });
  Object.assign(account, { updateAccountDisplayLanguage: write });
  async function displaySettings() {
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    fireEvent.click(
      dialog.queryByRole("tab", { name: "Display" }) ??
        dialog.getByRole("button", { name: "Display" }),
    );
    return dialog;
  }
  await screen.findByRole("button", { name: "Team menu, Winter" });
  const winterSettings = await displaySettings();
  const trigger = await winterSettings.findByRole("button", {
    name: "Language English",
  });
  await waitFor(() => expect(trigger.getAttribute("aria-disabled")).toBeNull());
  fireEvent.click(trigger);
  const list = within(await screen.findByRole("listbox", { name: "Language" }));
  fireEvent.click(list.getByRole("option", { name: "Русский" }));
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  fireEvent.click(winterSettings.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Team menu, Winter" }));
  fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
  fireEvent.click(await screen.findByRole("button", { name: "Summer" }));
  await screen.findByRole("button", { name: "Team menu, Summer" });
  const summerSettings = await displaySettings();
  await summerSettings.findByText("Saving…");
  await act(async () => finishWrite());
  const check = await summerSettings.findByRole("button", {
    name: "Check “Language”",
  });
  expect(
    summerSettings
      .getByRole("button", { name: "Language English" })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  expect(write).toHaveBeenCalledOnce();
  fireEvent.click(check);
  await summerSettings.findByText("Сохранена настройка «Язык».");
  expect(document.documentElement.lang).toBe("ru");
  expect(write).toHaveBeenCalledOnce();
  fireEvent.click(summerSettings.getByRole("button", { name: "Закрыть" }));
  expect(screen.queryByText("Сохранена настройка «Язык».")).toBeNull();
});

test("the language save result waits while another settings picker is open", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account } = publishedConversation("Release ready");
  let refuseWrite!: () => void;
  const pendingWrite = new Promise<string>((_, reject) => {
    refuseWrite = () =>
      reject(new ResponseError(new Response(null, { status: 403 })));
  });
  const write = vi.fn(() => pendingWrite);
  Object.assign(account, { updateAccountDisplayLanguage: write });
  await openSyntheticDesign();
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Settings" }),
  );
  fireEvent.click(
    dialog.queryByRole("tab", { name: "Display" }) ??
      dialog.getByRole("button", { name: "Display" }),
  );
  const locale = await dialog.findByRole("button", {
    name: "Language English",
  });
  await waitFor(() => expect(locale.getAttribute("aria-disabled")).toBeNull());
  fireEvent.click(locale);
  const language = within(
    await screen.findByRole("listbox", { name: "Language" }),
  );
  fireEvent.click(language.getByRole("option", { name: "Русский" }));
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  fireEvent.click(
    dialog.getByRole("button", { name: /^Time (?:24|12)-hour/u }),
  );
  const time = within(await screen.findByRole("listbox", { name: "Time" }));
  await act(async () => refuseWrite());
  await act(async () => {
    await new Promise<void>((resolve) =>
      window.setTimeout(resolve, workspaceFeedbackDuration + 1),
    );
  });
  expect(dialog.queryByText("Couldn’t save “Language”.")).toBeNull();
  fireEvent.click(time.getByRole("option", { selected: true }));
  await dialog.findByText("Couldn’t save “Language”.");
}, 8000);

test.skipIf(!isAndroid)(
  "keeps the team icon check with the signed-in account across saved-server switches",
  async () => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const { account } = boot();
    account.readSavedTeamRoles.mockResolvedValue({
      systemRoles: "",
      definitions: [{ name: "writer", permissions: ["manage_team"] }],
    });
    const original = new AbortController();
    const choose = vi.fn().mockResolvedValue({ kind: "unconfirmed" });
    const readIcon = vi.fn().mockResolvedValue(0);
    const first = {
      ...account,
      readTeamProfile: vi.fn().mockResolvedValue({
        displayName: "Winter",
        description: "",
      }),
      chooseTeamIcon: choose,
      readTeamIconVersion: readIcon,
      lifetime: original.signal,
      close: vi.fn(async () => original.abort()),
    };
    const returning = {
      ...first,
      rid: 14,
      lifetime: new AbortController().signal,
    };
    const other = { ...returning, rid: 15 };
    type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
    vi.mocked(openAccountRestConnection).mockImplementation(
      async (url) =>
        (url === nested
          ? other
          : original.signal.aborted
            ? returning
            : first) as unknown as Connection,
    );

    async function teamSettings() {
      fireEvent.click(
        await screen.findByRole("button", { name: "Team menu, Winter" }),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Team settings" }),
      );
      const dialog = within(
        await screen.findByRole("dialog", { name: "Team settings" }),
      );
      await dialog.findByRole("button", { name: "Save" });
      return dialog;
    }

    async function switchSaved(url: string) {
      const picker = vi.mocked(useSystemPermalink).mock.results.at(-1)?.value;
      if (!picker) throw Error("Missing saved server selection");
      await act(async () => picker.selectSaved(url));
      await screen.findByRole("button", { name: "Settings" });
    }

    const initial = await teamSettings();
    fireEvent.click(initial.getByRole("button", { name: "Choose image" }));
    await initial.findByRole("button", { name: "Check" });
    fireEvent.click(initial.getByRole("button", { name: "Close" }));
    await switchSaved(nested);
    expect(first.close).toHaveBeenCalledOnce();
    const different = await teamSettings();
    expect(
      different.getByRole("button", { name: "Choose image" }),
    ).toBeTruthy();
    fireEvent.click(different.getByRole("button", { name: "Close" }));
    await switchSaved(base);
    const resumed = await teamSettings();
    fireEvent.click(await resumed.findByRole("button", { name: "Check" }));
    await resumed.findByText("This team has no icon.");
    expect(choose).toHaveBeenCalledOnce();
    expect(readIcon).toHaveBeenCalledOnce();
  },
);

test.skipIf(!isAndroid)(
  "an Android saved server resumes language confirmation on a new connection",
  async () => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const { account } = boot();
    const original = new AbortController();
    const returning = new AbortController();
    let storedLocale = "en";
    const write = vi.fn().mockRejectedValue(Error("Write reply lost"));
    const read = vi.fn(async () => storedLocale);
    const first = {
      ...account,
      lifetime: original.signal,
      close: vi.fn(async () => original.abort()),
      updateAccountDisplayLanguage: write,
      refreshAccountDisplayLanguage: read,
    };
    const next = {
      ...first,
      rid: 14,
      lifetime: returning.signal,
      close: vi.fn(async () => returning.abort()),
    };
    const other = {
      ...account,
      rid: 15,
      lifetime: new AbortController().signal,
    };
    type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
    vi.mocked(openAccountRestConnection).mockImplementation(
      async (url) =>
        (url === nested
          ? other
          : original.signal.aborted
            ? next
            : first) as unknown as Connection,
    );

    async function displaySettings() {
      fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
      const dialog = within(
        await screen.findByRole("dialog", { name: "Settings" }),
      );
      fireEvent.click(
        dialog.queryByRole("tab", { name: "Display" }) ??
          dialog.getByRole("button", { name: "Display" }),
      );
      return dialog;
    }
    async function switchSaved(url: string) {
      const picker = vi.mocked(useSystemPermalink).mock.results.at(-1)?.value;
      if (!picker) throw Error("Missing saved server selection");
      await act(async () => picker.selectSaved(url));
      await screen.findByRole("button", { name: "Settings" });
    }

    const initial = await displaySettings();
    const language = await initial.findByRole("button", {
      name: "Language English",
    });
    await waitFor(() =>
      expect(language.getAttribute("aria-disabled")).toBeNull(),
    );
    fireEvent.click(language);
    const list = within(
      await screen.findByRole("listbox", { name: "Language" }),
    );
    fireEvent.click(list.getByRole("option", { name: "Русский" }));
    await initial.findByRole("button", { name: "Check “Language”" });
    expect(write).toHaveBeenCalledOnce();
    await switchSaved(nested);
    expect(first.close).toHaveBeenCalledOnce();
    await switchSaved(base);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    const resumed = await displaySettings();
    const check = await resumed.findByRole("button", {
      name: "Check “Language”",
    });
    expect(
      resumed
        .getByRole("button", { name: "Language English" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    storedLocale = "ru";
    fireEvent.click(check);
    const confirmation = await resumed.findByText(
      "Сохранена настройка «Язык».",
    );
    expect(confirmation.classList.contains("settings-result")).toBe(true);
    expect(document.documentElement.lang).toBe("ru");
    expect(write).toHaveBeenCalledOnce();
  },
);

test("the account emoticon checkbox changes rendered posts while preserving the draft source", async () => {
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), {
      matches: query.includes("pointer: coarse"),
    }),
  );
  const message = "Release ready :) :D `:)` :tada:";
  const { account } = publishedConversation(message);
  const settings = await account.readWorkspaceSettings();
  const write = vi.fn(async ({ value }: { value: boolean }) => {
    account.readWorkspaceSettings.mockResolvedValue({
      ...settings,
      preferences: {
        ...settings.preferences,
        display: { ...settings.preferences.display, renderEmoticons: value },
      },
    });
    return true;
  });
  write.mockResolvedValueOnce(false);
  Object.assign(account, { updateAccountDisplaySetting: write });
  await openSyntheticDesign();
  const published = () => screen.getByText(/^Release ready/u);
  async function checkActions(expected: string) {
    const row = published().closest("article");
    if (!row) throw Error("Published message article missing");
    fireEvent.click(
      within(row).getByRole("button", {
        name: /Message actions/,
      }),
    );
    const actions = within(
      await screen.findByRole("dialog", { name: "Message actions" }),
    );
    expect(actions.getByText(/^Release ready/u).textContent).toBe(expected);
    fireEvent.click(actions.getByRole("button", { name: "Close" }));
  }
  await waitFor(() =>
    expect(published().textContent).toBe("Release ready 🙂 😄 :) 🎉"),
  );
  await checkActions("Release ready 🙂 😄 :) 🎉");

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Settings" }),
  );
  fireEvent.click(
    dialog.queryByRole("tab", { name: "Display" }) ??
      dialog.getByRole("button", { name: "Display" }),
  );
  const name = "Render emoticons as emojis";
  const checkbox = dialog.getByRole<HTMLInputElement>("checkbox", { name });
  expect(checkbox.checked).toBe(true);
  fireEvent.click(checkbox);
  await dialog.findByText(`Couldn’t save “${name}”.`);
  expect(checkbox.checked).toBe(true);
  expect(published().textContent).toBe("Release ready 🙂 😄 :) 🎉");
  fireEvent.click(checkbox);
  await dialog.findByText(`Saved “${name}”.`);
  expect(write).toHaveBeenLastCalledWith(
    { kind: "renderEmoticons", value: false },
    expect.any(AbortSignal),
  );
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  await waitFor(() =>
    expect(published().textContent).toBe("Release ready :) :D :) 🎉"),
  );
  await checkActions("Release ready :) :D :) 🎉");

  const field = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Design…",
  });
  const draft = "Draft :) `:)` :tada:";
  fireEvent.input(field, { target: { value: draft } });
  fireEvent.click(await screen.findByRole("button", { name: "Preview" }));
  const preview = await screen.findByRole("region", {
    name: "Message preview",
  });
  expect(preview.textContent).toBe("Draft :) :) 🎉");
  expect(field.value).toBe(draft);
});

test.each([
  "refusal",
  "readback",
  "queued read",
  "mismatch",
  "lost write",
] as const)(
  "settings keep parallel writes actionable after a %s",
  async (failure) => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const { account } = publishedConversation("Pending settings");
    const pending = new Map<string, (result: boolean) => void>();
    let loseResponse: (error: Error) => void = () => {};
    const write = vi.fn(
      (setting: { kind: string }) =>
        new Promise<boolean>((resolve, reject) => {
          if (setting.kind === "linkPreviews") loseResponse = reject;
          pending.set(setting.kind, resolve);
        }),
    );
    Object.assign(account, {
      updateAccountDisplaySetting: write,
      readOwnNotificationSettings: vi
        .fn()
        .mockResolvedValue({ desktop: "mention" }),
    });
    const settings = await account.readWorkspaceSettings();
    account.readWorkspaceSettings.mockResolvedValue({
      ...settings,
      server: { ...settings.server, linkPreviewsEnabled: true },
    });
    await openSyntheticDesign();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    fireEvent.click(
      dialog.queryByRole("tab", { name: "Display" }) ??
        dialog.getByRole("button", { name: "Display" }),
    );
    const previews = await dialog.findByRole<HTMLInputElement>("checkbox", {
      name: "Link previews",
    });
    const before = previews.checked;
    act(() => previews.focus());
    fireEvent.click(previews);
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(previews.getAttribute("aria-disabled")).toBe("true");
    expect(previews.checked).toBe(!before);
    expect(document.activeElement).toBe(previews);
    fireEvent.click(previews);
    expect(write).toHaveBeenCalledTimes(1);
    expect(previews.checked).toBe(!before);
    if (failure === "mismatch" || failure === "lost write") {
      await act(async () => {
        if (failure === "mismatch") pending.get("linkPreviews")?.(true);
        else loseResponse(new TypeError("Connection lost"));
      });
      await dialog.findByText("Couldn’t save “Link previews”.");
      expect(dialog.queryByText("Saved “Link previews”.")).toBeNull();
      expect(previews.checked).toBe(before);
      expect(previews.hasAttribute("aria-disabled")).toBe(false);
      return;
    }
    const clock = dialog.getByRole("button", { name: /^Time (?:24|12)-hour/u });
    fireEvent.click(clock);
    const useMilitaryTime = !clock.textContent?.includes("24-hour");
    const next = useMilitaryTime ? /24-hour/ : /12-hour/;
    fireEvent.click(await screen.findByRole("option", { name: next }));
    await waitFor(() => expect(pending.has("clock")).toBe(true));
    if (failure !== "refusal") {
      account.readWorkspaceSettings.mockResolvedValue({
        ...settings,
        server: { ...settings.server, linkPreviewsEnabled: true },
        preferences: {
          ...settings.preferences,
          display: {
            ...settings.preferences.display,
            useMilitaryTime,
            linkPreviews: failure === "queued read" ? !before : before,
          },
        },
      });
    }
    if (failure === "queued read") {
      const queue = createDirectoryReadQueue("concurrent");
      let finishRead: () => void = () => {};
      const hold = new Promise<void>((resolve) => {
        finishRead = resolve;
      });
      const reads = vi
        .fn<() => Promise<boolean>>()
        .mockImplementationOnce(async () => {
          await hold;
          return true;
        })
        .mockResolvedValue(true);
      const refresh = (
        signal?: AbortSignal,
        priority: "action" | "passive" = "action",
      ) => {
        if (!signal) throw Error("Missing signed read signal");
        return queue[priority](signal, reads);
      };
      account.refreshJoinedTeams.mockClear().mockImplementation(refresh);
      await act(async () => pending.get("linkPreviews")?.(true));
      await act(async () => pending.get("clock")?.(true));
      expect(account.refreshJoinedTeams).toHaveBeenCalledTimes(2);
      expect(reads).toHaveBeenCalledTimes(1);
      await act(async () => finishRead());
      expect(reads).toHaveBeenCalledTimes(2);
      expect(dialog.getByText("Saved “Time”.")).toBeTruthy();
      expect(dialog.getByText("Saved “Link previews”.")).toBeTruthy();
      expect(previews.hasAttribute("aria-disabled")).toBe(false);
      expect(dialog.queryByRole("button", { name: /^Check “/ })).toBeNull();
      return;
    }
    if (failure === "readback") {
      account.refreshJoinedTeams.mockResolvedValueOnce(false);
      await act(async () => pending.get("clock")?.(true));
      const check = await dialog.findByRole("button", { name: "Check “Time”" });
      expect(dialog.getByText("Saving…")).toBeTruthy();
      account.refreshJoinedTeams.mockResolvedValueOnce(true);
      fireEvent.click(check);
      await waitFor(() =>
        expect(
          dialog.queryByRole("button", { name: "Check “Time”" }),
        ).toBeNull(),
      );
      expect(document.activeElement?.className).toBe(
        "workspace-settings__panel",
      );
      await dialog.findByText("Saved “Time”.");
      expect(dialog.getByText("Saving…")).toBeTruthy();
      expect(previews.getAttribute("aria-disabled")).toBe("true");
      await act(async () => pending.get("linkPreviews")?.(false));
      return;
    }
    await act(async () => pending.get("linkPreviews")?.(false));
    expect(dialog.getByText("Couldn’t save “Link previews”.")).toBeTruthy();
    expect(dialog.getByText("Saving…")).toBeTruthy();
    await act(async () => pending.get("clock")?.(false));
    expect(dialog.getByText("Couldn’t save “Time”.")).toBeTruthy();
    expect(dialog.getByText("Couldn’t save “Link previews”.")).toBeTruthy();
    expect(previews.checked).toBe(before);
    expect(previews.hasAttribute("aria-disabled")).toBe(false);
  },
);
test.each([25, 40])(
  "Sidebar reports the signed limit %s after changing a custom limit",
  async (confirmedLimit) => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const { account } = publishedConversation("Signed sidebar limit");
    const baseline = await account.readWorkspaceSettings();
    const snapshot = (limit: number) => ({
      ...baseline,
      preferences: { ...baseline.preferences, limit },
    });
    account.readWorkspaceSettings.mockResolvedValue(snapshot(25));
    const write = vi.fn(async () => {
      account.readWorkspaceSettings.mockResolvedValue(snapshot(confirmedLimit));
      return true;
    });
    Object.assign(account, {
      updateSidebarDisplaySetting: write,
      readOwnNotificationSettings: vi
        .fn()
        .mockResolvedValue({ desktop: "mention" }),
    });
    await openSyntheticDesign();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    fireEvent.click(
      dialog.queryByRole("tab", { name: "Sidebar" }) ??
        dialog.getByRole("button", { name: "Sidebar" }),
    );
    fireEvent.click(
      await dialog.findByRole("button", { name: /Direct messages to show 25/ }),
    );
    fireEvent.click(await screen.findByRole("option", { name: "40" }));
    expect(
      await dialog.findByText(
        confirmedLimit === 40
          ? "Saved “Direct messages to show”."
          : "Couldn’t save “Direct messages to show”.",
      ),
    ).toBeTruthy();
    expect(
      dialog
        .getByRole("button", {
          name: new RegExp("Direct messages to show " + confirmedLimit),
        })
        .getAttribute("aria-disabled"),
    ).toBeNull();
    expect(write).toHaveBeenCalledOnce();
  },
);
test("the Settings gear reopens a confirmed notification choice while offline", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const { account } = publishedConversation("Account notification cache");
  const read = vi.fn().mockResolvedValue({ desktopNotificationSound: "Bing" });
  let finish!: () => void;
  const write = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ desktopNotificationSound: "Ripple" });
      }),
  );
  Object.assign(account, {
    readOwnNotificationSettings: read,
    updateOwnNotification: write,
  });
  await openSyntheticDesign();
  async function open() {
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    const notifications =
      dialog.queryByRole("tab", { name: "Notifications" }) ??
      dialog.getByRole("button", { name: "Notifications" });
    fireEvent.click(notifications);
    return dialog;
  }
  const first = await open();
  const audio = stubPlayback();
  fireEvent.click(await first.findByRole("button", { name: "Sound Bing" }));
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  expect(write).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(audio.play).toHaveBeenCalledOnce());
  fireEvent.click(first.getByRole("button", { name: "Close" }));
  expect(audio.pause).toHaveBeenCalledOnce();
  await act(async () => finish());
  online.mockReturnValue(false);
  act(() => window.dispatchEvent(new Event("offline")));
  const reopened = await open();
  expect(
    (
      await reopened.findByRole("button", { name: "Sound Ripple" })
    ).getAttribute("aria-disabled"),
  ).toBe("true");
  expect(read).toHaveBeenCalledOnce();
  expect(audio.urls).toEqual(["/sounds/notifications/ripple.mp3"]);
});

test.each(["Notifications", "Sign-in and security"] as const)(
  "returning to %s keeps signed details during verification and clears them after denial",
  async (name) => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const { account } = publishedConversation("Account settings");
    const notifications = vi.fn().mockResolvedValue({
      desktop: "mention",
      mentionKeys: "confirmed-keyword",
    });
    const security = vi
      .fn()
      .mockResolvedValue({ signIn: "email", accessTokens: true });
    Object.assign(account, {
      readOwnNotificationSettings: notifications,
      readOwnAccountSecurity: security,
    });
    await openSyntheticDesign();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    const details =
      name === "Notifications" ? "confirmed-keyword" : "Personal access tokens";
    function select(name: string) {
      const row =
        dialog.queryByRole("tab", { name }) ??
        dialog.queryByRole("button", { name });
      if (!row) throw Error("Missing settings section " + name);
      fireEvent.click(row);
    }
    select(name);
    await dialog.findByText(details);
    const back = () => {
      const button = dialog.queryByRole("button", { name: "Back" });
      if (button) fireEvent.click(button);
    };
    back();
    select("Display");
    let deny!: (error: Error) => void;
    const read = name === "Notifications" ? notifications : security;
    read.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          deny = reject;
        }),
    );
    back();
    select(name);
    expect(dialog.getByText(details)).toBeTruthy();
    await waitFor(() => expect(deny).toBeTypeOf("function"));
    await act(async () =>
      deny(new ResponseError(new Response(null, { status: 403 }))),
    );
    expect(dialog.queryByText(details)).toBeNull();
    expect(dialog.getByRole("button", { name: "Retry" })).toBeTruthy();
  },
);
test("the Settings shortcut returns focus to the composer and keeps the draft", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const { account } = publishedConversation("Keyboard settings");
  Object.assign(account, {
    readOwnNotificationSettings: vi
      .fn()
      .mockResolvedValue({ desktop: "mention" }),
  });
  await openSyntheticDesign();
  const editor = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Design…",
  });
  fireEvent.change(editor, { target: { value: "Continue editing" } });
  act(() => editor.focus());
  fireEvent.keyDown(editor, {
    key: "ö",
    code: "Comma",
    ctrlKey: !usesMacOSOverlay,
    metaKey: usesMacOSOverlay,
  });
  expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
  fireEvent.keyDown(editor, {
    key: ",",
    code: "KeyM",
    ctrlKey: !usesMacOSOverlay,
    metaKey: usesMacOSOverlay,
  });
  const dialog = within(
    await screen.findByRole("dialog", { name: "Settings" }),
  );
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  expect(document.activeElement).toBe(editor);
  expect(editor.value).toBe("Continue editing");
});

test.skipIf(isMobile)(
  "the Settings spelling preference reaches the live composer and survives reopening the window",
  async () => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    const { account } = publishedConversation("Spelling settings");
    Object.assign(account, {
      readOwnNotificationSettings: vi
        .fn()
        .mockResolvedValue({ desktop: "mention" }),
    });
    await openSyntheticDesign();
    const opener = screen.getByRole("button", { name: "Settings" });
    async function spelling() {
      fireEvent.click(opener);
      const dialog = within(
        await screen.findByRole("dialog", { name: "Settings" }),
      );
      fireEvent.click(
        dialog.queryByRole("tab", { name: "Application" }) ??
          dialog.getByRole("button", { name: "Application" }),
      );
      return dialog.getByRole<HTMLInputElement>("checkbox", {
        name: "Check spelling",
      });
    }
    const initial = await spelling();
    const previous = initial.checked;
    try {
      fireEvent.click(initial);
      const frame = document.querySelector(".channels-frame");
      expect(frame?.getAttribute("spellcheck")).toBe(String(!previous));
      fireEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Close",
        }),
      );
      expect(document.activeElement).toBe(opener);
      expect((await spelling()).checked).toBe(!previous);
    } finally {
      localStorage.removeItem("ummka.spellcheck");
    }
  },
);

function overrideReadingBounds(
  bounds: (element: HTMLElement) => DOMRect | undefined,
) {
  const rect = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
  const measure = rect.getMockImplementation();
  if (!measure) throw Error("Missing timeline measurements");
  rect.mockImplementation(function (this: HTMLElement) {
    return bounds(this) ?? measure.call(this);
  });
}

test("returning to an expanded reply reopens the message before focusing its link", async () => {
  overrideReadingBounds((element) => {
    if (element.matches(".post-body-disclosure-content"))
      return new DOMRect(
        0,
        0,
        400,
        element.closest(`[data-post-id="${reply.id}"]`) ? 900 : 40,
      );
  });
  publishedConversation(`[Open reply](${href(reply.id)})`);
  await openSyntheticDesign();
  fireEvent.click(await screen.findByRole("link", { name: "Open reply" }));
  await waitForPublishedReceipt(reply.id);
  fireEvent.click(
    await screen.findByRole("button", { name: "Show full message" }),
  );
  fireEvent.click(screen.getByRole("link", { name: "Continue to the root" }));
  await waitForPublishedReceipt(root.id);
  fireEvent.click(await readingBack());
  await waitFor(() => {
    expect(document.activeElement?.textContent).toBe("Continue to the root");
    expect(
      screen
        .getByRole("button", { name: "Collapse message" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });
});

test("returning to a moved link scrolls the clipped edge into view", async () => {
  let top = 30;
  overrideReadingBounds((element) => {
    if (element.matches("a") && element.textContent === "Open reply") {
      const pane = element.closest(".timeline-scroll");
      return new DOMRect(0, top - (pane?.scrollTop ?? 0), 120, 20);
    }
  });
  publishedConversation(`[Open reply](${href(reply.id)})`);
  await openSyntheticDesign();
  fireEvent.click(await screen.findByRole("link", { name: "Open reply" }));
  await waitForPublishedReceipt(reply.id);
  top = 491;
  fireEvent.click(await readingBack());
  await waitFor(() => {
    const link = screen.getByRole("link", { name: "Open reply" });
    expect(document.activeElement).toBe(link);
    // Scroll correction rounds outwards so the last pixel is visible.
    const bottom = link.getBoundingClientRect().bottom;
    expect(bottom).toBeLessThanOrEqual(500);
    expect(bottom).toBeGreaterThan(499);
  });
});

test("the reading action restores the reply and exact duplicate link, with both drafts", async () => {
  const destination = href(reply.id);
  const { account } = publishedConversation(
    `[First copy](${destination}) [Second copy](${destination})`,
  );
  Object.assign(account, {
    readOwnProfileEditability: vi
      .fn()
      .mockRejectedValue(new Error("Profile unavailable")),
  });
  await openSyntheticDesign();
  expect(screen.queryByRole("button", { name: /^Back to link/ })).toBeNull();
  fireEvent.click(await screen.findByRole("link", { name: "Second copy" }));
  await waitForPublishedReceipt(reply.id);
  fireEvent.click(
    await screen.findByRole("link", { name: "Continue to the root" }),
  );
  await waitForPublishedReceipt(root.id);
  const back = await readingBack();
  const accountOpener = screen.getByRole("button", { name: "Account" });
  fireEvent.click(accountOpener);
  const overlay = within(screen.getByRole("dialog"));
  fireEvent.click(overlay.getByRole("button", { name: "My profile" }));
  expect(screen.getByRole("dialog", { name: "Edit profile" })).toBeTruthy();
  const reads = account.readPostAnchor.mock.calls.length;
  if (isMobile) {
    pressBack();
  } else {
    fireEvent.keyDown(
      document.activeElement ?? document.body,
      usesMacOSOverlay
        ? { code: "BracketLeft", key: "[", metaKey: true }
        : { code: "ArrowLeft", key: "ArrowLeft", altKey: true },
    );
    expect(account.readPostAnchor.mock.calls).toHaveLength(reads);
    pressBack();
  }
  await waitFor(() => {
    expect(screen.queryByRole("dialog", { name: "Edit profile" })).toBeNull();
    expect(document.activeElement?.textContent).toMatch(/My profile/);
  });
  pressBack();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  fireEvent.click(back);
  const replyLink = () =>
    screen.getByRole("link", { name: "Continue to the root" });
  await waitFor(() => expect(document.activeElement).toBe(replyLink()));
  const reappearedReply = replyLink().closest(".channels-thread");
  expect(reappearedReply?.querySelector("textarea")?.value).toBe(
    "Unfinished reply",
  );
  if (!isMobile)
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", {
        name: "Message #Design…",
      }).value,
    ).toBe("Target draft");

  fireEvent.click(await readingBack());
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("link", { name: "Second copy" }),
    ),
  );
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Design…",
    }).value,
  ).toBe("Target draft");
  expect(screen.queryByRole("button", { name: /^Back to link/ })).toBeNull();
});

test.each(["edited", "unavailable", "retry", "cancel"] as const)(
  "the workspace handles a return to a source that is %s",
  async (outcome) => {
    const { account, source } = publishedConversation(
      `[Open reply](${href(reply.id)})`,
    );
    await openSyntheticDesign();
    fireEvent.click(await screen.findByRole("link", { name: "Open reply" }));
    await waitForPublishedReceipt(reply.id);
    let delivered: (() => void) | undefined;
    let verificationSignal: AbortSignal | undefined;
    const read = account.readPostAnchor.getMockImplementation();
    account.readPostAnchor.mockImplementation(async (id, signal) => {
      if (id !== source.id || !read) throw new Error("Unexpected verification");
      if (outcome === "cancel") {
        verificationSignal = signal;
        await new Promise<void>((resolve) => {
          delivered = resolve;
        });
      }
      if (outcome === "unavailable")
        throw new ResponseError(new Response(null, { status: 404 }));
      if (outcome === "retry") throw new TypeError("Network interrupted");
      const anchor = await read(id, signal);
      if (!anchor.post) throw Error("Missing the verified fixture post");
      const message = "New verified text from the server";
      return {
        ...anchor,
        rootId: source.rootId,
        post: { ...source, message, editAt: 700, updateAt: 700 },
      };
    });
    const back = await readingBack();
    fireEvent.click(back);
    fireEvent.click(back);
    if (outcome === "edited") {
      const current = await screen.findByText(
        "New verified text from the server",
      );
      const row = current.closest("article");
      await screen.findByText(
        "The link is gone because the message was edited",
      );
      expect(document.activeElement).toBe(row);
      expect(screen.queryByRole("link", { name: "Open reply" })).toBeNull();
    } else if (outcome === "unavailable") {
      const status = await screen.findByText("Message unavailable");
      await waitFor(() => expect(document.activeElement).toBe(status));
      expect(
        screen.queryByRole("button", { name: /^Back to link/ }),
      ).toBeNull();
      expect(
        screen.getByText("Continue to the root").closest(".thread-feed"),
      ).toBeTruthy();
    } else if (outcome === "retry") {
      const retry = await screen.findByRole("button", { name: "Try again" });
      expect(document.activeElement).toBe(retry);
      expect(
        account.readPostAnchor.mock.calls.filter(([id]) => id === source.id),
      ).toHaveLength(1);
      if (!read) throw new Error("Missing anchor");
      account.readPostAnchor.mockImplementation(read);
      fireEvent.click(retry);
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole("link", { name: "Open reply" }),
        ),
      );
    } else {
      await waitFor(() => expect(delivered).toBeDefined());
      if (isMobile)
        fireEvent.click(screen.getByRole("button", { name: "Channels" }));
      fireEvent.click(screen.getByRole("button", { name: /^(# )?Home$/ }));
      expect(verificationSignal?.aborted).toBe(true);
      await act(async () => delivered?.());
      await screen.findByRole("textbox", { name: "Message #Home…" });
      expect(
        screen.queryByRole("button", { name: /^Back to link/ }),
      ).toBeNull();
      expect(
        screen.queryByText("New verified text from the server"),
      ).toBeNull();
    }
  },
);

test("direct Saved return restores the original row after a same-account team jump", async () => {
  const { account, source } = publishedConversation(
    `[Open reply](${href(reply.id)})`,
    true,
  );
  account.readSavedPosts.mockResolvedValue({
    items: [
      {
        id: source.id,
        channelId: source.channelId,
        message: source.message,
        userId: source.userId,
        createAt: source.createAt,
        cards: [],
      },
    ],
    firstInaccessiblePostTime: 0,
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Saved messages" }),
  );
  fireEvent.click(
    await within(await savedPanel()).findByRole("button", {
      name: /Open reply/,
    }),
  );
  await waitForPublishedReceipt(source.id);
  const sourceRow = document.activeElement;
  if (!(sourceRow instanceof HTMLElement))
    throw new Error("Missing opened Saved post");
  fireEvent.click(within(sourceRow).getByRole("link", { name: "Open reply" }));
  await waitForPublishedReceipt(reply.id);
  await readingBack();
  expect((await account.readJoinedTeams())?.selectedTeam).toBe(summer);
  fireEvent.click(
    await screen.findByRole("link", { name: "Continue to the root" }),
  );
  await waitForPublishedReceipt(root.id);
  fireEvent.click(
    await screen.findByRole("button", { name: "Back to saved messages" }),
  );
  const row = await within(await savedPanel()).findByRole("button", {
    name: /Open reply/,
  });
  await waitFor(() => expect(document.activeElement).toBe(row));
  expect(row.getAttribute("aria-current")).toBe("true");
  expect(account.selectJoinedTeam.mock.calls).toEqual([[summer], [winter]]);
  expect(screen.queryByRole("button", { name: /^Back to link/ })).toBeNull();
});

test.each([
  { cross: false, status: 0 },
  { cross: true, status: 0 },
  { cross: true, status: 404 },
  { cross: true, status: 0, unread: "neighbor" },
  { cross: true, status: 0, unread: "empty" },
  { cross: true, status: 0, unread: "denied" },
  { cross: true, status: 0, unread: "large first page" },
  { cross: true, status: 0, unread: "large second page" },
])(
  "a published link from a followed discussion returns to its origin (cross-team $cross, status $status, Unread after return $unread)",
  async ({ cross, status, unread }) => {
    const { account, targetInfo } = boot({ cross });
    const inboxRoot = { ...root, channelId: cross ? other : design };
    const initial = {
      ...originPost,
      channelId: home,
      message: "Home reading place",
    };
    const destination = {
      ...originPost,
      channelId: cross ? design : other,
      id: "w".repeat(26),
      message: "The linked post",
    };
    const continued = {
      ...reply,
      channelId: inboxRoot.channelId,
      message: `[First occurrence](${href(destination.id)}) [Second occurrence](${href(destination.id)})`,
    };
    const posts = new Map(
      [inboxRoot, continued, destination].map((post) => [post.id, post]),
    );
    const followed = {
      id: root.id,
      post: inboxRoot,
      participantIds: [],
      replyCount: 1,
      lastReplyAt: reply.createAt,
      lastViewedAt: reply.createAt - Number(Boolean(unread)),
      unreadReplies: Number(Boolean(unread)),
      unreadMentions: 0,
      isUrgent: false,
    };
    const large = unread?.startsWith("large");
    const openerIndex = unread === "large second page" ? 30 : 0;
    const pageSize = 25;
    const remaining = 300;
    const earlier = { name: "Show earlier discussions" };
    const rowId = (index: number) => String(index + 1).padStart(26, "0");
    const rowName = (index: number) => `Discussion ${index}`;
    let initialList = true;
    let read = false;
    let following = true;
    let returnAttempted = false;
    let releasePage = () => {};
    const waitForPage = new Promise<void>((resolve) => {
      releasePage = resolve;
    });
    account.readFollowedThreadTotals.mockImplementation(async (teamId) => ({
      total: teamId === winter ? (large ? remaining + 1 : 2) : 0,
      totalUnreadThreads:
        teamId === winter
          ? large
            ? remaining + Number(!read)
            : Number(Boolean(unread && (!read || unread !== "empty")))
          : 0,
      totalUnreadMentions: 0,
      totalUnreadUrgentMentions: 0,
    }));
    account.markFollowedThreadRead.mockImplementation(async (_team, id, at) => {
      const lastViewedAt = (typeof at === "function" ? at() : at) ?? Date.now();
      read = true;
      return { id, lastViewedAt, unreadReplies: 0, unreadMentions: 0 };
    });
    account.setThreadFollowing.mockImplementation(
      async (_team, _post, next) => {
        following = next;
      },
    );
    account.readFollowedThreads.mockImplementation(async (query, signal) => {
      const { before } = query;
      if (query.teamId !== winter) return { items: [], nextBefore: null };
      if (unread) {
        if (!query.unread)
          return { items: following ? [followed] : [], nextBefore: null };
        if (large) {
          const cursor = before ? Number(before) : 0;
          const start = cursor + Number(!read && cursor > openerIndex);
          const total = remaining + Number(!read);
          const items = Array.from(
            { length: Math.min(pageSize, total - start) },
            (_, offset) => {
              const index = start + offset;
              if (!read && index === openerIndex) return followed;
              const number = !read && index > openerIndex ? index - 1 : index;
              const id = rowId(number);
              return {
                ...followed,
                id,
                post: { ...initial, id, message: `Discussion ${number}` },
              };
            },
          );
          return {
            items,
            nextBefore:
              items.length === pageSize ? (items.at(-1)?.id ?? null) : null,
          };
        }
        if (!read) return { items: [followed], nextBefore: null };
        if (unread === "denied" && returnAttempted) {
          await waitForPage;
          signal?.throwIfAborted();
          return { items: [{ ...followed, post: null }], nextBefore: null };
        }
        return {
          items:
            unread === "neighbor"
              ? [{ ...followed, id: initial.id, post: initial }]
              : [],
          nextBefore: null,
        };
      }
      if (cross && !initialList && !before)
        return {
          items: [{ ...followed, id: initial.id, post: initial }],
          nextBefore: initial.id,
        };
      initialList = false;
      return { items: [followed], nextBefore: null };
    });
    account.readPostDestination.mockImplementation(async (postId) => ({
      ...targetInfo,
      postId,
      team:
        postId === destination.id
          ? targetInfo.team
          : { ...targetInfo.team, id: winter, displayName: "Winter" },
      channel: {
        ...targetInfo.channel,
        id:
          postId === destination.id
            ? destination.channelId
            : inboxRoot.channelId,
      },
    }));
    account.readPostAnchor.mockImplementation(async (id) => {
      if (returnAttempted && status && id === continued.id)
        throw new ResponseError(new Response(null, { status }));
      const post = posts.get(id);
      if (!post) throw new Error("Unexpected post");
      return {
        postId: id,
        channelId: post.channelId,
        rootId: post.rootId,
        post,
      };
    });
    account.readChannelWindow.mockImplementation(async ({ channelId }) => ({
      posts: [initial, inboxRoot, destination].filter(
        (post) => post.channelId === channelId,
      ),
      newer: { kind: "end" },
      older: { kind: "end" },
      firstInaccessiblePostTime: 0,
    }));
    account.readThreadPage.mockImplementation(async () => ({
      kind: "page",
      root: {
        ...inboxRoot,
        messageSource: undefined,
        rootId: "",
        deleteAt: 0,
        isFollowing: following,
      },
      replies: [{ ...continued, messageSource: undefined, deleteAt: 0 }],
      next: null,
    }));
    const channelField = { name: "Message #Home…" };
    const replyField = { name: "Reply in thread…" };
    const channelDraft = "Fresh channel draft before opening Threads";
    const replyDraft = "Fresh reply draft before following the link";
    await screen.findByText(initial.message);
    fireEvent.change(await screen.findByRole("textbox", channelField), {
      target: { value: channelDraft },
    });
    await waitFor(() =>
      expect(account.saveDraft).toHaveBeenCalledWith(
        expect.objectContaining({ channelId: home, message: channelDraft }),
      ),
    );
    expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(home);
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    if (unread)
      fireEvent.click(await screen.findByRole("tab", { name: /^Unread/ }));
    if (large && openerIndex >= pageSize)
      fireEvent.click(await screen.findByRole("button", earlier));
    const selectedRow = await screen.findByRole("button", {
      name: /Published root/,
    });
    fireEvent.click(selectedRow);
    fireEvent.change(await screen.findByRole("textbox", replyField), {
      target: { value: replyDraft },
    });
    await waitFor(() =>
      expect(account.saveDraft).toHaveBeenCalledWith(
        expect.objectContaining({ rootId: root.id, message: replyDraft }),
      ),
    );
    if (unread)
      await waitFor(() => {
        expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
        expect(selectedRow.hasAttribute("data-unread")).toBe(false);
        expect(selectedRow.getAttribute("aria-current")).toBe("true");
      });
    const exactLink = () =>
      screen.getByRole("link", { name: "Second occurrence" });
    await screen.findByRole("link", { name: "Second occurrence" });
    const sourceHref = exactLink().getAttribute("href");
    expect(
      screen
        .getByRole("link", { name: "First occurrence" })
        .getAttribute("href"),
    ).toBe(sourceHref);
    fireEvent.click(exactLink());
    await waitForPublishedReceipt(destination.id);
    if (!cross)
      await waitFor(() =>
        expect(selectedRow.closest("[hidden]")).not.toBeNull(),
      );
    else expect((await account.readJoinedTeams())?.selectedTeam).toBe(summer);

    const beforeReturn = account.readFollowedThreads.mock.calls.length;
    const returnPageStart = account.readThreadPage.mock.calls.length;
    const restoreCursors = () =>
      account.readFollowedThreads.mock.calls
        .slice(beforeReturn)
        .map(([query]) => query.before);
    returnAttempted = true;
    fireEvent.click(await readingBack());
    if (status) {
      const note = await screen.findByText("Message unavailable", {
        exact: true,
      });
      expect(document.activeElement).toBe(note);
      expect((await account.readJoinedTeams())?.selectedTeam).toBe(summer);
      expect(screen.getByText(destination.message)).toBeTruthy();
      expect(
        screen.queryByRole("link", { name: "Second occurrence" }),
      ).toBeNull();
      return;
    }
    await waitFor(() => {
      const link = exactLink();
      expect(link.getAttribute("href")).toBe(sourceHref);
      expect(document.activeElement).toBe(link);
      expect(link.closest(".thread-feed")).toBeTruthy();
      const list = screen.queryByRole("button", { name: /Published root/ });
      if (unread) expect(list).toBeNull();
      else expect(list?.closest("[hidden]")).toBeNull();
    });
    expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(home);
    if (!cross) {
      await waitFor(() =>
        expect(
          account.readThreadPage.mock.calls
            .slice(returnPageStart)
            .map(([query]) => query),
        ).toEqual(
          ["up", "down"].map((direction) =>
            expect.objectContaining({
              rootId: inboxRoot.id,
              direction,
              cursor: { id: continued.id, createAt: continued.createAt },
            }),
          ),
        ),
      );
    }
    if (!unread)
      expect(
        account.readFollowedThreads.mock.calls.map(([{ teamId, before }]) => [
          teamId,
          before,
        ]),
      ).toEqual(
        cross
          ? [
              [winter, undefined],
              [summer, undefined],
              [winter, undefined],
              [winter, initial.id],
            ]
          : [[winter, undefined]],
      );
    expect(
      (await screen.findByRole<HTMLTextAreaElement>("textbox", replyField))
        .value,
    ).toBe(replyDraft);
    if (unread === "denied") {
      await act(async () => releasePage());
      expect(
        await screen.findByText("This discussion is no longer available."),
      ).toBeTruthy();
      expect(
        screen.queryByRole("link", { name: "Second occurrence" }),
      ).toBeNull();
      return;
    }
    if (unread === "neighbor") {
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Follow thread",
          pressed: true,
        }),
      );
      await screen.findByRole("button", {
        name: "Follow thread",
        pressed: false,
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Follow thread", pressed: false }),
      );
      await screen.findByRole("button", {
        name: "Follow thread",
        pressed: true,
      });
      expect(
        account.setThreadFollowing.mock.calls.map(([team, post, on]) => [
          team,
          post,
          on,
        ]),
      ).toEqual([
        [winter, { id: inboxRoot.id, rootId: null }, false],
        [winter, { id: inboxRoot.id, rootId: null }, true],
      ]);
    }
    pressBack();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        unread === "empty"
          ? screen.getByRole("tab", { name: /^Unread/, selected: true })
          : large
            ? screen.getByText(rowName(openerIndex)).closest("button")
            : screen.getByRole("button", {
                name: unread ? /Home reading place/ : /Published root/,
              }),
      ),
    );
    expect(
      screen.queryByRole("link", { name: "Second occurrence" }),
    ).toBeNull();
    if (unread) {
      expect(
        screen.queryByRole("button", { name: /Published root/ }),
      ).toBeNull();
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
    } else {
      fireEvent.click(screen.getByRole("button", { name: /Published root/ }));
      expect(
        await screen.findByRole("link", { name: "Second occurrence" }),
      ).toBeTruthy();
      pressBack();
    }
    if (large) {
      const next = openerIndex < pageSize ? pageSize : pageSize * 2;
      const automatic =
        next === pageSize ? [undefined] : [undefined, rowId(pageSize - 1)];
      expect(restoreCursors()).toEqual(automatic);
      expect(screen.queryByText(rowName(next))).toBeNull();
      fireEvent.click(screen.getByRole("button", earlier));
      await screen.findByText(rowName(next));
      expect(restoreCursors()).toEqual([...automatic, rowId(next - 1)]);
    }
    if (isMobile) pressBack();
    fireEvent.click(screen.getByRole("button", { name: /^(# )?Home$/ }));
    await waitFor(() =>
      expect(
        screen
          .getByRole("main")
          .querySelector(`.timeline-scroll [data-post-id="${initial.id}"]`)
          ?.textContent,
      ).toContain(initial.message),
    );
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", channelField).value,
    ).toBe(channelDraft);
  },
);

test.each([
  "resolving route",
  "checking post",
  "checking named channel",
] as const)(
  "a manual channel choice cancels a published link still %s",
  async (stage) => {
    const address =
      stage === "checking named channel"
        ? namedHref(reply.id, "winter")
        : href(reply.id);
    const { account, targetInfo } = publishedConversation(
      `[Open reply](${address})`,
    );
    await openSyntheticDesign();
    const link = await screen.findByRole("link", { name: "Open reply" });
    const history = observedReadingHistory();
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let signal: AbortSignal | undefined;
    if (stage === "resolving route")
      vi.mocked(getCurrentAccountId).mockImplementationOnce(async () => {
        started();
        await gate;
        return user;
      });
    else if (stage === "checking post")
      account.readPostDestination.mockImplementationOnce(async (id, active) => {
        signal = active;
        started();
        await gate;
        return { ...targetInfo, postId: id };
      });
    else {
      account.resolveConversationIdentifier.mockResolvedValueOnce({
        kind: "channel-name",
        name: "design",
      });
      account.readNamedChannelDestination.mockImplementationOnce(
        async (_team, _channel, active) => {
          signal = active;
          started();
          await gate;
          return namedPostDestination(winter, "winter");
        },
      );
    }
    fireEvent.click(link);
    await entered;
    const designChoice = screen.getByRole("button", { name: /^(# )?Design$/ });
    fireEvent.click(designChoice);
    await waitFor(() =>
      expect(account.selectSidebarChannel).toHaveBeenCalledTimes(2),
    );
    // This choice leaves the original link mounted so DOM removal alone cannot cancel it.
    expect(link.isConnected).toBe(true);
    if (stage !== "resolving route") expect(signal?.aborted).toBe(true);
    await act(async () => release());
    if (stage === "checking named channel")
      expect(account.readPostDestination).not.toHaveBeenCalled();
    expect(account.readPostAnchor).not.toHaveBeenCalled();
    expect(screen.queryByText(reply.message)).toBeNull();
    expect(
      screen.queryByRole("complementary", { name: "Message link" }),
    ).toBeNull();
    expect(history.hasPrevious()).toBe(false);
  },
);

test("returning rechecks a deleted source and account close erases committed origins", async () => {
  const { account, view } = publishedConversation(
    `[Open root](${href(root.id)})`,
  );
  await openSyntheticDesign();
  fireEvent.click(await screen.findByRole("link", { name: "Open root" }));
  await waitForPublishedReceipt(root.id);
  const history = observedReadingHistory();
  expect(history.hasPrevious()).toBe(true);
  const { signal } = new AbortController();
  account.readPostDestination.mockRejectedValueOnce(
    new TypeError("Fixture offline"),
  );
  expect(await history.prepareReturn(signal)).toEqual({
    kind: "failed",
    reason: "network",
  });
  expect(history.hasPrevious()).toBe(true);
  account.readPostAnchor.mockResolvedValueOnce({
    postId: originPost.id,
    channelId: design,
    post: null,
  });
  expect(await history.prepareReturn(signal)).toEqual({ kind: "unavailable" });
  expect(history.hasPrevious()).toBe(false);
  fireEvent.click(await screen.findByRole("link", { name: "Open root" }));
  await waitFor(() => expect(history.hasPrevious()).toBe(true));
  const prepared = await history.prepareReturn(signal);
  expect(prepared.kind).toBe("ready");
  view.unmount();
  if (prepared.kind !== "ready") throw new Error("Expected a live origin");
  expect(prepared.commit()).toBe(false);
  expect(await history.prepareReturn(signal)).toEqual({ kind: "empty" });
});

test.each([
  "outside",
  "refused",
  "cancelled",
  "incoming",
  "another account",
] as const)(
  "a link %s does not add an origin to the active account",
  async (path) => {
    const address =
      path === "outside"
        ? foreign
        : href(root.id, path === "another account" ? nested : base);
    const { account, targetInfo } = publishedConversation(
      `[Open link](${address})`,
    );
    await openSyntheticDesign();
    const link = await screen.findByRole("link", { name: "Open link" });
    const history = observedReadingHistory();
    if (path === "outside") {
      const standard = vi.mocked(invoke).getMockImplementation();
      if (!standard) throw new Error("Missing native fixture");
      vi.mocked(invoke).mockImplementation((cmd, args, options) =>
        cmd === "open_external_post_link"
          ? Promise.resolve()
          : standard(cmd, args, options),
      );
    } else if (path === "refused") {
      account.readPostDestination.mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 403 })),
      );
    } else if (path === "cancelled") {
      account.readPostDestination.mockResolvedValueOnce({
        ...targetInfo,
        channel: { ...targetInfo.channel, joined: false, kind: "P" },
      });
    }
    if (path === "incoming") act(() => enqueue("1", href(root.id)));
    else fireEvent.click(link);
    if (path === "outside") {
      await waitFor(() =>
        expect(invoke).toHaveBeenCalledWith("open_external_post_link", {
          href: foreign,
        }),
      );
      expect(account.readPostDestination).not.toHaveBeenCalled();
    } else if (path === "refused") {
      fireEvent.click(
        await within(await screen.findByRole("dialog")).findByRole("button", {
          name: "OK",
        }),
      );
      expect(document.activeElement).toBe(link);
    } else if (path === "cancelled") {
      fireEvent.click(
        await within(await screen.findByRole("dialog")).findByRole("button", {
          name: "Cancel",
        }),
      );
      await waitFor(() => expect(document.activeElement).toBe(link));
      expect(account.changeOwnMembership).not.toHaveBeenCalled();
    } else {
      await waitForPublishedReceipt(root.id);
      if (path === "incoming")
        expect(acks).toEqual([{ id: "1", row: root.id, thread: false }]);
      else
        expect(openAccountRestConnection).toHaveBeenLastCalledWith(
          nested,
          otherUser,
        );
    }
    expect(history.hasPrevious()).toBe(false);
    expect(observedReadingHistory().hasPrevious()).toBe(false);
  },
);

test("published reading retains the cross-team Saved return for a restored reply", async () => {
  const { account } = boot({ cross: true });
  const continuation = { ...reply, message: `[Open root](${href(root.id)})` };
  const anchor = account.readPostAnchor.getMockImplementation();
  if (!anchor) throw new Error("Missing anchor fixture");
  account.readPostAnchor.mockImplementation(async (id, signal) =>
    id === reply.id
      ? { postId: id, channelId: design, rootId: root.id, post: continuation }
      : anchor(id, signal),
  );
  account.readThreadPage.mockResolvedValue({
    kind: "page",
    root: { ...root, messageSource: undefined, rootId: "", deleteAt: 0 },
    replies: [{ ...continuation, messageSource: undefined, deleteAt: 0 }],
    next: null,
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Saved messages" }),
  );
  fireEvent.click(
    await within(await savedPanel()).findByRole("button", {
      name: /Saved reply preview/,
    }),
  );
  const link = await screen.findByRole("link", { name: "Open root" });
  await savedReturn();
  fireEvent.click(link);
  await waitForPublishedReceipt(root.id);
  const returned = await observedReadingHistory().prepareReturn(
    new AbortController().signal,
  );
  expect(returned.kind).toBe("ready");
  if (returned.kind !== "ready")
    throw new Error("Missing collection reading origin");
  expect(returned.origin.collection).toMatchObject({
    kind: "saved-team",
    postId: reply.id,
    source: { teamId: winter, channelId: home },
  });
  expect(returned.origin.rootId).toBe(root.id);
  expect(account.readSavedPosts).toHaveBeenCalledTimes(1);
});

test.each([
  "source",
  "root",
  "native account",
  "closed window",
  "network",
  "403",
] as const)(
  "a prepared return handles %s changing while its anchor is read",
  async (change) => {
    const { account, view } = publishedConversation(
      `[Open reply](${href(reply.id)})`,
    );
    await openSyntheticDesign();
    fireEvent.click(await screen.findByRole("link", { name: "Open reply" }));
    await waitForPublishedReceipt(reply.id);
    fireEvent.click(
      await screen.findByRole("link", { name: "Continue to the root" }),
    );
    await waitForPublishedReceipt(root.id);
    const history = observedReadingHistory();
    const readAnchor = account.readPostAnchor.getMockImplementation();
    if (!readAnchor) throw new Error("Missing anchor fixture");
    const heldId = change === "source" ? reply.id : root.id;
    let started!: (signal: AbortSignal | undefined) => void;
    const entered = new Promise<AbortSignal | undefined>((resolve) => {
      started = resolve;
    });
    let rejectRead!: (cause: unknown) => void;
    const held = new Promise<
      Awaited<ReturnType<typeof account.readPostAnchor>>
    >((_resolve, reject) => {
      rejectRead = reject;
    });
    account.readPostAnchor.mockImplementation(async (id, signal) => {
      if (id !== heldId) return readAnchor(id, signal);
      started(signal);
      return held;
    });
    const { signal } = new AbortController();
    const pending = history.prepareReturn(signal);
    const active = await entered;
    expect(active?.aborted).toBe(false);
    if (change === "closed window") {
      view.unmount();
      expect(active?.aborted).toBe(true);
    }
    const errors = {
      source: new PostObservationSuperseded(),
      root: new PostObservationSuperseded(),
      "native account": new FetchError(
        new TypeError("closed", { cause: "unknown_connection" }),
      ),
      "closed window": "cancelled",
      network: new FetchError(new TypeError("Connection lost")),
      "403": new ResponseError(new Response(null, { status: 403 })),
    };
    rejectRead(errors[change]);
    expect(await pending).toEqual(
      change === "network"
        ? { kind: "failed", reason: "network" }
        : { kind: change === "403" ? "unavailable" : "cancelled" },
    );
    account.readPostAnchor.mockImplementation(readAnchor);
    if (change === "closed window") {
      expect(await history.prepareReturn(signal)).toEqual({ kind: "empty" });
      return;
    }
    const available = await history.prepareReturn(signal);
    if (available.kind !== "ready")
      throw new Error("A previously confirmed origin was lost");
    expect(available.origin.postId).toBe(
      change === "403" ? originPost.id : reply.id,
    );
    expect(available.commit()).toBe(true);
  },
);

test.each(["winter", "summer"])(
  "a channel mention opens the channel in %s from a published message",
  async (teamName) => {
    const user = userEvent.setup();
    const { account, destination } = namedPost({
      cross: teamName === "summer",
    });
    const source = {
      ...originPost,
      channelId: home,
      message: "Discuss this in ~design.",
      channelMentions: { design: { displayName: "Design", teamName } },
    };
    account.readChannelWindow.mockImplementation(async ({ channelId }) => ({
      posts: channelId === home ? [source] : [],
      newer: { kind: "end" },
      older: { kind: "end" },
      firstInaccessiblePostTime: 0,
    }));

    await user.click(await screen.findByRole("link", { name: "~Design" }));

    await screen.findByRole("textbox", { name: "Message #Design…" });
    expect(
      screen.getByRole("region", { name: "Channel messages" }).dataset
        .channelId,
    ).toBe(design);
    await waitFor(() =>
      expect(
        vi.mocked(useSystemPermalink).mock.results.at(-1)?.value.request,
      ).toBeUndefined(),
    );
    expect(account.selectSidebarChannel).toHaveBeenCalledWith(
      destination.team.id,
      design,
    );
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(queue).toEqual([]);
  },
);

test("a link error follows a scrolled suggestion without reserving workspace space", async () => {
  const { account } = namedPost();
  account.readChannelWindow.mockImplementation(async ({ channelId }) => ({
    posts:
      channelId === home
        ? [
            {
              ...originPost,
              channelId: home,
              message: `[Open Threads](${unsupported})`,
            },
          ]
        : [],
    newer: { kind: "end" },
    older: { kind: "end" },
    firstInaccessiblePostTime: 0,
  }));
  const link = await screen.findByRole("link", { name: "Open Threads" });
  const feed = screen.getByRole("region", { name: "Channel messages" });
  const composer = document.querySelector(".channels-panes .draft-wrap");
  if (!composer) throw Error("Missing message composer");
  let pickerTop = 300;
  const picker = document.createElement("div");
  picker.className = "draft-command-popup";
  const viewport = document.documentElement;
  vi.spyOn(viewport, "clientHeight", "get").mockReturnValue(500);
  Object.defineProperty(picker, "getBoundingClientRect", {
    value: () => new DOMRect(0, pickerTop, 390, 100),
  });
  Object.defineProperty(composer, "getBoundingClientRect", {
    value: () => new DOMRect(0, 400, 390, 100),
  });
  feed.style.overflowY = "auto";
  Object.defineProperty(feed, "getBoundingClientRect", {
    value: () => new DOMRect(0, 120, 390, 280),
  });
  fireEvent.click(link);

  const reason = await screen.findByText(
    "This type of link is not supported yet.",
  );
  const notice = reason.closest(".workspace-feedback");
  if (!notice) throw Error("Missing link feedback");
  measureFeedbackSafeArea();
  Object.defineProperty(notice, "scrollHeight", { value: 100 });
  expect(viewport.hasAttribute("data-actionable-feedback")).toBe(false);
  const earlier = document.createTextNode("An earlier message");
  feed.append(earlier, picker);
  await waitFor(() =>
    expect(viewport.style.getPropertyValue("--feedback-inset")).toBe("208px"),
  );
  pickerTop = 210;
  earlier.data = "Edited";
  await waitFor(() =>
    expect(viewport.style.getPropertyValue("--feedback-inset")).toBe("298px"),
  );
  pickerTop = 200;
  fireEvent.scroll(feed);
  expect(viewport.style.getPropertyValue("--feedback-inset")).toBe("308px");
  pickerTop = 90;
  fireEvent.scroll(feed);
  expect(viewport.style.getPropertyValue("--feedback-inset")).toBe("108px");
  expect(viewport.style.getPropertyValue("--feedback-top")).toBe("198px");
  pickerTop = -60;
  fireEvent.scroll(feed);
  expect(viewport.style.getPropertyValue("--feedback-inset")).toBe("108px");
  expect(viewport.style.getPropertyValue("--feedback-top")).toBe("8px");
  const editor = document.createElement("form");
  editor.className = "own-post-editor";
  Object.defineProperty(editor, "getBoundingClientRect", {
    value: () => new DOMRect(0, 230, 390, 120),
  });
  feed.append(editor);
  await waitFor(() =>
    expect(viewport.style.getPropertyValue("--feedback-inset")).toBe("278px"),
  );
  editor.remove();
  await waitFor(() =>
    expect(viewport.style.getPropertyValue("--feedback-inset")).toBe("108px"),
  );
  closeLink();
  expect(document.activeElement).toBe(link);
  expect(viewport.style.getPropertyValue("--feedback-inset")).toBe("");
  expect(viewport.style.getPropertyValue("--feedback-top")).toBe("");
});

test("a cold channel link confirms the visible empty history in its own team only after loading", async () => {
  queue.push({ id: "room", href: `${base}/summer/channels/design` });
  const { account } = namedPost({ cross: true });
  let finish!: () => void;
  account.refreshChannelHistory.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ kind: "applied" });
      }),
  );
  await waitFor(() =>
    expect(account.refreshChannelHistory).toHaveBeenCalledOnce(),
  );
  expect(acks).toEqual([]);
  expect(account.selectJoinedTeam).toHaveBeenCalledWith(summer);
  await act(async () => finish());
  await waitFor(() => expect(queue).toHaveLength(0));
  expect(
    document
      .querySelector(
        '.channels-panes[data-page="conversation"] .timeline-scroll',
      )
      ?.getAttribute("data-channel-id"),
  ).toBe(design);
  expect(account.selectSidebarChannel).toHaveBeenCalledExactlyOnceWith(
    summer,
    design,
  );
  expect(account.readPostDestination).not.toHaveBeenCalled();
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
});
test("a warm link opens the main feed after a thread and waits while the window is in the background", async () => {
  queue.push({ id: "reply", href: href(reply.id) });
  namedPost();
  await waitFor(() => expect(acks[0]?.thread).toBe(true));
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  act(() => enqueue("same-room", `${base}/winter/channels/design`));
  await waitFor(() =>
    expect(
      document.querySelector(".channels-panes")?.getAttribute("data-page"),
    ).toBe("conversation"),
  );
  await act(
    async () =>
      new Promise<void>((r) =>
        requestAnimationFrame(() => requestAnimationFrame(() => r())),
      ),
  );
  expect(queue.map((row) => row.id)).toEqual(["same-room"]);
  focus.mockReturnValue(true);
  fireEvent.focus(window);
  await waitFor(() =>
    expect(acks.map((row) => row.id)).toEqual(["reply", "same-room"]),
  );
});
test.skipIf(process.env.TAURI_ENV_PLATFORM !== "android").each([
  { history: "ready", button: "Open channels" },
  { history: "loading", button: "Open channels" },
  { history: "loading", button: "Channel info" },
] as const)(
  "covering a $history channel with $button before confirmation lets the next link proceed",
  async ({ history, button }) => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: true }),
    );
    const nativeFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    queue.push({ id: "room", href: `${base}/winter/channels/design` });
    const { account } = namedPost();
    let releaseHistory: (() => void) | undefined;
    if (history === "loading") {
      account.refreshChannelHistory.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseHistory = () => resolve({ kind: "applied" });
          }),
      );
      await waitFor(() => expect(releaseHistory).toBeTypeOf("function"));
    } else {
      await waitFor(() =>
        expect(
          document
            .querySelector(
              '.channels-panes[data-page="conversation"] [data-channel-id]',
            )
            ?.getAttribute("data-channel-id"),
        ).toBe(design),
      );
    }
    fireEvent.click(await screen.findByRole("button", { name: button }));
    await act(async () => releaseHistory?.());
    act(() => enqueue("next", href(root.id)));
    nativeFocus.mockReturnValue(true);
    fireEvent.focus(window);
    await screen.findByText("The channel link is waiting.");
    expect(acks).toEqual([]);
    expect(account.readPostDestination).not.toHaveBeenCalled();
    closeLink();
    await waitFor(() =>
      expect(acks.map(({ id }) => id)).toEqual(["room", "next"]),
    );
    expect(acks[1]?.row).toBe(root.id);
  },
);

test("a visible wide channel confirms beside Channel info while a permalink waits", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(
    function (this: Element) {
      return this.classList.contains("workspace-window") ? 1200 : 0;
    },
  );
  const nativeFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  queue.push({ id: "room", href: `${base}/winter/channels/design` });
  const { account } = namedPost();
  let releaseHistory: (() => void) | undefined;
  account.refreshChannelHistory.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        releaseHistory = () => resolve({ kind: "applied" });
      }),
  );
  await waitFor(() => expect(releaseHistory).toBeTypeOf("function"));
  fireEvent.click(await screen.findByRole("button", { name: "Channel info" }));
  await waitFor(() =>
    expect(
      document.querySelector(".channels-panes")?.getAttribute("data-page"),
    ).toBe("details"),
  );
  await act(async () => releaseHistory?.());
  expect(
    document.querySelector(".channels-panes")?.getAttribute("data-page"),
  ).toBe("details");
  act(() => enqueue("next", href(root.id)));
  nativeFocus.mockReturnValue(true);
  fireEvent.focus(window);
  await waitFor(() =>
    expect(acks.map(({ id }) => id)).toEqual(["room", "next"]),
  );
  expect(acks[1]?.row).toBe(root.id);
});

test("wide Channel info covering a pending reply lets the next link proceed after decline", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(
    function (this: Element) {
      return this.classList.contains("workspace-window") ? 1200 : 0;
    },
  );
  const { account } = publishedConversation("Source message");
  await openSyntheticDesign();
  await screen.findByText("Source message");
  const readChannelWindow = account.readChannelWindow.getMockImplementation();
  if (!readChannelWindow) throw Error("Missing channel window fixture");
  let releaseHistory: (() => void) | undefined;
  account.readChannelWindow.mockImplementation(async (query) => {
    if (!releaseHistory && query.kind === "around" && query.postId === root.id)
      await new Promise<void>((resolve) => {
        releaseHistory = resolve;
      });
    return readChannelWindow(query);
  });
  const nativeFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  act(() => enqueue("first", href(reply.id)));
  await waitFor(() => expect(releaseHistory).toBeTypeOf("function"));
  fireEvent.click(await screen.findByRole("button", { name: "Channel info" }));
  await waitFor(() =>
    expect(
      document.querySelector(".channels-panes")?.getAttribute("data-page"),
    ).toBe("details"),
  );
  await act(async () => releaseHistory?.());
  act(() => enqueue("next", href(root.id)));
  nativeFocus.mockReturnValue(true);
  fireEvent.focus(window);
  await waitForPostActions();
  expect(acks).toEqual([]);
  expect(account.readPostDestination.mock.calls.map(([id]) => id)).toEqual([
    reply.id,
  ]);
  closeLink();
  await waitFor(() =>
    expect(acks.map(({ id }) => id)).toEqual(["first", "next"]),
  );
  expect(acks[1]?.row).toBe(root.id);
});

test("a manual sidebar selection pauses an unresolved channel link without redirecting when the lookup completes", async () => {
  const { account } = namedPost();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  let release!: () => void;
  account.resolveConversationIdentifier.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return { kind: "channel-name", name: "design" };
  });
  act(() => enqueue("pending", `${base}/winter/channels/design`));
  await waitFor(() =>
    expect(account.resolveConversationIdentifier).toHaveBeenCalledOnce(),
  );
  fireEvent.click(screen.getByRole("button", { name: /Third channel/ }));
  await screen.findByText("The channel link is waiting.");
  await act(async () => release());
  expect(account.readNamedChannelDestination).not.toHaveBeenCalled();
  expect(acks).toEqual([]);
});
test("a storage rejection preserves the origin and leaves the channel delivery for retry", async () => {
  const { account } = namedPost();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  account.selectSidebarChannel.mockRejectedValueOnce(
    new TypeError("storage failed"),
  );
  act(() => enqueue("1", `${base}/winter/channels/design`));
  await screen.findByText(/Couldn’t open the linked channel/);
  expect(acks).toEqual([]);
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message #Home…" })
      .value,
  ).toBe("Original unfinished draft");
  fireEvent.click(
    within(
      screen.getByRole("complementary", { name: "Channel link" }),
    ).getByRole("button", { name: "Try again" }),
  );
  await waitFor(() => expect(acks.map((row) => row.id)).toEqual(["1"]));
});
test("confirming a normal channel requires its own visible history pane", async () => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const { account } = namedPost();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  act(() => enqueue("room", `${base}/winter/channels/design`));
  await waitFor(() =>
    expect(account.selectSidebarChannel).toHaveBeenCalledWith(winter, design),
  );
  const feed = await screen.findByRole<HTMLElement>("region", {
    name: "Channel messages",
  });
  await waitFor(() => expect(feed.dataset.channelId).toBe(design));
  let y = 650;
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(
    function (this: HTMLElement) {
      return this === feed
        ? new DOMRect(0, y, 400, 40)
        : new DOMRect(0, 0, 400, 500);
    },
  );
  focus.mockReturnValue(true);
  const wake = async () => {
    fireEvent.focus(window);
    await act(
      async () =>
        new Promise<void>((r) =>
          requestAnimationFrame(() => requestAnimationFrame(() => r())),
        ),
    );
  };
  await wake();
  expect(acks).toEqual([]);
  y = 10;
  feed.dataset.channelId = "x".repeat(26);
  await wake();
  expect(acks).toEqual([]);
  feed.dataset.channelId = design;
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  // The dialog loads on demand. Keep its import outside the DOM query deadline.
  await act(async () => {
    await import("./WorkspaceSettings.tsx");
  });
  const appearance = await screen.findByRole("dialog", { name: "Settings" });
  await wake();
  expect(acks).toEqual([]);
  fireEvent(appearance, new Event("cancel", { cancelable: true }));
  await waitFor(() => expect(queue).toHaveLength(0));
});

test("a link to a channel archived after membership was lost preserves the original account and draft", async () => {
  saved = [base];
  const { account, destination } = namedPost();
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Home…",
  });
  account.readNamedChannelDestination.mockResolvedValue({
    ...destination,
    channel: { ...destination.channel, membership: "absent", archived: true },
  });
  act(() => enqueue("room", `${base}/winter/channels/design`));
  await screen.findByText("This channel is unavailable.", { exact: false });
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
  expect(account.readPostDestination).not.toHaveBeenCalled();
  expect(acks).toEqual([]);
  expect(field.value).toBe("Original unfinished draft");
  expect(selected).toBe(base);
  expect(vi.mocked(openAccountRestConnection).mock.calls).toEqual([
    [base, user],
  ]);
  closeLink();
  await waitFor(() => expect(queue).toHaveLength(0));
  expect(screen.getByRole("textbox", { name: "Message #Home…" })).toBe(field);
});

test("an already joined archived channel reaches the shared sidebar selection gate", async () => {
  const { account, destination } = namedPost();
  const originalSidebar = account.readTeamSidebar.getMockImplementation();
  if (!originalSidebar) throw Error("Missing original sidebar");
  account.readTeamSidebar.mockImplementation(async (id) => {
    const sidebar = await originalSidebar(id);
    if (!sidebar) return sidebar;
    return {
      ...sidebar,
      data: {
        ...sidebar.data,
        channels: sidebar.data.channels.map((row) =>
          row.id === design ? { ...row, deleteAt: 1 } : row,
        ),
      },
    };
  });
  await screen.findByRole("textbox", { name: "Message #Home…" });
  account.readNamedChannelDestination.mockResolvedValue({
    ...destination,
    channel: { ...destination.channel, archived: true },
  });
  act(() => enqueue("archived", `${base}/winter/channels/design`));
  await waitFor(() =>
    expect(account.selectSidebarChannel).toHaveBeenCalledExactlyOnceWith(
      winter,
      design,
    ),
  );
  await waitFor(() => expect(queue).toHaveLength(0));
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
});

const namedPublic = {
  kind: "channel",
  team: { id: winter, name: "winter", displayName: "Winter" },
  channel: {
    id: design,
    name: "design",
    displayName: "Design",
    type: "O",
    archived: false,
    membership: "absent",
  },
} as const;
test.each(["applied", "localPending"])(
  "opens a public channel only after signed membership is visible (%s)",
  async (mode) => {
    const { account } = namedPost();
    await screen.findByRole("textbox", { name: "Message #Home…" });
    account.readNamedChannelDestination.mockResolvedValueOnce(namedPublic);
    const retryLocal = vi.fn(async () => ({ kind: "applied" as const }));
    account.changeOwnMembership.mockImplementationOnce(async () =>
      mode === "applied"
        ? { kind: "applied" }
        : { kind: "localPending", retryLocal, release: vi.fn(async () => {}) },
    );
    act(() => enqueue("join", `${base}/winter/channels/design`));
    if (mode === "localPending") {
      const prompt = within(await screen.findByRole("dialog"));
      expect(prompt.getByRole("status").textContent).toContain(
        "You joined the channel “Design”.",
      );
      expect(acks).toEqual([]);
      expect(account.selectSidebarChannel).not.toHaveBeenCalled();
      fireEvent.click(
        prompt.getByRole("button", { name: "Save on this device" }),
      );
    }
    await waitFor(() => expect(acks.map((row) => row.id)).toEqual(["join"]));
    expect(account.changeOwnMembership).toHaveBeenCalledExactlyOnceWith(
      { kind: "channel", id: design, teamId: winter },
      "join",
      expect.any(AbortSignal),
    );
    expect(account.readNamedChannelDestination).toHaveBeenCalledTimes(2);
    expect(retryLocal).toHaveBeenCalledTimes(mode === "applied" ? 0 : 1);
    expect(account.readPostDestination).not.toHaveBeenCalled();
  },
);
test("a reassigned channel name after joining never opens or joins the replacement", async () => {
  const { account } = namedPost();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  account.readNamedChannelDestination
    .mockResolvedValueOnce(namedPublic)
    .mockResolvedValueOnce({
      ...namedPublic,
      channel: { ...namedPublic.channel, id: "z".repeat(26) },
    });
  act(() => enqueue("moved", `${base}/winter/channels/design`));
  const modal = within(await screen.findByRole("dialog"));
  expect(modal.getByRole("alert").textContent).toContain(
    "You joined the channel “Design”.",
  );
  expect(account.changeOwnMembership).toHaveBeenCalledTimes(1);
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  expect(acks).toEqual([]);
});
test("an archived open channel cannot cause an automatic membership write", async () => {
  const { account } = namedPost();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  account.readNamedChannelDestination.mockResolvedValue({
    ...namedPublic,
    channel: { ...namedPublic.channel, archived: true },
  });
  act(() => enqueue("archived", `${base}/winter/channels/design`));
  await screen.findByText("This channel is unavailable.");
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
});

const joinNamedTeam = { kind: "join-team", team: namedPublic.team } as const;
test.each(["Cancel", "Join and open"])(
  "ordinary link asks before joining its open team (%s)",
  async (action) => {
    const { account } = namedPost();
    await screen.findByRole("textbox", { name: "Message #Home…" });
    account.readNamedChannelDestination
      .mockResolvedValueOnce(joinNamedTeam)
      .mockResolvedValueOnce(joinNamedTeam);
    account.changeOwnMembership.mockResolvedValue({ kind: "applied" });
    act(() => enqueue("team", `${base}/winter/channels/design`));
    const prompt = within(
      await screen.findByRole("dialog", {
        name: "Join the team “Winter”?",
        description: /you aren’t on this team.*open.*join it yourself/i,
      }),
    );
    expect(prompt.queryByText("Design")).toBeNull();
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
    fireEvent.click(prompt.getByRole("button", { name: action }));
    await waitFor(() => expect(acks.map((row) => row.id)).toEqual(["team"]));
    if (action === "Cancel") {
      expect(account.changeOwnMembership).not.toHaveBeenCalled();
      expect(account.selectSidebarChannel).not.toHaveBeenCalled();
    } else {
      expect(account.changeOwnMembership).toHaveBeenCalledExactlyOnceWith(
        { kind: "team", id: winter },
        "join",
        expect.any(AbortSignal),
      );
      expect(account.selectSidebarChannel).toHaveBeenCalled();
    }
  },
);
test("consent for a named team cannot join a new team that takes its name", async () => {
  const { account } = namedPost();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  account.readNamedChannelDestination
    .mockResolvedValueOnce(joinNamedTeam)
    .mockResolvedValueOnce({
      ...joinNamedTeam,
      team: { ...joinNamedTeam.team, id: "z".repeat(26) },
    });
  act(() => enqueue("replace", `${base}/winter/channels/design`));
  const prompt = within(
    await screen.findByRole("dialog", { name: "Join the team “Winter”?" }),
  );
  fireEvent.click(prompt.getByRole("button", { name: "Join and open" }));
  const changed = within(
    await screen.findByRole("dialog", { name: "Open channel" }),
  );
  await changed.findByText("The channel in this link has changed.");
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  expect(acks).toEqual([]);
});

test("a message link joins the verified public channel, then opens the linked thread reply", async () => {
  const { account, targetInfo } = namedPost();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  account.readNamedChannelDestination.mockResolvedValueOnce(namedPublic);
  account.readPostDestination.mockResolvedValueOnce({
    ...targetInfo,
    postId: reply.id,
    channel: { ...targetInfo.channel, joined: false },
  });
  act(() => enqueue("suffix", `${base}/winter/channels/design/${reply.id}`));
  await waitFor(() =>
    expect(acks).toEqual([{ id: "suffix", row: reply.id, thread: true }]),
  );
  expect(account.changeOwnMembership).toHaveBeenCalledExactlyOnceWith(
    { kind: "channel", id: design, teamId: winter },
    "join",
    expect.any(AbortSignal),
  );
  expect(account.readPostDestination).toHaveBeenCalledTimes(2);
  expect(account.readPostAnchor).toHaveBeenCalledExactlyOnceWith(
    reply.id,
    expect.any(AbortSignal),
    reply.channelId,
  );
});
test.each(["channel", "team", "visibility", "type"])(
  "a conflicting post %s cannot start a membership change",
  async (conflict) => {
    const { account, targetInfo } = namedPost();
    await screen.findByRole("textbox", { name: "Message #Home…" });
    account.readNamedChannelDestination.mockResolvedValueOnce(namedPublic);
    account.readPostDestination.mockResolvedValueOnce({
      ...targetInfo,
      postId: root.id,
      channel: {
        ...targetInfo.channel,
        id: conflict === "channel" ? "z".repeat(26) : design,
        kind: conflict === "type" ? "P" : "O",
        joined: conflict === "visibility",
      },
      team: { ...targetInfo.team, id: conflict === "team" ? summer : winter },
    });
    act(() => enqueue("suffix", `${base}/winter/channels/design/${root.id}`));
    await within(await screen.findByRole("dialog")).findByRole("alert");
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
    expect(account.readPostAnchor).not.toHaveBeenCalled();
    expect(account.selectSidebarChannel).not.toHaveBeenCalled();
    expect(acks).toEqual([]);
  },
);
test("a message link cannot join a team on the strength of the team name alone", async () => {
  const { account } = namedPost();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  account.readNamedChannelDestination.mockResolvedValueOnce(joinNamedTeam);
  act(() => enqueue("suffix", `${base}/winter/channels/design/${root.id}`));
  await within(await screen.findByRole("dialog")).findByRole("alert");
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
  expect(account.readPostAnchor).not.toHaveBeenCalled();
  expect(acks).toEqual([]);
});
test.each(["Cancel", "Join and open"])(
  "classic private channel asks before joining (%s)",
  async (answer) => {
    const { account } = namedPost();
    await screen.findByRole("textbox", { name: "Message #Home…" });
    const privateRoom = {
      ...namedPublic,
      channel: {
        ...namedPublic.channel,
        type: "P",
        privateAdmission: "confirm",
      },
    } as const;
    account.readNamedChannelDestination
      .mockResolvedValueOnce(privateRoom)
      .mockResolvedValueOnce(privateRoom)
      .mockResolvedValueOnce({
        ...privateRoom,
        channel: { ...privateRoom.channel, membership: "member" },
      });
    act(() => enqueue("private", `${base}/winter/channels/design`));
    const prompt = within(
      await screen.findByRole("dialog", {
        name: "Join the private channel?",
        description: /the link leads to the private channel “Design”/i,
      }),
    );
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
    fireEvent.click(prompt.getByRole("button", { name: answer }));
    await waitFor(() => expect(acks.map((row) => row.id)).toEqual(["private"]));
    expect(account.changeOwnMembership).toHaveBeenCalledTimes(
      answer === "Cancel" ? 0 : 1,
    );
    if (answer === "Cancel")
      expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  },
);
test("a discoverable channel that starts requiring a request during consent never receives a direct join", async () => {
  const { account } = namedPost();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  const room = {
    ...namedPublic,
    channel: { ...namedPublic.channel, type: "P", privateAdmission: "confirm" },
  } as const;
  account.readNamedChannelDestination
    .mockResolvedValueOnce(room)
    .mockResolvedValueOnce({
      ...room,
      channel: { ...room.channel, privateAdmission: "request" },
    });
  act(() => enqueue("changed-policy", `${base}/winter/channels/design`));
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "Join and open",
    }),
  );
  await screen.findByRole("dialog", { name: "Design" });
  expect(account.submitOwnChannelJoinRequest).not.toHaveBeenCalled();
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  expect(acks).toEqual([]);
});
const requestable = {
  ...namedPublic,
  channel: { ...namedPublic.channel, type: "P", privateAdmission: "request" },
} as const;
test("signed channel fields share the compact and full readers across directory and access", async () => {
  const guide = "https://docs.example.org/guide";
  const schedule = "https://docs.example.org/schedule";
  const outer = "https://docs.example.org/outer";
  const nested = "https://docs.example.org/nested";
  const literal = "https://docs.example.org/releases";
  const source = `**Release** [Guide](${guide}) and [Schedule](${schedule}) :wave: · code \`:wave:\`. *Current checks.*[ ](https://docs.example.org/blank)Before[ <${nested}>](${outer})After ${literal}`;
  const { account } = namedPost({ homeHeader: source, homePurpose: source });
  account.readSavedTeamRoles.mockResolvedValue({
    systemRoles: "",
    definitions: [
      {
        name: "writer",
        permissions: [
          "create_post",
          "read_channel_content",
          "list_team_channels",
          "join_public_channels",
        ],
      },
    ],
  });
  account.readChannelDirectoryPage.mockResolvedValue({
    hasMore: false,
    items: [
      {
        id: "f".repeat(26),
        name: "preview",
        displayName: "Preview",
        kind: "O",
        deleteAt: 0,
        purpose: source,
        header: source,
      },
    ],
  });
  account.readNamedChannelDestination.mockResolvedValue({
    ...requestable,
    channel: { ...requestable.channel, purpose: source },
  });
  const native = vi.mocked(invoke).getMockImplementation();
  if (!native) throw new Error("Missing native fixture");
  vi.mocked(invoke).mockImplementation((command, args, options) =>
    command === "open_external_post_link"
      ? Promise.resolve()
      : native(command, args, options),
  );
  async function formatted(element: HTMLElement) {
    await waitFor(() => expect(element.textContent).toContain("👋"));
    expect(element.querySelector("code")?.textContent).toBe(":wave:");
    expect(element.querySelector("strong")?.textContent).toBe("Release");
    expect(element.querySelector("em")?.textContent).toBe("Current checks.");
    expect(element.textContent).toContain(literal);
    expect(element.textContent).not.toMatch(
      /\]\(|docs\.example\.org\/(?:guide|schedule)/u,
    );
  }
  async function compact(element: HTMLElement, name: string) {
    expect(element.matches("button")).toBe(true);
    expect(within(element).queryAllByRole("link")).toHaveLength(0);
    const description = document.getElementById(
      element.getAttribute("aria-describedby") ?? "",
    );
    if (!description) throw new Error("Missing accessible channel field");
    await formatted(description);
    expect(description.textContent).toMatch(
      /Release Guide and Schedule 👋 · code :wave:/u,
    );
    expect(
      within(element.parentElement as HTMLElement).getByRole("button", {
        name,
      }),
    ).toBe(element);
    expect(element.getAttribute("data-tooltip")).toMatch(
      /Release Guide and Schedule 👋 · code :wave:/u,
    );
  }
  async function full(element: HTMLElement, copies: number) {
    const fields = Array.from(
      element.querySelectorAll<HTMLElement>(".published-post"),
    );
    expect(fields).toHaveLength(copies);
    for (const field of fields) await formatted(field);
    const body = within(element);
    const guides = body.getAllByRole("link", { name: /^Guide$/u });
    const schedules = body.getAllByRole("link", { name: /^Schedule$/u });
    const nestedLabels = body.getAllByRole("link", { name: nested });
    expect(guides).toHaveLength(copies);
    expect(schedules).toHaveLength(copies);
    expect(nestedLabels).toHaveLength(copies);
    for (const [link, href] of [
      [guides[0], guide],
      [schedules[0], schedule],
      [nestedLabels[0], outer],
    ] as const) {
      expect(link.getAttribute("href")).toBe(href);
      const opens = () =>
        vi
          .mocked(invoke)
          .mock.calls.filter(
            ([command]) => command === "open_external_post_link",
          )
          .map((call) => call[1]);
      const previous = opens();
      fireEvent.click(link);
      await waitFor(() => expect(opens()).toEqual([...previous, { href }]));
      expect(element.isConnected).toBe(true);
    }
  }

  await screen.findByRole("textbox", { name: "Message #Home…" });
  const topic = document.querySelector<HTMLElement>(
    ".conversation-heading-description",
  );
  if (!topic) throw new Error("Missing channel topic");
  await formatted(topic);
  expect(topic.textContent).toContain(`Current checks. Before ${nested}After`);
  expect(
    within(topic)
      .getAllByRole("link")
      .map((link) => [link.textContent, link.getAttribute("href")]),
  ).toEqual([
    ["Guide", guide],
    ["Schedule", schedule],
    [` ${nested}`, outer],
    [literal, literal],
  ]);
  if (topic instanceof HTMLButtonElement) fireEvent.click(topic);
  else {
    fireEvent.click(screen.getByRole("button", { name: "Channel menu, Home" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Conversation info" }),
    );
  }
  const info = await screen.findByRole("complementary", {
    name: "About this channel",
  });
  await full(info, 2);
  fireEvent.click(
    within(info).getByRole("button", { name: "Close channel info" }),
  );
  fireEvent.click(screen.getByRole("button", { name: /^Team menu,/ }));
  fireEvent.click(screen.getByRole("button", { name: "Channel directory" }));
  await compact(
    await screen.findByRole("button", { name: "Home, Public channel" }),
    "Home, Public channel",
  );
  fireEvent.click(await screen.findByRole("tab", { name: "Available" }));
  const opener = await screen.findByRole("button", { name: "Preview" });
  await compact(opener, "Preview");
  fireEvent.click(opener);
  const join = await screen.findByRole("dialog", { name: "Join channel?" });
  await full(join, 2);
  fireEvent.click(within(join).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(document.activeElement).toBe(opener));

  act(() => enqueue("access-formatting", `${base}/winter/channels/design`));
  const access = await screen.findByRole("dialog", { name: "Design" });
  await full(access, 1);
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
  expect(account.submitOwnChannelJoinRequest).not.toHaveBeenCalled();
});
test("a refused external opener can retry without altering the private access request", async () => {
  const target = "https://docs.example.org/guide";
  const { account } = namedPost();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  account.readNamedChannelDestination.mockResolvedValue({
    ...requestable,
    channel: { ...requestable.channel, purpose: `[Guide](${target})` },
  });
  const native = vi.mocked(invoke).getMockImplementation();
  if (!native) throw new Error("Missing native fixture");
  const open = vi
    .fn()
    .mockRejectedValueOnce(Error("No handler"))
    .mockResolvedValueOnce(undefined);
  vi.mocked(invoke).mockImplementation((command, args, options) =>
    command === "open_external_post_link"
      ? open(args)
      : native(command, args, options),
  );
  act(() => enqueue("access-external", `${base}/winter/channels/design`));
  const dialog = within(await screen.findByRole("dialog", { name: "Design" }));
  const comment = await dialog.findByRole<HTMLInputElement>("textbox", {
    name: "Message (optional)",
  });
  const link = dialog.getByRole("link", { name: "Guide" });
  fireEvent.change(comment, { target: { value: "Need the release guide" } });
  fireEvent.click(link);
  await dialog.findByText("Couldn’t open this link on your device.");
  expect(open).toHaveBeenCalledExactlyOnceWith({ href: target });
  expect(acks).toEqual([]);
  fireEvent.click(dialog.getByRole("button", { name: "Try again" }));
  await waitFor(() =>
    expect(dialog.queryByRole("button", { name: "Try again" })).toBeNull(),
  );
  expect(open.mock.calls).toEqual([[{ href: target }], [{ href: target }]]);
  expect(document.activeElement).toBe(link);
  expect(comment.value).toBe("Need the release guide");
  expect(account.submitOwnChannelJoinRequest).not.toHaveBeenCalled();
  expect(acks).toEqual([]);
});
test.each([
  { withDraft: true, failSelection: false },
  { withDraft: false, failSelection: false },
  { withDraft: true, failSelection: true },
])(
  "a private access link hands off its own gate with draft=$withDraft and failure=$failSelection",
  async ({ withDraft, failSelection }) => {
    const { account, targetInfo } = namedPost();
    const read = deferred();
    await screen.findByRole("textbox", { name: "Message #Home…" });
    account.readNamedChannelDestination.mockResolvedValue({
      ...requestable,
      channel: {
        ...requestable.channel,
        purpose: `[Read the post](${href(root.id)})`,
      },
    });
    account.readPostDestination.mockImplementationOnce(async () => {
      await read.promise;
      return targetInfo;
    });
    act(() => enqueue("access-nested", `${base}/winter/channels/design`));
    const form = within(await screen.findByRole("dialog", { name: "Design" }));
    const comment = await form.findByRole<HTMLInputElement>("textbox", {
      name: "Message (optional)",
    });
    const link = form.getByRole("link", { name: "Read the post" });
    if (failSelection) {
      const native = vi.mocked(invoke).getMockImplementation();
      if (!native) throw new Error("Missing native fixture");
      let refused = false;
      vi.mocked(invoke).mockImplementation((command, args, options) => {
        if (command === "read_installation_selection" && !refused) {
          refused = true;
          return Promise.reject(
            Error("Could not read the selected installation"),
          );
        }
        return native(command, args, options);
      });
    }
    if (withDraft) {
      const value = "Need to review the mock";
      fireEvent.change(comment, { target: { value } });
      fireEvent.click(link);
      const choice = () =>
        screen.findByRole("dialog", {
          name: "Open this link?",
          description: "The comment in this form won’t be saved.",
        });
      const stay = within(await choice()).getByRole("button", { name: "Stay" });
      expect(document.activeElement).toBe(stay);
      fireEvent.click(stay);
      expect(comment.value).toBe(value);
      expect(document.activeElement).toBe(link);
      fireEvent.click(link);
      fireEvent(await choice(), new Event("cancel", { cancelable: true }));
      expect(comment.value).toBe(value);
      expect(document.activeElement).toBe(link);
      expect(account.readPostDestination).not.toHaveBeenCalled();
      expect(acks).toEqual([]);
      fireEvent.click(link);
      act(() => enqueue("queued-one", href(reply.id)));
      fireEvent.click(
        within(await choice()).getByRole("button", { name: "Open link" }),
      );
    } else {
      act(() => enqueue("queued-one", href(reply.id)));
      fireEvent.click(link);
    }
    await waitFor(() =>
      expect(acks.map(({ id }) => id)).toEqual(["access-nested"]),
    );
    if (failSelection) {
      await screen.findByText(/^Couldn’t open the linked message\./u);
      expect(account.readPostDestination).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    }
    await waitFor(() =>
      expect(account.readPostDestination.mock.calls.map(([id]) => id)).toEqual([
        root.id,
      ]),
    );
    expect(screen.queryByRole("dialog", { name: "Design" })).toBeNull();
    expect(account.submitOwnChannelJoinRequest).not.toHaveBeenCalled();
    expect(account.withdrawOwnChannelJoinRequest).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalledWith("open_external_post_link", {
      href: href(root.id),
    });
    await act(async () => read.resolve());
    await waitFor(() =>
      expect(acks.map(({ id }) => id)).toEqual(["access-nested", "queued-one"]),
    );
    expect(account.readPostDestination.mock.calls.map(([id]) => id)).toEqual([
      root.id,
      reply.id,
    ]);
  },
);
test("a closed signed access owner retires its pending description link", async () => {
  const { account, view } = namedPost();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  account.readNamedChannelDestination.mockResolvedValue({
    ...requestable,
    channel: {
      ...requestable.channel,
      purpose: `[Read the post](${href(root.id)})`,
    },
  });
  act(() => enqueue("access-stale", `${base}/winter/channels/design`));
  const dialog = within(await screen.findByRole("dialog", { name: "Design" }));
  await dialog.findByRole("textbox", { name: "Message (optional)" });
  const native = vi.mocked(invoke).getMockImplementation();
  if (!native) throw new Error("Missing native fixture");
  const resolved = deferred();
  const installations = vi.fn(async () => {
    await resolved.promise;
    return saved;
  });
  vi.mocked(invoke).mockImplementation((command, args, options) =>
    command === "list_installations"
      ? installations()
      : native(command, args, options),
  );
  const link = dialog.getByRole("link", { name: "Read the post" });
  fireEvent.click(link);
  await waitFor(() => expect(installations).toHaveBeenCalledOnce());
  view.unmount();
  selected = nested;
  expect(link.isConnected).toBe(false);
  await act(async () => resolved.resolve());
  expect(account.readPostDestination).not.toHaveBeenCalled();
  expect(account.submitOwnChannelJoinRequest).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalledWith(
    "open_external_post_link",
    expect.anything(),
  );
  expect(acks).toEqual([]);
});
const ownRequest = {
  id: "q".repeat(26),
  channelId: design,
  userId: user,
  status: "pending",
  message: "On call",
  createAt: 1,
  updateAt: 1,
  reviewedBy: "",
  reviewedAt: 0,
  denialReason: "",
} as const;
test("a system link can submit and withdraw an access request, then return to the untouched draft", async () => {
  const { account } = namedPost();
  const draft = await screen.findByRole("textbox", { name: "Message #Home…" });
  fireEvent.change(draft, { target: { value: "Current draft" } });
  account.readNamedChannelDestination.mockResolvedValue(requestable);
  account.submitOwnChannelJoinRequest.mockResolvedValue({
    kind: "pending",
    request: ownRequest,
  });
  account.withdrawOwnChannelJoinRequest.mockResolvedValue({
    kind: "withdrawn",
    request: { ...ownRequest, status: "withdrawn", message: "" },
  });
  act(() => enqueue("access", `${base}/winter/channels/design`));
  const dialog = within(await screen.findByRole("dialog", { name: "Design" }));
  const reason = await dialog.findByRole("textbox", {
    name: "Message (optional)",
  });
  const request = dialog.getByRole("button", { name: "Request access" });
  expect(reason.closest(".private-access-content")).not.toBeNull();
  expect(request.closest("footer")).not.toBeNull();
  fireEvent.change(reason, { target: { value: "🐾".repeat(501) } });
  expect(request.getAttribute("aria-disabled")).toBe("true");
  fireEvent.change(reason, { target: { value: ownRequest.message } });
  fireEvent.click(request);
  await dialog.findByText(ownRequest.message);
  account.readOwnChannelJoinRequest.mockResolvedValue(ownRequest);
  fireEvent.click(dialog.getByRole("button", { name: "Withdraw request" }));
  await dialog.findByText("You withdrew the request.");
  const footer = dialog
    .getByRole("button", { name: "Request again" })
    .closest("footer");
  if (!footer) throw Error("Expected actions in the footer");
  expect(account.submitOwnChannelJoinRequest).toHaveBeenCalledTimes(1);
  account.readOwnChannelJoinRequest.mockResolvedValue(null);
  account.submitOwnChannelJoinRequest.mockResolvedValueOnce({
    kind: "pending",
    request: { ...ownRequest, message: "", id: "a".repeat(26) },
  });
  fireEvent.click(
    within(footer).getByRole("button", { name: "Request again" }),
  );
  await dialog.findByText(/Request submitted on/);
  expect(account.submitOwnChannelJoinRequest).toHaveBeenNthCalledWith(
    2,
    design,
    "",
    expect.any(AbortSignal),
  );
  expect(dialog.queryByText(ownRequest.message)).toBeNull();
  fireEvent.click(within(footer).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(acks.map((r) => r.id)).toEqual(["access"]));
  expect((draft as HTMLTextAreaElement).value).toBe("Current draft");
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
  expect(account.readPostAnchor).not.toHaveBeenCalled();
  expect(account.submitOwnChannelJoinRequest).toHaveBeenCalledTimes(2);
  expect(account.withdrawOwnChannelJoinRequest).toHaveBeenCalledTimes(1);
  expect(account.readOwnChannelJoinRequest).toHaveBeenCalledTimes(4);
});

test("checking a lost access-request acknowledgement keeps its text and issues no second submission", async () => {
  const { account } = namedPost();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  account.readNamedChannelDestination.mockResolvedValue(requestable);
  account.submitOwnChannelJoinRequest.mockResolvedValue({
    kind: "unconfirmed",
  });
  act(() => enqueue("uncertain", `${base}/winter/channels/design`));
  const dialog = within(await screen.findByRole("dialog", { name: "Design" }));
  fireEvent.change(await dialog.findByRole("textbox"), {
    target: { value: "my pending reason" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Request access" }));
  const check = await dialog.findByRole("button", { name: "Check request" });
  expect((dialog.getByRole("textbox") as HTMLTextAreaElement).value).toBe(
    "my pending reason",
  );
  expect(dialog.queryByRole("button", { name: "Request access" })).toBeNull();
  account.readOwnChannelJoinRequest.mockResolvedValue(ownRequest);
  fireEvent.click(check);
  await dialog.findByText(ownRequest.message);
  expect(account.submitOwnChannelJoinRequest).toHaveBeenCalledTimes(1);
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
});

test("a sent request remains open through dismissal attempts and shows the confirmed result", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const { account } = namedPost();
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Home…",
  });
  account.readNamedChannelDestination.mockResolvedValue(requestable);
  let finish!: () => void;
  account.submitOwnChannelJoinRequest.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ kind: "pending", request: ownRequest });
      }),
  );
  act(() => enqueue("late-request", `${base}/winter/channels/design`));
  const modal = await screen.findByRole("dialog", { name: "Design" });
  const dialog = within(modal);
  const field = await dialog.findByRole<HTMLTextAreaElement>("textbox");
  fireEvent.change(field, { target: { value: "Need access" } });
  online.mockReturnValue(false);
  act(() => window.dispatchEvent(new Event("offline")));
  const request = dialog.getByRole("button", { name: "Request access" });
  expect(request.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(request);
  expect(account.submitOwnChannelJoinRequest).not.toHaveBeenCalled();
  expect(field.value).toBe("Need access");
  online.mockReturnValue(true);
  act(() => window.dispatchEvent(new Event("online")));
  fireEvent.click(request);
  await waitFor(() =>
    expect(account.submitOwnChannelJoinRequest).toHaveBeenCalledOnce(),
  );
  expect(field.readOnly).toBe(true);
  expect(
    dialog.getByRole<HTMLButtonElement>("button", { name: "Cancel" }).disabled,
  ).toBe(true);
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  fireEvent.click(dialog.getByRole("button", { name: "Back" }));
  const backdrop = { clientX: -1, clientY: -1, isPrimary: true, detail: 1 };
  fireEvent.pointerDown(modal, backdrop);
  fireEvent.pointerUp(modal, backdrop);
  fireEvent.click(modal, backdrop);
  fireEvent.keyDown(modal, { key: "Escape" });
  fireEvent(modal, new Event("cancel", { cancelable: true }));
  expect(screen.getByRole("dialog", { name: "Design" })).toBe(modal);
  expect(queue.map(({ id }) => id)).toEqual(["late-request"]);
  expect(account.submitOwnChannelJoinRequest).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  await dialog.findByText(ownRequest.message);
  fireEvent.click(
    within(modal.querySelector("footer") as HTMLElement).getByRole("button", {
      name: "Close",
    }),
  );
  await waitFor(() => expect(queue).toHaveLength(0));
  expect(screen.queryByRole("dialog", { name: "Design" })).toBeNull();
  expect(draft.value).toBe("Original unfinished draft");
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
});

test("an approval response needs fresh membership and its check never repeats a request", async () => {
  const { account, destination } = namedPost();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  account.readNamedChannelDestination.mockResolvedValue(requestable);
  account.submitOwnChannelJoinRequest.mockResolvedValue({ kind: "approved" });
  act(() => enqueue("approval", `${base}/winter/channels/design`));
  const dialog = within(await screen.findByRole("dialog", { name: "Design" }));
  fireEvent.click(
    await dialog.findByRole("button", { name: "Request access" }),
  );
  const check = await dialog.findByRole("button", { name: "Check again" });
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  expect(account.readOwnChannelJoinRequest).toHaveBeenCalledTimes(2);
  account.readNamedChannelDestination.mockResolvedValue({
    ...destination,
    channel: { ...destination.channel, type: "P" },
  });
  fireEvent.click(check);
  await waitFor(() => expect(acks.map((row) => row.id)).toEqual(["approval"]));
  expect(account.selectSidebarChannel).toHaveBeenCalledExactlyOnceWith(
    winter,
    design,
  );
  expect(account.readOwnChannelJoinRequest).toHaveBeenCalledTimes(2);
  expect(account.submitOwnChannelJoinRequest).toHaveBeenCalledOnce();
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
});

test("canceling the second step keeps the confirmed named team and does not repeat either write", async () => {
  const { account } = namedPost();
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Home…",
  });
  account.readNamedChannelDestination
    .mockResolvedValueOnce(joinNamedTeam)
    .mockResolvedValueOnce(joinNamedTeam)
    .mockResolvedValue({
      ...namedPublic,
      channel: {
        ...namedPublic.channel,
        type: "P",
        privateAdmission: "confirm",
      },
    });
  act(() => enqueue("two-steps", `${base}/winter/channels/design`));
  const team = await screen.findByRole("dialog", {
    name: "Join the team “Winter”?",
  });
  expect(within(team).queryByText("Design")).toBeNull();
  fireEvent.click(within(team).getByRole("button", { name: "Join and open" }));
  const channel = await screen.findByRole("dialog", {
    name: "Join the private channel?",
    description: /You joined the team “Winter”.+private channel “Design”/,
  });
  fireEvent.click(within(channel).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(acks.map((row) => row.id)).toEqual(["two-steps"]));
  expect(account.changeOwnMembership).toHaveBeenCalledExactlyOnceWith(
    { kind: "team", id: winter },
    "join",
    expect.any(AbortSignal),
  );
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  expect(draft.value).toBe("Original unfinished draft");
});

test("retrying an uncertain named join cannot write to a new channel with the same address", async () => {
  const { account } = namedPost();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  account.readNamedChannelDestination.mockResolvedValue(namedPublic);
  account.changeOwnMembership.mockResolvedValueOnce({ kind: "unconfirmed" });
  act(() => enqueue("lost-join", `${base}/winter/channels/design`));
  const notice = await screen.findByRole("complementary", {
    name: "Channel link",
  });
  const tryAgain = await within(notice).findByRole("button", {
    name: "Try again",
  });
  account.readNamedChannelDestination.mockResolvedValue({
    ...namedPublic,
    channel: {
      ...namedPublic.channel,
      id: "z".repeat(26),
      displayName: "Replacement",
    },
  });
  fireEvent.click(tryAgain);
  await screen.findByText("This channel is unavailable.", { exact: false });
  expect(account.changeOwnMembership).toHaveBeenCalledTimes(1);
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  expect(acks).toEqual([]);
});

test("an unconfirmed withdrawal survives dismissal and rechecks the server once", async () => {
  const { account } = namedPost();
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Home…",
  });
  account.readNamedChannelDestination.mockResolvedValue(requestable);
  account.readOwnChannelJoinRequest.mockResolvedValue(ownRequest);
  let resolve!: () => void;
  account.withdrawOwnChannelJoinRequest.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = () => done({ kind: "unconfirmed" });
      }),
  );
  act(() => enqueue("uncertain-withdraw", `${base}/winter/channels/design`));
  const modal = await screen.findByRole("dialog", { name: "Design" });
  const dialog = within(modal);
  await dialog.findByText(ownRequest.message);
  fireEvent.click(dialog.getByRole("button", { name: "Withdraw request" }));
  await dialog.findByText("Withdrawing request…");
  await waitFor(() =>
    expect(account.withdrawOwnChannelJoinRequest).toHaveBeenCalledOnce(),
  );
  expect(
    dialog.getByRole<HTMLButtonElement>("button", { name: "Back" }).disabled,
  ).toBe(true);
  expect(
    dialog.getByRole<HTMLButtonElement>("button", { name: "Close" }).disabled,
  ).toBe(true);
  const backdrop = { clientX: -1, clientY: -1, isPrimary: true, detail: 1 };
  fireEvent.pointerDown(modal, backdrop);
  fireEvent.pointerUp(modal, backdrop);
  fireEvent.click(modal, backdrop);
  fireEvent.keyDown(modal, { key: "Escape" });
  fireEvent(modal, new Event("cancel", { cancelable: true }));
  expect(acks).toEqual([]);
  expect(screen.getByRole("dialog", { name: "Design" })).toBe(modal);
  await act(async () => resolve());
  await dialog.findByText("It’s unclear whether the request was withdrawn.");
  expect(account.readOwnChannelJoinRequest).toHaveBeenCalledTimes(2);
  account.readOwnChannelJoinRequest.mockResolvedValue(null);
  fireEvent.click(dialog.getByRole("button", { name: "Check request" }));
  await dialog.findByText("No pending request was found.");
  expect(account.readOwnChannelJoinRequest).toHaveBeenCalledTimes(3);
  expect(account.withdrawOwnChannelJoinRequest).toHaveBeenCalledTimes(1);
  expect(account.submitOwnChannelJoinRequest).not.toHaveBeenCalled();
  fireEvent(modal, new Event("cancel", { cancelable: true }));
  await waitFor(() => expect(queue).toHaveLength(0));
  expect(draft.value).toBe("Original unfinished draft");
});

const groupSlug = "b".repeat(40);
function groupWindow(cross = false) {
  const fixture = boot({ cross, group: true });
  fixture.account.resolveConversationIdentifier.mockImplementation(
    async (_target, known) => ({
      kind: "group-name",
      name: groupSlug,
      id: known?.kind === "G" ? known.id : undefined,
    }),
  );
  fixture.account.readPostDestination.mockImplementation(async (postId) => ({
    postId,
    channel: { id: design, kind: "G", joined: true, displayName: "Design" },
    team: null,
  }));
  return fixture;
}
test("a system group link opens its empty feed in the addressed team and restores visibility after selecting it", async () => {
  const { account } = groupWindow(true);
  await screen.findByRole("textbox", { name: "Message #Home…" });
  act(() => enqueue("group", `${base}/summer/messages/${groupSlug}`));
  await waitFor(() => expect(acks).toHaveLength(1));
  expect(account.readGroupLinkDestination).toHaveBeenCalledWith(
    "summer",
    groupSlug,
    design,
    expect.any(AbortSignal),
  );
  expect(account.selectJoinedTeam).toHaveBeenCalledWith(summer);
  expect(account.reopenKnownConversation).toHaveBeenCalledExactlyOnceWith(
    summer,
    design,
    expect.any(AbortSignal),
  );
  expect(account.selectSidebarChannel.mock.invocationCallOrder[0]).toBeLessThan(
    account.reopenKnownConversation.mock.invocationCallOrder[0],
  );
  expect(account.readPostDestination).not.toHaveBeenCalled();
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
});
test("a channel ID resolved to a group focuses its reply under the linked team", async () => {
  const { account } = groupWindow(true);
  await screen.findByRole("textbox", { name: "Message #Home…" });
  account.resolveConversationIdentifier.mockResolvedValue({
    kind: "group-name",
    name: groupSlug,
    id: design,
  });
  act(() =>
    enqueue("group-reply", `${base}/summer/channels/${design}/${reply.id}`),
  );
  await waitFor(() =>
    expect(acks).toEqual([{ id: "group-reply", row: reply.id, thread: true }]),
  );
  expect(account.readGroupLinkDestination).toHaveBeenCalledWith(
    "summer",
    groupSlug,
    design,
    expect.any(AbortSignal),
  );
  expect(account.readPostAnchor).toHaveBeenCalledExactlyOnceWith(
    reply.id,
    expect.any(AbortSignal),
    reply.channelId,
  );
  expect(account.reopenKnownConversation).toHaveBeenCalledTimes(1);
});
test.each([
  "unavailable",
  "other-group",
  "no-membership",
  "wrong-type",
  "team-required",
] as const)(
  "a group link rejected for %s leaves the origin draft and sidebar intact",
  async (reason) => {
    const { account, targetInfo } = groupWindow();
    const origin = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Home…",
    });
    if (reason === "unavailable")
      account.readGroupLinkDestination.mockResolvedValue({
        kind: "unavailable",
      });
    else if (reason === "team-required")
      account.readGroupLinkDestination.mockResolvedValue({
        kind: "join-team",
        team: { id: winter, name: "winter", displayName: "Winter" },
      });
    else if (reason === "wrong-type")
      account.readPostDestination.mockResolvedValue(targetInfo);
    else
      account.readPostDestination.mockResolvedValue({
        postId: reply.id,
        team: null,
        channel: {
          id: reason === "other-group" ? "e".repeat(26) : design,
          kind: "G",
          joined: reason !== "no-membership",
          displayName: "Design",
        },
      });
    act(() =>
      enqueue(
        "unavailable-group",
        `${base}/winter/messages/${groupSlug}/${reply.id}`,
      ),
    );
    await screen.findByText(/unavailable|no longer available/i);
    expect(account.readPostAnchor).not.toHaveBeenCalled();
    expect(account.reopenKnownConversation).not.toHaveBeenCalled();
    expect(account.selectSidebarChannel).not.toHaveBeenCalled();
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
    expect(origin.value).toBe("Original unfinished draft");
    expect(acks).toHaveLength(0);
  },
);

test.each(["Cancel", "Join and open"] as const)(
  "a bare group link uses explicit team consent (%s) and never joins a channel",
  async (action) => {
    const { account } = groupWindow();
    await screen.findByRole("textbox", { name: "Message #Home…" });
    account.readGroupLinkDestination
      .mockResolvedValueOnce(joinNamedTeam)
      .mockResolvedValueOnce(joinNamedTeam);
    account.changeOwnMembership.mockResolvedValue({ kind: "applied" });
    act(() => enqueue("consent", `${base}/winter/messages/${groupSlug}`));
    const prompt = within(
      await screen.findByRole("dialog", { name: "Join the team “Winter”?" }),
    );
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
    fireEvent.click(prompt.getByRole("button", { name: action }));
    await waitFor(() => expect(acks).toHaveLength(1));
    if (action === "Cancel") {
      expect(account.changeOwnMembership).not.toHaveBeenCalled();
      expect(account.reopenKnownConversation).not.toHaveBeenCalled();
    } else {
      expect(account.changeOwnMembership).toHaveBeenCalledExactlyOnceWith(
        { kind: "team", id: winter },
        "join",
        expect.any(AbortSignal),
      );
      expect(account.reopenKnownConversation).toHaveBeenCalledTimes(1);
    }
  },
);
test("a failed local group selection leaves visibility untouched", async () => {
  const { account } = groupWindow();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  account.selectSidebarChannel.mockResolvedValueOnce(null);
  act(() => enqueue("storage", `${base}/winter/messages/${groupSlug}`));
  await waitFor(() => expect(account.selectSidebarChannel).toHaveBeenCalled());
  await screen.findByText(/Couldn’t confirm the linked conversation/);
  expect(account.reopenKnownConversation).not.toHaveBeenCalled();
  expect(acks).toHaveLength(0);
});

test("a bare group link loses its destination after consent without treating it as a message", async () => {
  const { account } = groupWindow();
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Home…",
  });
  const sidebar = await account.readTeamSidebar(winter);
  if (!sidebar?.data.channels.some(({ id }) => id === design))
    throw Error("Expected the group in the original sidebar");
  account.readGroupLinkDestination
    .mockResolvedValueOnce(joinNamedTeam)
    .mockResolvedValueOnce(joinNamedTeam);
  account.changeOwnMembership.mockResolvedValue({ kind: "applied" });
  act(() => enqueue("missing-group", `${base}/winter/channels/${groupSlug}`));
  const prompt = within(
    await screen.findByRole("dialog", { name: "Join the team “Winter”?" }),
  );
  account.readTeamSidebar.mockResolvedValue({
    ...sidebar,
    data: {
      ...sidebar.data,
      channels: sidebar.data.channels.filter(({ id }) => id !== design),
    },
  });
  fireEvent.click(prompt.getByRole("button", { name: "Join and open" }));
  const notice = within(
    await screen.findByRole("complementary", { name: "Conversation link" }),
  );
  expect(notice.getByRole("alert").textContent).toContain(
    "You joined the team “Winter”. This conversation is unavailable.",
  );
  expect(notice.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(account.changeOwnMembership).toHaveBeenCalledTimes(1);
  expect(account.readPostDestination).not.toHaveBeenCalled();
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  expect(account.reopenKnownConversation).not.toHaveBeenCalled();
  expect(draft.value).toBe("Original unfinished draft");
  expect(acks).toHaveLength(0);
  fireEvent.click(notice.getByRole("button", { name: "Don’t open this link" }));
  await waitFor(() =>
    expect(acks.map(({ id }) => id)).toEqual(["missing-group"]),
  );
});

function directWindow() {
  const { account } = boot({ cross: true, direct: true });
  const row = {
    channel: {
      id: design,
      name: [user, otherUser].sort().join("__"),
      type: "D",
      teamId: "",
      deleteAt: 0,
    },
    membership: { userId: user, channelId: design },
  };
  account.resolveConversationIdentifier.mockResolvedValue({
    kind: "username",
    name: "polar-bear",
  });
  account.readLinkTeamDestination.mockResolvedValue({
    kind: "joined-team",
    team: { id: summer, name: "summer", displayName: "Summer" },
  });
  account.readConversationRecipient.mockResolvedValue(
    channelProfile({ id: otherUser, username: "polar-bear" }),
  );
  account.readTeamDirectory.mockResolvedValue({
    teamId: summer,
    channels: [row],
    categories: [],
  });
  account.readPostDestination.mockImplementation(async (postId) => ({
    postId,
    team: null,
    channel: { id: design, kind: "D", joined: true, displayName: "" },
  }));
  return account;
}

test("a warm personal link focuses the exact reply in the addressed team", async () => {
  const account = directWindow();
  await screen.findByRole("textbox", { name: "Message #Home…" });
  act(() =>
    enqueue(
      "personal-reply",
      `${base}/summer/messages/@polar-bear/${reply.id}`,
    ),
  );
  await waitFor(() =>
    expect(acks).toEqual([
      { id: "personal-reply", row: reply.id, thread: true },
    ]),
  );
  expect(account.selectJoinedTeam).toHaveBeenCalledWith(summer);
  expect(account.readConversationRecipient).toHaveBeenCalledWith(
    { kind: "username", name: "polar-bear" },
    expect.any(AbortSignal),
  );
  expect(account.openRecipientConversation).not.toHaveBeenCalled();
  expect(account.reopenKnownConversation).toHaveBeenCalledExactlyOnceWith(
    summer,
    design,
    expect.any(AbortSignal),
  );
});
test("an invisible recipient leaves the original draft in place", async () => {
  const account = directWindow();
  account.resolveConversationIdentifier.mockResolvedValue({
    kind: "email",
    email: "hidden@example.test",
  });
  account.readConversationRecipient.mockResolvedValue(null);
  const origin = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Home…",
  });
  act(() =>
    enqueue("hidden-peer", `${base}/summer/messages/hidden@example.test`),
  );
  await screen.findByText(/unavailable|no longer available/i);
  expect(origin.value).toBe("Original unfinished draft");
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  expect(account.openRecipientConversation).not.toHaveBeenCalled();
  expect(account.reopenKnownConversation).not.toHaveBeenCalled();
  expect(acks).toHaveLength(0);
});
test.each(["applied", "unconfirmed"] as const)(
  "one new personal link has one creation attempt on %s",
  async (kind) => {
    const account = directWindow();
    account.readTeamDirectory.mockResolvedValue({
      teamId: summer,
      channels: [],
      categories: [],
    });
    account.openRecipientConversation.mockResolvedValue(
      kind === "applied"
        ? { kind, channelKind: "D", channelId: design }
        : { kind },
    );
    await screen.findByRole("textbox", { name: "Message #Home…" });
    act(() => enqueue("new-peer", `${base}/summer/messages/@polar-bear`));
    if (kind === "applied") {
      await waitFor(() => expect(acks).toHaveLength(1));
      expect(account.reopenKnownConversation).toHaveBeenCalledTimes(1);
    } else {
      await screen.findByText(/Couldn’t confirm the linked conversation/);
      expect(acks).toHaveLength(0);
      expect(account.selectSidebarChannel).not.toHaveBeenCalled();
      expect(account.reopenKnownConversation).not.toHaveBeenCalled();
    }
    expect(account.openRecipientConversation).toHaveBeenCalledExactlyOnceWith(
      [otherUser],
      expect.any(AbortSignal),
    );
  },
);

test("a cold link by personal channel ID reads the exact pair and lands in the existing conversation", async () => {
  queue.push({ id: "cold-direct", href: `${base}/summer/channels/${design}` });
  const account = directWindow();
  account.resolveConversationIdentifier.mockResolvedValue({
    kind: "user-id",
    id: otherUser,
    channelId: design,
  });
  await waitFor(() =>
    expect(acks.map(({ id }) => id)).toEqual(["cold-direct"]),
  );
  expect(account.readConversationRecipient).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ kind: "user-id", id: otherUser }),
    expect.any(AbortSignal),
  );
  expect(account.selectSidebarChannel).toHaveBeenCalledExactlyOnceWith(
    summer,
    design,
  );
  expect(account.openRecipientConversation).not.toHaveBeenCalled();
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
});

test("an unpublished sidebar leaves a bare personal link retryable as a conversation", async () => {
  const account = directWindow();
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Home…",
  });
  account.resolveConversationIdentifier.mockResolvedValue({
    kind: "user-id",
    id: otherUser,
    channelId: design,
  });
  const read = account.readTeamSidebar.getMockImplementation();
  if (!read) throw Error("Expected a sidebar reader");
  account.readTeamSidebar.mockImplementation((teamId) =>
    teamId === summer ? Promise.resolve(null) : read(teamId),
  );
  act(() =>
    enqueue("no-personal-sidebar", `${base}/summer/channels/${design}`),
  );
  const notice = within(
    await screen.findByRole("complementary", { name: "Conversation link" }),
  );
  expect(notice.getByRole("alert").textContent).toContain(
    "Couldn’t confirm the linked conversation.",
  );
  expect(draft.value).toBe("Original unfinished draft");
  expect(acks).toHaveLength(0);
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  account.readTeamSidebar.mockImplementation(read);
  fireEvent.click(notice.getByRole("button", { name: "Try again" }));
  await waitFor(() =>
    expect(acks.map(({ id }) => id)).toEqual(["no-personal-sidebar"]),
  );
  expect(account.openRecipientConversation).not.toHaveBeenCalled();
  expect(account.reopenKnownConversation).toHaveBeenCalledTimes(1);
  expect(account.readPostDestination).not.toHaveBeenCalled();
});

test.each(["same account", "different account"])(
  "a lost direct creation response on Retry checks the original scope (%s)",
  async (identity) => {
    const account = directWindow();
    account.readTeamDirectory.mockResolvedValueOnce({
      teamId: summer,
      channels: [],
      categories: [],
    });
    account.openRecipientConversation.mockResolvedValue({
      kind: "unconfirmed",
    });
    const origin = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Home…",
    });
    act(() =>
      enqueue("uncertain-personal", `${base}/summer/messages/@polar-bear`),
    );
    await screen.findByText(/Couldn’t confirm the linked conversation/);
    expect(origin.value).toBe("Original unfinished draft");
    expect(account.openRecipientConversation).toHaveBeenCalledTimes(1);
    if (identity === "different account") sessions.set(base, otherUser);
    fireEvent.click(
      within(
        screen.getByRole("complementary", { name: "Conversation link" }),
      ).getByRole("button", { name: "Try again" }),
    );
    if (identity === "same account") {
      await waitFor(() =>
        expect(acks.map(({ id }) => id)).toEqual(["uncertain-personal"]),
      );
      expect(account.readTeamDirectory).toHaveBeenCalledTimes(2);
      expect(account.selectSidebarChannel).toHaveBeenCalledExactlyOnceWith(
        summer,
        design,
      );
    } else {
      await screen.findByText(/The conversation link is waiting/);
      expect(account.readTeamDirectory).toHaveBeenCalledTimes(1);
      expect(account.selectSidebarChannel).not.toHaveBeenCalled();
      expect(acks).toEqual([]);
    }
    expect(account.openRecipientConversation).toHaveBeenCalledTimes(1);
  },
);

test("adding a favorite after a cross-team system reply link preserves the anchored thread and draft", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: () => void) {}
      observe(node: HTMLElement) {
        if (!node.classList.contains("workspace-window")) return;
        Object.defineProperty(node, "clientWidth", {
          configurable: true,
          get: () => 1180,
        });
        this.callback();
      }
      unobserve() {}
      disconnect() {}
    },
  );
  const { account } = namedPost({ cross: true });
  const original = account.readTeamSidebar.getMockImplementation();
  let confirmed = false;
  account.readTeamSidebar.mockImplementation(async (teamId) => {
    const snapshot = await original?.(teamId);
    if (!snapshot) return null;
    const moved = confirmed && teamId === summer;
    return {
      ...snapshot,
      data: {
        channels: snapshot.data.channels,
        categories: [
          {
            id: `favorites-${teamId}`,
            kind: "favorites",
            displayName: "Favorites",
            sorting: "manual",
            muted: false,
            collapsed: false,
            channelIds: moved ? [design] : [],
          },
          ...snapshot.data.categories.map((row) => ({
            ...row,
            channelIds: row.channelIds.filter((id) => !moved || id !== design),
          })),
        ],
      },
    };
  });
  account.moveSidebarChannels.mockImplementation(async () => {
    confirmed = true;
  });
  await screen.findByRole("textbox", { name: "Message #Home…" });
  act(() => enqueue("favorite-link", namedHref(reply.id, "summer")));
  const opened = await screen.findByText(reply.message);
  await waitFor(() =>
    expect(acks).toEqual([
      { id: "favorite-link", row: reply.id, thread: true },
    ]),
  );
  const draft =
    await screen.findByDisplayValue<HTMLTextAreaElement>("Unfinished reply");
  fireEvent.change(draft, { target: { value: "Draft after the signed link" } });
  const star = await screen.findByRole("button", { name: "Add to favorites" });
  star.focus();
  await userEvent.keyboard("{Enter}");
  await screen.findByText("Channel added to favorites");
  expect(
    within(screen.getByRole("region", { name: "Favorites" })).getByRole(
      "button",
      { name: "Design" },
    ),
  ).toBeTruthy();
  expect(star.getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement).toBe(star);
  expect(opened.isConnected).toBe(true);
  expect(draft.isConnected && draft.value).toBe("Draft after the signed link");
  expect(account.moveSidebarChannels).toHaveBeenCalledExactlyOnceWith(
    summer,
    `favorites-${summer}`,
    [design],
    "menu",
    expect.any(AbortSignal),
  );
  expect(acks).toEqual([{ id: "favorite-link", row: reply.id, thread: true }]);
});

test("a desktop banner received in another open account fetches the post only for its recipient", async () => {
  const { account } = boot();
  const readAnchor = account.readPostAnchor.getMockImplementation();
  if (!readAnchor) throw Error("missing post fixture");
  const peer = {
    ...account,
    rid: 10,
    lifetime: new AbortController().signal,
    readPostAnchor: vi.fn(readAnchor),
  };
  type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
  vi.mocked(openAccountRestConnection).mockImplementation(
    async (server, id) => {
      if (server === base && id === user)
        return account as unknown as Connection;
      if (server === nested && id === otherUser)
        return peer as unknown as Connection;
      throw Error("unexpected notification recipient");
    },
  );

  await screen.findByRole("textbox", { name: "Message #Home…" });
  expect(selected).toBe(base);
  act(() => {
    queue.push({
      id: "peer-card",
      href: href(root.id, nested),
      recipient: { serverUrl: nested, userId: otherUser },
    });
    wake?.();
  });
  await waitFor(() =>
    expect(acks).toEqual([{ id: "peer-card", row: root.id, thread: false }]),
  );
  expect(selected).toBe(nested);
  expect(peer.readPostAnchor).toHaveBeenCalledExactlyOnceWith(
    root.id,
    expect.anything(),
    root.channelId,
  );
  expect(account.readPostAnchor).not.toHaveBeenCalled();
});
test("a desktop banner opens the post under the recorded login when the team path is another saved installation", async () => {
  saved = [base, base + "/winter"];
  queue.push({
    id: "notification",
    href: base + "/winter/pl/" + root.id,
    recipient: { serverUrl: base, userId: user },
  });
  const { account } = boot();
  await waitFor(() =>
    expect(acks).toEqual([{ id: "notification", row: root.id, thread: false }]),
  );
  expect(account.readPostAnchor).toHaveBeenCalledWith(
    root.id,
    expect.anything(),
    root.channelId,
  );
});
test("a desktop banner for a former login is rejected before fetching a post", async () => {
  queue.push({
    id: "stale",
    href: href(root.id),
    recipient: { serverUrl: base, userId: "x".repeat(26) },
  });
  const { account } = boot();
  await screen.findByText("This message is unavailable.");
  expect(account.readPostAnchor).not.toHaveBeenCalled();
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
});
test.skipIf(!usesMacOSOverlay)(
  "an unreadable selected login still opens the other signed server",
  async () => {
    const { getDeviceLaunchContext } = await vi.importActual<
      typeof import("../mattermost/device-launch.ts")
    >("../mattermost/device-launch.ts");
    const release = deferred();
    vi.mocked(getCurrentAccountId).mockImplementation(async (url) => {
      if (url === base) {
        await release.promise;
        throw "credential_storage_unavailable";
      }
      return sessions.get(url) ?? null;
    });
    fixture({ launch: getDeviceLaunchContext });
    await waitFor(() =>
      expect(openAccountRestConnection).toHaveBeenCalledExactlyOnceWith(
        nested,
        otherUser,
      ),
    );
    await act(async () => release.resolve());
    await screen.findByText(
      "Couldn’t read or save this device’s account data.",
    );
  },
);
