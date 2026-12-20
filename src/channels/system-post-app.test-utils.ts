import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { useSystemPermalink } from "../entry/use-system-permalink.tsx";
import {
  getCurrentAccountId,
  openAccountRestConnection,
} from "../mattermost/native-rest.ts";
import {
  design,
  fixture,
  home,
  reply,
  root,
  user,
  winter,
} from "./navigation-app.test-utils.tsx";
import { createPublishedReadingHistory } from "./published-reading-history.ts";

vi.mock("../entry/use-system-permalink.tsx", { spy: true });

vi.mock("./published-reading-history.ts", async (actual) => {
  const module =
    await actual<typeof import("./published-reading-history.ts")>();
  return {
    ...module,
    createPublishedReadingHistory: vi.fn(module.createPublishedReadingHistory),
  };
});

export let nativeBack: (() => void) | undefined;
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
export function pressBack() {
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

export function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export const foreign = "https://outside.example.test/private/path";
export const base = "https://example.test",
  nested = base + "/install",
  otherUser = "z".repeat(26);
export const href = (id: string, server = base) =>
  server + "/_redirect/pl/" + id;
export const namedHref = (id: string, team: string, channel = "design") =>
  `${base}/${team}/channels/${channel}/${id}`;
type QueueItem = {
  id: string;
  href: string;
  recipient?: { serverUrl: string; userId: string; pushSnapshot?: string };
};
export let queue: QueueItem[],
  acks: { id: string; row: string | undefined; thread: boolean }[],
  wake: (() => void) | undefined,
  sessions: Map<string, string>;
export let device: { visible: boolean; selected: string; saved: string[] };
export function enqueue(id: string, url: string) {
  queue.push({ id, href: url });
  wake?.();
}
export function boot(options: Parameters<typeof fixture>[0] = {}) {
  const setup = fixture({
    ...options,
    launch: async () =>
      sessions.has(device.selected)
        ? {
            status: "ready",
            serverUrl: device.selected,
            userId: sessions.get(device.selected) as string,
            installations: device.saved,
          }
        : {
            status: "sign_in_required",
            serverUrl: device.selected,
            installations: device.saved,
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
export function namedPostDestination(teamId: string, name: string) {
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
beforeEach(() => {
  queue = [];
  acks = [];
  wake = undefined;
  device = { visible: true, selected: base, saved: [base, nested] };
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
    if (cmd === "list_installations") return [...device.saved];
    if (cmd === "read_installation_selection")
      return { selected: device.selected, installations: [...device.saved] };
    if (cmd === "select_installation" || cmd === "connect_installation") {
      device.selected = (args as { serverUrl: string }).serverUrl;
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
        ? new DOMRect(0, device.visible ? 20 : 550, 400, 45)
        : new DOMRect(0, 0, 400, 500);
    },
  );
});
afterEach(() => vi.restoreAllMocks());

export const savedPanel = () =>
  screen.findByRole("complementary", { name: "Saved messages" });
export const savedReturn = () =>
  screen.findByRole("button", {
    name: "Back to saved messages in team “Winter”",
  });

export const originPost = {
  ...root,
  id: "v".repeat(26),
  message: "Original source",
};
export function publishedConversation(first: string, cross = false) {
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
export function observedReadingHistory() {
  const history = vi
    .mocked(createPublishedReadingHistory)
    .mock.results.at(-1)?.value;
  if (!history)
    throw new Error("Missing reading history for the active account");
  return history;
}
export async function openSyntheticDesign() {
  fireEvent.click(await screen.findByRole("button", { name: /^(# )?Design$/ }));
}
export async function waitForPublishedReceipt(id: string) {
  await waitFor(() => {
    expect((document.activeElement as HTMLElement).dataset.postId).toBe(id);
    const latest = vi.mocked(useSystemPermalink).mock.results.at(-1);
    expect(latest?.type).toBe("return");
    expect(latest?.value?.request).toBeUndefined();
  });
}
